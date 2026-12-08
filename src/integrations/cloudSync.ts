import {
  getUser,
  handleAuthCallback,
  login,
  logout,
  onAuthChange,
} from '@netlify/identity';
import { getIrishBankHoliday, isWeekendIso } from '../engine/irishHolidays.ts';
import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  CloudSyncStatus,
  DailyLoadPoint,
  DayAvailability,
  OrchestrationConfig,
  SztabPersistedState,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

export const SZTAB_STORAGE_KEY = 'sztab_state_v1';
export const SZTAB_REV_KEY = 'paweldos.syncRevision.sztab';
export const DEVICE_ID_KEY = 'paweldos.deviceId';
export const BIEGATAK_MIRROR_KEY = 'biegatak_orchestrated_plan_v1';
export const FIELDWORK_MIRROR_KEY = 'fieldwork_orchestrated_schedule_v1';
export const CRUXLAB_MIRROR_KEY = 'cruxlab_orchestrated_plan_v1';

export function getMondayIso(refDate = new Date()): string {
  const d = new Date(Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate()));
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

export function createDefaultAvailability(weekStartIso = getMondayIso()): DayAvailability[] {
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

export function createDefaultConfig(weekStartIso = getMondayIso()): OrchestrationConfig {
  const availability = createDefaultAvailability(weekStartIso);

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
    availability,
    targetEvents: [
      {
        id: 'evt-half-marathon',
        sport: 'biegatak',
        name: 'Autumn Half Marathon (Sub-1:28)',
        date: addDaysIso(weekStartIso, 41),
        priority: 'A',
      },
      {
        id: 'evt-boulder-comp',
        sport: 'cruxlab',
        name: 'Local Boulder League Night',
        date: addDaysIso(weekStartIso, 19),
        priority: 'B',
      },
    ],
    aiProvider: 'local',
    aiModel: 'deterministic-v1',
    gcalSyncEnabled: false,
  };
}

