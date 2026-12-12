import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Brain,
  Calendar,
  Cloud,
  CloudOff,
  FileBarChart2,
  Home,
  LogOut,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { AgentRoundTable } from './components/AgentRoundTable';
import { CommandDeck } from './components/CommandDeck';
import { MemoryBank } from './components/MemoryBank';
import { ReportsCenter } from './components/ReportsCenter';
import { TelemetryLab } from './components/TelemetryLab';
import { ThemeToggle } from './components/ThemeToggle';
import { UnifiedCalendar } from './components/UnifiedCalendar';
import { SPORT_IDS } from './components/sportMeta';
import {
  exportToCsv,
  exportToIcs,
  exportToIntervalsIcu,
  exportToJson,
  exportToMarkdown,
} from './engine/exporters';
import { DEFAULT_WHAT_IF_SCENARIOS } from './engine/whatIf';
import { storeBrowserPasswordCredential } from './integrations/cloudSync';
import { sztabActions, useSztabStore } from './store/useSztabStore';
import type { GCalSyncDiff, OrchestrationConfig, WhatIfScenario } from './types/sztab';

type TabId = 'command' | 'calendar' | 'roundtable' | 'memory' | 'telemetry' | 'reports';

declare const __APP_VERSION__: string | undefined;
declare const __APP_GIT_DATE__: string | null | undefined;

const VALID_TABS = new Set<TabId>([
  'command',
  'calendar',
  'roundtable',
  'memory',
  'telemetry',
  'reports',
]);

