import {
  getUser,
  handleAuthCallback,
  login,
  logout,
  onAuthChange,
} from '@netlify/identity';
import { getIrishBankHoliday, isWeekendIso } from '../engine/irishHolidays.ts';
import { addDaysIso } from '../engine/loadForecast.ts';
import { resolveSportDeepLink } from '../components/sportMeta.ts';
import type {
  AcceptanceStatus,
  CloudSyncStatus,
  DailyLoadPoint,
  DayAvailability,
  DirectorMemoryCategory,
  DirectorMemoryItem,
  DirectorMemorySource,
  IntervalsPlannedEvent,
  OrchestrationConfig,
  SharedCalendarSession,
  SharedCalendarSnapshot,
  SharedConfirmedMemory,
  SztabAcceptanceLedger,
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
export const BIEGATAK_COACH_STORE_KEY = 'biegatak.snapshotCoachStore.v1';
export const BIEGATAK_INTERVALS_EVENTS_CACHE_KEY = 'biegatak.intervalsEventsCache.v1';
export const BIEGATAK_RUNTIME_CONFIG_KEY = 'biegatak.runtimeConfig.v1';
export const FIELDWORK_ADAPTIVE_KEY = 'fieldwork.adaptive.v2';
export const CRUXLAB_STORE_KEY = 'cruxlab_climbing_store_v1';
export const SZTAB_ACCEPTANCE_LEDGER_KEY = 'sztab_acceptance_ledger_v1';
export const SHARED_CALENDAR_KEY = 'paweldos.sharedCalendar.v1';
export const SHARED_MEMORIES_KEY = 'paweldos.sharedMemories.v1';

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
    maxSessionsPerDay: 3,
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
      deepLink: '/cruxlab/dist/index.html',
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
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 11.4,
      targetPace: '4:15/km',
      targetHrZone: '94-100% LTHR',
      orchestratedBy: 'sztab',
      intervalsSteps: [
        { type: 'warmup', durationSec: 900, targetHrZone: '72-86% LTHR', description: 'Warmup + 3 strides' },
        { type: 'work', durationSec: 1200, targetPace: '4:15/km', description: '20m Threshold @ 4:15/km' },
        { type: 'cooldown', durationSec: 600, targetHrZone: '68-84% LTHR', description: 'Easy cooldown' },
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
      deepLink: '/strength/index.html',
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
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 10.6,
      targetPace: '3:52/km',
      targetHrZone: '95-102% LTHR',
      orchestratedBy: 'sztab',
      intervalsSteps: [
        { type: 'warmup', durationSec: 720, targetHrZone: '72-86% LTHR', description: 'Easy warmup + drills' },
        { type: 'work', durationSec: 900, targetPace: '3:52/km', description: '5x3m VO2max @ 3:52/km' },
        { type: 'rest', durationSec: 480, targetHrZone: '68-80% LTHR', description: '2m easy jog recoveries' },
        { type: 'cooldown', durationSec: 600, targetHrZone: '68-84% LTHR', description: 'Easy cooldown' },
      ],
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
      deepLink: '/strength/index.html',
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
      deepLink: '/biegatak/dist/index.html',
      distanceKm: 17.6,
      targetPace: '5:20/km',
      targetHrZone: '72-88% LTHR',
      orchestratedBy: 'sztab',
      intervalsSteps: [
        { type: 'warmup', durationSec: 900, targetHrZone: '70-82% LTHR', description: 'Easy aerobic settle-in' },
        { type: 'work', durationSec: 4200, targetHrZone: '74-88% LTHR', description: 'Steady aerobic endurance' },
        { type: 'cooldown', durationSec: 600, targetHrZone: '68-80% LTHR', description: 'Relaxed finish' },
      ],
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
    directorMemories: [],
    deletedMemoryIds: {},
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

          const parsedMax = Number(anyRaw.maxHours);
          const safeMaxHours =
            anyRaw.maxHours !== undefined &&
            anyRaw.maxHours !== null &&
            anyRaw.maxHours !== '' &&
            Number.isFinite(parsedMax)
              ? Math.max(0, parsedMax)
              : isFlexibleDay
                ? 3.0
                : 2.0;

          if (typeof anyRaw.lunch === 'boolean' && typeof anyRaw.anytime === 'boolean') {
            return {
              date,
              lunch: anyRaw.lunch,
              evening: Boolean(anyRaw.evening),
              anytime: anyRaw.anytime,
              isIrishBankHoliday,
              holidayName,
              maxHours: safeMaxHours,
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
            maxHours: safeMaxHours,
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
    const fallbackPace =
      s.sport === 'biegatak'
        ? s.category === 'intervals' || s.category === 'vo2max'
          ? '3:55/km'
          : s.category === 'threshold' || s.category === 'tempo'
            ? '4:15/km'
            : '5:20/km'
        : undefined;
    const fallbackDistanceKm =
      s.sport === 'biegatak'
        ? Number(
            (
              s.durationMin /
              (s.category === 'intervals' || s.category === 'vo2max'
                ? 4.2
                : s.category === 'threshold' || s.category === 'tempo'
                  ? 4.4
                  : 5.3)
            ).toFixed(1),
          )
        : undefined;
    const firstPaceStep = s.intervalsSteps?.find((st) => Boolean(st.targetPace));
    const firstHrStep = s.intervalsSteps?.find((st) => Boolean(st.targetHrZone));

    return {
      ...s,
      slot,
      startTime,
      orchestratedBy: s.orchestratedBy ?? 'sztab',
      ...(s.sport === 'biegatak'
        ? {
            distanceKm:
              typeof s.distanceKm === 'number' && Number.isFinite(s.distanceKm)
                ? s.distanceKm
                : fallbackDistanceKm,
            targetPace: s.targetPace || firstPaceStep?.targetPace || fallbackPace,
            targetHrZone:
              s.targetHrZone ||
              firstHrStep?.targetHrZone ||
              (s.intensity === 'high' ? '94-100% LTHR' : '72-88% LTHR'),
          }
        : {}),
      deepLink: resolveSportDeepLink(s.sport, s.deepLink),
    };
  });

  const stagedProposal = state.stagedProposal
    ? {
        ...state.stagedProposal,
        proposedSessions: (state.stagedProposal.proposedSessions || []).map((s) => ({
          ...s,
          deepLink: resolveSportDeepLink(s.sport, s.deepLink),
        })),
      }
    : null;

  const rawMaxPerDay = state.config.maxSessionsPerDay;
  const maxSessionsPerDay: 1 | 2 | 3 =
    rawMaxPerDay === 1 || rawMaxPerDay === 2 || rawMaxPerDay === 3
      ? rawMaxPerDay
      : state.config.doubleDayAllowed
        ? 2
        : 1;

  return {
    ...state,
    version: 2,
    config: {
      ...state.config,
      weekStartIso,
      maxSessionsPerDay,
      doubleDayAllowed: maxSessionsPerDay >= 2,
      availability,
    },
    sessions,
    stagedProposal,
    directorMemories: normalizeDirectorMemories(state.directorMemories),
    deletedMemoryIds: normalizeDeletedMemoryIds(state.deletedMemoryIds),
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

function mapBiegatakModality(
  category: string,
): 'run_easy' | 'run_threshold' | 'run_intervals' | 'run_long' | 'trail_run' | 'recovery' {
  if (category === 'threshold' || category === 'tempo') return 'run_threshold';
  if (category === 'intervals' || category === 'vo2max') return 'run_intervals';
  if (category === 'long_run') return 'run_long';
  if (category === 'trail_run') return 'trail_run';
  if (category === 'recovery') return 'recovery';
  return 'run_easy';
}

export function buildBiegatakOrchestratedPlan(state: SztabPersistedState) {
  const syncedAt = state.lastApprovedAt ?? state.updatedAt ?? new Date().toISOString();
  const weekStart = state.config.weekStartIso;
  const weekEnd = addDaysIso(weekStart, 6);
  const tier = state.config.sportDirectives.biegatak.priorityTier;
  const runSessions = state.sessions
    .filter((s) => s.sport === 'biegatak')
    .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));

  return {
    id: `sztab-run-${weekStart}`,
    orchestratedBy: 'sztab' as const,
    priorityTier: tier,
    weekStart,
    weekEnd,
    syncedAt,
    updatedAt: syncedAt,
    rationale:
      state.config.directorPrompt?.trim() ||
      `SZTAB orchestrated ${runSessions.length} running session(s) (${tier.replace('_', ' ')}) for ${weekStart}–${weekEnd}.`,
    mode: 'byok' as const,
    sessions: runSessions.map((s, idx) => {
      const steps = (s.intervalsSteps ?? []).map((st) => ({
        label: st.description || st.type,
        durationMin: Math.max(1, Math.round(st.durationSec / 60)),
        targetType: (st.targetPace ? 'pace' : st.targetHrZone ? 'hr' : 'free') as 'pace' | 'hr' | 'free',
        targetValue: st.targetPace || st.targetHrZone || 'Easy',
        notes: st.description,
      }));
      const estPaceMinPerKm =
        s.category === 'threshold' ? 4.4 : s.category === 'intervals' ? 4.2 : 5.3;
      const distanceKm =
        typeof s.distanceKm === 'number' && Number.isFinite(s.distanceKm) && s.distanceKm > 0
          ? s.distanceKm
          : Number((s.durationMin / estPaceMinPerKm).toFixed(1));
      const targetPace =
        s.targetPace || s.intervalsSteps?.find((st) => Boolean(st.targetPace))?.targetPace;
      const targetHrZone =
        s.targetHrZone || s.intervalsSteps?.find((st) => Boolean(st.targetHrZone))?.targetHrZone;
      return {
        id: s.id,
        date: s.date,
        slot: (s.slot === 'evening' ? 'PM' : 'AM') as 'AM' | 'PM',
        name: s.title,
        modality: mapBiegatakModality(s.category),
        durationMin: s.durationMin,
        distanceKm,
        intensity: (s.intensity === 'max' ? 'high' : s.intensity) as 'low' | 'moderate' | 'high',
        description: s.rationale,
        orchestratedBy: 'sztab' as const,
        ...(targetPace ? { targetPace } : {}),
        ...(targetHrZone ? { targetHrZone } : {}),
        steps:
          steps.length > 0
            ? steps
            : [
                {
                  label: s.title,
                  durationMin: s.durationMin,
                  targetType: (targetPace ? 'pace' : 'hr') as 'pace' | 'hr',
                  targetValue: targetPace || targetHrZone || (s.intensity === 'high' ? '94-100% LTHR' : '72-88% LTHR'),
                  notes: s.rationale,
                },
              ],
        rationale: s.rationale,
        externalId: `sztab-bt-${s.date}-${idx + 1}`,
      };
    }),
  };
}

export function buildFieldworkOrchestratedSchedule(state: SztabPersistedState) {
  const tier = state.config.sportDirectives.fieldwork.priorityTier;
  const climbingExcluded =
    !state.config.sportDirectives.cruxlab.included ||
    state.config.sportDirectives.cruxlab.priorityTier === 'excluded';
  const strengthSessions = state.sessions.filter((s) => s.sport === 'fieldwork');
  const schedule: Record<string, Record<string, unknown>> = {};

  for (const s of strengthSessions) {
    const isLower = s.category === 'strength_lower' || s.category === 'hybrid_power';
    const isUpper = s.category === 'strength_upper' || s.category === 'climbing_antagonist';
    const planId =
      s.fieldworkPlanId ||
      (s.category === 'mobility'
        ? 'hands'
        : isLower
          ? 'run'
          : isUpper
            ? 'cali'
            : 'cali');
    const effortId =
      s.intensity === 'high' || s.intensity === 'max'
        ? 'hard'
        : s.intensity === 'low'
          ? 'easy'
          : 'moderate';
    schedule[s.date] = {
      id: `sztab-fw-${s.date}`,
      date: s.date,
      planId,
      ...(s.fieldworkClimbFocus ? { climbFocus: s.fieldworkClimbFocus } : {}),
      ...(s.trackId ? { trackId: s.trackId } : {}),
      variantId: 'classic',
      effortId,
      minutes: Math.max(15, Math.min(90, Math.round(s.durationMin))),
      title: s.title,
      focus: state.config.fieldworkSubFocus,
      rationale: s.rationale,
      priorityTier: tier,
      orchestratedBy: 'sztab',
      suppressFingerboard: climbingExcluded,
      capLowerEccentric:
        state.config.sportDirectives.biegatak.included &&
        state.config.sportDirectives.biegatak.priorityTier === 'primary_peak',
      ...(s.fieldworkGearMode ? { gearMode: s.fieldworkGearMode } : {}),
      ...(Array.isArray(s.fieldworkEquipmentIds) ? { equipmentIds: s.fieldworkEquipmentIds } : {}),
      ...(s.fieldworkEquipmentLabel ? { equipmentLabel: s.fieldworkEquipmentLabel } : {}),
      ...(s.fieldworkEquipmentRationale ? { equipmentRationale: s.fieldworkEquipmentRationale } : {}),
      ...(Array.isArray(s.exercises) ? { exercises: s.exercises } : {}),
      ...(Array.isArray(s.exerciseIds) ? { exerciseIds: s.exerciseIds } : {}),
      ...(Array.isArray(s.fieldworkBlocks) ? { blocks: s.fieldworkBlocks } : {}),
    };
  }
  return schedule;
}

const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function buildCruxlabWeekSessions(state: SztabPersistedState) {
  const syncedAt = state.lastApprovedAt ?? state.updatedAt ?? new Date().toISOString();
  const tier = state.config.sportDirectives.cruxlab.priorityTier;
  const climbSessions = state.sessions
    .filter((s) => s.sport === 'cruxlab')
    .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));

  return climbSessions.map((s) => {
    const dt = new Date(`${s.date}T12:00:00Z`);
    const jsDay = Number.isNaN(dt.getTime()) ? 0 : dt.getUTCDay();
    const dayOfWeek = jsDay === 0 ? 6 : jsDay - 1; // 0=Mon..6=Sun
    const discipline =
      s.category === 'endurance_arc'
        ? ('lead' as const)
        : s.category === 'max_hang'
          ? ('strength' as const)
          : ('boulder' as const);
    return {
      id: s.id,
      dayOfWeek,
      dayLabel: WEEKDAY_NAMES[dayOfWeek] ?? s.date,
      discipline,
      title: s.title,
      focus: s.subtitle || 'SZTAB Orchestrated',
      targetDurationMin: s.durationMin,
      targetRpe: s.rpe,
      estimatedSrpe: s.durationMin * s.rpe,
      estimatedFingerLoad: s.systemLoad.tendon_pulley,
      blocks:
        Array.isArray(s.exercises) && s.exercises.length > 0
          ? s.exercises.map((ex, bIdx) => ({
              id: `${s.id}-blk-${bIdx + 1}`,
              name: ex,
              durationMin: Math.max(5, Math.round(s.durationMin / s.exercises!.length)),
              targetRpe: s.rpe,
              instructions: bIdx === 0 ? s.rationale : ex,
              studyIds: [],
            }))
          : [
              {
                id: `${s.id}-blk-1`,
                name: s.title,
                durationMin: s.durationMin,
                targetRpe: s.rpe,
                instructions: s.rationale,
                studyIds: [],
              },
            ],
      safetyNotes: [s.rationale],
      studyIds: [],
      completed: Boolean(s.completed),
      orchestratedMeta: {
        orchestratedBy: 'sztab' as const,
        priorityTier: tier,
        rationale: s.rationale,
        syncedAt,
        sessionDate: s.date,
      },
    };
  });
}

