import { useSyncExternalStore } from 'react';
import { runDirectorRoundTable } from '../agents/directorHarness.ts';
import { resolveEffectiveFieldworkSubFocus } from '../agents/fieldworkAdapter.ts';
import { analyzeCausalEdges, findBusyConflicts, validateSessionMove } from '../engine/interference.ts';
import { computeLoadForecast, summarizeSystemTotals } from '../engine/loadForecast.ts';
import { rebalanceForLifeEvent } from '../engine/rebalancer.ts';
import { generateComplianceAuditReport } from '../engine/reporting.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../engine/whatIf.ts';
import {
  createDemoSnapshotState,
  hydrateCloudSecrets,
  initCloudIdentity,
  loadLocalSztabState,
  pullSztabFromCloud,
  saveLocalSztabState,
  signInCloudWithEmail,
  signOutCloudSession,
  syncSztabToCloud,
  writeCrossAppLocalMirrors,
} from '../integrations/cloudSync.ts';
import {
  ensureSztabCalendar,
  readPrimaryBusySlots,
  syncPlanToGoogleCalendar,
} from '../integrations/googleCalendar.ts';
import type {
  AiProviderMode,
  CalendarBusyBlock,
  CausalEdge,
  CloudSyncStatus,
  ComplianceAuditReport,
  DailyLoadPoint,
  DayAvailability,
  FieldworkSubFocus,
  LifeHappenedEvent,
  OrchestrationConfig,
  OrchestrationProposal,
  PriorityTier,
  SportDirective,
  SportId,
  SystemLoadBreakdown,
  SztabPersistedState,
  SztabSession,
  TargetEvent,
  TimeSlot,
  WhatIfComparison,
  WhatIfScenario,
} from '../types/sztab.ts';

export interface SztabStoreSnapshot {
  config: OrchestrationConfig;
  sessions: SztabSession[];
  stagedProposal: OrchestrationProposal | null;
  busyBlocks: CalendarBusyBlock[];
  historicalLoad: DailyLoadPoint[];
  localApiKeys: SztabPersistedState['localApiKeys'];
  cloudStatus: CloudSyncStatus;
  isOrchestrating: boolean;
  lastMessage: string | null;
  whatIfComparisons: WhatIfComparison[];
  gcalAccessToken: string | null;
  // Derived telemetry
  edges: CausalEdge[];
  forecast: DailyLoadPoint[];
  systemTotals: SystemLoadBreakdown;
  report: ComplianceAuditReport;
  busyConflicts: Array<{ session: SztabSession; busyBlock: CalendarBusyBlock }>;
}

const listeners = new Set<() => void>();

function buildDerived(
  persisted: SztabPersistedState,
  extras: {
    cloudStatus: CloudSyncStatus;
    isOrchestrating: boolean;
    lastMessage: string | null;
    whatIfComparisons: WhatIfComparison[];
    gcalAccessToken: string | null;
  },
): SztabStoreSnapshot {
  const edges = analyzeCausalEdges(persisted.sessions);
  const forecast = computeLoadForecast(
    persisted.historicalLoad,
    persisted.sessions,
    persisted.config.weekStartIso,
  );
  const systemTotals = summarizeSystemTotals(persisted.sessions);
  const report = generateComplianceAuditReport(
    persisted.sessions,
    persisted.config,
    forecast,
  );
  const busyConflicts = findBusyConflicts(persisted.sessions, persisted.busyBlocks);

  return {
    config: persisted.config,
    sessions: persisted.sessions,
    stagedProposal: persisted.stagedProposal,
    busyBlocks: persisted.busyBlocks,
    historicalLoad: persisted.historicalLoad,
    localApiKeys: persisted.localApiKeys ?? {},
    ...extras,
    edges,
    forecast,
    systemTotals,
    report,
    busyConflicts,
  };
}

let persistedState: SztabPersistedState = loadLocalSztabState();
let extrasState = {
  cloudStatus: { signedIn: false, mode: 'demo_snapshot' } as CloudSyncStatus,
  isOrchestrating: false,
  lastMessage: null as string | null,
  whatIfComparisons: [] as WhatIfComparison[],
  gcalAccessToken: null as string | null,
};

