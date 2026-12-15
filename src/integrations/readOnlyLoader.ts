import {
  getUser,
  handleAuthCallback,
  login,
  logout,
  onAuthChange,
} from '@netlify/identity';
import { getIrishBankHoliday, isWeekendIso } from '../engine/irishHolidays.ts';
import { addDaysIso, emptySystemLoad } from '../engine/loadForecast.ts';
import { resolveSportDeepLink } from '../components/sportMeta.ts';
import type {
  CoachIntelSnapshot,
  CompletedWorkoutLog,
  DailyLoadPoint,
  DayAvailability,
  OrchestrationConfig,
  PriorityTier,
  ReadinessCheckIn,
  ReadOnlyLiveSnapshot,
  SessionOrigin,
  SportId,
  SystemLoadBreakdown,
  TimeSlot,
  UnifiedSession,
} from '../types/sztab.ts';

export interface CloudIdentityUser {
  id: string;
  email?: string;
}

export interface ReadOnlyLoaderDeps {
  fetchImpl?: typeof fetch;
  getUserFn?: () => Promise<CloudIdentityUser | null>;
  weekStartIso?: string;
  todayIso?: string;
}

export function getMondayIso(refDate = new Date()): string {
  const d = new Date(
    Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate()),
  );
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

export function createDefaultAvailability(
  weekStartIso = getMondayIso(),
): DayAvailability[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDaysIso(weekStartIso, i);
    const holiday = getIrishBankHoliday(date);
    const weekend = isWeekendIso(date);
    const isFlexibleDay = weekend || Boolean(holiday);
    return {
      date,
      lunch: !isFlexibleDay,
      evening: !isFlexibleDay,
      anytime: isFlexibleDay,
      isIrishBankHoliday: Boolean(holiday),
      holidayName: holiday?.name,
      maxHours: isFlexibleDay ? 3.0 : 2.0,
    };
  });
}

export function createDefaultConfig(
  weekStartIso = getMondayIso(),
): OrchestrationConfig {
  return {
    weekStartIso,
    sportDirectives: {
      biegatak: {
        sport: 'biegatak',
        included: true,
        priorityTier: 'primary_peak',
        maxSessionsPerWeek: 4,
        maxHoursPerWeek: 4.5,
      },
      fieldwork: {
        sport: 'fieldwork',
        included: true,
        priorityTier: 'secondary_build',
        maxSessionsPerWeek: 2,
        maxHoursPerWeek: 2.0,
      },
      cruxlab: {
        sport: 'cruxlab',
        included: true,
        priorityTier: 'maintenance',
        maxSessionsPerWeek: 2,
        maxHoursPerWeek: 2.5,
      },
    },
    fieldworkSubFocus: 'running_support',
    doubleDayAllowed: true,
    maxSessionsPerDay: 3,
    availability: createDefaultAvailability(weekStartIso),
    targetEvents: [
      {
        id: 'evt-half-marathon',
        sport: 'biegatak',
        name: 'Half Marathon Build',
        date: addDaysIso(weekStartIso, 41),
        priority: 'A',
      },
      {
        id: 'evt-boulder-comp',
        sport: 'cruxlab',
        name: 'Boulder League Night',
        date: addDaysIso(weekStartIso, 19),
        priority: 'B',
      },
    ],
    aiProvider: 'local',
    aiModel: 'deterministic-v1',
  };
}

export async function getCloudIdentityUser(
  deps: ReadOnlyLoaderDeps = {},
): Promise<CloudIdentityUser | null> {
  if (typeof window === 'undefined' && !deps.getUserFn) return null;
  try {
    const fn = deps.getUserFn ?? (() => getUser());
    const user = await fn();
    return user && user.id ? { id: user.id, email: user.email } : null;
  } catch {
    return null;
  }
}

let authListenerBound = false;

export async function initCloudIdentity(
  onUserChange: (user: CloudIdentityUser | null) => void,
): Promise<CloudIdentityUser | null> {
  if (typeof window === 'undefined') return null;
  try {
    await handleAuthCallback().catch(() => null);
  } catch {
    // Ignore callback errors
  }
  if (!authListenerBound) {
    authListenerBound = true;
    try {
      onAuthChange((_event, nextUser) => {
        onUserChange(
          nextUser && nextUser.id
            ? { id: nextUser.id, email: nextUser.email }
            : null,
        );
      });
    } catch {
      // Ignore if Identity unavailable locally
    }
  }
  return getCloudIdentityUser();
}

export async function storeBrowserPasswordCredential(input: {
  id: string;
  password: string;
  name?: string;
}): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return false;
    }
    const PasswordCtor = (
      window as unknown as {
        PasswordCredential?: new (data: {
          id: string;
          password: string;
          name?: string;
        }) => Credential;
      }
    ).PasswordCredential;
    const storeFn = navigator.credentials?.store;
    if (typeof PasswordCtor !== 'function' || typeof storeFn !== 'function') {
      return false;
    }
    const id = input.id.trim();
    if (!id || !input.password) return false;
    const cred = new PasswordCtor({
      id,
      password: input.password,
      ...(input.name ? { name: input.name } : {}),
    });
    await navigator.credentials.store(cred);
    return true;
  } catch {
    return false;
  }
}

export async function signInCloudWithEmail(
  email: string,
  password: string,
): Promise<CloudIdentityUser> {
  const user = await login(email.trim(), password);
  if (!user || !user.id) {
    throw new Error('Sign-in failed. Check your email and password.');
  }
  return { id: user.id, email: user.email };
}

export async function signOutCloudSession(): Promise<void> {
  await logout();
}

/* -------------------------------------------------------------------------- */
/* Helpers for MCP / App Schema Normalization                                 */
/* -------------------------------------------------------------------------- */

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeIsoDate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function inferSlotFromTime(startTime?: string, rawSlot?: unknown): TimeSlot {
  if (rawSlot === 'lunch' || rawSlot === 'evening' || rawSlot === 'anytime') {
    return rawSlot;
  }
  const slotUpper = typeof rawSlot === 'string' ? rawSlot.trim().toUpperCase() : '';
  if (slotUpper === 'AM') return 'lunch';
  if (slotUpper === 'PM') return 'evening';
  if (startTime) {
    const hour = Number(startTime.split(':')[0]);
    if (Number.isFinite(hour)) {
      if (hour >= 11 && hour <= 14) return 'lunch';
      if (hour >= 17) return 'evening';
    }
  }
  return 'anytime';
}

function resolveCruxlabSessionDate(
  week: Record<string, unknown>,
  raw: Record<string, unknown>,
  meta: Record<string, unknown>,
): string | null {
  const direct = normalizeIsoDate(raw.date || raw.scheduledDate);
  if (direct) return direct;
  const metaDate = normalizeIsoDate(meta.sessionDate || raw.sessionDate);
  if (metaDate) return metaDate;
  const weekStart = normalizeIsoDate(week.startDate);
  if (weekStart) {
    const weekMonday = getMondayIso(new Date(`${weekStart}T00:00:00Z`));
    const dowRaw = num(raw.dayOfWeek, 0);
    const dow = Math.max(0, Math.min(6, Math.round(dowRaw)));
    return addDaysIso(weekMonday, dow);
  }
  return null;
}

function normalizeIntensity(
  raw: unknown,
  rpe?: number,
): 'low' | 'moderate' | 'high' | 'max' {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (s === 'low' || s === 'easy' || s === 'recovery') return 'low';
  if (s === 'moderate' || s === 'steady' || s === 'tempo') return 'moderate';
  if (s === 'high' || s === 'hard' || s === 'threshold' || s === 'intervals') {
    return 'high';
  }
  if (s === 'max' || s === 'limit' || s === 'race') return 'max';
  if (typeof rpe === 'number') {
    if (rpe >= 9) return 'max';
    if (rpe >= 7) return 'high';
    if (rpe >= 4) return 'moderate';
    return 'low';
  }
  return 'moderate';
}

export function isHighDensityClimbing(
  contextText: string,
  category: string,
  rpe: number,
): boolean {
  const combined = `${category} ${contextText}`.toLowerCase();
  if (
    /4x4|circuit|power.?endur|endurance|repeat|density|volume|laps|linked|comp|short.?rest|emom|cap|arc/.test(
      combined,
    )
  ) {
    return true;
  }
  return category.toLowerCase().includes('lead') && rpe >= 7;
}

