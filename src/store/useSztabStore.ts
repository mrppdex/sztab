import { useSyncExternalStore } from 'react';
import {
  createDefaultOrderedTracks,
  resolveOrderedTracks,
  runDirectorRoundTable,
} from '../agents/directorHarness.ts';
import { resolveEffectiveFieldworkSubFocus } from '../agents/fieldworkAdapter.ts';
import { analyzeCausalEdges, findBusyConflicts, validateSessionMove } from '../engine/interference.ts';
import { computeLoadForecast, summarizeSystemTotals } from '../engine/loadForecast.ts';
import { rebalanceForLifeEvent } from '../engine/rebalancer.ts';
import { generateComplianceAuditReport } from '../engine/reporting.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../engine/whatIf.ts';
import {
  createDemoSnapshotState,
  hydrateAcceptanceStatus,
  hydrateCloudSecrets,
  initCloudIdentity,
  loadIntervalsPlannedEvents,
  loadLocalSztabState,
  mergeDirectorMemoryBanks,
  normalizeMemoryFactKey,
  pullSztabFromCloud,
  readCachedIntervalsPlannedEvents,
  saveCloudSecrets,
  saveLocalSztabState,
  signInCloudWithEmail,
  signOutCloudSession,
  syncCrossCoachMemories,
  syncSztabToCloud,
  writeAcceptanceLedger,
  writeCrossAppLocalMirrors,
  writeSharedCalendarSnapshot,
  writeSharedMemoriesMirror,
} from '../integrations/cloudSync.ts';
import {
  ensureSztabCalendar,
  readPrimaryBusySlots,
  requestGoogleCalendarToken,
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
  DirectorMemoryCategory,
  DirectorMemoryItem,
  DirectorMemorySource,
  FieldworkSubFocus,
  IntervalsPlannedEvent,
  LifeHappenedEvent,
  OrchestrationConfig,
  OrchestrationProposal,
  PendingMemoryCandidate,
  PriorityTier,
  SportDirective,
  SportId,
  SystemLoadBreakdown,
  SztabAcceptanceLedger,
  SztabPersistedState,
  SztabSession,
  TargetEvent,
  TimeSlot,
  TrainingTrackConfig,
  TrainingTrackId,
  WhatIfComparison,
  WhatIfScenario,
} from '../types/sztab.ts';

export interface SztabStoreSnapshot {
  config: OrchestrationConfig;
  sessions: SztabSession[];
  activeSessions: SztabSession[];
  stagedProposal: OrchestrationProposal | null;
  activeProposalId?: string;
  acceptanceLedger: SztabAcceptanceLedger;
  busyBlocks: CalendarBusyBlock[];
  historicalLoad: DailyLoadPoint[];
  directorMemories: DirectorMemoryItem[];
  pendingMemoryCandidates: PendingMemoryCandidate[];
  memoriesSyncing: boolean;
  localApiKeys: SztabPersistedState['localApiKeys'];
  cloudSecretsLoaded: string[];
  cloudStatus: CloudSyncStatus;
  isOrchestrating: boolean;
  lastMessage: string | null;
  whatIfComparisons: WhatIfComparison[];
  gcalAccessToken: string | null;
  gcalLastSyncAt?: string;
  intervalsEvents: IntervalsPlannedEvent[];
  intervalsEventsLoading: boolean;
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
    cloudSecretsLoaded: string[];
    isOrchestrating: boolean;
    lastMessage: string | null;
    whatIfComparisons: WhatIfComparison[];
    gcalAccessToken: string | null;
    gcalTokenExpiresAt: number | null;
    intervalsEvents: IntervalsPlannedEvent[];
    intervalsEventsLoading: boolean;
    memoriesSyncing: boolean;
  },
): SztabStoreSnapshot {
  const activeSessions = persisted.stagedProposal
    ? persisted.stagedProposal.proposedSessions
    : persisted.sessions;
  const edges = analyzeCausalEdges(activeSessions);
  const forecast = computeLoadForecast(
    persisted.historicalLoad,
    activeSessions,
    persisted.config.weekStartIso,
  );
  const systemTotals = summarizeSystemTotals(activeSessions);
  const report = generateComplianceAuditReport(
    activeSessions,
    persisted.config,
    forecast,
  );
  const busyConflicts = findBusyConflicts(activeSessions, persisted.busyBlocks);

  return {
    config: persisted.config,
    sessions: persisted.sessions,
    activeSessions,
    stagedProposal: persisted.stagedProposal,
    activeProposalId: persisted.activeProposalId,
    acceptanceLedger: persisted.acceptanceLedger ?? {},
    busyBlocks: persisted.busyBlocks,
    historicalLoad: persisted.historicalLoad,
    directorMemories: persisted.directorMemories ?? [],
    pendingMemoryCandidates: persisted.pendingMemoryCandidates ?? [],
    localApiKeys: persisted.localApiKeys ?? {},
    ...extras,
    gcalLastSyncAt: persisted.gcalLastSyncAt,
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
  cloudSecretsLoaded: [] as string[],
  isOrchestrating: false,
  lastMessage: null as string | null,
  whatIfComparisons: [] as WhatIfComparison[],
  gcalAccessToken: null as string | null,
  gcalTokenExpiresAt: null as number | null,
  intervalsEvents: readCachedIntervalsPlannedEvents(),
  intervalsEventsLoading: false,
  memoriesSyncing: false,
};

let snapshot: SztabStoreSnapshot = buildDerived(persistedState, extrasState);

let cloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let cloudSyncInFlight: Promise<void> | null = null;
let signInHydrationInFlight = false;
let unloadHooksRegistered = false;

function applyMergedCloudState(merged: SztabPersistedState) {
  persistedState = merged;
  saveLocalSztabState(persistedState);
  snapshot = buildDerived(persistedState, extrasState);
  for (const listener of listeners) {
    listener();
  }
}

function flushPendingCloudSync() {
  if (!cloudSyncTimer) return;
  clearTimeout(cloudSyncTimer);
  cloudSyncTimer = null;
  if (!extrasState.cloudStatus.signedIn) return;
  void syncSztabToCloud(persistedState, {}, { pushToApps: false, keepalive: true });
}

function ensureUnloadFlushHooks() {
  if (unloadHooksRegistered || typeof window === 'undefined') return;
  unloadHooksRegistered = true;
  window.addEventListener('pagehide', flushPendingCloudSync);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingCloudSync();
      }
    });
  }
}