let snapshot: SztabStoreSnapshot = buildDerived(persistedState, extrasState);

function emit(nextPersisted?: SztabPersistedState, nextExtras?: Partial<typeof extrasState>) {
  if (nextPersisted) {
    persistedState = nextPersisted;
    saveLocalSztabState(persistedState);
  }
  if (nextExtras) {
    extrasState = { ...extrasState, ...nextExtras };
  }
  snapshot = buildDerived(persistedState, extrasState);
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): SztabStoreSnapshot {
  return snapshot;
}

export const sztabActions = {
  toggleSportIncluded(sport: SportId) {
    const prev = persistedState.config.sportDirectives[sport];
    const nextIncluded = !prev.included;
    const nextTier: PriorityTier = nextIncluded
      ? prev.priorityTier === 'excluded'
        ? 'maintenance'
        : prev.priorityTier
      : 'excluded';

    const nextConfig: OrchestrationConfig = {
      ...persistedState.config,
      sportDirectives: {
        ...persistedState.config.sportDirectives,
        [sport]: {
          ...prev,
          included: nextIncluded,
          priorityTier: nextTier,
        },
      },
    };
    nextConfig.fieldworkSubFocus = resolveEffectiveFieldworkSubFocus(nextConfig);
    emit({ ...persistedState, config: nextConfig });
  },

  setSportPriority(sport: SportId, priorityTier: PriorityTier) {
    const prev = persistedState.config.sportDirectives[sport];
    const nextConfig: OrchestrationConfig = {
      ...persistedState.config,
      sportDirectives: {
        ...persistedState.config.sportDirectives,
        [sport]: {
          ...prev,
          included: priorityTier !== 'excluded',
          priorityTier,
        },
      },
    };
    nextConfig.fieldworkSubFocus = resolveEffectiveFieldworkSubFocus(nextConfig);
    emit({ ...persistedState, config: nextConfig });
  },

  updateSportDirective(sport: SportId, patch: Partial<SportDirective>) {
    const prev = persistedState.config.sportDirectives[sport];
    const nextConfig: OrchestrationConfig = {
      ...persistedState.config,
      sportDirectives: {
        ...persistedState.config.sportDirectives,
        [sport]: { ...prev, ...patch },
      },
    };
    nextConfig.fieldworkSubFocus = resolveEffectiveFieldworkSubFocus(nextConfig);
    emit({ ...persistedState, config: nextConfig });
  },

  setFieldworkSubFocus(fieldworkSubFocus: FieldworkSubFocus) {
    emit({
      ...persistedState,
      config: { ...persistedState.config, fieldworkSubFocus },
    });
  },

  toggleDoubleDayAllowed() {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        doubleDayAllowed: !persistedState.config.doubleDayAllowed,
      },
    });
  },

  updateDayAvailability(date: string, patch: Partial<DayAvailability>) {
    const availability = persistedState.config.availability.map((d) =>
      d.date === date ? { ...d, ...patch } : d,
    );
    emit({
      ...persistedState,
      config: { ...persistedState.config, availability },
    });
  },

  addTargetEvent(event: TargetEvent) {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        targetEvents: [...persistedState.config.targetEvents, event],
      },
    });
  },

  removeTargetEvent(id: string) {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        targetEvents: persistedState.config.targetEvents.filter((e) => e.id !== id),
      },
    });
  },

  setAiProvider(aiProvider: AiProviderMode, aiModel?: string) {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        aiProvider,
        aiModel: aiModel ?? persistedState.config.aiModel,
      },
    });
  },

  setLocalApiKey(
    key: 'deepseek' | 'gemini' | 'gcalClientId' | 'intervalsApiKey',
    value: string,
  ) {
    emit({
      ...persistedState,
      localApiKeys: {
        ...(persistedState.localApiKeys ?? {}),
        [key]: value,
      },
    });
  },

  async runRoundTable(): Promise<OrchestrationProposal> {
    emit(undefined, {
      isOrchestrating: true,
      lastMessage: 'Running Head-Coach Director & 3-App Round-Table...',
    });
    try {
      const proposal = await runDirectorRoundTable(
        persistedState.config,
        persistedState.sessions,
        persistedState.busyBlocks,
        persistedState.localApiKeys,
      );
      emit(
        { ...persistedState, stagedProposal: proposal },
        { isOrchestrating: false, lastMessage: proposal.summary },
      );
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestration failed';
      emit(undefined, { isOrchestrating: false, lastMessage: msg });
      throw err;
    }
  },

  async approveStagedProposal(): Promise<void> {
    const proposal = persistedState.stagedProposal;
    if (!proposal) return;
    const approvedAt = new Date().toISOString();
    const committedSessions: SztabSession[] = proposal.proposedSessions.map((s) => ({
      ...s,
      syncStatus: 'synced',
    }));

    const nextPersisted: SztabPersistedState = {
      ...persistedState,
      sessions: committedSessions,
      stagedProposal: null,
      lastApprovedAt: approvedAt,
    };
    writeCrossAppLocalMirrors(nextPersisted);
    emit(nextPersisted, {
      lastMessage: `Approved ${committedSessions.length} sessions and pushed to BiegaTak, Fieldwork & CruxLab.`,
    });

    const cloudStatus = await syncSztabToCloud(nextPersisted);
    emit(undefined, { cloudStatus });
  },

  discardStagedProposal() {
    emit(
      { ...persistedState, stagedProposal: null },
      { lastMessage: 'Staged proposal discarded.' },
    );
  },

  moveSession(
    sessionId: string,
    targetDate: string,
    targetSlot: TimeSlot,
    targetStartTime?: string,
  ) {
    const result = validateSessionMove(
      persistedState.sessions,
      sessionId,
      targetDate,
      targetSlot,
      persistedState.busyBlocks,
      targetStartTime,
    );
    const msg = result.isSafe
      ? 'Session rescheduled cleanly (0 critical interferences).'
      : `Rescheduled with ${result.criticalEdges.length} critical interference(s) and ${result.busyConflicts.length} calendar conflict(s).`;
    emit(
      { ...persistedState, sessions: result.updatedSessions },
      { lastMessage: msg },
    );
    return result;
  },

  toggleSessionCompleted(sessionId: string) {
    const sessions = persistedState.sessions.map((s) =>
      s.id === sessionId ? { ...s, completed: !s.completed } : s,
    );
    emit({ ...persistedState, sessions });
  },

  triggerLifeHappened(event: LifeHappenedEvent) {
    const result = rebalanceForLifeEvent(
      persistedState.sessions,
      persistedState.config,
      event,
      persistedState.busyBlocks,
    );
    emit(
      { ...persistedState, sessions: result.sessions },
      { lastMessage: result.explanation },
    );
    return result;
  },

  runWhatIf(scenario: WhatIfScenario = DEFAULT_WHAT_IF_SCENARIOS[0]) {
    // Deterministic synchronous simulation for instant comparison
    const { comparison } = compareWhatIfScenario(
      persistedState.sessions,
      persistedState.config,
      persistedState.historicalLoad,
      scenario,
      (cfg) => {
        // Lightweight deterministic projection respecting directives
        const out: SztabSession[] = [];
        for (const s of persistedState.sessions) {
          const dir = cfg.sportDirectives[s.sport];
          if (!dir.included || dir.priorityTier === 'excluded') continue;
          const sportCount = out.filter((x) => x.sport === s.sport).length;
          if (sportCount >= dir.maxSessionsPerWeek) continue;
          out.push({ ...s, priorityTier: dir.priorityTier });
        }
        return out;
      },
    );
    const filtered = extrasState.whatIfComparisons.filter(
      (c) => c.scenarioId !== comparison.scenarioId,
    );
    emit(undefined, {
      whatIfComparisons: [comparison, ...filtered],
      lastMessage: comparison.summary,
    });
    return comparison;
  },

  async initCloudSync() {
    const user = await initCloudIdentity((nextUser) => {
      if (!nextUser) {
        emit(undefined, {
          cloudStatus: { signedIn: false, mode: 'demo_snapshot' },
        });
      } else {
        void sztabActions.pullCloudNow();
      }
    });
    if (user) {
      await sztabActions.pullCloudNow();
      const secrets = await hydrateCloudSecrets();
      if (secrets) {
        emit({
          ...persistedState,
          localApiKeys: { ...(persistedState.localApiKeys ?? {}), ...secrets },
        });
      }
    }
  },

  async signInCloud(email: string, password: string) {
    const user = await signInCloudWithEmail(email, password);
    emit(undefined, {
      cloudStatus: { signedIn: true, userEmail: user.email, mode: 'cloud' },
      lastMessage: `Signed in as ${user.email || 'cloud user'}. Syncing…`,
    });
    await sztabActions.pullCloudNow();
    const secrets = await hydrateCloudSecrets();
    if (secrets) {
      emit({
        ...persistedState,
        localApiKeys: { ...(persistedState.localApiKeys ?? {}), ...secrets },
      });
    }
    await sztabActions.syncCloudNow();
  },

  async signOutCloud() {
    await signOutCloudSession();
    emit(undefined, {
      cloudStatus: { signedIn: false, mode: 'demo_snapshot' },
      lastMessage: 'Signed out of cloud sync (local/demo mode).',
    });
  },

  async syncCloudNow() {
    const cloudStatus = await syncSztabToCloud(persistedState);
    emit(undefined, {
      cloudStatus,
      lastMessage: cloudStatus.error
        ? `Cloud sync error: ${cloudStatus.error}`
        : cloudStatus.signedIn
          ? `Synced SZTAB state to cloud (${cloudStatus.userEmail || 'signed in'}).`
          : 'Not signed in — saved locally & mirrored to BiegaTak/Fieldwork/CruxLab.',
    });
  },

  async pullCloudNow() {
    const { state, status } = await pullSztabFromCloud();
    emit(state, {
      cloudStatus: status,
      ...(status.error ? { lastMessage: `Cloud pull error: ${status.error}` } : {}),
    });
  },

  setGCalToken(gcalAccessToken: string | null) {
    emit(undefined, { gcalAccessToken });
  },

  async fetchGCalBusySlots() {
    const token = extrasState.gcalAccessToken;
    if (!token) {
      emit(undefined, {
        lastMessage: 'No Google Calendar OAuth token connected — showing demo busy blocks.',
      });
      return persistedState.busyBlocks;
    }
    const blocks = await readPrimaryBusySlots(
      token,
      persistedState.config.weekStartIso,
    );
    emit(
      { ...persistedState, busyBlocks: blocks },
      { lastMessage: `Imported ${blocks.length} busy block(s) from Google Calendar.` },
    );
    return blocks;
  },

  async pushToGoogleCalendar() {
    const token = extrasState.gcalAccessToken;
    if (!token) {
      throw new Error('Connect Google Calendar OAuth token first.');
    }
    const calId =
      persistedState.config.gcalCalendarId ?? (await ensureSztabCalendar(token));
    const res = await syncPlanToGoogleCalendar(
      token,
      calId,
      persistedState.sessions,
      persistedState.config.weekStartIso,
    );
    emit(
      {
        ...persistedState,
        gcalLastSyncAt: new Date().toISOString(),
        config: { ...persistedState.config, gcalCalendarId: calId, gcalSyncEnabled: true },
      },
      {
        lastMessage: `Google Calendar synced: ${res.created} created, ${res.updated} updated, ${res.deleted} removed.`,
      },
    );
    return res;
  },

  resetToDemo() {
    const demo = createDemoSnapshotState();
    emit(demo, { lastMessage: 'Reset to fresh SZTAB demo microcycle.' });
  },
};

export function useSztabStore() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...state,
    ...sztabActions,
  };
}