export function estimateSystemLoad(
  sport: SportId,
  durationMin: number,
  intensity: 'low' | 'moderate' | 'high' | 'max',
  category: string,
  rawTss?: number,
  contextText = '',
  estimatedFingerLoad = 0,
): SystemLoadBreakdown {
  const catLower = category.toLowerCase();

  if (sport === 'biegatak') {
    const mult =
      intensity === 'max'
        ? 1.5
        : intensity === 'high'
          ? 1.3
          : intensity === 'moderate'
            ? 1.05
            : 0.85;
    // Accept genuine Intervals.icu TSS (<= 220), otherwise compute from duration * intensity
    const totalTss =
      rawTss && rawTss > 0 && rawTss <= 220
        ? Math.round(rawTss)
        : Math.max(20, Math.round(durationMin * mult));
    return {
      aerobic_cardio: Math.round(totalTss * 0.82),
      muscular_eccentric: Math.round(
        totalTss *
          (catLower.includes('long') || intensity === 'high' || intensity === 'max'
            ? 0.52
            : 0.44),
      ),
      tendon_pulley: 4,
      cns_metabolic: Math.round(
        totalTss * (intensity === 'high' || intensity === 'max' ? 0.48 : 0.28),
      ),
      totalTss,
    };
  }

  if (sport === 'cruxlab') {
    const isRecovery = catLower.includes('recover') || catLower.includes('mobil');
    const inferredRpe =
      intensity === 'max' ? 9 : intensity === 'high' ? 8 : intensity === 'moderate' ? 6 : 4;
    const isHighDensity = !isRecovery && isHighDensityClimbing(contextText, category, inferredRpe);

    const mult = isRecovery
      ? 0.24
      : isHighDensity
        ? intensity === 'max'
          ? 1.02
          : intensity === 'high'
            ? 0.86
            : intensity === 'moderate'
              ? 0.66
              : 0.48
        : intensity === 'max'
          ? 0.66
          : intensity === 'high'
            ? 0.54
            : intensity === 'moderate'
              ? 0.42
              : 0.3;

    const totalTss =
      rawTss && rawTss > 0 && rawTss <= 150
        ? Math.round(rawTss)
        : Math.max(12, Math.round(durationMin * mult));

    const combined = `${catLower} ${contextText.toLowerCase()}`;
    const isHighTendon =
      combined.includes('hang') ||
      combined.includes('boulder') ||
      combined.includes('crimp') ||
      combined.includes('limit') ||
      intensity === 'high' ||
      intensity === 'max';

    const tendonPulley = isRecovery
      ? 6
      : estimatedFingerLoad > 0
        ? Math.min(54, Math.max(12, Math.round(estimatedFingerLoad * 0.16)))
        : isHighTendon
          ? Math.min(48, Math.max(30, Math.round(totalTss * 0.82)))
          : Math.min(24, Math.max(10, Math.round(totalTss * 0.42)));

    return {
      aerobic_cardio: isRecovery
        ? Math.round(totalTss * 0.15)
        : Math.round(totalTss * (isHighDensity ? 0.44 : 0.16)),
      muscular_eccentric: isRecovery
        ? Math.round(totalTss * 0.15)
        : Math.round(totalTss * (isHighDensity ? 0.4 : 0.26)),
      tendon_pulley: tendonPulley,
      cns_metabolic: isRecovery
        ? Math.round(totalTss * 0.12)
        : Math.round(
            totalTss *
              (isHighDensity
                ? 0.48
                : intensity === 'high' || intensity === 'max'
                  ? 0.4
                  : 0.24),
          ),
      totalTss,
    };
  }

  // Fieldwork (strength — steady & predictable)
  const mult =
    intensity === 'max'
      ? 1.02
      : intensity === 'high'
        ? 0.88
        : intensity === 'moderate'
          ? 0.72
          : 0.55;
  const totalTss =
    rawTss && rawTss > 0 && rawTss <= 160
      ? Math.round(rawTss)
      : Math.max(15, Math.round(durationMin * mult));
  const isLower =
    catLower.includes('lower') ||
    catLower.includes('run') ||
    catLower.includes('leg');
  return {
    aerobic_cardio: Math.round(totalTss * 0.22),
    muscular_eccentric: Math.round(totalTss * (isLower ? 0.68 : 0.48)),
    tendon_pulley: catLower.includes('finger') ? 26 : 8,
    cns_metabolic: Math.round(totalTss * 0.4),
    totalTss,
  };
}

function normalizeLogLoadToTss(
  sourceApp: SportId,
  durationMin: number,
  rpe: number | undefined,
  rawLoadScore: number | undefined,
  modality: string,
  summary = '',
): number {
  const intensity = normalizeIntensity(modality, rpe ?? 6);
  const calibrated = estimateSystemLoad(
    sourceApp,
    durationMin,
    intensity,
    modality,
    undefined,
    summary,
  ).totalTss;

  if (typeof rawLoadScore === 'number' && rawLoadScore > 0) {
    // Preserve genuine Intervals.icu TSS on BiegaTak runs; ignore raw sRPE (>180 for <=90m or >220)
    if (sourceApp === 'biegatak' && rawLoadScore <= 220) {
      return Math.round(rawLoadScore);
    }
    if (sourceApp !== 'biegatak' && rawLoadScore <= 110) {
      return Math.round(rawLoadScore);
    }
  }
  return calibrated;
}

function resolveOrigin(raw: Record<string, unknown>): SessionOrigin {
  const origin = str(raw.origin).toLowerCase();
  if (
    origin === 'coach' ||
    origin === 'sync' ||
    origin === 'athlete' ||
    origin === 'prior_plan'
  ) {
    return origin;
  }
  const by = str(raw.orchestratedBy || raw.orchestrated_by).toLowerCase();
  if (by === 'mcp' || by === 'coach' || by === 'claude' || by === 'sztab') {
    return 'coach';
  }
  const own = str(raw.ownership).toLowerCase();
  if (own === 'athlete') return 'athlete';
  if (own === 'sync') return 'sync';
  if (own === 'coach') return 'coach';
  return 'coach';
}