function scheduleCloudSync() {
  if (!extrasState.cloudStatus.signedIn) return;
  ensureUnloadFlushHooks();
  if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    cloudSyncTimer = null;
    if (!extrasState.cloudStatus.signedIn) return;
    void syncSztabToCloud(
      persistedState,
      {},
      { pushToApps: false, onMergedState: applyMergedCloudState },
    ).then((cloudStatus) => {
      extrasState = { ...extrasState, cloudStatus };
      snapshot = buildDerived(persistedState, extrasState);
      for (const listener of listeners) {
        listener();
      }
    });
  }, 500);
}

function emit(
  nextPersisted?: SztabPersistedState,
  nextExtras?: Partial<typeof extrasState>,
  options?: { skipCloudSync?: boolean; preserveUpdatedAt?: boolean },
) {
  if (nextPersisted) {
    persistedState = options?.preserveUpdatedAt
      ? nextPersisted
      : { ...nextPersisted, updatedAt: new Date().toISOString() };
    saveLocalSztabState(persistedState);
  }
  if (nextExtras) {
    extrasState = { ...extrasState, ...nextExtras };
  }
  snapshot = buildDerived(persistedState, extrasState);
  for (const listener of listeners) {
    listener();
  }
  if (nextPersisted && !options?.skipCloudSync && extrasState.cloudStatus.signedIn) {
    scheduleCloudSync();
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
    const nextDir = { ...prev, ...patch };
    let nextOrderedTracks = persistedState.config.orderedTracks;

    if (
      Array.isArray(nextOrderedTracks) &&
      (patch.maxSessionsPerWeek !== undefined || patch.maxHoursPerWeek !== undefined)
    ) {
      if (sport === 'biegatak' || sport === 'cruxlab') {
        const targetTrackId = sport === 'biegatak' ? 'running' : 'wall_climbing';
        nextOrderedTracks = nextOrderedTracks.map((t) =>
          t.trackId === targetTrackId
            ? {
                ...t,
                ...(patch.maxSessionsPerWeek !== undefined
                  ? { targetSessionsPerWeek: patch.maxSessionsPerWeek }
                  : {}),
                ...(patch.maxHoursPerWeek !== undefined
                  ? { maxHoursPerWeek: patch.maxHoursPerWeek }
                  : {}),
              }
            : t,
        );
      } else if (sport === 'fieldwork' && patch.maxSessionsPerWeek !== undefined) {
        let budget = Math.max(0, patch.maxSessionsPerWeek);
        nextOrderedTracks = [...nextOrderedTracks]
          .sort((a, b) => a.rank - b.rank)
          .map((t) => {
            if (t.sport !== 'fieldwork' || !t.enabled) return t;
            const capped = Math.min(t.targetSessionsPerWeek, budget);
            budget = Math.max(0, budget - capped);
            return { ...t, targetSessionsPerWeek: capped };
          });
      }
    }

    const nextConfig: OrchestrationConfig = {
      ...persistedState.config,
      sportDirectives: {
        ...persistedState.config.sportDirectives,
        [sport]: nextDir,
      },
      ...(nextOrderedTracks ? { orderedTracks: nextOrderedTracks } : {}),
    };
    nextConfig.fieldworkSubFocus = resolveEffectiveFieldworkSubFocus(nextConfig);
    emit({ ...persistedState, config: nextConfig });
  },

  setOrderedTracks(tracks: TrainingTrackConfig[]) {
    const normalized = tracks.map((t, idx) => ({ ...t, rank: idx + 1 }));
    const nextDirectives: Record<SportId, SportDirective> = {
      ...persistedState.config.sportDirectives,
    };
    (['biegatak', 'fieldwork', 'cruxlab'] as SportId[]).forEach((sport) => {
      const enabledTracks = normalized.filter((t) => t.sport === sport && t.enabled);
      const bestRank = enabledTracks.reduce((min, t) => Math.min(min, t.rank), 99);
      const totalSessions = enabledTracks.reduce((sum, t) => sum + t.targetSessionsPerWeek, 0);
      const totalHours = Math.round(enabledTracks.reduce((sum, t) => sum + t.maxHoursPerWeek, 0) * 10) / 10;
      const tier: PriorityTier =
        enabledTracks.length === 0
          ? 'excluded'
          : bestRank === 1
            ? 'primary_peak'
            : bestRank === 2
              ? 'secondary_build'
              : 'maintenance';
      nextDirectives[sport] = {
        ...nextDirectives[sport],
        included: enabledTracks.length > 0,
        priorityTier: tier,
        maxSessionsPerWeek: Math.max(0, totalSessions),
        maxHoursPerWeek: Math.max(0, totalHours),
      };
    });

    const primaryFw = normalized.find((t) => t.sport === 'fieldwork' && t.enabled);
    const nextSubFocus: FieldworkSubFocus = primaryFw
      ? primaryFw.trackId === 'climbing_strength' || primaryFw.trackId === 'fingerboard'
        ? 'climbing_antagonist'
        : primaryFw.trackId === 'mobility'
          ? 'mobility_prehab'
          : primaryFw.trackId === 'calisthenics' || primaryFw.trackId === 'handstands'
            ? 'hybrid_power'
            : 'running_support'
      : persistedState.config.fieldworkSubFocus;

    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        orderedTracks: normalized,
        sportDirectives: nextDirectives,
        fieldworkSubFocus: nextSubFocus,
      },
    });
  },

  moveTrackOrder(trackId: TrainingTrackId, direction: 'up' | 'down') {
    const current = resolveOrderedTracks(persistedState.config);
    const idx = current.findIndex((t) => t.trackId === trackId);
    if (idx === -1) return;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= current.length) return;
    const next = [...current];
    const [item] = next.splice(idx, 1);
    next.splice(swapIdx, 0, item);
    sztabActions.setOrderedTracks(next);
  },

  toggleTrackEnabled(trackId: TrainingTrackId) {
    const current =
      persistedState.config.orderedTracks && persistedState.config.orderedTracks.length > 0
        ? [...persistedState.config.orderedTracks]
        : createDefaultOrderedTracks(persistedState.config);
    const next = current.map((t) =>
      t.trackId === trackId ? { ...t, enabled: !t.enabled } : t,
    );
    sztabActions.setOrderedTracks(next);
  },

  updateTrackConfig(trackId: TrainingTrackId, patch: Partial<TrainingTrackConfig>) {
    const current = resolveOrderedTracks(persistedState.config);
    const next = current.map((t) =>
      t.trackId === trackId ? { ...t, ...patch } : t,
    );
    sztabActions.setOrderedTracks(next);
  },

  setFieldworkSubFocus(fieldworkSubFocus: FieldworkSubFocus) {
    emit({
      ...persistedState,
      config: { ...persistedState.config, fieldworkSubFocus },
    });
  },

  setMaxSessionsPerDay(maxSessionsPerDay: 1 | 2 | 3) {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        maxSessionsPerDay,
        doubleDayAllowed: maxSessionsPerDay >= 2,
      },
    });
  },

  toggleDoubleDayAllowed() {
    const nextDouble = !persistedState.config.doubleDayAllowed;
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        doubleDayAllowed: nextDouble,
        maxSessionsPerDay: nextDouble ? 2 : 1,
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

  setDirectorPrompt(directorPrompt: string) {
    emit({
      ...persistedState,
      config: {
        ...persistedState.config,
        directorPrompt,
      },
    });
  },

  addDirectorMemory(input: {
    fact: string;
    category: DirectorMemoryCategory;
    source?: DirectorMemorySource;
    pinned?: boolean;
  }) {
    const fact = input.fact.trim();
    if (!fact) return;
    const nowIso = new Date().toISOString();
    const item: DirectorMemoryItem = {
      id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      source: input.source === 'director' ? 'director' : 'athlete',
      category: input.category,
      fact,
      pinned: Boolean(input.pinned),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const nextMemories = mergeDirectorMemoryBanks(
      persistedState.directorMemories,
      [item],
      persistedState.deletedMemoryIds ?? {},
    );
    writeSharedMemoriesMirror(nextMemories);
    emit(
      { ...persistedState, directorMemories: nextMemories },
      { lastMessage: 'Saved fact to AI Director Memory Bank.' },
    );
  },

  confirmPendingMemory(candidateId: string, editedFact?: string) {
    const candidates = persistedState.pendingMemoryCandidates ?? [];
    const target = candidates.find((c) => c.id === candidateId);
    if (!target) return;
    const fact = (editedFact ?? target.fact).trim();
    if (!fact) {
      sztabActions.dismissPendingMemory(candidateId);
      return;
    }
    const nowIso = new Date().toISOString();
    const item: DirectorMemoryItem = {
      id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      source: target.source === 'director' ? 'director' : 'athlete',
      category: target.category,
      fact,
      pinned: true,
      createdAt: target.createdAt || nowIso,
      updatedAt: nowIso,
    };
    const nextMemories = mergeDirectorMemoryBanks(
      persistedState.directorMemories,
      [item],
      persistedState.deletedMemoryIds ?? {},
    );
    const nextCandidates = candidates.filter((c) => c.id !== candidateId);
    writeSharedMemoriesMirror(nextMemories);
    emit(
      {
        ...persistedState,
        directorMemories: nextMemories,
        pendingMemoryCandidates: nextCandidates,
      },
      { lastMessage: `Saved "${fact}" to Memory Bank.` },
    );
  },

  dismissPendingMemory(candidateId: string) {
    const candidates = persistedState.pendingMemoryCandidates ?? [];
    const target = candidates.find((c) => c.id === candidateId);
    const nextCandidates = candidates.filter((c) => c.id !== candidateId);
    const nextDeleted = target
      ? { ...(persistedState.deletedMemoryIds ?? {}), [target.id]: Date.now() }
      : persistedState.deletedMemoryIds;
    emit({
      ...persistedState,
      pendingMemoryCandidates: nextCandidates,
      deletedMemoryIds: nextDeleted,
    });
  },

  updateDirectorMemory(
    id: string,
    patch: Partial<Pick<DirectorMemoryItem, 'fact' | 'category' | 'pinned'>>,
  ) {
    const nowIso = new Date().toISOString();
    const nextMemories = (persistedState.directorMemories ?? []).map((m) =>
      m.id === id
        ? {
            ...m,
            ...(patch.fact !== undefined ? { fact: patch.fact.trim() } : {}),
            ...(patch.category !== undefined ? { category: patch.category } : {}),
            ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
            updatedAt: nowIso,
          }
        : m,
    );
    writeSharedMemoriesMirror(nextMemories);
    emit({ ...persistedState, directorMemories: nextMemories });
  },

  deleteDirectorMemory(id: string) {
    const target = (persistedState.directorMemories ?? []).find((m) => m.id === id);
    const nowMs = Date.now();
    const nextDeleted: Record<string, number> = {
      ...(persistedState.deletedMemoryIds ?? {}),
      [id]: nowMs,
      ...(target?.externalKey ? { [target.externalKey]: nowMs } : {}),
    };
    const nextMemories = (persistedState.directorMemories ?? []).filter((m) => m.id !== id);
    writeSharedMemoriesMirror(nextMemories);
    emit(
      {
        ...persistedState,
        directorMemories: nextMemories,
        deletedMemoryIds: nextDeleted,
      },
      { lastMessage: 'Removed item from AI Director Memory Bank.' },
    );
  },

  async syncCoachMemories(): Promise<{ addedCount: number; total: number }> {
    emit(undefined, { memoriesSyncing: true });
    try {
      const { memories, addedCount } = await syncCrossCoachMemories(
        persistedState.directorMemories ?? [],
        persistedState.deletedMemoryIds ?? {},
        fetch,
        { signedIn: extrasState.cloudStatus.signedIn },
      );
      const changed =
        memories.length !== (persistedState.directorMemories ?? []).length || addedCount > 0;
      if (changed) {
        emit(
          { ...persistedState, directorMemories: memories },
          {
            memoriesSyncing: false,
            lastMessage:
              addedCount > 0
                ? `Synced ${addedCount} new director memory item(s).`
                : 'Synced AI Director Memory Bank.',
          },
        );
      } else {
        emit(undefined, { memoriesSyncing: false });
      }
      return { addedCount, total: memories.length };
    } catch {
      emit(undefined, { memoriesSyncing: false });
      return { addedCount: 0, total: (persistedState.directorMemories ?? []).length };
    }
  },

  setLocalApiKey(
    key: 'deepseek' | 'gemini' | 'gcalClientId' | 'intervalsApiKey' | 'intervalsAthleteId',
    value: string,
  ) {
    const nextKeys = {
      ...(persistedState.localApiKeys ?? {}),
      [key]: value,
    };
    let nextConfig = persistedState.config;
    if (key === 'deepseek' && value.trim() && nextConfig.aiProvider === 'local') {
      nextConfig = { ...nextConfig, aiProvider: 'deepseek', aiModel: 'deepseek-chat' };
    } else if (key === 'gemini' && value.trim() && nextConfig.aiProvider === 'local') {
      nextConfig = { ...nextConfig, aiProvider: 'gemini', aiModel: 'gemini-2.5-flash' };
    }
    emit({
      ...persistedState,
      config: nextConfig,
      localApiKeys: nextKeys,
    });
  },

  async refreshCloudSecrets(): Promise<string[]> {
    const secrets = await hydrateCloudSecrets();
    if (!secrets) {
      return [];
    }
    const loadedKeys = Object.keys(secrets).filter(
      (k) => Boolean(secrets[k as keyof typeof secrets]),
    );
    const mergedKeys = { ...(persistedState.localApiKeys ?? {}), ...secrets };
    let nextConfig = persistedState.config;
    if (nextConfig.aiProvider === 'local') {
      if (mergedKeys.deepseek) {
        nextConfig = { ...nextConfig, aiProvider: 'deepseek', aiModel: 'deepseek-chat' };
      } else if (mergedKeys.gemini) {
        nextConfig = { ...nextConfig, aiProvider: 'gemini', aiModel: 'gemini-2.5-flash' };
      }
    }
    emit(
      {
        ...persistedState,
        config: nextConfig,
        localApiKeys: mergedKeys,
      },
      {
        cloudSecretsLoaded: loadedKeys,
      },
      { skipCloudSync: true, preserveUpdatedAt: true },
    );
    void sztabActions.refreshIntervalsEvents();
    return loadedKeys;
  },

  async refreshIntervalsEvents(): Promise<IntervalsPlannedEvent[]> {
    emit(undefined, { intervalsEventsLoading: true });
    try {
      const events = await loadIntervalsPlannedEvents(persistedState.localApiKeys);
      emit(undefined, { intervalsEvents: events, intervalsEventsLoading: false });
      return events;
    } catch {
      emit(undefined, { intervalsEventsLoading: false });
      return extrasState.intervalsEvents;
    }
  },

  async saveSecretsToCloud(): Promise<{ ok: boolean; savedKeys: string[]; error?: string }> {
    const res = await saveCloudSecrets(persistedState.localApiKeys ?? {});
    if (res.ok) {
      const loadedKeys = Object.keys(persistedState.localApiKeys ?? {}).filter(
        (k) => Boolean(persistedState.localApiKeys?.[k as keyof NonNullable<SztabPersistedState['localApiKeys']>]),
      );
      emit(undefined, {
        cloudSecretsLoaded: loadedKeys,
        lastMessage:
          res.savedKeys.length > 0
            ? `Saved ${res.savedKeys.length} secret(s) to encrypted PAWEL-DOS Cloud Vault.`
            : 'No secrets to save.',
      });
    } else if (res.error) {
      emit(undefined, { lastMessage: `Cloud vault save failed: ${res.error}` });
    }
    return res;
  },

  async runRoundTable(): Promise<OrchestrationProposal> {
    // Ensure cloud secrets are hydrated if signed in and keys not yet loaded
    if (
      extrasState.cloudStatus.signedIn &&
      (!persistedState.localApiKeys?.deepseek && !persistedState.localApiKeys?.gemini)
    ) {
      await sztabActions.refreshCloudSecrets();
    }

    const providerLabel =
      persistedState.config.aiProvider === 'deepseek'
        ? `DeepSeek (${persistedState.config.aiModel || 'deepseek-chat'})`
        : persistedState.config.aiProvider === 'gemini'
          ? `Gemini (${persistedState.config.aiModel || 'gemini-2.5-flash'})`
          : persistedState.config.aiProvider === 'live_biegatak'
            ? 'Live BiegaTak + Local Hybrid'
            : 'Deterministic Local Staff';

    emit(undefined, {
      isOrchestrating: true,
      lastMessage: `Convening Head-Coach Director & 3-App Round-Table via ${providerLabel}…`,
    });
    try {
      const activeMemories = mergeDirectorMemoryBanks(
        persistedState.directorMemories ?? [],
        [],
        persistedState.deletedMemoryIds ?? {},
      );

      const proposal = await runDirectorRoundTable(
        persistedState.config,
        persistedState.sessions,
        persistedState.busyBlocks,
        persistedState.localApiKeys,
        fetch,
        {
          directorMemories: activeMemories,
        },
      );
      // Stage extracted memories as opt-in candidates (NEVER auto-save silently)
      const existingFacts = new Set(
        [
          ...activeMemories,
          ...(persistedState.pendingMemoryCandidates ?? []),
        ].map((m) => normalizeMemoryFactKey(m.fact)),
      );
      const newCandidates: PendingMemoryCandidate[] = [];
      for (const m of proposal.extractedMemories ?? []) {
        const factKey = normalizeMemoryFactKey(m.fact);
        if (!factKey || existingFacts.has(factKey)) continue;
        existingFacts.add(factKey);
        newCandidates.push({
          id: m.id,
          source: m.source === 'director' ? 'director' : 'athlete',
          category: m.category,
          fact: m.fact.trim(),
          createdAt: m.createdAt,
        });
      }
      const nextCandidates = [
        ...(persistedState.pendingMemoryCandidates ?? []),
        ...newCandidates,
      ];
      const statusPrefix = proposal.aiUsed
        ? `[AI: ${proposal.aiModelUsed ?? proposal.modeUsed}${proposal.aiLatencyMs ? ` · ${(proposal.aiLatencyMs / 1000).toFixed(1)}s` : ''}] `
        : proposal.aiFallbackReason
          ? `[Fallback: ${proposal.aiFallbackReason}] `
          : '';
      emit(
        {
          ...persistedState,
          stagedProposal: proposal,
          pendingMemoryCandidates: nextCandidates,
        },
        { isOrchestrating: false, lastMessage: `${statusPrefix}${proposal.summary}` },
      );
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Orchestration failed';
      emit(undefined, { isOrchestrating: false, lastMessage: msg });
      throw err;
    }
  },

  async reviseStagedProposal(feedback: string): Promise<OrchestrationProposal> {
    const trimmed = feedback.trim();
    const previousProposedSessions = persistedState.stagedProposal?.proposedSessions;

    emit(
      undefined,
      {
        isOrchestrating: true,
        lastMessage: `Revising proposed plan with your feedback: "${trimmed}"…`,
      },
    );

    if (
      extrasState.cloudStatus.signedIn &&
      (!persistedState.localApiKeys?.deepseek && !persistedState.localApiKeys?.gemini)
    ) {
      await sztabActions.refreshCloudSecrets();
    }

    try {
      const activeMemories = mergeDirectorMemoryBanks(
        persistedState.directorMemories ?? [],
        [],
        persistedState.deletedMemoryIds ?? {},
      );

      const proposal = await runDirectorRoundTable(
        persistedState.config,
        persistedState.sessions,
        persistedState.busyBlocks,
        persistedState.localApiKeys,
        fetch,
        {
          previousProposedSessions,
          revisionFeedback: trimmed,
          directorMemories: activeMemories,
        },
      );
      const existingFacts = new Set(
        [
          ...activeMemories,
          ...(persistedState.pendingMemoryCandidates ?? []),
        ].map((m) => normalizeMemoryFactKey(m.fact)),
      );
      const newCandidates: PendingMemoryCandidate[] = [];
      for (const m of proposal.extractedMemories ?? []) {
        const factKey = normalizeMemoryFactKey(m.fact);
        if (!factKey || existingFacts.has(factKey)) continue;
        existingFacts.add(factKey);
        newCandidates.push({
          id: m.id,
          source: m.source === 'director' ? 'director' : 'athlete',
          category: m.category,
          fact: m.fact.trim(),
          createdAt: m.createdAt,
        });
      }
      const nextCandidates = [
        ...(persistedState.pendingMemoryCandidates ?? []),
        ...newCandidates,
      ];
      const statusPrefix = proposal.aiUsed
        ? `[AI Revised: ${proposal.aiModelUsed ?? proposal.modeUsed}${proposal.aiLatencyMs ? ` · ${(proposal.aiLatencyMs / 1000).toFixed(1)}s` : ''}] `
        : proposal.aiFallbackReason
          ? `[Fallback: ${proposal.aiFallbackReason}] `
          : '';
      emit(
        {
          ...persistedState,
          stagedProposal: proposal,
          pendingMemoryCandidates: nextCandidates,
        },
        { isOrchestrating: false, lastMessage: `${statusPrefix}${proposal.summary}` },
      );
      return proposal;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Plan revision failed';
      emit(undefined, { isOrchestrating: false, lastMessage: msg });
      throw err;
    }
  },

  async approveStagedProposal(): Promise<void> {
    const proposal = persistedState.stagedProposal;
    if (!proposal) return;
    const approvedAt = new Date().toISOString();
    const proposalId =
      proposal.proposalId || `sztab-prop-${persistedState.config.weekStartIso}-${Date.now()}`;
    const committedSessions: SztabSession[] = proposal.proposedSessions.map((s) => ({
      ...s,
      proposalId,
      acceptanceStatus: 'pending',
      decidedAt: approvedAt,
      syncStatus: 'synced',
    }));

    const nextLedger: SztabAcceptanceLedger = {
      ...(persistedState.acceptanceLedger ?? {}),
    };
    for (const s of committedSessions) {
      nextLedger[s.id] = {
        sessionId: s.id,
        proposalId,
        sport: s.sport,
        date: s.date,
        status: 'pending',
        decidedAt: approvedAt,
      };
    }
    writeAcceptanceLedger(nextLedger);

    const nextPersisted: SztabPersistedState = {
      ...persistedState,
      sessions: committedSessions,
      stagedProposal: null,
      activeProposalId: proposalId,
      acceptanceLedger: nextLedger,
      lastApprovedAt: approvedAt,
    };
    writeCrossAppLocalMirrors(nextPersisted);
    writeSharedCalendarSnapshot(nextPersisted, nextLedger);
    emit(
      nextPersisted,
      {
        lastMessage: `Pushed ${committedSessions.length} pending sessions (${proposalId}) to BiegaTak, Fieldwork & CruxLab for acceptance.`,
      },
      { skipCloudSync: true },
    );

    const cloudStatus = await syncSztabToCloud(nextPersisted, {}, { pushToApps: true });
    emit(undefined, { cloudStatus });
  },

  async refreshAcceptanceStatus(options?: { localOnly?: boolean }): Promise<void> {
    const signedIn = options?.localOnly ? false : extrasState.cloudStatus.signedIn;
    const res = await hydrateAcceptanceStatus(persistedState, fetch, { signedIn });
    if (res.changed || Object.keys(res.acceptanceLedger).length > Object.keys(persistedState.acceptanceLedger ?? {}).length) {
      emit(
        {
          ...persistedState,
          acceptanceLedger: res.acceptanceLedger,
          sessions: res.sessions,
        },
        undefined,
        { skipCloudSync: true, preserveUpdatedAt: true },
      );
    }
  },

  async rebalanceAroundSkipped(): Promise<OrchestrationProposal | null> {
    const skipped = persistedState.sessions.filter((s) => s.acceptanceStatus === 'rejected');
    if (skipped.length === 0) return null;
    const skippedSummary = skipped
      .map((s) => `${s.sport} (${s.title}) on ${s.date}`)
      .join(', ');
    return sztabActions.reviseStagedProposal(
      `Rebalance schedule around skipped/rejected sessions: ${skippedSummary}.`,
    );
  },

  discardStagedProposal() {
    emit(
      { ...persistedState, stagedProposal: null },
      { lastMessage: 'Staged proposal rejected — previous committed calendar restored.' },
    );
  },

  moveSession(
    sessionId: string,
    targetDate: string,
    targetSlot: TimeSlot,
    targetStartTime?: string,
  ) {
    const staged = persistedState.stagedProposal;
    const isStagedSession =
      Boolean(staged) && staged!.proposedSessions.some((s) => s.id === sessionId);

    const sourceSessions = isStagedSession ? staged!.proposedSessions : persistedState.sessions;
    const result = validateSessionMove(
      sourceSessions,
      sessionId,
      targetDate,
      targetSlot,
      persistedState.busyBlocks,
      targetStartTime,
    );
    const msg = result.isSafe
      ? 'Session rescheduled cleanly (0 critical interferences).'
      : `Rescheduled with ${result.criticalEdges.length} critical interference(s) and ${result.busyConflicts.length} calendar conflict(s).`;

    if (isStagedSession && staged) {
      emit(
        {
          ...persistedState,
          stagedProposal: {
            ...staged,
            proposedSessions: result.updatedSessions,
            edges: result.edges,
          },
        },
        { lastMessage: msg },
      );
    } else {
      emit(
        { ...persistedState, sessions: result.updatedSessions },
        { lastMessage: msg },
      );
    }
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
    ensureUnloadFlushHooks();
    const hydrateSignedInUser = () => {
      if (cloudSyncInFlight) return cloudSyncInFlight;
      cloudSyncInFlight = (async () => {
        try {
          await sztabActions.pullCloudNow();
          await sztabActions.refreshCloudSecrets();
          const cleaned = mergeDirectorMemoryBanks(
            persistedState.directorMemories ?? [],
            [],
            persistedState.deletedMemoryIds ?? {},
          );
          if (cleaned.length !== (persistedState.directorMemories ?? []).length) {
            writeSharedMemoriesMirror(cleaned);
            emit({ ...persistedState, directorMemories: cleaned }, undefined, {
              skipCloudSync: true,
              preserveUpdatedAt: true,
            });
          }
          void sztabActions.refreshAcceptanceStatus();
        } finally {
          cloudSyncInFlight = null;
        }
      })();
      return cloudSyncInFlight;
    };

    const user = await initCloudIdentity((nextUser) => {
      if (!nextUser) {
        emit(undefined, {
          cloudStatus: { signedIn: false, mode: 'demo_snapshot' },
          cloudSecretsLoaded: [],
        });
      } else if (!signInHydrationInFlight) {
        void hydrateSignedInUser();
      }
    });
    if (user) {
      await hydrateSignedInUser();
    } else {
      const cleaned = mergeDirectorMemoryBanks(
        persistedState.directorMemories ?? [],
        [],
        persistedState.deletedMemoryIds ?? {},
      );
      if (cleaned.length !== (persistedState.directorMemories ?? []).length) {
        writeSharedMemoriesMirror(cleaned);
        emit({ ...persistedState, directorMemories: cleaned }, undefined, {
          skipCloudSync: true,
          preserveUpdatedAt: true,
        });
      }
      void sztabActions.refreshIntervalsEvents();
      void sztabActions.refreshAcceptanceStatus({ localOnly: true });
    }
  },

  async signInCloud(email: string, password: string) {
    signInHydrationInFlight = true;
    try {
      const user = await signInCloudWithEmail(email, password);
      emit(undefined, {
        cloudStatus: { signedIn: true, userEmail: user.email, mode: 'cloud' },
        lastMessage: `Signed in as ${user.email || 'cloud user'}. Syncing & loading cloud secrets…`,
      });
      if (cloudSyncInFlight) {
        await cloudSyncInFlight;
      }
      await sztabActions.pullCloudNow();
      const loaded = await sztabActions.refreshCloudSecrets();
      await sztabActions.syncCloudNow();
      await sztabActions.refreshAcceptanceStatus();
      if (loaded.length > 0) {
        emit(undefined, {
          lastMessage: `Signed in as ${user.email || 'cloud user'}. Hydrated ${loaded.length} secret(s) from Cloud Vault.`,
        });
      }
    } finally {
      signInHydrationInFlight = false;
    }
  },

  async signOutCloud() {
    await signOutCloudSession();
    emit(undefined, {
      cloudStatus: { signedIn: false, mode: 'demo_snapshot' },
      cloudSecretsLoaded: [],
      lastMessage: 'Signed out of cloud sync (local/demo mode).',
    });
  },

  async syncCloudNow() {
    if (cloudSyncTimer) {
      clearTimeout(cloudSyncTimer);
      cloudSyncTimer = null;
    }
    const pulled = await pullSztabFromCloud({}, persistedState);
    emit(
      pulled.state,
      { cloudStatus: pulled.status },
      { skipCloudSync: true, preserveUpdatedAt: true },
    );
    const cloudStatus = await syncSztabToCloud(
      persistedState,
      {},
      { pushToApps: true, onMergedState: applyMergedCloudState },
    );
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
    const { state, status, needsPush } = await pullSztabFromCloud({}, persistedState);
    emit(
      state,
      {
        cloudStatus: status,
        ...(status.error ? { lastMessage: `Cloud pull error: ${status.error}` } : {}),
      },
      { skipCloudSync: true, preserveUpdatedAt: true },
    );
    if (needsPush && status.signedIn) {
      scheduleCloudSync();
    }
  },

  setGCalToken(gcalAccessToken: string | null, expiresInSec = 3600) {
    emit(undefined, {
      gcalAccessToken,
      gcalTokenExpiresAt: gcalAccessToken ? Date.now() + expiresInSec * 1000 : null,
    });
  },

  disconnectGoogleCalendar() {
    emit(undefined, {
      gcalAccessToken: null,
      gcalTokenExpiresAt: null,
      lastMessage: 'Disconnected Google Calendar session.',
    });
  },

  async connectGoogleCalendar(): Promise<string> {
    if (
      extrasState.cloudStatus.signedIn &&
      !persistedState.localApiKeys?.gcalClientId
    ) {
      await sztabActions.refreshCloudSecrets();
    }
    const clientId = persistedState.localApiKeys?.gcalClientId?.trim() || '';
    if (!clientId) {
      const msg =
        'Google OAuth Client ID is not configured. Add it in Command -> Cloud Vault & API Keys or use Download .ics.';
      emit(undefined, { lastMessage: msg });
      throw new Error(msg);
    }
    try {
      const { accessToken, expiresIn } = await requestGoogleCalendarToken(clientId);
      emit(undefined, {
        gcalAccessToken: accessToken,
        gcalTokenExpiresAt: Date.now() + expiresIn * 1000,
        lastMessage: 'Connected Google Calendar — reading busy slots…',
      });
      await sztabActions.fetchGCalBusySlots();
      return accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Calendar authorization failed';
      emit(undefined, { lastMessage: `Google Calendar auth error: ${msg}` });
      throw err;
    }
  },

  async fetchGCalBusySlots() {
    const isExpired =
      extrasState.gcalTokenExpiresAt !== null && Date.now() >= extrasState.gcalTokenExpiresAt;
    const token = !isExpired ? extrasState.gcalAccessToken : null;
    if (!token) {
      emit(undefined, {
        lastMessage: 'Connect Google Calendar first (or keeping demo busy blocks).',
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
    const isExpired =
      extrasState.gcalTokenExpiresAt !== null && Date.now() >= extrasState.gcalTokenExpiresAt;
    let token = !isExpired ? extrasState.gcalAccessToken : null;
    if (!token) {
      token = await sztabActions.connectGoogleCalendar();
    }
    const calId =
      persistedState.config.gcalCalendarId ?? (await ensureSztabCalendar(token));
    const res = await syncPlanToGoogleCalendar(
      token,
      calId,
      persistedState.sessions,
      persistedState.config.weekStartIso,
    );
    const nextSessions = persistedState.sessions.map((s) =>
      res.eventIds[s.id]
        ? { ...s, gcalEventId: res.eventIds[s.id], syncStatus: 'synced' as const }
        : s,
    );
    emit(
      {
        ...persistedState,
        sessions: nextSessions,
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