export function createDemoSnapshotState(weekStartIso = getMondayIso()): SztabPersistedState {
  const config = createDefaultConfig(weekStartIso);

  const historicalLoad: DailyLoadPoint[] = Array.from({ length: 7 }, (_, idx) => {
    const date = addDaysIso(weekStartIso, idx - 7);
    const tssList = [58, 72, 0, 64, 42, 96, 48];
    const tss = tssList[idx] ?? 50;
    const ctl = 44 + idx * 0.6;
    const atl = 42 + (tss > 60 ? 5 : -2);
    return {
      date,
      isActual: true,
      actualTss: tss,
      plannedTss: tss,
      ctl: Math.round(ctl * 10) / 10,
      atl: Math.round(atl * 10) / 10,
      tsb: Math.round((ctl - atl) * 10) / 10,
      acwr: Math.round((atl / ctl) * 100) / 100,
      systems: {
        aerobic_cardio: Math.round(tss * 0.65),
        muscular_eccentric: Math.round(tss * 0.35),
        tendon_pulley: idx % 3 === 0 ? 28 : 8,
        cns_metabolic: Math.round(tss * 0.4),
        totalTss: tss,
      },
    };
  });

  const sessions: SztabSession[] = [
    {
      id: `sz-climb-${addDaysIso(weekStartIso, 0)}-endurance`,
      sport: 'cruxlab',
      date: addDaysIso(weekStartIso, 0),
      slot: 'evening',
      startTime: '18:30',
      durationMin: 60,
      title: 'Technical Bouldering & Footwork',
      subtitle: 'CruxLab · 48h Pulley Guardrail',
      category: 'endurance_arc',
      intensity: 'moderate',
      rpe: 5,
      systemLoad: {
        aerobic_cardio: 16,
        muscular_eccentric: 18,
        tendon_pulley: 28,
        cns_metabolic: 20,
        totalTss: 48,
      },
      rationale: 'Monday evening movement maintenance spaced cleanly before Tuesday threshold.',
      priorityTier: 'maintenance',
      deepLink: '../cruxlab/dist/index.html',
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 1)}-threshold`,
      sport: 'biegatak',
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
        tendon_pulley: 8,
        cns_metabolic: 38,
        totalTss: 78,
      },
      rationale: 'Primary peak Tuesday lunch lactate threshold stimulus (55m fits 45–60m window).',
      priorityTier: 'primary_peak',
      deepLink: '../biegatak/dist/index.html',
      intervalsSteps: [
        { type: 'warmup', durationSec: 900, targetPace: '5:25/km', targetHrZone: 'Z2', description: 'Warmup + 3 strides' },
        { type: 'work', durationSec: 1200, targetPace: '4:15/km', targetHrZone: 'Z4', description: '20m Threshold @ 4:15/km' },
        { type: 'cooldown', durationSec: 600, targetPace: '5:35/km', targetHrZone: 'Z1-Z2', description: 'Easy cooldown' },
      ],
      syncStatus: 'synced',
    },
    {
      id: `sz-fw-${addDaysIso(weekStartIso, 1)}-strength_lower`,
      sport: 'fieldwork',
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
        muscular_eccentric: 32,
        tendon_pulley: 10,
        cns_metabolic: 24,
        totalTss: 48,
      },
      rationale: 'Stacked on Tuesday evening (after 6pm) following lunch quality run so legs get 48h+ before Thursday.',
      priorityTier: 'secondary_build',
      deepLink: '../strength/',
      exercises: ['Trap Bar Deadlift 3x5', 'Bulgarian Split Squat 3x6', 'Soleus Calf Raise 3x12'],
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 3)}-intervals`,
      sport: 'biegatak',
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
        tendon_pulley: 8,
        cns_metabolic: 42,
        totalTss: 74,
      },
      rationale: 'Mid-week lunch aerobic power touchpoint spaced 48h from threshold.',
      priorityTier: 'primary_peak',
      deepLink: '../biegatak/dist/index.html',
      syncStatus: 'synced',
    },
    {
      id: `sz-fw-${addDaysIso(weekStartIso, 4)}-strength_upper`,
      sport: 'fieldwork',
      date: addDaysIso(weekStartIso, 4),
      slot: 'evening',
      startTime: '18:30',
      durationMin: 45,
      title: 'Upper Body + Core + Hip Mobility',
      subtitle: 'Fieldwork · running support',
      category: 'strength_upper',
      intensity: 'low',
      rpe: 5,
      systemLoad: {
        aerobic_cardio: 12,
        muscular_eccentric: 14,
        tendon_pulley: 8,
        cns_metabolic: 16,
        totalTss: 36,
      },
      rationale: 'Friday evening upper-body and trunk stability while preserving leg freshness for Sunday long run.',
      priorityTier: 'secondary_build',
      deepLink: '../strength/',
      exercises: ['Pull-ups 4x6', 'Overhead Press 3x8', 'Pallof Press 3x12'],
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 6)}-long_run`,
      sport: 'biegatak',
      date: addDaysIso(weekStartIso, 6),
      slot: 'anytime',
      startTime: '09:00',
      durationMin: 95,
      title: 'Progression Long Run',
      subtitle: 'BiegaTak · VDOT Guardrailed',
      category: 'long_run',
      intensity: 'moderate',
      rpe: 6,
      systemLoad: {
        aerobic_cardio: 92,
        muscular_eccentric: 44,
        tendon_pulley: 8,
        cns_metabolic: 30,
        totalTss: 108,
      },
      rationale: 'Sunday anytime endurance anchor with controlled aerobic finish.',
      priorityTier: 'primary_peak',
      deepLink: '../biegatak/dist/index.html',
      syncStatus: 'synced',
    },
  ];

  const busyBlocks = [
    {
      id: 'gcal-demo-1',
      date: addDaysIso(weekStartIso, 2),
      startTime: '09:00',
      endTime: '11:30',
      summary: 'Architecture Review (Google Calendar)',
      source: 'gcal_primary' as const,
    },
    {
      id: 'gcal-demo-2',
      date: addDaysIso(weekStartIso, 4),
      startTime: '12:00',
      endTime: '13:30',
      summary: 'Team Lunch & Planning',
      source: 'gcal_primary' as const,
    },
  ];

  return {
    version: 1,
    config,
    sessions,
    stagedProposal: null,
    busyBlocks,
    historicalLoad,
  };
}

function normalizeSlot(rawSlot: string | undefined, isFlexibleDay: boolean): TimeSlot {
  if (rawSlot === 'lunch' || rawSlot === 'evening' || rawSlot === 'anytime') {
    if (isFlexibleDay && rawSlot !== 'anytime') return 'anytime';
    if (!isFlexibleDay && rawSlot === 'anytime') return 'evening';
    return rawSlot;
  }
  if (isFlexibleDay) return 'anytime';
  if (rawSlot === 'evening') return 'evening';
  // Legacy 'am' or 'pm' on a weekday -> 'lunch'
  return 'lunch';
}

export function normalizeSztabState(state: SztabPersistedState): SztabPersistedState {
  const weekStartIso = state.config?.weekStartIso || getMondayIso();
  const rawAvail = Array.isArray(state.config?.availability) ? state.config.availability : [];
  const availability: DayAvailability[] =
    rawAvail.length === 7
      ? rawAvail.map((raw) => {
          const anyRaw = raw as unknown as Record<string, unknown>;
          const date = String(anyRaw.date || weekStartIso);
          const detectedHoliday = getIrishBankHoliday(date);
          const isIrishBankHoliday =
            typeof anyRaw.isIrishBankHoliday === 'boolean'
              ? anyRaw.isIrishBankHoliday
              : Boolean(detectedHoliday);
          const holidayName =
            typeof anyRaw.holidayName === 'string' && anyRaw.holidayName
              ? anyRaw.holidayName
              : detectedHoliday?.name;
          const isFlexibleDay = isWeekendIso(date) || isIrishBankHoliday;

          if (typeof anyRaw.lunch === 'boolean' && typeof anyRaw.anytime === 'boolean') {
            return {
              date,
              lunch: anyRaw.lunch,
              evening: Boolean(anyRaw.evening),
              anytime: anyRaw.anytime,
              isIrishBankHoliday,
              holidayName,
              maxHours: Math.max(0, Number(anyRaw.maxHours) || 0),
            };
          }

          // Migrate legacy { am, pm, evening } availability
          const hadAnyLegacy = Boolean(anyRaw.am || anyRaw.pm || anyRaw.evening);
          return {
            date,
            lunch: isFlexibleDay ? false : Boolean(anyRaw.am || anyRaw.pm),
            evening: isFlexibleDay ? false : Boolean(anyRaw.evening),
            anytime: isFlexibleDay ? hadAnyLegacy : false,
            isIrishBankHoliday,
            holidayName,
            maxHours: Math.max(0, Number(anyRaw.maxHours) || (isFlexibleDay ? 3.0 : 2.0)),
          };
        })
      : createDefaultAvailability(weekStartIso);

  const availByDate = new Map(availability.map((a) => [a.date, a]));

  const sessions: SztabSession[] = (state.sessions || []).map((s) => {
    const dayAvail = availByDate.get(s.date);
    const isFlexibleDay = dayAvail
      ? Boolean(dayAvail.anytime && !dayAvail.lunch && !dayAvail.evening)
      : isWeekendIso(s.date) || getIrishBankHoliday(s.date) !== null;
    const slot = normalizeSlot(s.slot, isFlexibleDay);
    const startTime =
      slot === 'lunch'
        ? '12:30'
        : slot === 'evening'
          ? s.startTime && s.startTime >= '18:00'
            ? s.startTime
            : '18:30'
          : s.startTime || '09:00';
    return {
      ...s,
      slot,
      startTime,
    };
  });

  return {
    ...state,
    version: 2,
    config: {
      ...state.config,
      weekStartIso,
      availability,
    },
    sessions,
  };
}

export function loadLocalSztabState(): SztabPersistedState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createDemoSnapshotState();
  }
  try {
    const raw = window.localStorage.getItem(SZTAB_STORAGE_KEY);
    if (!raw) return createDemoSnapshotState();
    const parsed = JSON.parse(raw) as SztabPersistedState;
    if (!parsed || !parsed.config || !Array.isArray(parsed.sessions)) {
      return createDemoSnapshotState();
    }
    return normalizeSztabState(parsed);
  } catch {
    return createDemoSnapshotState();
  }
}

export function saveLocalSztabState(state: SztabPersistedState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SZTAB_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function writeCrossAppLocalMirrors(
  state: SztabPersistedState,
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const approvedAt = state.lastApprovedAt ?? new Date().toISOString();

  const runSessions = state.sessions.filter((s) => s.sport === 'biegatak');
  const strengthSessions = state.sessions.filter((s) => s.sport === 'fieldwork');
  const climbSessions = state.sessions.filter((s) => s.sport === 'cruxlab');

  try {
    window.localStorage.setItem(
      BIEGATAK_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        weekStartIso: state.config.weekStartIso,
        priorityTier: state.config.sportDirectives.biegatak.priorityTier,
        syncedAt: approvedAt,
        sessions: runSessions,
      }),
    );
    window.localStorage.setItem(
      FIELDWORK_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        weekStartIso: state.config.weekStartIso,
        subFocus: state.config.fieldworkSubFocus,
        priorityTier: state.config.sportDirectives.fieldwork.priorityTier,
        syncedAt: approvedAt,
        schedule: strengthSessions,
      }),
    );
    window.localStorage.setItem(
      CRUXLAB_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        weekStartIso: state.config.weekStartIso,
        priorityTier: state.config.sportDirectives.cruxlab.priorityTier,
        syncedAt: approvedAt,
        sessions: climbSessions,
      }),
    );
  } catch {
    // Ignore storage errors
  }
}

function readSyncRevision(): number {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  try {
    return Math.max(0, Math.floor(Number(window.localStorage.getItem(SZTAB_REV_KEY) || 0) || 0));
  } catch {
    return 0;
  }
}

function writeSyncRevision(rev: number): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SZTAB_REV_KEY, String(Math.max(0, Math.floor(rev))));
  } catch {
    // Ignore storage errors
  }
}

function getDeviceId(): string {
  if (typeof window === 'undefined' || !window.localStorage) return 'sztab-ssr';
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (existing) return existing;
    const next = crypto.randomUUID?.() || `sz_${Date.now().toString(36)}`;
    window.localStorage.setItem(DEVICE_ID_KEY, next);
    return next;
  } catch {
    return `sz_${Date.now().toString(36)}`;
  }
}

export function stripSecretsForCloudUpload(state: SztabPersistedState): SztabPersistedState {
  const { localApiKeys: _omit, ...rest } = state;
  return rest;
}

export function mergeSztabStates(
  local: SztabPersistedState,
  remote: SztabPersistedState | null | undefined,
): SztabPersistedState {
  if (!remote || !remote.config || !Array.isArray(remote.sessions)) {
    return local;
  }
  const localTs = Date.parse(local.lastApprovedAt || '') || 0;
  const remoteTs = Date.parse(remote.lastApprovedAt || '') || 0;
  const primary = remoteTs > localTs ? remote : local;
  return {
    ...primary,
    localApiKeys: local.localApiKeys,
  };
}

export interface CloudIdentityUser {
  id: string;
  email?: string;
}

export interface CloudSyncDeps {
  fetchImpl?: typeof fetch;
  getUserFn?: () => Promise<CloudIdentityUser | null>;
}

export async function getCloudIdentityUser(
  deps: CloudSyncDeps = {},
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

export async function hydrateCloudSecrets(
  deps: CloudSyncDeps = {},
): Promise<SztabPersistedState['localApiKeys'] | null> {
  const user = await getCloudIdentityUser(deps);
  if (!user) return null;
  const fetchFn = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchFn('/api/sync/secrets?mode=decrypt', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
    });
    const mapped: NonNullable<SztabPersistedState['localApiKeys']> = {};
    if (res.ok) {
      const data = (await res.json()) as { secrets?: Record<string, string> };
      const secrets = data?.secrets;
      if (secrets && typeof secrets === 'object') {
        if (secrets.deepseek_api_key) mapped.deepseek = secrets.deepseek_api_key;
        if (secrets.gemini_api_key) mapped.gemini = secrets.gemini_api_key;
        if (secrets.google_calendar_client_id) mapped.gcalClientId = secrets.google_calendar_client_id;
        if (secrets.intervals_api_key) mapped.intervalsApiKey = secrets.intervals_api_key;
        if (secrets.intervals_athlete_id) mapped.intervalsAthleteId = secrets.intervals_athlete_id;
      }
    }

    // Best-effort fallback: pull Intervals.icu athleteId from BiegaTak cloud state if not yet in vault
    if (!mapped.intervalsAthleteId) {
      try {
        const bRes = await fetchFn('/api/sync/state/biegatak', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        if (bRes.ok) {
          const bData = (await bRes.json().catch(() => null)) as {
            state?: {
              athleteId?: string;
              runtimeConfig?: { athleteId?: string };
              config?: { athleteId?: string };
            };
          } | null;
          const athleteId =
            bData?.state?.athleteId ||
            bData?.state?.runtimeConfig?.athleteId ||
            bData?.state?.config?.athleteId;
          if (athleteId && typeof athleteId === 'string') {
            mapped.intervalsAthleteId = athleteId.trim();
          }
        }
      } catch {
        // Ignore fallback errors
      }
    }

    return Object.keys(mapped).length > 0 ? mapped : null;
  } catch {
    return null;
  }
}

export async function saveCloudSecrets(
  keys: Partial<NonNullable<SztabPersistedState['localApiKeys']>>,
  deps: CloudSyncDeps = {},
): Promise<{ ok: boolean; savedKeys: string[]; error?: string }> {
  const user = await getCloudIdentityUser(deps);
  if (!user) {
    return { ok: false, savedKeys: [], error: 'Sign in to PAWEL-DOS Cloud Sync to save secrets.' };
  }
  const payload: Record<string, string> = {};
  if (keys.deepseek !== undefined) payload.deepseek_api_key = keys.deepseek.trim();
  if (keys.gemini !== undefined) payload.gemini_api_key = keys.gemini.trim();
  if (keys.gcalClientId !== undefined) payload.google_calendar_client_id = keys.gcalClientId.trim();
  if (keys.intervalsApiKey !== undefined) payload.intervals_api_key = keys.intervalsApiKey.trim();
  if (keys.intervalsAthleteId !== undefined) payload.intervals_athlete_id = keys.intervalsAthleteId.trim();

  const savedKeys = Object.keys(payload);
  if (savedKeys.length === 0) {
    return { ok: true, savedKeys: [] };
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchFn('/api/sync/secrets', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secrets: payload }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      return {
        ok: false,
        savedKeys: [],
        error: errBody?.error || `Cloud vault returned HTTP ${res.status}`,
      };
    }
    return { ok: true, savedKeys };
  } catch (err) {
    return {
      ok: false,
      savedKeys: [],
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function syncSztabToCloud(
  state: SztabPersistedState,
  deps: CloudSyncDeps = {},
): Promise<CloudSyncStatus> {
  saveLocalSztabState(state);
  writeCrossAppLocalMirrors(state);

  const user = await getCloudIdentityUser(deps);
  if (!user) {
    return {
      signedIn: false,
      mode: 'demo_snapshot',
      lastSyncedAt: new Date().toISOString(),
    };
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  const uploadPayload = (stateToUpload: SztabPersistedState, baseRevision: number) =>
    fetchFn('/api/sync/state/sztab', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        baseRevision,
        schemaVersion: 1,
        deviceId: getDeviceId(),
        clientUpdatedAt: new Date().toISOString(),
        state: stripSecretsForCloudUpload(stateToUpload),
      }),
    });

  try {
    let rev = readSyncRevision();
    let res = await uploadPayload(state, rev);

    if (res.status === 409) {
      const conflict = (await res.json().catch(() => null)) as {
        serverRevision?: number;
        serverState?: SztabPersistedState;
      } | null;
      const serverRev = Number(conflict?.serverRevision ?? rev);
      writeSyncRevision(serverRev);
      const merged = mergeSztabStates(state, conflict?.serverState);
      res = await uploadPayload(merged, serverRev);
    }

    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
      return {
        signedIn: true,
        userEmail: user.email,
        mode: 'cloud',
        error: errBody?.error || `Cloud sync returned HTTP ${res.status}`,
      };
    }

    const okData = (await res.json().catch(() => null)) as { revision?: number } | null;
    if (typeof okData?.revision === 'number') {
      writeSyncRevision(okData.revision);
    }

    // Best-effort cross-app goal alignment notes for each included sport
    const targetApps = (['biegatak', 'fieldwork', 'cruxlab'] as const).filter(
      (sport) => state.config.sportDirectives[sport]?.included,
    );
    await Promise.all(
      targetApps.map((toApp) => {
        const sportSessions = state.sessions.filter((s) => s.sport === toApp);
        const tier = state.config.sportDirectives[toApp].priorityTier;
        return fetchFn('/api/coach/notes', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fromApp: 'sztab',
            toApp,
            category: 'goal_alignment',
            priority: tier === 'primary_peak' ? 'high' : 'medium',
            message: `SZTAB updated week ${state.config.weekStartIso}: ${sportSessions.length} session(s) scheduled (${tier.replace('_', ' ')}).`,
            context: {
              weekStartIso: state.config.weekStartIso,
              sessionCount: sportSessions.length,
              priorityTier: tier,
            },
            dedupeKey: `sztab-plan-${state.config.weekStartIso}-${toApp}`,
            ttlHours: 168,
          }),
        }).catch(() => {});
      }),
    );

    return {
      signedIn: true,
      userEmail: user.email,
      mode: 'cloud',
      lastSyncedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      signedIn: true,
      userEmail: user.email,
      mode: 'demo_snapshot',
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function pullSztabFromCloud(
  deps: CloudSyncDeps = {},
): Promise<{
  state: SztabPersistedState;
  status: CloudSyncStatus;
}> {
  const local = loadLocalSztabState();
  const user = await getCloudIdentityUser(deps);
  if (!user) {
    return {
      state: local,
      status: { signedIn: false, mode: 'demo_snapshot' },
    };
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchFn('/api/sync/state/sztab', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
    });
    if (res.ok) {
      const remote = (await res.json().catch(() => null)) as {
        revision?: number;
        state?: SztabPersistedState | null;
      } | null;
      if (typeof remote?.revision === 'number') {
        writeSyncRevision(remote.revision);
      }
      if (remote?.state && Array.isArray(remote.state.sessions)) {
        const merged: SztabPersistedState = normalizeSztabState({
          ...remote.state,
          localApiKeys: local.localApiKeys,
        });
        saveLocalSztabState(merged);
        writeCrossAppLocalMirrors(merged);
        return {
          state: merged,
          status: {
            signedIn: true,
            userEmail: user.email,
            mode: 'cloud',
            lastSyncedAt: new Date().toISOString(),
          },
        };
      }
      // Signed in, but no remote sztab state saved yet -> keep local & mark cloud ready
      return {
        state: local,
        status: {
          signedIn: true,
          userEmail: user.email,
          mode: 'cloud',
        },
      };
    }

    const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
    return {
      state: local,
      status: {
        signedIn: true,
        userEmail: user.email,
        mode: 'cloud',
        error: errBody?.error || `Cloud pull returned HTTP ${res.status}`,
      },
    };
  } catch (err) {
    return {
      state: local,
      status: {
        signedIn: true,
        userEmail: user.email,
        mode: 'demo_snapshot',
        error: err instanceof Error ? err.message : 'Network error',
      },
    };
  }
}
