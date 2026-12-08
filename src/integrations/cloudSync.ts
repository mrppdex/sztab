import { getUser, refreshSession } from '@netlify/identity';
import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  CloudSyncStatus,
  DailyLoadPoint,
  OrchestrationConfig,
  SztabPersistedState,
  SztabSession,
} from '../types/sztab.ts';

export const SZTAB_STORAGE_KEY = 'sztab_state_v1';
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

export function createDefaultConfig(weekStartIso = getMondayIso()): OrchestrationConfig {
  const availability = Array.from({ length: 7 }, (_, i) => ({
    date: addDaysIso(weekStartIso, i),
    am: true,
    pm: i >= 5 || i === 1 || i === 3,
    evening: i < 5,
    maxHours: i >= 5 ? 2.5 : 1.75,
  }));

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
      deepLink: '../climbing_app/dist/index.html',
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 1)}-threshold`,
      sport: 'biegatak',
      date: addDaysIso(weekStartIso, 1),
      slot: 'am',
      startTime: '06:45',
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
      rationale: 'Primary peak Tuesday lactate threshold stimulus on fresh legs.',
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
      slot: 'pm',
      startTime: '17:30',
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
      rationale: 'Stacked on Tuesday PM after AM quality run so legs get 48h+ before Thursday.',
      priorityTier: 'secondary_build',
      deepLink: '../strength/',
      exercises: ['Trap Bar Deadlift 3x5', 'Bulgarian Split Squat 3x6', 'Soleus Calf Raise 3x12'],
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 3)}-intervals`,
      sport: 'biegatak',
      date: addDaysIso(weekStartIso, 3),
      slot: 'am',
      startTime: '06:45',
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
      rationale: 'Mid-week aerobic power touchpoint spaced 48h from threshold.',
      priorityTier: 'primary_peak',
      deepLink: '../biegatak/dist/index.html',
      syncStatus: 'synced',
    },
    {
      id: `sz-fw-${addDaysIso(weekStartIso, 4)}-strength_upper`,
      sport: 'fieldwork',
      date: addDaysIso(weekStartIso, 4),
      slot: 'pm',
      startTime: '17:00',
      durationMin: 40,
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
      rationale: 'Upper-body and trunk stability while preserving leg freshness for Sunday long run.',
      priorityTier: 'secondary_build',
      deepLink: '../strength/',
      exercises: ['Pull-ups 4x6', 'Overhead Press 3x8', 'Pallof Press 3x12'],
      syncStatus: 'synced',
    },
    {
      id: `sz-run-${addDaysIso(weekStartIso, 6)}-long_run`,
      sport: 'biegatak',
      date: addDaysIso(weekStartIso, 6),
      slot: 'am',
      startTime: '07:30',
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
      rationale: 'Sunday endurance anchor with controlled aerobic finish.',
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
    return parsed;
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

export async function getIdentityToken(): Promise<{
  token: string | null;
  email?: string;
}> {
  if (typeof window === 'undefined') return { token: null };
  try {
    const user = await getUser();
    if (!user) return { token: null };
    const token = await refreshSession().catch(() => null);
    return { token, email: user.email };
  } catch {
    return { token: null };
  }
}

export async function syncSztabToCloud(
  state: SztabPersistedState,
): Promise<CloudSyncStatus> {
  saveLocalSztabState(state);
  writeCrossAppLocalMirrors(state);

  const { token, email } = await getIdentityToken();
  if (!token) {
    return {
      signedIn: false,
      mode: 'demo_snapshot',
      lastSyncedAt: new Date().toISOString(),
    };
  }

  try {
    const res = await fetch('/api/sync/state/sztab', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(state),
    });
    if (!res.ok) {
      return {
        signedIn: true,
        userEmail: email,
        mode: 'cloud',
        error: `Cloud sync returned ${res.status}`,
      };
    }

    // Best-effort coach notes push for cross-app visibility
    await fetch('/api/coach/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        source: 'sztab',
        weekStartIso: state.config.weekStartIso,
        sessionCount: state.sessions.length,
        updatedAt: new Date().toISOString(),
      }),
    }).catch(() => {});

    return {
      signedIn: true,
      userEmail: email,
      mode: 'cloud',
      lastSyncedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      signedIn: true,
      userEmail: email,
      mode: 'demo_snapshot',
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function pullSztabFromCloud(): Promise<{
  state: SztabPersistedState;
  status: CloudSyncStatus;
}> {
  const local = loadLocalSztabState();
  const { token, email } = await getIdentityToken();
  if (!token) {
    return {
      state: local,
      status: { signedIn: false, mode: 'demo_snapshot' },
    };
  }

  try {
    const res = await fetch('/api/sync/state/sztab', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const remote = (await res.json()) as { state?: SztabPersistedState };
      if (remote?.state && Array.isArray(remote.state.sessions)) {
        saveLocalSztabState(remote.state);
        return {
          state: remote.state,
          status: {
            signedIn: true,
            userEmail: email,
            mode: 'cloud',
            lastSyncedAt: new Date().toISOString(),
          },
        };
      }
    }
  } catch {
    // Fallback to local
  }

  return {
    state: local,
    status: { signedIn: true, userEmail: email, mode: 'demo_snapshot' },
  };
}