export function readAcceptanceLedger(): SztabAcceptanceLedger {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(SZTAB_ACCEPTANCE_LEDGER_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeAcceptanceLedger(ledger: SztabAcceptanceLedger): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SZTAB_ACCEPTANCE_LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    // Ignore storage errors
  }
}

export function buildSharedCalendarSnapshot(
  state: SztabPersistedState,
  ledger: SztabAcceptanceLedger = state.acceptanceLedger ?? readAcceptanceLedger(),
): SharedCalendarSnapshot {
  const proposalId = state.activeProposalId;
  const sessions: SharedCalendarSession[] = state.sessions.map((s) => {
    const entry = ledger[s.id];
    const acceptanceStatus: AcceptanceStatus =
      entry?.status ?? s.acceptanceStatus ?? 'pending';
    const focusLabel = s.trackId
      ? s.trackId.replace(/_/g, ' ')
      : s.fieldworkClimbFocus
        ? `${s.fieldworkPlanId || 'climb'}:${s.fieldworkClimbFocus}`
        : s.fieldworkPlanId || s.category;
    const specSummary = s.targetPace
      ? `${s.distanceKm ? `${s.distanceKm}km · ` : ''}${s.targetPace}`
      : s.sport === 'fieldwork' && s.fieldworkEquipmentLabel
        ? `${s.fieldworkEquipmentLabel}${s.exercises?.length ? ` · ${s.exercises.slice(0, 2).join(', ')}` : ''}`
        : s.exercises?.length
          ? s.exercises.slice(0, 2).join(', ')
          : s.subtitle || s.category;
    return {
      id: s.id,
      ...(s.proposalId || proposalId ? { proposalId: s.proposalId || proposalId } : {}),
      sport: s.sport,
      ...(s.trackId ? { trackId: s.trackId } : {}),
      date: s.date,
      slot: s.slot,
      startTime: s.startTime,
      durationMin: s.durationMin,
      title: s.title,
      focusLabel,
      intensity: s.intensity,
      specSummary,
      orchestratedBy: 'sztab',
      acceptanceStatus,
      status: acceptanceStatus,
      ...(typeof s.completed === 'boolean' ? { completed: s.completed } : {}),
      deepLink: s.deepLink || resolveSportDeepLink(s.sport),
    };
  });

  return {
    updatedAt: new Date().toISOString(),
    weekStartIso: state.config.weekStartIso,
    ...(proposalId ? { proposalId } : {}),
    sessions,
  };
}