function parseTabFromHash(hash: string): TabId {
  const slug = hash
    .replace(/^#\/?/, '')
    .split(/[?/]/)[0]
    ?.trim()
    .toLowerCase() as TabId | undefined;
  return slug && VALID_TABS.has(slug) ? slug : 'command';
}

function readInitialAppMeta(): { version: string; gitUpdatedAt: string | null } {
  const version =
    typeof __APP_VERSION__ !== 'undefined' && typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
      ? __APP_VERSION__.trim()
      : '0.1.0';
  const rawDate =
    typeof __APP_GIT_DATE__ !== 'undefined' && typeof __APP_GIT_DATE__ === 'string'
      ? __APP_GIT_DATE__.trim()
      : '';
  const gitUpdatedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  return { version, gitUpdatedAt };
}

const TABS: Array<{ id: TabId; label: string; icon: typeof SlidersHorizontal }> = [
  { id: 'command', label: 'Command & Priorities', icon: SlidersHorizontal },
  { id: 'calendar', label: 'Calendar & Causal Arcs', icon: Calendar },
  { id: 'roundtable', label: 'Agent Round-Table', icon: Bot },
  { id: 'memory', label: 'Memory Bank', icon: Brain },
  { id: 'telemetry', label: 'Load & Relationships', icon: Activity },
  { id: 'reports', label: 'Reports & Exports', icon: FileBarChart2 },
];

export default function App() {
  const store = useSztabStore();
  const [activeTab, setActiveTabState] = useState<TabId>(() =>
    typeof window !== 'undefined' ? parseTabFromHash(window.location.hash) : 'command',
  );
  const [appMeta, setAppMeta] = useState<{ version: string; gitUpdatedAt: string | null }>(
    readInitialAppMeta,
  );
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(
    DEFAULT_WHAT_IF_SCENARIOS[0].id,
  );
  const [gcalSyncing, setGcalSyncing] = useState(false);
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const authDialogRef = useRef<HTMLDialogElement | null>(null);

  const setActiveTab = (nextTab: TabId) => {
    setActiveTabState(nextTab);
    if (typeof window !== 'undefined') {
      const targetHash = `#${nextTab}`;
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHashChange = () => {
      setActiveTabState(parseTabFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Refresh version & git update date from host manifest when available (never clobbering a valid build-time date with null)
  useEffect(() => {
    if (typeof fetch !== 'function') return;
    let cancelled = false;
    fetch('/shared/app-versions.json', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { apps?: Record<string, { version?: string; gitUpdatedAt?: string | null }> } | null) => {
        if (cancelled) return;
        const entry = data?.apps?.sztab;
        if (!entry) return;
        setAppMeta((prev) => ({
          version:
            typeof entry.version === 'string' && entry.version.trim()
              ? entry.version.trim()
              : prev.version,
          gitUpdatedAt:
            typeof entry.gitUpdatedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.gitUpdatedAt.trim())
              ? entry.gitUpdatedAt.trim()
              : prev.gitUpdatedAt,
        }));
      })
      .catch(() => {
        // Keep build-time metadata cleanly
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Hydrate existing PAWEL-DOS / Netlify Identity session on startup
  useEffect(() => {
    void sztabActions.initCloudSync();
  }, []);

  useEffect(() => {
    const dlg = authDialogRef.current;
    if (!dlg) return;
    if (authDialogOpen && !dlg.open) {
      dlg.showModal();
    } else if (!authDialogOpen && dlg.open) {
      dlg.close();
    }
  }, [authDialogOpen]);

  // Ensure initial What-If comparison is populated
  const { whatIfComparisons, runWhatIf } = store;
  useEffect(() => {
    const scenario =
      DEFAULT_WHAT_IF_SCENARIOS.find((s) => s.id === selectedScenarioId) ??
      DEFAULT_WHAT_IF_SCENARIOS[0];
    if (
      scenario &&
      !whatIfComparisons.some((c) => c.scenarioId === scenario.id)
    ) {
      runWhatIf(scenario);
    }
  }, [selectedScenarioId, whatIfComparisons, runWhatIf]);

  const versionLabel = `v${appMeta.version} · ${
    appMeta.gitUpdatedAt ? `updated ${appMeta.gitUpdatedAt}` : 'git date unavailable'
  }`;

  const gcalDiff: GCalSyncDiff = useMemo(
    () => ({
      toCreate: store.activeSessions.filter((s) => !s.gcalEventId),
      toUpdate: store.activeSessions.filter(
        (s) => Boolean(s.gcalEventId) && s.syncStatus !== 'synced',
      ),
      toDeleteIds: [],
      conflicts: store.busyConflicts,
    }),
    [store.activeSessions, store.busyConflicts],
  );

  const activeWhatIf =
    store.whatIfComparisons.find((c) => c.scenarioId === selectedScenarioId) ??
    store.whatIfComparisons[0] ??
    null;

  const criticalInterferences = store.edges.filter(
    (e) => e.kind === 'interference' && e.severity === 'critical',
  ).length;

  const weekDates = useMemo(
    () => store.config.availability.map((a) => a.date),
    [store.config.availability],
  );

  const handleRunRoundTable = async () => {
    await store.runRoundTable();
    setActiveTab('calendar');
  };

  const handleUpdateConfig = (patch: Partial<OrchestrationConfig>) => {
    if (patch.aiProvider !== undefined || patch.aiModel !== undefined) {
      store.setAiProvider(
        patch.aiProvider ?? store.config.aiProvider,
        patch.aiModel ?? store.config.aiModel,
      );
    }
    if (patch.gcalSyncEnabled !== undefined && patch.gcalSyncEnabled) {
      store.fetchGCalBusySlots();
    }
  };

  const handleApplyScenario = (scenario: WhatIfScenario) => {
    const patch = scenario.configPatch;
    if (patch.sportDirectives) {
      for (const sport of SPORT_IDS) {
        const sp = patch.sportDirectives[sport];
        if (sp) store.updateSportDirective(sport, sp);
      }
    }
    if (patch.fieldworkSubFocus) {
      store.setFieldworkSubFocus(patch.fieldworkSubFocus);
    }
    if (
      patch.doubleDayAllowed !== undefined &&
      patch.doubleDayAllowed !== store.config.doubleDayAllowed
    ) {
      store.toggleDoubleDayAllowed();
    }
    setActiveTab('command');
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveTab(TABS[(idx + 1) % TABS.length].id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length].id);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Kinetic Command Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <a
              href="/"
              title="Back to PAWEL-DOS"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
            >
              <Home className="h-4 w-4" aria-hidden="true" />
            </a>
            <div className="flex items-center gap-2.5">
              <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950 shadow-xs">
                <Shield className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="font-display text-base sm:text-lg font-bold tracking-tight text-[var(--text-primary)]">
                    SZTAB
                  </h1>
                  <span className="hidden sm:inline-block rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 font-mono-num text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                    Kinetic Command Staff
                  </span>
                  <span className="hidden lg:inline-block rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-1.5 py-0.5 font-mono-num text-[10px] text-[var(--text-muted)]">
                    {versionLabel}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)]">
                  BiegaTak · Fieldwork · CruxLab Orchestrator
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Quick Telemetry Pills */}
            <div className="hidden md:flex items-center gap-2 mr-1">
              <span className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1 font-mono-num text-xs text-[var(--text-secondary)]">
                {store.report.totalPlannedHours.toFixed(1)}h ·{' '}
                {Math.round(store.report.totalPlannedTss)} TSS
              </span>
              {criticalInterferences > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('calendar')}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/12 px-2.5 py-1 font-mono-num text-xs font-semibold text-rose-600 dark:text-rose-300 cursor-pointer"
                >
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  {criticalInterferences} Conflict{criticalInterferences > 1 ? 's' : ''}
                </button>
              )}
            </div>

            {/* Cloud Sync Status */}
            <button
              type="button"
              onClick={() => {
                if (store.cloudStatus.signedIn) {
                  void store.syncCloudNow();
                } else {
                  setAuthError(null);
                  setAuthPassword('');
                  setAuthDialogOpen(true);
                }
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium cursor-pointer ${
                store.cloudStatus.error
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
              title={
                store.cloudStatus.error
                  ? `Cloud sync error: ${store.cloudStatus.error}`
                  : store.cloudStatus.signedIn
                    ? `Signed in as ${store.cloudStatus.userEmail || 'cloud user'} — click to sync now`
                    : 'Not signed in — click to sign in to PAWEL-DOS Cloud Sync'
              }
            >
              {store.cloudStatus.signedIn ? (
                <Cloud className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
              ) : (
                <CloudOff className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">
                {store.cloudStatus.error
                  ? 'Sync Error'
                  : store.cloudStatus.signedIn
                    ? 'Cloud Synced'
                    : 'Sign In / Sync'}
              </span>
            </button>
            {store.cloudStatus.signedIn && (
              <button
                type="button"
                onClick={() => {
                  setAuthPassword('');
                  void store.signOutCloud();
                }}
                title={`Sign out (${store.cloudStatus.userEmail || 'cloud'})`}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={() => store.resetToDemo()}
              title="Reset to fresh demo microcycle"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>

            <ThemeToggle />
          </div>
        </div>

        {/* Single-Row Accessible Tablist */}
        <nav
          aria-label="SZTAB command sections"
          className="mx-auto max-w-[1440px] px-4 sm:px-6 border-t border-[var(--border-subtle)]"
        >
          <div
            role="tablist"
            aria-label="SZTAB Views"
            onKeyDown={handleTabKeyDown}
            className="flex items-center gap-1 overflow-x-auto"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`tab-${tab.id}`}
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`sztab-tab inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    selected
                      ? 'text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {tab.id === 'calendar' && store.stagedProposal && (
                    <span className="rounded-full bg-emerald-500 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-white">
                      Review
                    </span>
                  )}
                  {tab.id === 'roundtable' && store.stagedProposal && (
                    <span className="rounded-full bg-sky-500 px-1.5 py-0.5 font-mono-num text-[10px] font-bold text-white">
                      Staged
                    </span>
                  )}
                  {tab.id === 'memory' && store.directorMemories.length > 0 && (
                    <span className="rounded-full bg-[var(--bg-surface-muted)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-[var(--text-secondary)]">
                      {store.directorMemories.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </header>

      {/* Status Toast Banner */}
      {store.lastMessage && (
        <div className="mx-auto w-full max-w-[1440px] px-4 sm:px-6 pt-3 no-print">
          <div
            role="status"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs text-[var(--text-secondary)] flex items-center justify-between gap-2"
          >
            <span>{store.lastMessage}</span>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 sm:px-6 py-5">
        {activeTab === 'command' && (
          <div role="tabpanel" aria-labelledby="tab-command">
            <CommandDeck
              config={store.config}
              localApiKeys={store.localApiKeys}
              cloudSignedIn={store.cloudStatus.signedIn}
              cloudSecretsLoaded={store.cloudSecretsLoaded}
              gcalConnected={Boolean(store.gcalAccessToken)}
              isNegotiating={store.isOrchestrating}
              memoryCount={store.directorMemories.length}
              pinnedMemoryCount={store.directorMemories.filter((m) => m.pinned).length}
              onOpenMemoryBank={() => setActiveTab('memory')}
              onUpdateSportDirective={(sport, patch) =>
                store.updateSportDirective(sport, patch)
              }
              onMoveTrackOrder={(trackId, dir) => store.moveTrackOrder(trackId, dir)}
              onToggleTrackEnabled={(trackId) => store.toggleTrackEnabled(trackId)}
              onUpdateTrackConfig={(trackId, patch) => store.updateTrackConfig(trackId, patch)}
              onSetFieldworkSubFocus={(focus) => store.setFieldworkSubFocus(focus)}
              onSetDoubleDayAllowed={(allowed) => {
                if (allowed !== store.config.doubleDayAllowed) {
                  store.toggleDoubleDayAllowed();
                }
              }}
              onSetMaxSessionsPerDay={(max) => store.setMaxSessionsPerDay(max)}
              onUpdateAvailability={(date, patch) =>
                store.updateDayAvailability(date, patch)
              }
              onAddTargetEvent={(ev) =>
                store.addTargetEvent({
                  ...ev,
                  id: `ev-${Date.now().toString(36)}`,
                })
              }
              onRemoveTargetEvent={(id) => store.removeTargetEvent(id)}
              onUpdateConfig={handleUpdateConfig}
              onSetDirectorPrompt={(text) => store.setDirectorPrompt(text)}
              onUpdateApiKeys={(patch) => {
                (Object.keys(patch) as Array<keyof typeof patch>).forEach((k) => {
                  const val = patch[k];
                  if (val !== undefined) store.setLocalApiKey(k, val);
                });
              }}
              onRefreshCloudSecrets={() => store.refreshCloudSecrets()}
              onSaveCloudSecrets={() => store.saveSecretsToCloud()}
              onConnectGCal={async () => {
                setGcalSyncing(true);
                try {
                  await store.connectGoogleCalendar();
                } catch {
                  // surfaced via store.lastMessage
                } finally {
                  setGcalSyncing(false);
                }
              }}
              onDisconnectGCal={() => store.disconnectGoogleCalendar()}
              onRunRoundTable={handleRunRoundTable}
            />
          </div>
        )}

        {activeTab === 'calendar' && (
          <div role="tabpanel" aria-labelledby="tab-calendar">
            <UnifiedCalendar
              weekStartIso={store.config.weekStartIso}
              sessions={store.activeSessions}
              edges={store.edges}
              busyBlocks={store.busyBlocks}
              availability={store.config.availability}
              gcalDiff={gcalDiff}
              gcalSyncing={gcalSyncing}
              gcalConnected={Boolean(store.gcalAccessToken)}
              gcalClientIdConfigured={Boolean(store.localApiKeys?.gcalClientId)}
              gcalLastSyncAt={store.gcalLastSyncAt}
              stagedProposal={store.stagedProposal}
              acceptanceLedger={store.acceptanceLedger}
              isNegotiating={store.isOrchestrating}
              onRebalanceAroundSkipped={() => void store.rebalanceAroundSkipped()}
              intervalsEvents={store.intervalsEvents}
              intervalsEventsLoading={store.intervalsEventsLoading}
              onRefreshIntervalsEvents={() => void store.refreshIntervalsEvents()}
              onMoveSession={(id, date, slot) => store.moveSession(id, date, slot)}
              onApproveProposal={() => void store.approveStagedProposal()}
              onDiscardProposal={() => store.discardStagedProposal()}
              onReviseProposal={async (feedback) => {
                await store.reviseStagedProposal(feedback);
              }}
              onViewNegotiation={() => setActiveTab('roundtable')}
              onConnectGCal={async () => {
                setGcalSyncing(true);
                try {
                  await store.connectGoogleCalendar();
                } catch {
                  // surfaced via store.lastMessage
                } finally {
                  setGcalSyncing(false);
                }
              }}
              onDisconnectGCal={() => store.disconnectGoogleCalendar()}
              onReadGCalBusy={async () => {
                setGcalSyncing(true);
                try {
                  await store.fetchGCalBusySlots();
                } finally {
                  setGcalSyncing(false);
                }
              }}
              onSyncGCal={async () => {
                setGcalSyncing(true);
                try {
                  await store.pushToGoogleCalendar();
                } catch {
                  // surfaced via store.lastMessage
                } finally {
                  setGcalSyncing(false);
                }
              }}
              onDownloadIcs={() => {
                const ics = exportToIcs(store.activeSessions);
                const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `sztab-week-${store.config.weekStartIso}.ics`;
                a.click();
                URL.revokeObjectURL(url);
              }}
            />
          </div>
        )}

        {activeTab === 'roundtable' && (
          <div role="tabpanel" aria-labelledby="tab-roundtable">
            <AgentRoundTable
              sessions={store.activeSessions}
              weekDates={weekDates}
              stagedProposal={store.stagedProposal}
              acceptanceLedger={store.acceptanceLedger}
              pendingMemoryCandidates={store.pendingMemoryCandidates}
              isNegotiating={store.isOrchestrating}
              onRebalanceAroundSkipped={() => void store.rebalanceAroundSkipped()}
              onConfirmPendingMemory={(id, fact) => store.confirmPendingMemory(id, fact)}
              onDismissPendingMemory={(id) => store.dismissPendingMemory(id)}
              directorPrompt={store.config.directorPrompt}
              onSetDirectorPrompt={(text) => store.setDirectorPrompt(text)}
              onRunRoundTable={() => void store.runRoundTable()}
              onApproveProposal={() => void store.approveStagedProposal()}
              onDiscardProposal={() => store.discardStagedProposal()}
              onReviseProposal={async (feedback) => {
                await store.reviseStagedProposal(feedback);
              }}
              onReviewInCalendar={() => setActiveTab('calendar')}
              onLifeHappened={(ev) => {
                store.triggerLifeHappened(ev);
              }}
            />
          </div>
        )}

        {activeTab === 'memory' && (
          <div role="tabpanel" aria-labelledby="tab-memory">
            <MemoryBank
              memories={store.directorMemories}
              pendingCandidates={store.pendingMemoryCandidates}
              syncing={store.memoriesSyncing}
              onAddMemory={(input) => store.addDirectorMemory(input)}
              onUpdateMemory={(id, patch) => store.updateDirectorMemory(id, patch)}
              onDeleteMemory={(id) => store.deleteDirectorMemory(id)}
              onConfirmCandidate={(id, fact) => store.confirmPendingMemory(id, fact)}
              onDismissCandidate={(id) => store.dismissPendingMemory(id)}
              onSyncCoachMemories={() => store.syncCoachMemories()}
            />
          </div>
        )}

        {activeTab === 'telemetry' && (
          <div role="tabpanel" aria-labelledby="tab-telemetry">
            <TelemetryLab
              config={store.config}
              sessions={store.activeSessions}
              edges={store.edges}
              loadForecast={store.forecast}
              scenarios={DEFAULT_WHAT_IF_SCENARIOS}
              selectedScenarioId={selectedScenarioId}
              whatIfComparison={activeWhatIf}
              onSelectScenario={(id) => {
                setSelectedScenarioId(id);
                const sc = DEFAULT_WHAT_IF_SCENARIOS.find((s) => s.id === id);
                if (sc) store.runWhatIf(sc);
              }}
              onApplyScenario={handleApplyScenario}
            />
          </div>
        )}

        {activeTab === 'reports' && (
          <div role="tabpanel" aria-labelledby="tab-reports">
            <ReportsCenter
              report={store.report}
              sessions={store.activeSessions}
              onExportMarkdown={() => exportToMarkdown(store.activeSessions, store.report)}
              onExportIcs={() => exportToIcs(store.activeSessions)}
              onExportJson={() =>
                exportToJson(store.activeSessions, store.config, store.report)
              }
              onExportCsv={() => exportToCsv(store.activeSessions)}
              onExportIntervalsSteps={() =>
                exportToIntervalsIcu(store.activeSessions).textSummary ||
                'No BiegaTak running sessions in current plan.'
              }
            />
          </div>
        )}
      </main>

      <footer className="mx-auto w-full max-w-[1440px] px-4 sm:px-6 pb-4 pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 text-[11px] text-[var(--text-muted)] no-print">
        <span>SZTAB · Multi-Sport Training Orchestrator</span>
        <span data-testid="app-version-meta" className="font-mono-num">
          {versionLabel}
        </span>
      </footer>

      <dialog
        ref={authDialogRef}
        onCancel={() => setAuthDialogOpen(false)}
        aria-labelledby="sztab-auth-title"
        className="m-auto w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-[var(--text-primary)] shadow-2xl backdrop:bg-slate-950/60"
      >
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 id="sztab-auth-title" className="font-display text-base font-bold">
            PAWEL-DOS Cloud Sync
          </h2>
          <button
            type="button"
            onClick={() => setAuthDialogOpen(false)}
            aria-label="Close sign-in dialog"
            className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p className="text-xs text-[var(--text-secondary)] mb-4">
          Sign in with your PAWEL-DOS / Netlify Identity account to sync SZTAB plans, coach notes,
          and encrypted API keys across BiegaTak, Fieldwork, and CruxLab.
        </p>
        <form
          method="post"
          action="/sztab/login"
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setAuthSubmitting(true);
            setAuthError(null);
            try {
              await store.signInCloud(authEmail, authPassword);
              await storeBrowserPasswordCredential({
                id: authEmail.trim(),
                password: authPassword,
                name: authEmail.trim(),
              });
              setAuthDialogOpen(false);
            } catch (err) {
              setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
            } finally {
              setAuthSubmitting(false);
            }
          }}
        >
          <div>
            <label htmlFor="sztab-email" className="block text-xs font-medium mb-1">
              Email
            </label>
            <input
              id="sztab-email"
              name="username"
              type="email"
              required
              autoComplete="username"
              spellCheck={false}
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label htmlFor="sztab-password" className="block text-xs font-medium mb-1">
              Password
            </label>
            <input
              id="sztab-password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              value={authPassword}
              onChange={(e) => setAuthPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
          </div>
          {authError && (
            <p role="alert" className="text-xs text-rose-500">
              {authError}
            </p>
          )}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setAuthDialogOpen(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={authSubmitting}
              className="rounded-lg bg-slate-900 dark:bg-sky-400 px-3.5 py-1.5 text-xs font-semibold text-white dark:text-slate-950 disabled:opacity-50"
            >
              {authSubmitting ? 'Signing in…' : 'Sign In & Sync'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