export function normalizeNoteContext(
  note: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const raw = note.context ?? note.context_json;
  if (!raw) return undefined;
  if (isRecord(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isSyntheticBiegatakEvent(raw: Record<string, unknown>): boolean {
  const sourceApp = str(raw.source_app ?? raw.sourceApp).toLowerCase();
  const extId = str(raw.external_event_id ?? raw.externalEventId);
  return sourceApp === 'biegatak' && /^i9001\d{2}$/.test(extId);
}

/* -------------------------------------------------------------------------- */
/* App State Parsers                                                          */
/* -------------------------------------------------------------------------- */

function parseBiegatakState(
  state: unknown,
  sessionsOut: UnifiedSession[],
  intel: CoachIntelSnapshot,
) {
  if (!isRecord(state)) return;

  const coachStore = isRecord(state.coachStore) ? state.coachStore : null;
  const profile = isRecord(state.profile)
    ? state.profile
    : coachStore && isRecord(coachStore.profile)
      ? coachStore.profile
      : null;
  if (profile) {
    const athleteName = str(profile.athleteName);
    if (athleteName && !intel.athleteName) {
      intel.athleteName = athleteName;
    }
    if (Array.isArray(profile.goals)) {
      for (const g of profile.goals) {
        if (typeof g === 'string' && g.trim()) {
          intel.goals.push({ sourceApp: 'biegatak', title: g.trim() });
        } else if (isRecord(g)) {
          const title = str(g.name || g.title || g.goal || g.event);
          if (title) {
            intel.goals.push({
              sourceApp: 'biegatak',
              title,
              targetDate: normalizeIsoDate(g.date || g.targetDate) ?? undefined,
              details: str(g.target || g.notes) || undefined,
            });
          }
        }
      }
    }
    if (Array.isArray(profile.standingRules)) {
      profile.standingRules.forEach((r, idx) => {
        const text = typeof r === 'string' ? r.trim() : isRecord(r) ? str(r.rule || r.text) : '';
        if (text) {
          intel.standingRules.push({
            id: `biegatak-rule-${idx}`,
            sourceApp: 'biegatak',
            rule: text,
            active: true,
          });
        }
      });
    }
  }

  const rawMemories = Array.isArray(state.memories)
    ? state.memories
    : Array.isArray(coachStore?.memories)
      ? coachStore.memories
      : [];
  if (rawMemories.length > 0) {
    rawMemories.forEach((m, idx) => {
      if (typeof m === 'string' && m.trim()) {
        intel.memories.push({
          id: `biegatak-mem-${idx}`,
          sourceApp: 'biegatak',
          category: 'coach_note',
          fact: m.trim(),
          createdAt: new Date().toISOString(),
        });
      } else if (isRecord(m)) {
        const fact = str(m.fact || m.text || m.content || m.note);
        if (fact) {
          intel.memories.push({
            id: str(m.id, `biegatak-mem-${idx}`),
            sourceApp: 'biegatak',
            category: str(m.category, 'coach_note'),
            fact,
            pinned: Boolean(m.pinned),
            createdAt: str(m.createdAt || m.updatedAt, new Date().toISOString()),
          });
        }
      }
    });
  }

  const orchPlan =
    (coachStore && isRecord(coachStore.orchestratedPlan)
      ? coachStore.orchestratedPlan
      : null) ??
    (isRecord(state.orchestratedPlan) ? state.orchestratedPlan : null);

  const rawSessions = Array.isArray(orchPlan?.sessions) ? orchPlan.sessions : [];
  rawSessions.forEach((raw, idx) => {
    if (!isRecord(raw)) return;
    if (str(raw.status).toLowerCase() === 'cancelled') return;
    const date = normalizeIsoDate(raw.date || raw.scheduledDate);
    if (!date) return;
    const startTime = str(raw.startTime, '12:30');
    const slot = inferSlotFromTime(startTime, raw.slot);
    const durationMin = Math.max(15, num(raw.durationMin ?? raw.duration_min, 45));
    const rpe = num(raw.targetRpe ?? raw.rpe, 5);
    const category = str(raw.category || raw.type, 'easy_run');
    const intensity = normalizeIntensity(raw.intensity, rpe);
    const systemLoad = isRecord(raw.systemLoad)
      ? {
          aerobic_cardio: num(raw.systemLoad.aerobic_cardio),
          muscular_eccentric: num(raw.systemLoad.muscular_eccentric),
          tendon_pulley: num(raw.systemLoad.tendon_pulley),
          cns_metabolic: num(raw.systemLoad.cns_metabolic),
          totalTss: num(raw.systemLoad.totalTss, Math.round(durationMin * 0.9)),
        }
      : estimateSystemLoad('biegatak', durationMin, intensity, category, num(raw.tss));

    sessionsOut.push({
      id: str(raw.id, `biegatak-${date}-${idx}`),
      sport: 'biegatak',
      sourceApp: 'biegatak',
      date,
      slot,
      startTime,
      durationMin,
      title: str(raw.title || raw.name, 'Running Session'),
      subtitle: str(raw.subtitle, 'BiegaTak'),
      category,
      intensity,
      rpe,
      systemLoad,
      rationale: str(raw.rationale || raw.focus || raw.description, 'BiegaTak orchestrated session.'),
      priorityTier: (str(raw.priorityTier, 'primary_peak') as PriorityTier),
      deepLink: resolveSportDeepLink('biegatak', str(raw.deepLink)),
      distanceKm: raw.distanceKm !== undefined ? num(raw.distanceKm) : undefined,
      targetPace: str(raw.targetPace) || undefined,
      targetHrZone: str(raw.targetHrZone) || undefined,
      origin: resolveOrigin(raw),
      orchestratedBy: str(raw.orchestratedBy || raw.orchestrated_by, 'mcp'),
      ownership: str(raw.ownership, 'coach'),
      completed: Boolean(raw.completed),
      syncStatus: 'synced',
      intervalsSteps: Array.isArray(raw.intervalsSteps)
        ? (raw.intervalsSteps as UnifiedSession['intervalsSteps'])
        : undefined,
    });
  });
}

function parseCruxlabState(
  state: unknown,
  sessionsOut: UnifiedSession[],
  logsOut: CompletedWorkoutLog[],
  readinessOut: ReadinessCheckIn[],
  intel: CoachIntelSnapshot,
) {
  if (!isRecord(state)) return;

  if (isRecord(state.athlete)) {
    const name = str(state.athlete.name || state.athlete.athleteName);
    if (name && !intel.athleteName) intel.athleteName = name;
  }

  if (isRecord(state.activeGoal)) {
    const title = str(state.activeGoal.title || state.activeGoal.name || state.activeGoal.grade);
    if (title) {
      intel.goals.push({
        sourceApp: 'cruxlab',
        title,
        targetDate: normalizeIsoDate(state.activeGoal.targetDate) ?? undefined,
        details: str(state.activeGoal.notes || state.activeGoal.style) || undefined,
      });
    }
  }

  if (Array.isArray(state.coachMemories)) {
    state.coachMemories.forEach((m, idx) => {
      if (typeof m === 'string' && m.trim()) {
        intel.memories.push({
          id: `cruxlab-mem-${idx}`,
          sourceApp: 'cruxlab',
          category: 'coach_note',
          fact: m.trim(),
          createdAt: new Date().toISOString(),
        });
      } else if (isRecord(m)) {
        const fact = str(m.fact || m.text || m.content || m.note);
        if (fact) {
          intel.memories.push({
            id: str(m.id, `cruxlab-mem-${idx}`),
            sourceApp: 'cruxlab',
            category: str(m.category, 'coach_note'),
            fact,
            pinned: Boolean(m.pinned),
            createdAt: str(m.createdAt || m.updatedAt, new Date().toISOString()),
          });
        }
      }
    });
  }

  const activePlan = isRecord(state.activePlan) ? state.activePlan : null;
  const planMeta = isRecord(activePlan?.orchestratedMeta) ? activePlan.orchestratedMeta : {};
  const weeks = Array.isArray(activePlan?.weeks) ? activePlan.weeks : [];
  weeks.forEach((week, wIdx) => {
    if (!isRecord(week) || !Array.isArray(week.sessions)) return;
    week.sessions.forEach((raw, sIdx) => {
      if (!isRecord(raw)) return;
      if (str(raw.status).toLowerCase() === 'cancelled') return;
      const meta = isRecord(raw.orchestratedMeta) ? raw.orchestratedMeta : planMeta;
      const date = resolveCruxlabSessionDate(week, raw, meta);
      if (!date) return;
      const startTime = str(raw.startTime || meta.startTime, '18:30');
      const slot = inferSlotFromTime(startTime, raw.slot || meta.slot);
      const durationMin = Math.max(
        20,
        num(raw.targetDurationMin ?? raw.durationMin ?? raw.duration_min, 65),
      );
      const rpe = num(raw.targetRpe ?? raw.rpe, 6);
      const category = str(raw.discipline || raw.category || raw.type || raw.focus, 'bouldering');
      const intensity = normalizeIntensity(raw.intensity, rpe);
      const estFinger = num(raw.estimatedFingerLoad, 0);
      const contextText = `${str(raw.title || raw.name)} ${str(raw.focus)} ${str(raw.rationale || meta.rationale)}`;
      const systemLoad = estimateSystemLoad(
        'cruxlab',
        durationMin,
        intensity,
        category,
        undefined,
        contextText,
        estFinger,
      );

      const exercises = Array.isArray(raw.exercises)
        ? raw.exercises.map((e) => (typeof e === 'string' ? e : str((e as Record<string, unknown>)?.name)))
        : Array.isArray(raw.blocks)
          ? raw.blocks
              .map((b) =>
                typeof b === 'string'
                  ? b
                  : isRecord(b)
                    ? str(b.name || b.title || b.focus)
                    : '',
              )
              .filter(Boolean)
          : undefined;

      const mergedMeta: Record<string, unknown> = { ...raw, ...meta };
      sessionsOut.push({
        id: str(raw.id, `cruxlab-w${wIdx}-${sIdx}`),
        sport: 'cruxlab',
        sourceApp: 'cruxlab',
        date,
        slot,
        startTime,
        durationMin,
        title: str(raw.title || raw.name, 'Climbing Session'),
        subtitle: str(raw.subtitle, `CruxLab · Week ${wIdx + 1}`),
        category,
        intensity,
        rpe,
        systemLoad,
        rationale: str(
          meta.rationale || raw.rationale || raw.focus || raw.notes,
          'CruxLab planned session.',
        ),
        priorityTier: (str(raw.priorityTier || meta.priorityTier, 'maintenance') as PriorityTier),
        deepLink: resolveSportDeepLink('cruxlab', str(raw.deepLink)),
        exercises: exercises && exercises.length > 0 ? exercises : undefined,
        origin: resolveOrigin(mergedMeta),
        orchestratedBy: str(meta.orchestratedBy || raw.orchestratedBy, 'mcp'),
        ownership: str(meta.ownership || raw.ownership, 'coach'),
        completed: Boolean(raw.completed),
        weekIndex: wIdx,
        syncStatus: 'synced',
      });
    });
  });

  if (Array.isArray(state.sessionLogs)) {
    state.sessionLogs.forEach((log, idx) => {
      if (!isRecord(log)) return;
      const localDate =
        normalizeIsoDate(log.localDate || log.date || log.plannedDate || log.loggedAt || log.occurredAt) ??
        '';
      if (!localDate) return;
      const durationMin = Math.max(
        15,
        num(log.durationMin ?? log.durationMinutes ?? log.duration, 60),
      );
      const rpe = log.rpe !== undefined ? num(log.rpe) : undefined;
      const modality = str(log.modality || log.discipline || log.type || log.category, 'climbing');
      const summary = str(log.summary || log.notes || log.title);
      const rawFinger =
        log.fingerLoad !== undefined || log.fingerLoadIndex !== undefined
          ? num(log.fingerLoad ?? log.fingerLoadIndex)
          : undefined;
      logsOut.push({
        id: str(log.id, `cruxlab-log-${localDate}-${idx}`),
        externalEventId: str(log.externalEventId ?? log.external_event_id ?? log.id) || undefined,
        sourceApp: 'cruxlab',
        occurredAt: str(log.occurredAt || log.loggedAt || log.createdAt, `${localDate}T18:30:00Z`),
        localDate,
        durationMin,
        modality,
        rpe,
        loadScore: normalizeLogLoadToTss(
          'cruxlab',
          durationMin,
          rpe,
          log.loadScore !== undefined ? num(log.loadScore) : undefined,
          modality,
          summary,
        ),
        fingerLoad:
          rawFinger !== undefined
            ? Math.min(54, Math.max(10, Math.round(rawFinger > 60 ? rawFinger * 0.16 : rawFinger)))
            : undefined,
        summary: summary || undefined,
        plannedDate: normalizeIsoDate(log.plannedDate) ?? undefined,
        completionSource: str(log.completionSource) || undefined,
      });
    });
  }

  if (Array.isArray(state.readinessLogs)) {
    state.readinessLogs.forEach((r, idx) => {
      if (!isRecord(r)) return;
      const date = normalizeIsoDate(r.date || r.createdAt);
      if (!date) return;
      readinessOut.push({
        id: str(r.id, `cruxlab-ready-${date}-${idx}`),
        sourceApp: 'cruxlab',
        date,
        fingerStiffness: r.fingerStiffness !== undefined ? num(r.fingerStiffness) : undefined,
        skinCondition: r.skinCondition !== undefined ? num(r.skinCondition) : undefined,
        energy: r.energy !== undefined ? num(r.energy) : undefined,
        soreness: r.soreness !== undefined ? num(r.soreness) : undefined,
        sleepQuality:
          r.sleepQuality !== undefined || r.sleep !== undefined
            ? num(r.sleepQuality ?? r.sleep)
            : undefined,
        overallReadiness:
          r.overallReadiness !== undefined || r.score !== undefined
            ? num(r.overallReadiness ?? r.score)
            : undefined,
        notes: str(r.notes) || undefined,
      });
    });
  }
}

function parseFieldworkState(
  state: unknown,
  sessionsOut: UnifiedSession[],
  logsOut: CompletedWorkoutLog[],
  readinessOut: ReadinessCheckIn[],
  intel: CoachIntelSnapshot,
) {
  if (!isRecord(state)) return;

  const profile = isRecord(state.profile) ? state.profile : null;
  if (profile) {
    const name = str(profile.name || profile.athleteName);
    if (name && !intel.athleteName) intel.athleteName = name;
  }

  const adaptive = isRecord(state.adaptive) ? state.adaptive : null;
  if (!adaptive) return;

  if (isRecord(adaptive.mesocycle)) {
    const goal = str(adaptive.mesocycle.goal || adaptive.mesocycle.focus || adaptive.mesocycle.name);
    if (goal) {
      intel.goals.push({
        sourceApp: 'fieldwork',
        title: goal,
        targetDate: normalizeIsoDate(adaptive.mesocycle.endDate) ?? undefined,
        details: str(adaptive.mesocycle.phase) || undefined,
      });
    }
  }

  if (Array.isArray(adaptive.coachMemories)) {
    adaptive.coachMemories.forEach((m, idx) => {
      if (typeof m === 'string' && m.trim()) {
        intel.memories.push({
          id: `fieldwork-mem-${idx}`,
          sourceApp: 'fieldwork',
          category: 'coach_note',
          fact: m.trim(),
          createdAt: new Date().toISOString(),
        });
      } else if (isRecord(m)) {
        const fact = str(m.fact || m.text || m.content || m.note);
        if (fact) {
          intel.memories.push({
            id: str(m.id, `fieldwork-mem-${idx}`),
            sourceApp: 'fieldwork',
            category: str(m.category, 'coach_note'),
            fact,
            pinned: Boolean(m.pinned),
            createdAt: str(m.createdAt || m.updatedAt, new Date().toISOString()),
          });
        }
      }
    });
  }

  const pushFieldworkEntry = (raw: Record<string, unknown>, fallbackDate: string | null, idx: number) => {
    const status = str(raw.status).toLowerCase();
    if (status === 'cancelled' || raw.isRest === true) return;
    const date = normalizeIsoDate(raw.date) ?? fallbackDate;
    if (!date) return;
    const startTime = str(raw.startTime, '18:00');
    const slot = inferSlotFromTime(startTime, raw.slot);
    const durationMin = Math.max(15, num(raw.durationMin ?? raw.duration_min ?? raw.minutes, 45));
    const rpe = num(raw.targetRpe ?? raw.rpe, 6);
    const planId = str(raw.planId || raw.fieldworkPlanId, 'run');
    const category = str(
      raw.category || raw.modality,
      planId === 'climb' ? 'climbing_antagonist' : 'strength_lower',
    );
    const intensity = normalizeIntensity(raw.intensity, rpe);
    const systemLoad = estimateSystemLoad('fieldwork', durationMin, intensity, category);

    sessionsOut.push({
      id: str(raw.id, `fieldwork-${date}-${idx}`),
      sport: 'fieldwork',
      sourceApp: 'fieldwork',
      date,
      slot,
      startTime,
      durationMin,
      title: str(raw.title || raw.name, 'Fieldwork Strength'),
      subtitle: str(raw.subtitle, 'Fieldwork'),
      category,
      intensity,
      rpe,
      systemLoad,
      rationale: str(raw.rationale || raw.focus || raw.notes, 'Fieldwork orchestrated strength session.'),
      priorityTier: (str(raw.priorityTier, 'secondary_build') as PriorityTier),
      deepLink: resolveSportDeepLink('fieldwork', str(raw.deepLink)),
      fieldworkPlanId: planId,
      fieldworkClimbFocus:
        raw.climbFocus === 'fingers' || raw.fieldworkClimbFocus === 'fingers'
          ? 'fingers'
          : raw.climbFocus === 'full' || raw.fieldworkClimbFocus === 'full'
            ? 'full'
            : undefined,
      exercises: Array.isArray(raw.exercises)
        ? raw.exercises.map((e) => (typeof e === 'string' ? e : str((e as Record<string, unknown>)?.name)))
        : undefined,
      origin: resolveOrigin(raw),
      orchestratedBy: str(raw.orchestratedBy || raw.orchestrated_by, 'mcp'),
      ownership: str(raw.ownership, 'coach'),
      completed: Boolean(raw.completed),
      syncStatus: 'synced',
    });
  };

  const schedule = adaptive.orchestratedSchedule;
  if (Array.isArray(schedule)) {
    schedule.forEach((entry, idx) => {
      if (!isRecord(entry)) return;
      const entryDate = normalizeIsoDate(entry.date);
      if (entry.isRest === true || str(entry.status).toLowerCase() === 'cancelled') {
        return;
      }
      if (Array.isArray(entry.sessions)) {
        entry.sessions.forEach((sub, sIdx) => {
          if (isRecord(sub)) {
            pushFieldworkEntry(sub, entryDate, idx * 10 + sIdx);
          }
        });
      } else {
        pushFieldworkEntry(entry, entryDate, idx);
      }
    });
  } else if (isRecord(schedule)) {
    Object.entries(schedule).forEach(([dateKey, entry], idx) => {
      const fallbackDate = normalizeIsoDate(dateKey);
      if (!isRecord(entry)) return;
      if (entry.isRest === true || str(entry.status).toLowerCase() === 'cancelled') {
        return;
      }
      if (Array.isArray(entry.sessions)) {
        entry.sessions.forEach((sub, sIdx) => {
          if (isRecord(sub)) {
            pushFieldworkEntry(sub, fallbackDate, idx * 10 + sIdx);
          }
        });
      } else {
        pushFieldworkEntry(entry, fallbackDate, idx);
      }
    });
  }

  if (Array.isArray(adaptive.sessions)) {
    adaptive.sessions.forEach((log, idx) => {
      if (!isRecord(log)) return;
      const localDate = normalizeIsoDate(log.date || log.localDate || log.occurredAt);
      if (!localDate) return;
      const durationMin = Math.max(
        15,
        num(
          log.durationMin ?? log.duration ?? log.minutes,
          log.seconds !== undefined ? Math.round(num(log.seconds) / 60) : 45,
        ),
      );
      const rpe = log.rpe !== undefined ? num(log.rpe) : undefined;
      const modality = str(log.modality || log.planId || log.type, 'strength');
      const summary = str(log.summary || log.notes || log.title);
      logsOut.push({
        id: str(log.id, `fieldwork-log-${localDate}-${idx}`),
        externalEventId: str(log.externalEventId ?? log.external_event_id ?? log.id) || undefined,
        sourceApp: 'fieldwork',
        occurredAt: str(log.occurredAt || log.createdAt, `${localDate}T18:00:00Z`),
        localDate,
        durationMin,
        modality,
        rpe,
        loadScore: normalizeLogLoadToTss(
          'fieldwork',
          durationMin,
          rpe,
          log.loadScore !== undefined ? num(log.loadScore) : undefined,
          modality,
          summary,
        ),
        lowerBodyLoad: log.lowerBodyLoad !== undefined ? num(log.lowerBodyLoad) : undefined,
        upperBodyLoad: log.upperBodyLoad !== undefined ? num(log.upperBodyLoad) : undefined,
        summary: summary || undefined,
      });
    });
  }

  if (Array.isArray(adaptive.checkIns)) {
    adaptive.checkIns.forEach((c, idx) => {
      if (!isRecord(c)) return;
      const date = normalizeIsoDate(c.date || c.createdAt);
      if (!date) return;
      readinessOut.push({
        id: str(c.id, `fieldwork-checkin-${date}-${idx}`),
        sourceApp: 'fieldwork',
        date,
        energy: c.energy !== undefined ? num(c.energy) : undefined,
        soreness: c.soreness !== undefined ? num(c.soreness) : undefined,
        sleepQuality: c.sleepQuality !== undefined ? num(c.sleepQuality) : undefined,
        overallReadiness: c.readiness !== undefined ? num(c.readiness) : undefined,
        notes: str(c.notes) || undefined,
      });
    });
  }
}

function parseCoachLoadEvents(rawEvents: unknown[]): CompletedWorkoutLog[] {
  const logs: CompletedWorkoutLog[] = [];
  for (const raw of rawEvents) {
    if (!isRecord(raw)) continue;
    if (isSyntheticBiegatakEvent(raw)) continue;
    const sourceApp = str(raw.source_app ?? raw.sourceApp).toLowerCase() as SportId;
    if (sourceApp !== 'biegatak' && sourceApp !== 'cruxlab' && sourceApp !== 'fieldwork') {
      continue;
    }
    const modality = str(raw.modality, 'workout');
    if (modality === 'readiness_checkin') continue;
    const localDate =
      normalizeIsoDate(raw.local_date ?? raw.localDate ?? raw.occurred_at ?? raw.occurredAt) ??
      '';
    if (!localDate) continue;

    const meta = isRecord(raw.metadata_json)
      ? raw.metadata_json
      : isRecord(raw.metadata)
        ? raw.metadata
        : {};

    const durationMin = Math.max(10, num(raw.duration_min ?? raw.durationMin, 45));
    const rpe = raw.rpe !== undefined && raw.rpe !== null ? num(raw.rpe) : undefined;
    const summary = str(raw.summary);
    const rawLoadScore =
      raw.load_score !== undefined && raw.load_score !== null
        ? num(raw.load_score)
        : raw.loadScore !== undefined && raw.loadScore !== null
          ? num(raw.loadScore)
          : undefined;
    const rawFinger = raw.finger_load !== undefined ? num(raw.finger_load) : undefined;

    logs.push({
      id: str(raw.id, `load-${sourceApp}-${localDate}-${logs.length}`),
      sourceApp,
      externalEventId: str(raw.external_event_id ?? raw.externalEventId) || undefined,
      occurredAt: str(raw.occurred_at ?? raw.occurredAt, `${localDate}T12:00:00Z`),
      localDate,
      durationMin,
      modality,
      rpe,
      loadScore: normalizeLogLoadToTss(
        sourceApp,
        durationMin,
        rpe,
        rawLoadScore,
        modality,
        summary,
      ),
      lowerBodyLoad: raw.lower_body_load !== undefined ? num(raw.lower_body_load) : undefined,
      upperBodyLoad: raw.upper_body_load !== undefined ? num(raw.upper_body_load) : undefined,
      fingerLoad:
        rawFinger !== undefined
          ? Math.min(54, Math.max(8, Math.round(rawFinger > 60 ? rawFinger * 0.16 : rawFinger)))
          : undefined,
      cardioLoad: raw.cardio_load !== undefined ? num(raw.cardio_load) : undefined,
      distanceKm: raw.distance_km !== undefined && raw.distance_km !== null ? num(raw.distance_km) : undefined,
      elevationGainM:
        raw.elevation_gain_m !== undefined && raw.elevation_gain_m !== null
          ? num(raw.elevation_gain_m)
          : undefined,
      soreness: isRecord(raw.soreness_json) ? (raw.soreness_json as Record<string, number>) : undefined,
      summary: summary || undefined,
      plannedDate: normalizeIsoDate(meta.plannedDate) ?? undefined,
      completionSource: str(meta.completionSource) || undefined,
    });
  }
  return logs;
}

function normalizeSummaryText(text?: string): string {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function isPlannedCompletionLog(log: CompletedWorkoutLog): boolean {
  if (log.completionSource === 'planned_checkbox') return true;
  if (log.id.startsWith('planned-')) return true;
  if (log.externalEventId?.startsWith('planned-')) return true;
  return false;
}

function areLogsSameWorkout(a: CompletedWorkoutLog, b: CompletedWorkoutLog): boolean {
  if (a.sourceApp !== b.sourceApp) return false;

  // (a) matching non-empty externalEventId (or one's id equals the other's externalEventId)
  if (a.externalEventId && b.externalEventId && a.externalEventId === b.externalEventId) {
    return true;
  }
  if (a.externalEventId && a.externalEventId === b.id) return true;
  if (b.externalEventId && b.externalEventId === a.id) return true;

  const sameDate =
    a.localDate === b.localDate ||
    (Boolean(a.plannedDate) && (a.plannedDate === b.localDate || a.plannedDate === b.plannedDate)) ||
    (Boolean(b.plannedDate) && (b.plannedDate === a.localDate || b.plannedDate === a.plannedDate));
  if (!sameDate) return false;

  // (b) same date AND both are planned-session completions
  if (isPlannedCompletionLog(a) && isPlannedCompletionLog(b)) {
    return true;
  }

  // (c) same date AND normalized modality + durationMin match, OR one summary contains the other (>= 6 chars)
  const modA = a.modality.trim().toLowerCase();
  const modB = b.modality.trim().toLowerCase();
  if (modA && modA === modB && a.durationMin === b.durationMin) {
    return true;
  }

  const sumA = normalizeSummaryText(a.summary);
  const sumB = normalizeSummaryText(b.summary);
  if (sumA.length >= 6 && sumB.length >= 6 && (sumA.includes(sumB) || sumB.includes(sumA))) {
    return true;
  }

  return false;
}

function mergeCollidingLogs(primary: CompletedWorkoutLog, secondary: CompletedWorkoutLog): CompletedWorkoutLog {
  return {
    ...primary,
    externalEventId: primary.externalEventId ?? secondary.externalEventId,
    rpe: primary.rpe ?? secondary.rpe,
    lowerBodyLoad: primary.lowerBodyLoad ?? secondary.lowerBodyLoad,
    upperBodyLoad: primary.upperBodyLoad ?? secondary.upperBodyLoad,
    fingerLoad: primary.fingerLoad ?? secondary.fingerLoad,
    cardioLoad: primary.cardioLoad ?? secondary.cardioLoad,
    distanceKm: primary.distanceKm ?? secondary.distanceKm,
    elevationGainM: primary.elevationGainM ?? secondary.elevationGainM,
    soreness: primary.soreness ?? secondary.soreness,
    summary: primary.summary ?? secondary.summary,
    plannedDate: primary.plannedDate ?? secondary.plannedDate,
    completionSource: primary.completionSource ?? secondary.completionSource,
  };
}

function deduplicateLogs(logs: CompletedWorkoutLog[]): CompletedWorkoutLog[] {
  const out: CompletedWorkoutLog[] = [];
  for (const log of logs) {
    const existingIdx = out.findIndex((prev) => areLogsSameWorkout(prev, log));
    if (existingIdx >= 0) {
      out[existingIdx] = mergeCollidingLogs(out[existingIdx], log);
    } else {
      out.push({ ...log });
    }
  }
  return out.sort((a, b) => b.localDate.localeCompare(a.localDate));
}

function matchCompletedLogsToSessions(
  sessions: UnifiedSession[],
  logs: CompletedWorkoutLog[],
): UnifiedSession[] {
  const usedLogIds = new Set<string>();
  return sessions.map((session) => {
    const candidates = logs.filter(
      (log) =>
        !usedLogIds.has(log.id) &&
        log.sourceApp === session.sport &&
        (log.localDate === session.date || log.plannedDate === session.date),
    );
    if (candidates.length === 0) return session;

    const normTitle = normalizeSummaryText(session.title);
    const match =
      candidates.find(
        (log) =>
          log.plannedDate === session.date ||
          isPlannedCompletionLog(log),
      ) ??
      candidates.find((log) => {
        const sum = normalizeSummaryText(log.summary);
        return (
          normTitle.length >= 4 &&
          sum.length >= 4 &&
          (sum.includes(normTitle) || normTitle.includes(sum))
        );
      }) ??
      candidates[0];

    usedLogIds.add(match.id);
    match.matchedSessionId = session.id;
    return {
      ...session,
      completed: true,
      actualTss: match.loadScore,
      actualSession: match,
    };
  });
}

export function buildHistoricalLoadSeries(
  logs: CompletedWorkoutLog[],
  weekStartIso: string,
  days = 14,
): DailyLoadPoint[] {
  const byDate = new Map<string, CompletedWorkoutLog[]>();
  for (const log of logs) {
    const list = byDate.get(log.localDate) ?? [];
    list.push(log);
    byDate.set(log.localDate, list);
  }

  let ctl = 44;
  let atl = 42;
  const points: DailyLoadPoint[] = [];

  for (let offset = -days; offset < 0; offset++) {
    const date = addDaysIso(weekStartIso, offset);
    const dayLogs = byDate.get(date) ?? [];
    const systems = emptySystemLoad();
    let actualTss = 0;

    for (const log of dayLogs) {
      actualTss += log.loadScore;
      systems.totalTss += log.loadScore;
      if (log.sourceApp === 'biegatak') {
        systems.aerobic_cardio += log.cardioLoad ?? Math.round(log.loadScore * 0.78);
        systems.muscular_eccentric += log.lowerBodyLoad ?? Math.round(log.loadScore * 0.4);
        systems.cns_metabolic += Math.round(log.loadScore * 0.35);
      } else if (log.sourceApp === 'cruxlab') {
        systems.tendon_pulley += log.fingerLoad ?? Math.round(log.loadScore * 0.65);
        systems.muscular_eccentric += log.upperBodyLoad ?? Math.round(log.loadScore * 0.35);
        systems.cns_metabolic += Math.round(log.loadScore * 0.4);
      } else {
        systems.muscular_eccentric += log.lowerBodyLoad ?? Math.round(log.loadScore * 0.55);
        systems.aerobic_cardio += Math.round(log.loadScore * 0.2);
        systems.cns_metabolic += Math.round(log.loadScore * 0.45);
      }
    }

    ctl = ctl + (actualTss - ctl) / 42;
    atl = atl + (actualTss - atl) / 7;
    const tsb = ctl - atl;
    const acwr = atl / Math.max(ctl, 15);

    points.push({
      date,
      isActual: true,
      actualTss: Math.round(actualTss),
      plannedTss: Math.round(actualTss),
      ctl: Math.round(ctl * 10) / 10,
      atl: Math.round(atl * 10) / 10,
      tsb: Math.round(tsb * 10) / 10,
      acwr: Math.round(acwr * 100) / 100,
      systems,
    });
  }

  return points;
}

/* -------------------------------------------------------------------------- */
/* Demo Snapshot (Signed-Out Mode — Zero Network)                             */
/* -------------------------------------------------------------------------- */

export function createDemoSnapshot(
  weekStartIso = getMondayIso(),
): ReadOnlyLiveSnapshot {
  const config = createDefaultConfig(weekStartIso);

  const rawSessions: UnifiedSession[] = [
    {
      id: `demo-crux-${addDaysIso(weekStartIso, 0)}`,
      sport: 'cruxlab',
      sourceApp: 'cruxlab',
      date: addDaysIso(weekStartIso, 0),
      slot: 'evening',
      startTime: '18:30',
      durationMin: 65,
      title: 'Technical Bouldering & Footwork',
      subtitle: 'CruxLab · 48h Pulley Guardrail',
      category: 'endurance_arc',
      intensity: 'moderate',
      rpe: 6,
      systemLoad: {
        aerobic_cardio: 8,
        muscular_eccentric: 10,
        tendon_pulley: 22,
        cns_metabolic: 10,
        totalTss: 28,
      },
      rationale: 'Monday evening movement maintenance spaced cleanly before Tuesday threshold.',
      priorityTier: 'maintenance',
      deepLink: '/cruxlab/dist/index.html',
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      syncStatus: 'synced',
    },
    {
      id: `demo-run-${addDaysIso(weekStartIso, 1)}`,
      sport: 'biegatak',
      sourceApp: 'biegatak',
      date: addDaysIso(weekStartIso, 1),
      slot: 'lunch',
      startTime: '12:30',
      durationMin: 55,
      title: 'Threshold Cruise 20m',
      subtitle: 'BiegaTak · VDOT Guardrailed',
      category: 'threshold',
      intensity: 'high',
      rpe: 7,
      systemLoad: {
        aerobic_cardio: 68,
        muscular_eccentric: 32,
        tendon_pulley: 6,
        cns_metabolic: 38,
        totalTss: 78,
      },
      rationale: 'Primary peak Tuesday lunch lactate threshold stimulus (55m fits 45-60m window).',
      priorityTier: 'primary_peak',
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 11.4,
      targetPace: '4:15/km',
      targetHrZone: '94-100% LTHR',
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      intervalsSteps: [
        { type: 'warmup', durationSec: 900, targetHrZone: '72-86% LTHR', description: 'Warmup + 3 strides' },
        { type: 'work', durationSec: 1200, targetPace: '4:15/km', description: '20m Threshold @ 4:15/km' },
        { type: 'cooldown', durationSec: 600, targetHrZone: '68-84% LTHR', description: 'Easy cooldown' },
      ],
      syncStatus: 'synced',
    },
    {
      id: `demo-fw-${addDaysIso(weekStartIso, 1)}`,
      sport: 'fieldwork',
      sourceApp: 'fieldwork',
      date: addDaysIso(weekStartIso, 1),
      slot: 'evening',
      startTime: '18:30',
      durationMin: 45,
      title: 'Runner Power & Single-Leg Stability',
      subtitle: 'Fieldwork · running support',
      category: 'strength_lower',
      intensity: 'moderate',
      rpe: 6,
      systemLoad: {
        aerobic_cardio: 12,
        muscular_eccentric: 36,
        tendon_pulley: 10,
        cns_metabolic: 24,
        totalTss: 48,
      },
      rationale: 'Stacked on Tuesday evening after lunch quality run so legs get 48h+ before Thursday.',
      priorityTier: 'secondary_build',
      deepLink: '/strength/index.html',
      exercises: ['Trap Bar Deadlift 3x5', 'Bulgarian Split Squat 3x6', 'Soleus Calf Raise 3x12'],
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      syncStatus: 'synced',
    },
    {
      id: `demo-run-${addDaysIso(weekStartIso, 3)}`,
      sport: 'biegatak',
      sourceApp: 'biegatak',
      date: addDaysIso(weekStartIso, 3),
      slot: 'lunch',
      startTime: '12:30',
      durationMin: 50,
      title: 'VO2max 5x3m Intervals',
      subtitle: 'BiegaTak · VDOT Guardrailed',
      category: 'intervals',
      intensity: 'high',
      rpe: 8,
      systemLoad: {
        aerobic_cardio: 64,
        muscular_eccentric: 30,
        tendon_pulley: 6,
        cns_metabolic: 40,
        totalTss: 74,
      },
      rationale: 'Thursday lunch VO2max sharpening.',
      priorityTier: 'primary_peak',
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 10.2,
      targetPace: '3:52/km',
      targetHrZone: '98-103% LTHR',
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      syncStatus: 'synced',
    },
    {
      id: `demo-crux-${addDaysIso(weekStartIso, 4)}`,
      sport: 'cruxlab',
      sourceApp: 'cruxlab',
      date: addDaysIso(weekStartIso, 4),
      slot: 'evening',
      startTime: '18:30',
      durationMin: 70,
      title: 'Max Hangboard & Project Bouldering',
      subtitle: 'CruxLab · 48h Pulley Guardrail',
      category: 'max_hang',
      intensity: 'high',
      rpe: 7,
      systemLoad: {
        aerobic_cardio: 6,
        muscular_eccentric: 10,
        tendon_pulley: 40,
        cns_metabolic: 16,
        totalTss: 38,
      },
      rationale: 'High-tendon climbing stimulus spaced >48h after Monday session.',
      priorityTier: 'maintenance',
      deepLink: '/cruxlab/dist/index.html',
      exercises: ['20mm Edge Max Hang 5x10s', 'V5-V6 Project Attempts'],
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      syncStatus: 'synced',
    },
    {
      id: `demo-run-${addDaysIso(weekStartIso, 6)}`,
      sport: 'biegatak',
      sourceApp: 'biegatak',
      date: addDaysIso(weekStartIso, 6),
      slot: 'anytime',
      startTime: '09:00',
      durationMin: 95,
      title: 'Aerobic Long Run',
      subtitle: 'BiegaTak · Weekend Endurance',
      category: 'long_run',
      intensity: 'moderate',
      rpe: 6,
      systemLoad: {
        aerobic_cardio: 82,
        muscular_eccentric: 45,
        tendon_pulley: 8,
        cns_metabolic: 30,
        totalTss: 92,
      },
      rationale: 'Sunday aerobic endurance anchor.',
      priorityTier: 'primary_peak',
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 18.5,
      targetPace: '4:50/km',
      targetHrZone: '75-85% LTHR',
      origin: 'coach',
      orchestratedBy: 'mcp',
      ownership: 'coach',
      completed: false,
      syncStatus: 'synced',
    },
  ];

  const completedLogs: CompletedWorkoutLog[] = [
    {
      id: 'demo-log-1',
      sourceApp: 'biegatak',
      localDate: addDaysIso(weekStartIso, -1),
      occurredAt: `${addDaysIso(weekStartIso, -1)}T09:00:00Z`,
      durationMin: 88,
      modality: 'long_run',
      rpe: 6,
      loadScore: 86,
      distanceKm: 17.2,
      summary: 'Steady Sunday long run — aerobic drift < 3%',
    },
    {
      id: 'demo-log-2',
      sourceApp: 'cruxlab',
      localDate: addDaysIso(weekStartIso, -3),
      occurredAt: `${addDaysIso(weekStartIso, -3)}T18:30:00Z`,
      durationMin: 70,
      modality: 'bouldering',
      rpe: 7,
      loadScore: 62,
      fingerLoad: 42,
      summary: 'Project boulders + 20mm hangboard warmup',
    },
    {
      id: 'demo-log-3',
      sourceApp: 'biegatak',
      localDate: addDaysIso(weekStartIso, -4),
      occurredAt: `${addDaysIso(weekStartIso, -4)}T12:30:00Z`,
      durationMin: 50,
      modality: 'intervals',
      rpe: 8,
      loadScore: 74,
      distanceKm: 10.1,
      summary: '5x3m @ 3:55/km',
    },
    {
      id: 'demo-log-4',
      sourceApp: 'fieldwork',
      localDate: addDaysIso(weekStartIso, -6),
      occurredAt: `${addDaysIso(weekStartIso, -6)}T18:30:00Z`,
      durationMin: 45,
      modality: 'strength_lower',
      rpe: 6,
      loadScore: 48,
      lowerBodyLoad: 36,
      summary: 'Trap bar deadlift + single-leg split squats',
    },
    {
      id: 'demo-log-5',
      sourceApp: 'biegatak',
      localDate: addDaysIso(weekStartIso, -6),
      occurredAt: `${addDaysIso(weekStartIso, -6)}T12:30:00Z`,
      durationMin: 55,
      modality: 'threshold',
      rpe: 7,
      loadScore: 76,
      distanceKm: 11.2,
      summary: '20m threshold @ 4:16/km',
    },
    {
      id: 'demo-log-6',
      sourceApp: 'cruxlab',
      localDate: addDaysIso(weekStartIso, -7),
      occurredAt: `${addDaysIso(weekStartIso, -7)}T18:30:00Z`,
      durationMin: 60,
      modality: 'endurance_arc',
      rpe: 5,
      loadScore: 46,
      fingerLoad: 24,
      summary: 'Technical footwork & ARC traverse',
    },
    {
      id: 'demo-log-7',
      sourceApp: 'biegatak',
      localDate: addDaysIso(weekStartIso, -10),
      occurredAt: `${addDaysIso(weekStartIso, -10)}T12:30:00Z`,
      durationMin: 45,
      modality: 'easy_run',
      rpe: 4,
      loadScore: 44,
      distanceKm: 8.8,
      summary: 'Easy aerobic recovery run',
    },
    {
      id: 'demo-log-8',
      sourceApp: 'biegatak',
      localDate: addDaysIso(weekStartIso, 0),
      occurredAt: `${addDaysIso(weekStartIso, 0)}T12:30:00Z`,
      durationMin: 40,
      modality: 'easy_run',
      rpe: 4,
      loadScore: 38,
      distanceKm: 7.9,
      summary: 'Unplanned easy shakeout run',
    },
  ];

  const sessions = matchCompletedLogsToSessions(rawSessions, completedLogs);
  const historicalLoad = buildHistoricalLoadSeries(completedLogs, weekStartIso, 14);

  const readinessLogs: ReadinessCheckIn[] = [
    {
      id: 'demo-ready-1',
      sourceApp: 'cruxlab',
      date: addDaysIso(weekStartIso, 0),
      fingerStiffness: 2,
      skinCondition: 4,
      energy: 4,
      soreness: 2,
      notes: 'Fingers feel fresh after weekend rest.',
    },
    {
      id: 'demo-ready-2',
      sourceApp: 'fieldwork',
      date: addDaysIso(weekStartIso, -1),
      energy: 4,
      soreness: 3,
      sleepQuality: 4,
      overallReadiness: 4,
      notes: 'Mild calf tightness post long run.',
    },
  ];

  const intel: CoachIntelSnapshot = {
    athleteName: 'Demo Athlete',
    lastUpdatedAt: new Date().toISOString(),
    peerNotes: [
      {
        id: 'demo-note-1',
        fromApp: 'biegatak',
        toApp: 'fieldwork',
        category: 'volume_adjustment',
        priority: 'medium',
        message: 'Half-marathon threshold volume is peaking — keep lower-body eccentric work stacked on Tuesday evening.',
        context: { targetDay: 'Tuesday', reason: '48h recovery before Thursday VO2max' },
        createdAt: addDaysIso(weekStartIso, -1) + 'T10:00:00Z',
      },
      {
        id: 'demo-note-2',
        fromApp: 'cruxlab',
        toApp: 'biegatak',
        category: 'fatigue_warning',
        priority: 'low',
        message: 'A2 pulley load is well-spaced (>48h) between Monday ARC and Friday max hangs.',
        createdAt: addDaysIso(weekStartIso, 0) + 'T08:00:00Z',
      },
    ],
    standingRules: [
      {
        id: 'demo-rule-1',
        sourceApp: 'biegatak',
        rule: 'Weekday runs fit 45-60m lunch window (12:00-13:30).',
        active: true,
      },
      {
        id: 'demo-rule-2',
        sourceApp: 'cruxlab',
        rule: 'Minimum 48h spacing between high-tendon hangboard/limit sessions.',
        active: true,
      },
    ],
    goals: [
      {
        sourceApp: 'biegatak',
        title: 'Sub-1:28 Half Marathon',
        targetDate: addDaysIso(weekStartIso, 41),
      },
      {
        sourceApp: 'cruxlab',
        title: 'Boulder League V6 Consistency',
        targetDate: addDaysIso(weekStartIso, 19),
      },
      {
        sourceApp: 'fieldwork',
        title: 'Runner Durability & Antagonist Balance',
      },
    ],
    memories: [
      {
        id: 'demo-mem-1',
        sourceApp: 'biegatak',
        category: 'schedule',
        fact: 'Prefers Tuesday/Thursday quality runs at lunch and Sunday morning long run.',
        pinned: true,
        createdAt: addDaysIso(weekStartIso, -5) + 'T09:00:00Z',
      },
      {
        id: 'demo-mem-2',
        sourceApp: 'cruxlab',
        category: 'injury',
        fact: 'Left ring finger A2 pulley sensitive to consecutive crimp days; keep 48h buffer.',
        pinned: true,
        createdAt: addDaysIso(weekStartIso, -8) + 'T09:00:00Z',
      },
    ],
  };

  return {
    weekStartIso,
    config,
    sessions,
    completedLogs,
    readinessLogs,
    historicalLoad,
    intel,
    biegatakOverview: null,
    intervalsEvents: [],
    hydratedSecrets: {},
    cloudStatus: {
      signedIn: false,
      mode: 'demo_snapshot',
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Signed-In Live Mode (Strictly GET-Only)                                    */
/* -------------------------------------------------------------------------- */

async function safeGetJson(
  fetchImpl: typeof fetch,
  url: string,
  extraHeaders?: Record<string, string>,
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(extraHeaders ?? {}),
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

function readLocalBiegatakBackendToken(): string {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return '';
  }
  try {
    const raw = localStorage.getItem('biegatak.runtimeConfig.v1');
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { backendToken?: unknown };
    return typeof parsed?.backendToken === 'string' ? parsed.backendToken.trim() : '';
  } catch {
    return '';
  }
}

export async function loadReadOnlyLiveSnapshot(
  deps: ReadOnlyLoaderDeps = {},
): Promise<ReadOnlyLiveSnapshot> {
  const weekStartIso = deps.weekStartIso ?? getMondayIso();
  const user = await getCloudIdentityUser(deps);

  // CRITICAL: Zero /api/sync/* or /api/coach/* network requests when signed out
  if (!user) {
    return createDemoSnapshot(weekStartIso);
  }

  const fetchImpl = deps.fetchImpl ?? fetch;

  const [
    biegatakRes,
    cruxlabRes,
    fieldworkRes,
    coachLoadRes,
    coachNotesRes,
    secretsRes,
  ] = await Promise.all([
    safeGetJson(fetchImpl, '/api/sync/state/biegatak'),
    safeGetJson(fetchImpl, '/api/sync/state/cruxlab'),
    safeGetJson(fetchImpl, '/api/sync/state/fieldwork'),
    safeGetJson(fetchImpl, '/api/coach/load?days=30'),
    safeGetJson(fetchImpl, '/api/coach/notes?include_acknowledged=true'),
    safeGetJson(fetchImpl, '/api/sync/secrets?mode=decrypt'),
  ]);

  const vaultSecrets = secretsRes && isRecord(secretsRes.secrets) ? secretsRes.secrets : null;
  const biegatakBackendToken =
    (vaultSecrets && typeof vaultSecrets.biegatak_backend_token === 'string'
      ? vaultSecrets.biegatak_backend_token.trim()
      : '') || readLocalBiegatakBackendToken();

  // Only query biegatak-api when a Bearer token is configured, avoiding 401 console noise.
  const biegatakOverviewRes = biegatakBackendToken
    ? await safeGetJson(fetchImpl, '/biegatak-api/api/overview', {
        Authorization: `Bearer ${biegatakBackendToken}`,
      })
    : null;

  const sessions: UnifiedSession[] = [];
  const appLogs: CompletedWorkoutLog[] = [];
  const readinessLogs: ReadinessCheckIn[] = [];
  const intel: CoachIntelSnapshot = {
    peerNotes: [],
    standingRules: [],
    goals: [],
    memories: [],
    lastUpdatedAt: new Date().toISOString(),
  };

  const syncMeta: ReadOnlyLiveSnapshot['syncMeta'] = {};

  if (biegatakRes) {
    const state = biegatakRes.state ?? biegatakRes;
    parseBiegatakState(state, sessions, intel);
    syncMeta.biegatak = {
      updatedAt: str(biegatakRes.updatedAt) || undefined,
      revision: typeof biegatakRes.revision === 'number' ? biegatakRes.revision : undefined,
      source: 'cloud',
    };
  }

  if (cruxlabRes) {
    const state = cruxlabRes.state ?? cruxlabRes;
    parseCruxlabState(state, sessions, appLogs, readinessLogs, intel);
    syncMeta.cruxlab = {
      updatedAt: str(cruxlabRes.updatedAt) || undefined,
      revision: typeof cruxlabRes.revision === 'number' ? cruxlabRes.revision : undefined,
      source: 'cloud',
    };
  }

  if (fieldworkRes) {
    const state = fieldworkRes.state ?? fieldworkRes;
    parseFieldworkState(state, sessions, appLogs, readinessLogs, intel);
    syncMeta.fieldwork = {
      updatedAt: str(fieldworkRes.updatedAt) || undefined,
      revision: typeof fieldworkRes.revision === 'number' ? fieldworkRes.revision : undefined,
      source: 'cloud',
    };
  }

  if (coachNotesRes && Array.isArray(coachNotesRes.notes)) {
    for (const rawNote of coachNotesRes.notes) {
      if (!isRecord(rawNote)) continue;
      const fromApp = str(rawNote.from_app ?? rawNote.fromApp, 'biegatak').toLowerCase();
      const toApp = str(rawNote.to_app ?? rawNote.toApp, 'sztab').toLowerCase();
      const priority = str(rawNote.priority, 'medium').toLowerCase();
      intel.peerNotes.push({
        id: str(rawNote.id, `note-${intel.peerNotes.length}`),
        fromApp,
        toApp,
        category: str(rawNote.category, 'general'),
        priority:
          priority === 'high' || priority === 'low' ? priority : 'medium',
        message: str(rawNote.message),
        context: normalizeNoteContext(rawNote),
        createdAt: str(rawNote.created_at ?? rawNote.createdAt, new Date().toISOString()),
        expiresAt: str(rawNote.expires_at ?? rawNote.expiresAt) || null,
        acknowledgedAt: str(rawNote.acknowledged_at ?? rawNote.acknowledgedAt) || null,
        acknowledgedByApp:
          str(rawNote.acknowledged_by_app ?? rawNote.acknowledgedByApp) || null,
      });
    }
  }

  const loadEvents =
    coachLoadRes && Array.isArray(coachLoadRes.events)
      ? parseCoachLoadEvents(coachLoadRes.events)
      : [];
  const completedLogs = deduplicateLogs([...appLogs, ...loadEvents]);
  const matchedSessions = matchCompletedLogsToSessions(sessions, completedLogs);
  const historicalLoad = buildHistoricalLoadSeries(completedLogs, weekStartIso, 14);

  const hydratedSecrets: { deepseek?: string; gemini?: string } = {};
  if (secretsRes && isRecord(secretsRes.secrets)) {
    const s = secretsRes.secrets;
    if (typeof s.deepseek_api_key === 'string' && s.deepseek_api_key.trim()) {
      hydratedSecrets.deepseek = s.deepseek_api_key.trim();
    }
    if (typeof s.gemini_api_key === 'string' && s.gemini_api_key.trim()) {
      hydratedSecrets.gemini = s.gemini_api_key.trim();
    }
  }

  const rawOverviewEvents =
    biegatakOverviewRes && Array.isArray(biegatakOverviewRes.plannedEvents)
      ? biegatakOverviewRes.plannedEvents
      : biegatakOverviewRes && Array.isArray(biegatakOverviewRes.events)
        ? biegatakOverviewRes.events
        : [];
  const intervalsEvents = rawOverviewEvents as ReadOnlyLiveSnapshot['intervalsEvents'];

  return {
    weekStartIso,
    config: createDefaultConfig(weekStartIso),
    sessions: matchedSessions,
    completedLogs,
    readinessLogs,
    historicalLoad,
    intel,
    biegatakOverview: biegatakOverviewRes,
    intervalsEvents,
    hydratedSecrets,
    cloudStatus: {
      signedIn: true,
      userEmail: user.email,
      mode: 'cloud',
      lastSyncedAt: new Date().toISOString(),
    },
    syncMeta,
  };
}