export function writeSharedCalendarSnapshot(
  state: SztabPersistedState,
  ledger?: SztabAcceptanceLedger,
): SharedCalendarSnapshot {
  const snap = buildSharedCalendarSnapshot(state, ledger);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SHARED_CALENDAR_KEY, JSON.stringify(snap));
    } catch {
      // Ignore storage errors
    }
  }
  return snap;
}

export function writeSharedMemoriesMirror(memories: DirectorMemoryItem[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const payload: SharedConfirmedMemory[] = memories.map((m) => ({
      id: m.id,
      source: m.source,
      category: m.category,
      fact: m.fact,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    }));
    window.localStorage.setItem(SHARED_MEMORIES_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

export function writeCrossAppLocalMirrors(
  state: SztabPersistedState,
): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  const approvedAt = state.lastApprovedAt ?? new Date().toISOString();
  const proposalId =
    state.activeProposalId || `sztab-prop-${state.config.weekStartIso}-${Date.now()}`;

  const runSessions = state.sessions.filter((s) => s.sport === 'biegatak');
  const strengthSessions = state.sessions.filter((s) => s.sport === 'fieldwork');
  const climbSessions = state.sessions.filter((s) => s.sport === 'cruxlab');

  // Initialize / preserve acceptance ledger for pushed sessions
  const existingLedger = {
    ...readAcceptanceLedger(),
    ...(state.acceptanceLedger || {}),
  };
  const nextLedger: SztabAcceptanceLedger = { ...existingLedger };
  for (const s of state.sessions) {
    const prev = nextLedger[s.id];
    if (!prev || prev.proposalId !== proposalId) {
      nextLedger[s.id] = {
        sessionId: s.id,
        proposalId,
        sport: s.sport,
        date: s.date,
        status: s.acceptanceStatus === 'accepted' || s.acceptanceStatus === 'rejected' ? s.acceptanceStatus : 'pending',
        decidedAt: s.decidedAt || approvedAt,
      };
    }
  }
  writeAcceptanceLedger(nextLedger);

  const btDecisions: Record<string, 'pending' | 'accepted' | 'rejected'> = {};
  for (const s of runSessions) {
    btDecisions[s.id] = nextLedger[s.id]?.status ?? 'pending';
  }
  const fwDecisions: Record<string, 'pending' | 'accepted' | 'rejected'> = {};
  for (const s of strengthSessions) {
    fwDecisions[s.date] = nextLedger[s.id]?.status ?? 'pending';
  }

  try {
    // 1. Legacy SZTAB mirror keys (with proposalId & pending status)
    window.localStorage.setItem(
      BIEGATAK_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        proposalId,
        acceptanceStatus: 'pending',
        weekStartIso: state.config.weekStartIso,
        priorityTier: state.config.sportDirectives.biegatak.priorityTier,
        syncedAt: approvedAt,
        sessions: runSessions,
      }),
    );
    const fwSchedule = buildFieldworkOrchestratedSchedule(state);
    const fwSessionsList = Object.values(fwSchedule);
    const fwRationale =
      state.config.directorPrompt?.trim() ||
      `SZTAB orchestrated ${fwSessionsList.length} Fieldwork session(s).`;

    window.localStorage.setItem(
      FIELDWORK_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        proposalId,
        status: 'pending',
        acceptanceStatus: 'pending',
        weekStartIso: state.config.weekStartIso,
        subFocus: state.config.fieldworkSubFocus,
        priorityTier: state.config.sportDirectives.fieldwork.priorityTier,
        rationale: fwRationale,
        syncedAt: approvedAt,
        sessions: fwSessionsList,
        schedule: fwSchedule,
      }),
    );
    window.localStorage.setItem(
      CRUXLAB_MIRROR_KEY,
      JSON.stringify({
        orchestratedBy: 'sztab',
        proposalId,
        acceptanceStatus: 'pending',
        weekStartIso: state.config.weekStartIso,
        priorityTier: state.config.sportDirectives.cruxlab.priorityTier,
        syncedAt: approvedAt,
        sessions: climbSessions,
      }),
    );

    // 2. Non-destructive pending proposal in BiegaTak's localStorage coachStore
    try {
      const rawBt = window.localStorage.getItem(BIEGATAK_COACH_STORE_KEY);
      const btStore = rawBt ? JSON.parse(rawBt) : {};
      if (btStore && typeof btStore === 'object') {
        btStore.pendingSztabPlan = {
          ...buildBiegatakOrchestratedPlan(state),
          proposalId,
          pushedAt: approvedAt,
          decisions: btDecisions,
        };
        window.localStorage.setItem(BIEGATAK_COACH_STORE_KEY, JSON.stringify(btStore));
      }
    } catch {
      // Ignore BiegaTak local store parse errors
    }

    // 3. Non-destructive pending proposal in Fieldwork's localStorage adaptive state
    try {
      const rawFw = window.localStorage.getItem(FIELDWORK_ADAPTIVE_KEY);
      const fwState = rawFw ? JSON.parse(rawFw) : {};
      if (fwState && typeof fwState === 'object') {
        fwState.pendingSztabProposal = {
          proposalId,
          weekStartIso: state.config.weekStartIso,
          pushedAt: approvedAt,
          status: 'pending',
          acceptanceStatus: 'pending',
          rationale: fwRationale,
          sessions: fwSessionsList,
          schedule: fwSchedule,
          decisions: fwDecisions,
        };
        window.localStorage.setItem(FIELDWORK_ADAPTIVE_KEY, JSON.stringify(fwState));
      }
    } catch {
      // Ignore Fieldwork local store parse errors
    }

    // 4. Non-destructive pending proposal in CruxLab's localStorage store
    try {
      const rawCx = window.localStorage.getItem(CRUXLAB_STORE_KEY);
      const cxStore = rawCx ? JSON.parse(rawCx) : {};
      if (cxStore && typeof cxStore === 'object') {
        const cxSessions = buildCruxlabWeekSessions(state).map((cs) => ({
          ...cs,
          acceptanceStatus: nextLedger[cs.id]?.status ?? 'pending',
        }));
        cxStore.pendingSztabProposal = {
          proposalId,
          weekStartIso: state.config.weekStartIso,
          pushedAt: approvedAt,
          priorityTier: state.config.sportDirectives.cruxlab.priorityTier,
          rationale:
            state.config.directorPrompt?.trim() ||
            `SZTAB orchestrated ${cxSessions.length} climbing session(s).`,
          sessions: cxSessions,
        };
        cxStore.updatedAt = Date.now();
        window.localStorage.setItem(CRUXLAB_STORE_KEY, JSON.stringify(cxStore));
      }
    } catch {
      // Ignore CruxLab local store parse errors
    }

    // 5. Write unified paweldos.sharedCalendar.v1 snapshot
    writeSharedCalendarSnapshot({ ...state, activeProposalId: proposalId }, nextLedger);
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

export function getStateTimestamp(state: SztabPersistedState | null | undefined): number {
  if (!state) return 0;
  return Math.max(
    Date.parse(state.updatedAt || '') || 0,
    Date.parse(state.lastApprovedAt || '') || 0,
  );
}

const VALID_MEM_SOURCES = new Set<DirectorMemorySource>([
  'athlete',
  'director',
  'biegatak',
  'fieldwork',
  'cruxlab',
]);

const VALID_MEM_CATEGORIES = new Set<DirectorMemoryCategory>([
  'injury',
  'preference',
  'physiology',
  'schedule',
  'equipment',
  'goal',
  'coach_note',
]);

