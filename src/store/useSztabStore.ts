import { useSyncExternalStore } from 'react';
import { runActiveAnalysis } from '../engine/activeAnalysis.ts';
import {
  askReadOnlyAnalyst,
  WEEKLY_EXECUTIVE_BRIEFING_PROMPT,
} from '../engine/aiAnalyst.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../engine/whatIf.ts';
import {
  createDemoSnapshot,
  getMondayIso,
  initCloudIdentity,
  loadReadOnlyLiveSnapshot,
  signInCloudWithEmail,
  signOutCloudSession,
} from '../integrations/readOnlyLoader.ts';
import type {
  ActiveAnalysisReport,
  AiProviderMode,
  AnalystMessage,
  DashboardTab,
  ReadOnlyLiveSnapshot,
  SportId,
  SztabDashboardPrefs,
  UnifiedSession,
  WhatIfComparison,
  WhatIfScenario,
} from '../types/sztab.ts';

export const SZTAB_PREFS_STORAGE_KEY = 'sztab_dashboard_prefs_v1';

const DEFAULT_PREFS: SztabDashboardPrefs = {
  aiProvider: 'local',
  aiModel: 'deterministic-v1',
};

function loadPrefs(): SztabDashboardPrefs {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return DEFAULT_PREFS;
  }
  try {
    const raw = localStorage.getItem(SZTAB_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<SztabDashboardPrefs>;
    return {
      aiProvider:
        parsed.aiProvider === 'gemini' || parsed.aiProvider === 'deepseek'
          ? parsed.aiProvider
          : 'local',
      aiModel: typeof parsed.aiModel === 'string' && parsed.aiModel.trim()
        ? parsed.aiModel.trim()
        : 'deterministic-v1',
      localGeminiKey:
        typeof parsed.localGeminiKey === 'string' ? parsed.localGeminiKey : undefined,
      localDeepseekKey:
        typeof parsed.localDeepseekKey === 'string' ? parsed.localDeepseekKey : undefined,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: SztabDashboardPrefs) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SZTAB_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export interface SztabReadOnlyStoreState {
  snapshot: ReadOnlyLiveSnapshot;
  analysis: ActiveAnalysisReport;
  activeTab: DashboardTab;
  sportFilter: SportId | 'all';
  intelAppFilter: SportId | 'all';
  intelSearch: string;
  analystMessages: AnalystMessage[];
  analystLoading: boolean;
  whatIfComparisons: WhatIfComparison[];
  prefs: SztabDashboardPrefs;
  loading: boolean;
  lastError: string | null;
}

const listeners = new Set<() => void>();

const initialSnapshot = createDemoSnapshot(getMondayIso());
const initialAnalysis = runActiveAnalysis(initialSnapshot);

let state: SztabReadOnlyStoreState = {
  snapshot: initialSnapshot,
  analysis: initialAnalysis,
  activeTab: 'overview',
  sportFilter: 'all',
  intelAppFilter: 'all',
  intelSearch: '',
  analystMessages: [],
  analystLoading: false,
  whatIfComparisons: [],
  prefs: loadPrefs(),
  loading: false,
  lastError: null,
};

function emit(patch: Partial<SztabReadOnlyStoreState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) {
    listener();
  }
}

let refreshInFlight: Promise<void> | null = null;

export const sztabActions = {
  async initReadOnlyHub() {
    await initCloudIdentity((user) => {
      if (user) {
        void sztabActions.refreshLiveData();
      } else {
        const demo = createDemoSnapshot(state.snapshot.weekStartIso);
        emit({
          snapshot: demo,
          analysis: runActiveAnalysis(demo),
          whatIfComparisons: [],
          lastError: null,
        });
      }
    });
    await sztabActions.refreshLiveData();
  },

  async refreshLiveData() {
    if (refreshInFlight) return refreshInFlight;
    emit({ loading: true, lastError: null });
    refreshInFlight = (async () => {
      try {
        const nextSnapshot = await loadReadOnlyLiveSnapshot({
          weekStartIso: state.snapshot.weekStartIso,
        });
        const nextAnalysis = runActiveAnalysis(nextSnapshot);
        emit({
          snapshot: nextSnapshot,
          analysis: nextAnalysis,
          whatIfComparisons: [],
          loading: false,
        });
      } catch (err) {
        emit({
          loading: false,
          lastError: err instanceof Error ? err.message : 'Failed to load live data',
        });
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  },

  async signIn(email: string, password: string) {
    await signInCloudWithEmail(email, password);
    await sztabActions.refreshLiveData();
  },

  async signOut() {
    await signOutCloudSession();
    const demo = createDemoSnapshot(state.snapshot.weekStartIso);
    emit({
      snapshot: demo,
      analysis: runActiveAnalysis(demo),
      whatIfComparisons: [],
      lastError: null,
    });
  },

  setWeekStartIso(weekStartIso: string) {
    const updatedSnapshot: ReadOnlyLiveSnapshot = {
      ...state.snapshot,
      weekStartIso,
      config: {
        ...state.snapshot.config,
        weekStartIso,
      },
    };
    if (!updatedSnapshot.cloudStatus.signedIn) {
      const demo = createDemoSnapshot(weekStartIso);
      emit({
        snapshot: demo,
        analysis: runActiveAnalysis(demo),
        whatIfComparisons: [],
      });
      return;
    }
    emit({
      snapshot: updatedSnapshot,
      analysis: runActiveAnalysis(updatedSnapshot),
      whatIfComparisons: [],
    });
  },

  setActiveTab(activeTab: DashboardTab) {
    emit({ activeTab });
  },

  setSportFilter(sportFilter: SportId | 'all') {
    emit({ sportFilter });
  },

  setIntelAppFilter(intelAppFilter: SportId | 'all') {
    emit({ intelAppFilter });
  },

  setIntelSearch(intelSearch: string) {
    emit({ intelSearch });
  },

  setPrefs(patch: Partial<SztabDashboardPrefs>) {
    const nextPrefs = { ...state.prefs, ...patch };
    savePrefs(nextPrefs);
    emit({ prefs: nextPrefs });
  },

  runWhatIf(scenario: WhatIfScenario) {
    const weekSessions = state.snapshot.sessions.filter(
      (s) =>
        s.date >= state.snapshot.weekStartIso &&
        s.date <=
          new Date(
            new Date(`${state.snapshot.weekStartIso}T00:00:00Z`).getTime() +
              6 * 86_400_000,
          )
            .toISOString()
            .slice(0, 10),
    );
    const { comparison } = compareWhatIfScenario(
      weekSessions,
      state.snapshot.config,
      state.snapshot.historicalLoad,
      scenario,
      (cfg): UnifiedSession[] =>
        weekSessions.filter((s) => cfg.sportDirectives[s.sport]?.included !== false),
    );
    const filtered = state.whatIfComparisons.filter(
      (c) => c.scenarioId !== comparison.scenarioId,
    );
    emit({ whatIfComparisons: [...filtered, comparison] });
  },

  async askAnalyst(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;
    const userMsg: AnalystMessage = {
      id: `msg-user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    emit({
      analystMessages: [...state.analystMessages, userMsg],
      analystLoading: true,
    });

    const provider: AiProviderMode = state.prefs.aiProvider;
    const apiKey =
      provider === 'gemini'
        ? state.snapshot.hydratedSecrets.gemini || state.prefs.localGeminiKey
        : provider === 'deepseek'
          ? state.snapshot.hydratedSecrets.deepseek || state.prefs.localDeepseekKey
          : undefined;

    const reply = await askReadOnlyAnalyst({
      question: trimmed,
      snapshot: state.snapshot,
      analysis: state.analysis,
      provider,
      model: state.prefs.aiModel,
      apiKey,
    });

    const assistantMsg: AnalystMessage = {
      id: `msg-assistant-${Date.now()}`,
      role: 'assistant',
      content: reply.content,
      createdAt: new Date().toISOString(),
      providerUsed: reply.providerUsed,
      modelUsed: reply.modelUsed,
    };

    emit({
      analystMessages: [...state.analystMessages, assistantMsg],
      analystLoading: false,
    });
  },

  async generateWeeklyBriefing() {
    await sztabActions.askAnalyst(WEEKLY_EXECUTIVE_BRIEFING_PROMPT);
  },

  clearAnalystChat() {
    emit({ analystMessages: [] });
  },
};

export function useSztabStore(): SztabReadOnlyStoreState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

export { DEFAULT_WHAT_IF_SCENARIOS };