function normalizeDeletedMemoryIds(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(v);
    if (k && Number.isFinite(num) && num > 0) {
      out[k] = num;
    }
  }
  return out;
}

function normalizeDirectorMemories(raw: unknown): DirectorMemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DirectorMemoryItem[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fact = typeof obj.fact === 'string' ? obj.fact.trim() : '';
    if (!fact) continue;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `mem-${out.length + 1}`;
    const source: DirectorMemorySource = VALID_MEM_SOURCES.has(obj.source as DirectorMemorySource)
      ? (obj.source as DirectorMemorySource)
      : 'director';
    const category: DirectorMemoryCategory = VALID_MEM_CATEGORIES.has(obj.category as DirectorMemoryCategory)
      ? (obj.category as DirectorMemoryCategory)
      : 'coach_note';
    const externalKey =
      typeof obj.externalKey === 'string' && obj.externalKey.trim()
        ? obj.externalKey.trim()
        : undefined;
    const dedupeKey = externalKey || `${source}:${fact.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const nowIso = new Date().toISOString();
    out.push({
      id,
      source,
      category,
      fact,
      pinned: Boolean(obj.pinned),
      createdAt: typeof obj.createdAt === 'string' && obj.createdAt ? obj.createdAt : nowIso,
      updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : nowIso,
      ...(externalKey ? { externalKey } : {}),
    });
  }
  return out;
}

function mergeDeletedMemoryIds(
  localMap?: Record<string, number>,
  remoteMap?: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = { ...normalizeDeletedMemoryIds(remoteMap) };
  for (const [k, ts] of Object.entries(normalizeDeletedMemoryIds(localMap))) {
    out[k] = Math.max(out[k] ?? 0, ts);
  }
  return out;
}

export function mergeDirectorMemoryBanks(
  localList: DirectorMemoryItem[] | undefined,
  remoteList: DirectorMemoryItem[] | undefined,
  deletedIds: Record<string, number> = {},
): DirectorMemoryItem[] {
  const byKey = new Map<string, DirectorMemoryItem>();

  for (const item of [
    ...normalizeDirectorMemories(remoteList),
    ...normalizeDirectorMemories(localList),
  ]) {
    const tombstoneTs = Math.max(
      deletedIds[item.id] ?? 0,
      item.externalKey ? deletedIds[item.externalKey] ?? 0 : 0,
    );
    const itemTs = Date.parse(item.updatedAt || item.createdAt || '') || 0;
    if (tombstoneTs > 0 && tombstoneTs >= itemTs) continue;

    const key = item.externalKey || item.id;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, item);
      continue;
    }
    const prevTs = Date.parse(prev.updatedAt || prev.createdAt || '') || 0;
    byKey.set(key, itemTs >= prevTs ? item : prev);
  }

  return Array.from(byKey.values()).slice(0, 120);
}

export function mergeSztabStates(
  local: SztabPersistedState,
  remote: SztabPersistedState | null | undefined,
): SztabPersistedState {
  if (!remote || !remote.config || !Array.isArray(remote.sessions)) {
    return local;
  }
  const localTs = getStateTimestamp(local);
  const remoteTs = getStateTimestamp(remote);
  const primary = remoteTs >= localTs ? remote : local;
  const mergedDeleted = mergeDeletedMemoryIds(local.deletedMemoryIds, remote.deletedMemoryIds);
  const mergedMemories = mergeDirectorMemoryBanks(
    local.directorMemories,
    remote.directorMemories,
    mergedDeleted,
  );
  return {
    ...primary,
    directorMemories: mergedMemories,
    deletedMemoryIds: mergedDeleted,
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

export async function storeBrowserPasswordCredential(input: {
  id: string;
  password: string;
  name?: string;
}): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const PasswordCtor = (window as unknown as { PasswordCredential?: new (data: { id: string; password: string; name?: string }) => Credential }).PasswordCredential;
    const storeFn = navigator.credentials?.store;
    if (typeof PasswordCtor !== 'function' || typeof storeFn !== 'function') return false;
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
  const putPayload: Record<string, string> = {};
  const deleteKeys: string[] = [];

  const handleField = (secretName: string, val: string | undefined) => {
    if (val === undefined) return;
    const trimmed = val.trim();
    if (trimmed) {
      putPayload[secretName] = trimmed;
    } else {
      deleteKeys.push(secretName);
    }
  };

  handleField('deepseek_api_key', keys.deepseek);
  handleField('gemini_api_key', keys.gemini);
  handleField('google_calendar_client_id', keys.gcalClientId);
  handleField('intervals_api_key', keys.intervalsApiKey);
  handleField('intervals_athlete_id', keys.intervalsAthleteId);

  const savedKeys = [...Object.keys(putPayload), ...deleteKeys];
  if (savedKeys.length === 0) {
    return { ok: true, savedKeys: [] };
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  try {
    if (Object.keys(putPayload).length > 0) {
      const res = await fetchFn('/api/sync/secrets', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secrets: putPayload }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        return {
          ok: false,
          savedKeys: [],
          error: errBody?.error || `Cloud vault returned HTTP ${res.status}`,
        };
      }
    }
    for (const delKey of deleteKeys) {
      const res = await fetchFn(`/api/sync/secrets?key=${encodeURIComponent(delKey)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok && res.status !== 404) {
        const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
        return {
          ok: false,
          savedKeys: [],
          error: errBody?.error || `Cloud vault delete returned HTTP ${res.status}`,
        };
      }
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

async function pushApprovedPlanToSiblingAppsCloud(
  state: SztabPersistedState,
  fetchFn: typeof fetch,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const deviceId = getDeviceId();

  const patchRemoteAppState = async (
    appId: 'biegatak' | 'fieldwork' | 'cruxlab',
    mutate: (remoteState: Record<string, any>) => Record<string, any> | null,
  ) => {
    try {
      const getRes = await fetchFn(`/api/sync/state/${appId}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!getRes.ok) return;
      const body = (await getRes.json().catch(() => null)) as {
        revision?: number;
        state?: Record<string, any> | null;
      } | null;
      if (!body || typeof body.revision !== 'number') return;

      const baseState = body.state && typeof body.state === 'object' ? body.state : {};
      const nextState = mutate(baseState);
      if (!nextState) return;

      await fetchFn(`/api/sync/state/${appId}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseRevision: body.revision,
          schemaVersion: 1,
          deviceId,
          clientUpdatedAt: nowIso,
          state: nextState,
        }),
      });
    } catch {
      // Best-effort sibling cloud sync
    }
  };

  const proposalId =
    state.activeProposalId || `sztab-prop-${state.config.weekStartIso}-${nowMs}`;
  const ledger = state.acceptanceLedger ?? readAcceptanceLedger();
  const btDecisions: Record<string, 'pending' | 'accepted' | 'rejected'> = {};
  for (const s of state.sessions.filter((x) => x.sport === 'biegatak')) {
    btDecisions[s.id] = ledger[s.id]?.status ?? 'pending';
  }
  const fwDecisions: Record<string, 'pending' | 'accepted' | 'rejected'> = {};
  for (const s of state.sessions.filter((x) => x.sport === 'fieldwork')) {
    fwDecisions[s.date] = ledger[s.id]?.status ?? 'pending';
  }

  await Promise.all([
    patchRemoteAppState('biegatak', (remoteState) => ({
      ...remoteState,
      app: 'biegatak',
      updatedAt: nowMs,
      coachStore: {
        ...(remoteState.coachStore || {}),
        pendingSztabPlan: {
          ...buildBiegatakOrchestratedPlan(state),
          proposalId,
          pushedAt: nowIso,
          decisions: btDecisions,
        },
      },
    })),
    patchRemoteAppState('fieldwork', (remoteState) => {
      const fwSchedule = buildFieldworkOrchestratedSchedule(state);
      const fwSessionsList = Object.values(fwSchedule);
      const fwRationale =
        state.config.directorPrompt?.trim() ||
        `SZTAB orchestrated ${fwSessionsList.length} Fieldwork session(s).`;
      return {
        ...remoteState,
        app: 'fieldwork',
        updatedAt: nowMs,
        adaptive: {
          ...(remoteState.adaptive || { version: 2 }),
          pendingSztabProposal: {
            proposalId,
            weekStartIso: state.config.weekStartIso,
            pushedAt: nowIso,
            status: 'pending',
            acceptanceStatus: 'pending',
            rationale: fwRationale,
            sessions: fwSessionsList,
            schedule: fwSchedule,
            decisions: fwDecisions,
          },
        },
      };
    }),
    patchRemoteAppState('cruxlab', (remoteState) => {
      const cxSessions = buildCruxlabWeekSessions(state).map((cs) => ({
        ...cs,
        acceptanceStatus: ledger[cs.id]?.status ?? 'pending',
      }));
      return {
        ...remoteState,
        app: 'cruxlab',
        updatedAt: nowMs,
        pendingSztabProposal: {
          proposalId,
          weekStartIso: state.config.weekStartIso,
          pushedAt: nowIso,
          priorityTier: state.config.sportDirectives.cruxlab.priorityTier,
          rationale:
            state.config.directorPrompt?.trim() ||
            `SZTAB orchestrated ${cxSessions.length} climbing session(s).`,
          sessions: cxSessions,
        },
      };
    }),
  ]);
}

export async function syncSztabToCloud(
  state: SztabPersistedState,
  deps: CloudSyncDeps = {},
  options: {
    pushToApps?: boolean;
    keepalive?: boolean;
    onMergedState?: (merged: SztabPersistedState) => void;
  } = {},
): Promise<CloudSyncStatus> {
  const pushToApps = options.pushToApps ?? true;
  saveLocalSztabState(state);
  if (pushToApps) {
    writeCrossAppLocalMirrors(state);
  }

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
      keepalive: options.keepalive,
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
        serverUpdatedAt?: string;
      } | null;
      const serverRev = Number(conflict?.serverRevision ?? rev);
      writeSyncRevision(serverRev);
      const normalizedServer =
        conflict?.serverState && conflict.serverState.config && Array.isArray(conflict.serverState.sessions)
          ? normalizeSztabState({
              ...conflict.serverState,
              updatedAt: conflict.serverState.updatedAt || conflict.serverUpdatedAt,
              localApiKeys: state.localApiKeys,
            })
          : undefined;
      const merged = normalizeSztabState(mergeSztabStates(state, normalizedServer));
      saveLocalSztabState(merged);
      options.onMergedState?.(merged);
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

    if (pushToApps) {
      // Propagate approved plan directly to BiegaTak, Fieldwork & CruxLab cloud states
      await pushApprovedPlanToSiblingAppsCloud(state, fetchFn);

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
    }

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
  currentLocal?: SztabPersistedState,
): Promise<{
  state: SztabPersistedState;
  status: CloudSyncStatus;
  needsPush?: boolean;
}> {
  const local = currentLocal ? normalizeSztabState(currentLocal) : loadLocalSztabState();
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
        clientUpdatedAt?: string;
        serverUpdatedAt?: string;
      } | null;
      if (typeof remote?.revision === 'number') {
        writeSyncRevision(remote.revision);
      }
      if (remote?.state && remote.state.config && Array.isArray(remote.state.sessions)) {
        const normalizedRemote = normalizeSztabState({
          ...remote.state,
          updatedAt:
            remote.state.updatedAt || remote.clientUpdatedAt || remote.serverUpdatedAt,
          localApiKeys: local.localApiKeys,
        });
        const localTs = getStateTimestamp(local);
        const remoteTs = getStateTimestamp(normalizedRemote);
        const merged = mergeSztabStates(local, normalizedRemote);
        saveLocalSztabState(merged);
        if (merged.lastApprovedAt) {
          writeCrossAppLocalMirrors(merged);
        }
        return {
          state: merged,
          needsPush: localTs > remoteTs,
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
        needsPush: Boolean(local.updatedAt),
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

const PLANNED_CATEGORIES = new Set(['WORKOUT', 'RACE_A', 'RACE_B', 'RACE_C', 'TARGET']);

function formatIntervalsPaceSec(secPerKm: number): string {
  const safe = Math.max(60, Math.min(1800, Math.round(secPerKm)));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatRawIntervalsTarget(
  raw: unknown,
  kind: 'pace' | 'hr' | 'power' | 'generic' = 'generic',
): string | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : undefined;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;

  const obj = raw as Record<string, unknown>;
  const unitsRaw = typeof obj.units === 'string' ? obj.units.trim() : '';
  const u = unitsRaw.toLowerCase();
  const loNum =
    typeof obj.start === 'number' && Number.isFinite(obj.start)
      ? obj.start
      : typeof obj.value === 'number' && Number.isFinite(obj.value)
        ? obj.value
        : null;
  const hiNum =
    typeof obj.end === 'number' && Number.isFinite(obj.end)
      ? obj.end
      : typeof obj.value === 'number' && Number.isFinite(obj.value)
        ? obj.value
        : null;
  if (loNum == null && hiNum == null) return undefined;
  const lo = loNum ?? hiNum!;
  const hi = hiNum ?? loNum!;
  const same = Math.abs(lo - hi) < 1e-6;

  if (kind === 'pace' || u.includes('pace') || u.includes('secs/km') || u === 's/km' || u === 'm/s') {
    if (u === 'pace_zone' || u === 'zone') {
      return same ? `Pace Z${Math.round(lo)}` : `Pace Z${Math.round(Math.min(lo, hi))}–Z${Math.round(Math.max(lo, hi))}`;
    }
    if (u === '%pace') {
      return same ? `${Math.round(lo)}% Pace` : `${Math.round(Math.min(lo, hi))}–${Math.round(Math.max(lo, hi))}% Pace`;
    }
    if (u === 'm/s') {
      const fastSec = 1000 / Math.max(0.5, Math.max(lo, hi));
      const slowSec = 1000 / Math.max(0.5, Math.min(lo, hi));
      return same ? `${formatIntervalsPaceSec(fastSec)}/km` : `${formatIntervalsPaceSec(fastSec)}–${formatIntervalsPaceSec(slowSec)}/km`;
    }
    const a = Math.min(lo, hi);
    const b = Math.max(lo, hi);
    return same ? `${formatIntervalsPaceSec(a)}/km` : `${formatIntervalsPaceSec(a)}–${formatIntervalsPaceSec(b)}/km`;
  }

  if (kind === 'hr' || u.includes('lthr') || u.includes('bpm') || u.includes('hr')) {
    if (u === 'hr_zone' || u === 'zone') {
      return same ? `HR Z${Math.round(lo)}` : `HR Z${Math.round(Math.min(lo, hi))}–Z${Math.round(Math.max(lo, hi))}`;
    }
    if (u === '%lthr') {
      return same ? `${Math.round(lo)}% LTHR` : `${Math.round(Math.min(lo, hi))}–${Math.round(Math.max(lo, hi))}% LTHR`;
    }
    if (u === 'bpm') {
      return same ? `${Math.round(lo)} bpm` : `${Math.round(Math.min(lo, hi))}–${Math.round(Math.max(lo, hi))} bpm`;
    }
    return same
      ? `${Math.round(lo)}${unitsRaw ? ` ${unitsRaw}` : '% LTHR'}`
      : `${Math.round(Math.min(lo, hi))}–${Math.round(Math.max(lo, hi))}${unitsRaw ? ` ${unitsRaw}` : '% LTHR'}`;
  }

  const suffix = unitsRaw ? ` ${unitsRaw}` : '';
  return same
    ? `${Math.round(lo)}${suffix}`
    : `${Math.round(Math.min(lo, hi))}–${Math.round(Math.max(lo, hi))}${suffix}`;
}

function normalizeRawSteps(rawSteps: unknown): NonNullable<IntervalsPlannedEvent['steps']> {
  if (!Array.isArray(rawSteps)) return [];
  const out: NonNullable<IntervalsPlannedEvent['steps']> = [];

  for (const raw of rawSteps.slice(0, 16)) {
    if (!raw || typeof raw !== 'object') continue;
    const st = raw as Record<string, unknown>;

    if (Array.isArray(st.steps) && st.steps.length > 0) {
      const reps = Math.max(1, Math.round(Number(st.reps) || 1));
      const children = normalizeRawSteps(st.steps);
      const totalSec = children.reduce((sum, c) => sum + (c.durationSec ?? 0), 0) * reps;
      const totalM = children.reduce((sum, c) => sum + (c.distanceM ?? 0), 0) * reps;
      const childSummary = children
        .map((c) => {
          const dur = c.durationSec
            ? c.durationSec < 60
              ? `${c.durationSec}s`
              : `${Math.round(c.durationSec / 60)}m`
            : c.distanceM
              ? `${c.distanceM}m`
              : '';
          const tgt = c.targetPace || c.targetHrZone;
          return `${dur ? `${dur} ` : ''}${c.label}${tgt ? ` @ ${tgt}` : ''}`;
        })
        .join(' + ');
      out.push({
        label: reps > 1 ? `${reps}× (${childSummary})` : childSummary || 'Interval Set',
        durationSec: totalSec > 0 ? totalSec : undefined,
        distanceM: totalM > 0 ? totalM : undefined,
        targetPace: children.find((c) => Boolean(c.targetPace))?.targetPace,
        targetHrZone: children.find((c) => Boolean(c.targetHrZone))?.targetHrZone,
      });
      continue;
    }

    const rawLabel = st.text || st.name || st.description;
    const label =
      typeof rawLabel === 'string' && rawLabel.trim()
        ? rawLabel.trim()
        : st.warmup
          ? 'Warmup'
          : st.cooldown
            ? 'Cooldown'
            : st.recovery || st.rest
              ? 'Recovery'
              : 'Run';

    out.push({
      label,
      durationSec:
        typeof st.duration === 'number' && Number.isFinite(st.duration)
          ? Math.round(st.duration)
          : undefined,
      distanceM:
        typeof st.distance === 'number' && Number.isFinite(st.distance)
          ? Math.round(st.distance)
          : undefined,
      targetPace: formatRawIntervalsTarget(st.pace, 'pace'),
      targetHrZone:
        formatRawIntervalsTarget(st.hr, 'hr') ||
        formatRawIntervalsTarget(st.power, 'power') ||
        formatRawIntervalsTarget(st.target, 'generic'),
    });
  }
  return out;
}

function normalizeRawIntervalsEvents(
  rawEvents: any[],
  complianceByActivityId: Record<string, number> = {},
): IntervalsPlannedEvent[] {
  if (!Array.isArray(rawEvents)) return [];
  const out: IntervalsPlannedEvent[] = [];
  for (const ev of rawEvents) {
    if (!ev || typeof ev !== 'object') continue;
    const cat = String(ev.category || '').toUpperCase();
    if (!PLANNED_CATEGORIES.has(cat)) continue;
    const startDateLocal = String(ev.start_date_local || ev.startDateLocal || '');
    const date = startDateLocal.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

    const doc = ev.workout_doc && typeof ev.workout_doc === 'object' ? ev.workout_doc : null;
    const distMeters = Number(doc?.distance ?? ev.distance ?? 0);
    const durSec = Number(doc?.duration ?? ev.moving_time ?? ev.duration ?? 0);
    const pairedId = ev.paired_activity_id ? String(ev.paired_activity_id) : null;
    const rawComp =
      ev.compliance ?? (pairedId ? complianceByActivityId[pairedId] : undefined);
    const compliance =
      typeof rawComp === 'number' && Number.isFinite(rawComp)
        ? Math.round(rawComp)
        : null;

    const steps = Array.isArray(doc?.steps) ? normalizeRawSteps(doc.steps) : undefined;
    const stepTarget = steps?.find((s) => Boolean(s.targetPace || s.targetHrZone));
    const formattedEventTarget = formatRawIntervalsTarget(ev.target, 'generic');
    const target =
      [stepTarget?.targetPace, stepTarget?.targetHrZone].filter(Boolean).join(' · ') ||
      (formattedEventTarget && !/^(HR|PACE|POWER)$/i.test(formattedEventTarget)
        ? formattedEventTarget
        : null);

    out.push({
      id: String(ev.id ?? `${date}-${ev.name || cat}`),
      startDateLocal,
      date,
      category: cat,
      type: ev.type ? String(ev.type) : null,
      name: String(ev.name || cat).trim(),
      description: ev.description ? String(ev.description) : doc?.description ? String(doc.description) : null,
      pairedActivityId: pairedId,
      distanceKm:
        Number.isFinite(distMeters) && distMeters > 0
          ? Number((distMeters / 1000).toFixed(1))
          : null,
      durationMin:
        Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec / 60) : null,
      target,
      compliance,
      steps,
    });
  }
  out.sort((a, b) => a.startDateLocal.localeCompare(b.startDateLocal));
  return out;
}

export function readCachedIntervalsPlannedEvents(): IntervalsPlannedEvent[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(BIEGATAK_INTERVALS_EVENTS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      events?: any[];
      complianceByActivityId?: Record<string, number>;
    };
    return normalizeRawIntervalsEvents(
      parsed?.events ?? [],
      parsed?.complianceByActivityId ?? {},
    );
  } catch {
    return [];
  }
}

export async function loadIntervalsPlannedEvents(
  localApiKeys?: SztabPersistedState['localApiKeys'],
  fetchImpl: typeof fetch = fetch,
): Promise<IntervalsPlannedEvent[]> {
  const cached = readCachedIntervalsPlannedEvents();

  let backendToken = '';
  let backendUrl = '/biegatak-api';
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const rawCfg = window.localStorage.getItem(BIEGATAK_RUNTIME_CONFIG_KEY);
      if (rawCfg) {
        const cfg = JSON.parse(rawCfg) as { backendToken?: string; backendUrl?: string };
        backendToken = String(cfg?.backendToken || '').trim();
        if (cfg?.backendUrl && typeof cfg.backendUrl === 'string' && cfg.backendUrl.trim()) {
          backendUrl = cfg.backendUrl.trim().replace(/\/+$/, '');
        }
      }
    } catch {
      // Ignore runtime config errors
    }
  }

  // 1. Try BiegaTak overview endpoint (same-origin /biegatak-api or configured backend)
  try {
    const res = await fetchImpl(`${backendUrl}/api/overview`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(backendToken ? { Authorization: `Bearer ${backendToken}` } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        events?: any[];
        activities?: Array<{ id?: string; compliance?: number | null }>;
      } | null;
      if (Array.isArray(data?.events) && data.events.length > 0) {
        const complianceMap: Record<string, number> = {};
        for (const a of data.activities ?? []) {
          if (a?.id && typeof a.compliance === 'number') {
            complianceMap[String(a.id)] = a.compliance;
          }
        }
        const normalized = normalizeRawIntervalsEvents(data.events, complianceMap);
        if (typeof window !== 'undefined' && window.localStorage) {
          try {
            window.localStorage.setItem(
              BIEGATAK_INTERVALS_EVENTS_CACHE_KEY,
              JSON.stringify({
                updatedAt: new Date().toISOString(),
                events: data.events,
                complianceByActivityId: complianceMap,
              }),
            );
          } catch {
            // Ignore quota errors
          }
        }
        return normalized;
      }
    }
  } catch {
    // Fall through to direct Intervals.icu API / cache
  }

  // 2. Fallback: direct Intervals.icu API when athlete ID + API key are in Cloud Vault
  const athleteId = localApiKeys?.intervalsAthleteId?.trim();
  const apiKey = localApiKeys?.intervalsApiKey?.trim();
  if (athleteId && apiKey) {
    try {
      const now = Date.now();
      const oldest = new Date(now - 90 * 86400 * 1000).toISOString().slice(0, 10);
      const newest = new Date(now + 60 * 86400 * 1000).toISOString().slice(0, 10);
      const basic = typeof btoa === 'function' ? btoa(`API_KEY:${apiKey}`) : '';
      const res = await fetchImpl(
        `https://intervals.icu/api/v1/athlete/${encodeURIComponent(athleteId)}/events?oldest=${oldest}&newest=${newest}`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...(basic ? { Authorization: `Basic ${basic}` } : {}),
          },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (res.ok) {
        const rawEvents = (await res.json().catch(() => null)) as any[] | null;
        if (Array.isArray(rawEvents)) {
          const normalized = normalizeRawIntervalsEvents(rawEvents);
          if (typeof window !== 'undefined' && window.localStorage) {
            try {
              window.localStorage.setItem(
                BIEGATAK_INTERVALS_EVENTS_CACHE_KEY,
                JSON.stringify({
                  updatedAt: new Date().toISOString(),
                  events: rawEvents,
                  complianceByActivityId: {},
                }),
              );
            } catch {
              // Ignore quota errors
            }
          }
          return normalized;
        }
      }
    } catch {
      // Fall back to cached events
    }
  }

  return cached;
}

function mapPeerNoteCategory(cat?: string): DirectorMemoryCategory {
  if (cat === 'injury_caution') return 'injury';
  if (cat === 'schedule_conflict') return 'schedule';
  if (cat === 'goal_alignment') return 'goal';
  return 'coach_note';
}

function mapBiegatakMemoryCategory(cat?: string): DirectorMemoryCategory {
  if (cat === 'injury' || cat === 'caution') return 'injury';
  if (cat === 'physiology' || cat === 'hr' || cat === 'pace') return 'physiology';
  if (cat === 'preference') return 'preference';
  if (cat === 'goal') return 'goal';
  if (cat === 'gear' || cat === 'shoe') return 'equipment';
  return 'coach_note';
}

export async function syncCrossCoachMemories(
  existingMemories: DirectorMemoryItem[] = [],
  deletedMemoryIds: Record<string, number> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<{ memories: DirectorMemoryItem[]; addedCount: number }> {
  const harvested: DirectorMemoryItem[] = [];
  const nowIso = new Date().toISOString();

  const pushHarvested = (
    source: DirectorMemorySource,
    category: DirectorMemoryCategory,
    fact: string,
    externalKey: string,
    createdAt?: string,
  ) => {
    const trimmed = fact.trim();
    if (!trimmed) return;
    const tombstone = deletedMemoryIds[externalKey] ?? 0;
    const itemTs = Date.parse(createdAt || nowIso) || Date.now();
    if (tombstone > 0 && tombstone >= itemTs) return;
    harvested.push({
      id: `mem-${externalKey}`,
      source,
      category,
      fact: trimmed,
      pinned: false,
      createdAt: createdAt || nowIso,
      updatedAt: createdAt || nowIso,
      externalKey,
    });
  };

  let btStore: any = null;
  let fwAdaptive: any = null;
  let fwCheckin: any = null;
  let cxStore: any = null;
  let sharedMemories: any[] = [];

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(BIEGATAK_COACH_STORE_KEY);
      if (raw) btStore = JSON.parse(raw);
    } catch {
      // Ignore parse errors
    }
    try {
      const raw = window.localStorage.getItem(FIELDWORK_ADAPTIVE_KEY);
      if (raw) fwAdaptive = JSON.parse(raw);
    } catch {
      // Ignore parse errors
    }
    try {
      const raw = window.localStorage.getItem('fieldwork.checkin');
      if (raw) fwCheckin = JSON.parse(raw);
    } catch {
      // Ignore parse errors
    }
    try {
      const raw = window.localStorage.getItem(CRUXLAB_STORE_KEY);
      if (raw) cxStore = JSON.parse(raw);
    } catch {
      // Ignore parse errors
    }
    try {
      const raw = window.localStorage.getItem(SHARED_MEMORIES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) sharedMemories = parsed;
      }
    } catch {
      // Ignore parse errors
    }
  }

  // Best-effort cloud fetch to enrich / override stale local caches when signed in
  const [btCloud, fwCloud, cxCloud, ctxCloud] = await Promise.all([
    fetchImpl('/api/sync/state/biegatak', { method: 'GET', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchImpl('/api/sync/state/fieldwork', { method: 'GET', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchImpl('/api/sync/state/cruxlab', { method: 'GET', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchImpl('/api/coach/context?app=sztab&days=14', { method: 'GET', credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  if (btCloud?.state?.coachStore) btStore = btCloud.state.coachStore;
  if (fwCloud?.state?.adaptive) fwAdaptive = fwCloud.state.adaptive;
  if (fwCloud?.state?.checkin) fwCheckin = fwCloud.state.checkin;
  if (cxCloud?.state && typeof cxCloud.state === 'object') cxStore = cxCloud.state;

  // 1. BiegaTak Coach memories + physiology
  if (Array.isArray(btStore?.memories)) {
    for (const m of btStore.memories) {
      if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
      const key = m.id ? `bt-mem-${m.id}` : `bt-mem-${m.fact.trim().slice(0, 32)}`;
      pushHarvested(
        'biegatak',
        mapBiegatakMemoryCategory(m.category),
        m.fact.trim(),
        key,
        m.createdAt,
      );
    }
  }
  if (Array.isArray(btStore?.profile?.schedule?.restDays) && btStore.profile.schedule.restDays.length > 0) {
    pushHarvested(
      'biegatak',
      'schedule',
      `Running rest days: ${btStore.profile.schedule.restDays.join(', ')}.`,
      'bt-rest-days',
    );
  }
  if (Array.isArray(btStore?.profile?.schedule?.standingRules)) {
    btStore.profile.schedule.standingRules.forEach((rule: unknown, idx: number) => {
      if (typeof rule === 'string' && rule.trim()) {
        pushHarvested('biegatak', 'schedule', rule.trim(), `bt-standing-rule-${idx}`);
      }
    });
  }
  const phys = btStore?.profile?.physiology;
  if (phys && (phys.lthr || phys.thresholdPaceMps || btStore?.profile?.vdot)) {
    const thrSec = phys.thresholdPaceMps ? Math.round(1000 / Number(phys.thresholdPaceMps)) : null;
    const thrFmt = thrSec
      ? `${Math.floor(thrSec / 60)}:${String(thrSec % 60).padStart(2, '0')}/km`
      : null;
    const parts = [
      btStore?.profile?.vdot ? `VDOT ${btStore.profile.vdot}` : null,
      phys.lthr ? `LTHR ${phys.lthr} bpm` : null,
      phys.easyHrCapPctLthr ? `easy HR cap <=${phys.easyHrCapPctLthr}% LTHR` : null,
      thrFmt ? `threshold pace ${thrFmt}` : null,
    ].filter(Boolean);
    if (parts.length > 0) {
      pushHarvested('biegatak', 'physiology', `Running physiology: ${parts.join(', ')}.`, 'bt-physiology');
    }
  }

  // 2. Fieldwork constraints, soreness & recent coach notes
  const constraints = fwAdaptive?.profile?.constraints;
  if (Array.isArray(constraints) && constraints.length > 0) {
    pushHarvested(
      'fieldwork',
      'injury',
      `Fieldwork protected body-zone constraints: ${constraints.join(', ')}.`,
      'fw-constraints',
    );
  }
  if (fwCheckin?.soreness && typeof fwCheckin.soreness === 'object') {
    const sore = Object.entries(fwCheckin.soreness as Record<string, unknown>)
      .filter(([, lvl]) => Number(lvl) >= 2)
      .map(([zone, lvl]) => `${zone} (${lvl}/3)`);
    if (sore.length > 0) {
      pushHarvested(
        'fieldwork',
        'injury',
        `Recent Fieldwork soreness check-in: ${sore.join(', ')}.`,
        'fw-soreness',
      );
    }
  }
  if (Array.isArray(fwAdaptive?.coachMemories)) {
    for (const m of fwAdaptive.coachMemories) {
      if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
      const key = m.id ? `fw-mem-${m.id}` : `fw-mem-${m.fact.trim().slice(0, 32)}`;
      pushHarvested(
        'fieldwork',
        mapBiegatakMemoryCategory(m.category),
        m.fact.trim(),
        key,
        m.createdAt,
      );
    }
  }

  // 3. CruxLab athlete injury notes, equipment, readiness & coach notes
  if (typeof cxStore?.athlete?.injuryNotes === 'string' && cxStore.athlete.injuryNotes.trim()) {
    pushHarvested(
      'cruxlab',
      'injury',
      `Climbing injury / pulley note: ${cxStore.athlete.injuryNotes.trim()}`,
      'cx-injury',
    );
  }
  if (cxStore?.athlete) {
    const eq = Array.isArray(cxStore.athlete.equipmentAccess)
      ? cxStore.athlete.equipmentAccess.join(', ')
      : '';
    const disc = cxStore.athlete.primaryDiscipline || '';
    if (eq || disc) {
      pushHarvested(
        'cruxlab',
        'equipment',
        `Climbing profile: ${[disc ? `discipline ${disc}` : '', eq ? `equipment: ${eq}` : ''].filter(Boolean).join('; ')}.`,
        'cx-profile',
      );
    }
  }
  if (Array.isArray(cxStore?.readinessLogs) && cxStore.readinessLogs.length > 0) {
    const latest = cxStore.readinessLogs[cxStore.readinessLogs.length - 1];
    if (latest && (latest.readinessZone === 'amber' || latest.readinessZone === 'red')) {
      pushHarvested(
        'cruxlab',
        'injury',
        `CruxLab readiness ${String(latest.readinessZone).toUpperCase()} (${latest.score ?? '—'}/100, finger stiffness ${latest.fingerStiffness ?? '—'}/5).`,
        `cx-readiness-${latest.date || 'latest'}`,
      );
    }
  }
  if (Array.isArray(cxStore?.coachMemories)) {
    for (const m of cxStore.coachMemories) {
      if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
      const key = m.id ? `cx-mem-${m.id}` : `cx-mem-${m.fact.trim().slice(0, 32)}`;
      pushHarvested(
        'cruxlab',
        mapBiegatakMemoryCategory(m.category),
        m.fact.trim(),
        key,
        m.createdAt,
      );
    }
  }

  // 3b. Confirmed cross-app shared memories mirror (paweldos.sharedMemories.v1)
  for (const m of sharedMemories) {
    if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
    const src = String(m.source || '').toLowerCase();
    const mappedSource: DirectorMemorySource =
      src === 'biegatak' || src === 'fieldwork' || src === 'cruxlab' || src === 'athlete' || src === 'director'
        ? (src as DirectorMemorySource)
        : 'director';
    const key = m.id ? `shared-mem-${m.id}` : `shared-mem-${m.fact.trim().slice(0, 32)}`;
    pushHarvested(
      mappedSource,
      mapBiegatakMemoryCategory(m.category),
      m.fact.trim(),
      key,
      m.createdAt,
    );
  }

  // 4. Cross-app peer notes targeted at SZTAB
  if (Array.isArray(ctxCloud?.activePeerNotes)) {
    for (const note of ctxCloud.activePeerNotes) {
      if (!note || typeof note.message !== 'string' || !note.message.trim()) continue;
      const fromApp = String(note.from_app || '').toLowerCase();
      const src: DirectorMemorySource =
        fromApp === 'biegatak' || fromApp === 'fieldwork' || fromApp === 'cruxlab'
          ? fromApp
          : 'director';
      pushHarvested(
        src,
        mapPeerNoteCategory(note.category),
        note.message.trim(),
        `peer-${note.id ?? note.dedupe_key ?? note.message.slice(0, 24)}`,
        note.created_at,
      );
    }
  }

  const prevCount = normalizeDirectorMemories(existingMemories).length;
  const merged = mergeDirectorMemoryBanks(existingMemories, harvested, deletedMemoryIds);
  return {
    memories: merged,
    addedCount: Math.max(0, merged.length - prevCount),
  };
}

export async function hydrateAcceptanceStatus(
  state: SztabPersistedState,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  acceptanceLedger: SztabAcceptanceLedger;
  sessions: SztabSession[];
  changed: boolean;
}> {
  const ledger: SztabAcceptanceLedger = {
    ...readAcceptanceLedger(),
    ...(state.acceptanceLedger || {}),
  };

  const applyDecision = (
    sessionId: string,
    status: 'pending' | 'accepted' | 'rejected',
    decidedAt?: string,
    proposalId?: string,
  ) => {
    const sess = state.sessions.find((s) => s.id === sessionId);
    if (!sess) return;
    const targetProposalId = proposalId || state.activeProposalId || sess.proposalId || '';
    const existing = ledger[sessionId];
    const nextTs = Date.parse(decidedAt || '') || 0;
    const prevTs = Date.parse(existing?.decidedAt || '') || 0;
    if (
      !existing ||
      (existing.proposalId === targetProposalId &&
        status !== 'pending' &&
        (existing.status === 'pending' || nextTs >= prevTs))
    ) {
      ledger[sessionId] = {
        sessionId,
        proposalId: targetProposalId,
        sport: sess.sport,
        date: sess.date,
        status,
        decidedAt: decidedAt || new Date().toISOString(),
      };
    }
  };

  // 1. Read local sibling stores
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const btRaw = window.localStorage.getItem(BIEGATAK_COACH_STORE_KEY);
      const bt = btRaw ? JSON.parse(btRaw) : null;
      const pendingBt = bt?.pendingSztabPlan;
      if (pendingBt?.decisions && typeof pendingBt.decisions === 'object') {
        for (const [sid, st] of Object.entries(pendingBt.decisions)) {
          if (st === 'accepted' || st === 'rejected' || st === 'pending') {
            applyDecision(sid, st, pendingBt.pushedAt, pendingBt.proposalId);
          }
        }
      }
    } catch {
      // Ignore
    }
    try {
      const fwRaw = window.localStorage.getItem(FIELDWORK_ADAPTIVE_KEY);
      const fw = fwRaw ? JSON.parse(fwRaw) : null;
      const pendingFw = fw?.pendingSztabProposal;
      if (pendingFw?.decisions && typeof pendingFw.decisions === 'object') {
        for (const [dateIso, st] of Object.entries(pendingFw.decisions)) {
          if (st === 'accepted' || st === 'rejected' || st === 'pending') {
            const match = state.sessions.find((s) => s.sport === 'fieldwork' && s.date === dateIso);
            if (match) applyDecision(match.id, st, pendingFw.pushedAt, pendingFw.proposalId);
          }
        }
      }
    } catch {
      // Ignore
    }
    try {
      const cxRaw = window.localStorage.getItem(CRUXLAB_STORE_KEY);
      const cx = cxRaw ? JSON.parse(cxRaw) : null;
      const pendingCx = cx?.pendingSztabProposal;
      if (Array.isArray(pendingCx?.sessions)) {
        for (const cs of pendingCx.sessions) {
          if (cs?.id && (cs.acceptanceStatus === 'accepted' || cs.acceptanceStatus === 'rejected')) {
            applyDecision(cs.id, cs.acceptanceStatus, cs.decidedAt || pendingCx.pushedAt, pendingCx.proposalId);
          }
        }
      }
    } catch {
      // Ignore
    }
  }

  // 2. Best-effort cloud fetch for sibling states & plan_acceptance notes
  if (typeof fetchImpl === 'function') {
    const [btCloud, fwCloud, cxCloud, ctxCloud] = await Promise.all([
      fetchImpl('/api/sync/state/biegatak', { method: 'GET', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchImpl('/api/sync/state/fieldwork', { method: 'GET', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchImpl('/api/sync/state/cruxlab', { method: 'GET', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetchImpl('/api/coach/context?app=sztab&days=14', { method: 'GET', credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    const btPending = btCloud?.state?.coachStore?.pendingSztabPlan;
    if (btPending?.decisions && typeof btPending.decisions === 'object') {
      for (const [sid, st] of Object.entries(btPending.decisions)) {
        if (st === 'accepted' || st === 'rejected') {
          applyDecision(sid, st, btPending.pushedAt, btPending.proposalId);
        }
      }
    }

    const fwPending = fwCloud?.state?.adaptive?.pendingSztabProposal;
    if (fwPending?.decisions && typeof fwPending.decisions === 'object') {
      for (const [dateIso, st] of Object.entries(fwPending.decisions)) {
        if (st === 'accepted' || st === 'rejected') {
          const match = state.sessions.find((s) => s.sport === 'fieldwork' && s.date === dateIso);
          if (match) applyDecision(match.id, st, fwPending.pushedAt, fwPending.proposalId);
        }
      }
    }

    const cxPending = cxCloud?.state?.pendingSztabProposal;
    if (Array.isArray(cxPending?.sessions)) {
      for (const cs of cxPending.sessions) {
        if (cs?.id && (cs.acceptanceStatus === 'accepted' || cs.acceptanceStatus === 'rejected')) {
          applyDecision(cs.id, cs.acceptanceStatus, cs.decidedAt || cxPending.pushedAt, cxPending.proposalId);
        }
      }
    }

    if (Array.isArray(ctxCloud?.activePeerNotes)) {
      for (const note of ctxCloud.activePeerNotes) {
        const ctx = note?.context;
        if (ctx?.kind === 'plan_acceptance' && ctx?.decisions && typeof ctx.decisions === 'object') {
          for (const [key, st] of Object.entries(ctx.decisions as Record<string, unknown>)) {
            if (st !== 'accepted' && st !== 'rejected') continue;
            const match =
              state.sessions.find((s) => s.id === key) ??
              state.sessions.find((s) => s.date === key && s.sport === String(note.from_app || '').toLowerCase());
            if (match) {
              applyDecision(match.id, st, note.created_at, typeof ctx.proposalId === 'string' ? ctx.proposalId : undefined);
            }
          }
        }
      }
    }
  }

  writeAcceptanceLedger(ledger);
  let changed = false;
  const sessions = state.sessions.map((s) => {
    const entry = ledger[s.id];
    if (!entry) return s;
    if (s.acceptanceStatus !== entry.status || s.decidedAt !== entry.decidedAt) {
      changed = true;
      return {
        ...s,
        proposalId: entry.proposalId || s.proposalId,
        acceptanceStatus: entry.status,
        decidedAt: entry.decidedAt,
      };
    }
    return s;
  });

  if (changed) {
    writeSharedCalendarSnapshot({ ...state, sessions }, ledger);
  }

  return { acceptanceLedger: ledger, sessions, changed };
}
