import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Brain,
  Calendar,
  Cloud,
  CloudOff,
  Eye,
  FileBarChart2,
  Home,
  KeyRound,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react';
import { CoachIntelFeed } from './components/CoachIntelFeed';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ReportsCenter } from './components/ReportsCenter';
import { TelemetryLab } from './components/TelemetryLab';
import { ThemeToggle } from './components/ThemeToggle';
import { UnifiedCalendar } from './components/UnifiedCalendar';
import {
  exportToCsv,
  exportToIcs,
  exportToIntervalsIcu,
  exportToJson,
  exportToMarkdown,
} from './engine/exporters';
import { DEFAULT_WHAT_IF_SCENARIOS } from './engine/whatIf';
import { storeBrowserPasswordCredential } from './integrations/readOnlyLoader';
import { sztabActions, useSztabStore } from './store/useSztabStore';
import type { DashboardTab } from './types/sztab';

declare const __APP_VERSION__: string | undefined;
declare const __APP_GIT_DATE__: string | null | undefined;

const VALID_TABS = new Set<DashboardTab>([
  'overview',
  'calendar',
  'telemetry',
  'intel',
  'reports',
]);

const HASH_ALIASES: Record<string, DashboardTab> = {
  command: 'overview',
  roundtable: 'overview',
  memory: 'intel',
};

export function parseTabFromHash(hash: string): DashboardTab {
  const slug = hash
    .replace(/^#\/?/, '')
    .split(/[?/]/)[0]
    ?.trim()
    .toLowerCase();
  if (!slug) return 'overview';
  if (slug in HASH_ALIASES) return HASH_ALIASES[slug];
  return VALID_TABS.has(slug as DashboardTab) ? (slug as DashboardTab) : 'overview';
}

function readInitialAppMeta(): { version: string; gitUpdatedAt: string | null } {
  const version =
    typeof __APP_VERSION__ !== 'undefined' &&
    typeof __APP_VERSION__ === 'string' &&
    __APP_VERSION__.trim()
      ? __APP_VERSION__.trim()
      : '0.1.0';
  const rawDate =
    typeof __APP_GIT_DATE__ !== 'undefined' && typeof __APP_GIT_DATE__ === 'string'
      ? __APP_GIT_DATE__.trim()
      : '';
  const gitUpdatedAt = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  return { version, gitUpdatedAt };
}

const TABS: Array<{ id: DashboardTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview & Analyst', icon: LayoutDashboard },
  { id: 'calendar', label: 'Calendar & Arcs', icon: Calendar },
  { id: 'telemetry', label: 'Telemetry Lab', icon: Activity },
  { id: 'intel', label: 'Coach Intel', icon: Brain },
  { id: 'reports', label: 'Reports & Exports', icon: FileBarChart2 },
];

export default function App() {
  const store = useSztabStore();
  const [activeTab, setActiveTabState] = useState<DashboardTab>(() =>
    typeof window !== 'undefined' ? parseTabFromHash(window.location.hash) : 'overview',
  );
  const [appMeta, setAppMeta] = useState<{ version: string; gitUpdatedAt: string | null }>(
    readInitialAppMeta,
  );
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(
    DEFAULT_WHAT_IF_SCENARIOS[0].id,
  );
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const authDialogRef = useRef<HTMLDialogElement | null>(null);

  const setActiveTab = (nextTab: DashboardTab) => {
    setActiveTabState(nextTab);
    sztabActions.setActiveTab(nextTab);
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
      const next = parseTabFromHash(window.location.hash);
      setActiveTabState(next);
      sztabActions.setActiveTab(next);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (typeof fetch !== 'function') return;
    let cancelled = false;
    fetch('/shared/app-versions.json', { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (data: { apps?: Record<string, { version?: string; gitUpdatedAt?: string | null }> } | null) => {
          if (cancelled) return;
          const entry = data?.apps?.sztab;
          if (!entry) return;
          setAppMeta((prev) => ({
            version:
              typeof entry.version === 'string' && entry.version.trim()
                ? entry.version.trim()
                : prev.version,
            gitUpdatedAt:
              typeof entry.gitUpdatedAt === 'string' &&
              /^\d{4}-\d{2}-\d{2}$/.test(entry.gitUpdatedAt.trim())
                ? entry.gitUpdatedAt.trim()
                : prev.gitUpdatedAt,
          }));
        },
      )
      .catch(() => {
        // Keep build-time metadata
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void sztabActions.initReadOnlyHub();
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

  useEffect(() => {
    const scenario =
      DEFAULT_WHAT_IF_SCENARIOS.find((s) => s.id === selectedScenarioId) ??
      DEFAULT_WHAT_IF_SCENARIOS[0];
    if (
      scenario &&
      !store.whatIfComparisons.some((c) => c.scenarioId === scenario.id)
    ) {
      sztabActions.runWhatIf(scenario);
    }
  }, [selectedScenarioId, store.whatIfComparisons]);

  const versionLabel = `v${appMeta.version} · ${
    appMeta.gitUpdatedAt ? `updated ${appMeta.gitUpdatedAt}` : 'git date unavailable'
  }`;

  const activeWhatIf =
    store.whatIfComparisons.find((c) => c.scenarioId === selectedScenarioId) ??
    store.whatIfComparisons[0] ??
    null;

  const { snapshot, analysis } = store;
  const criticalInterferences = analysis.edges.filter(
    (e) => e.kind === 'interference' && e.severity === 'critical',
  ).length;

  const weekDates = useMemo(
    () => snapshot.config.availability.map((a) => a.date),
    [snapshot.config.availability],
  );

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

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (authSubmitting) return;
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      await sztabActions.signIn(authEmail, authPassword);
      await storeBrowserPasswordCredential({
        id: authEmail.trim(),
        password: authPassword,
        name: authEmail.trim(),
      });
      setAuthPassword('');
      setAuthDialogOpen(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-[var(--accent-command)] focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-[var(--text-inverse)]"
      >
        Skip to main content
      </a>

      {/* Top Navigation & Telemetry Header */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/92 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-3 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <a
                href="/"
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                title="Back to pawelpiela.com"
              >
                <Home className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Home</span>
              </a>

              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-xl bg-gradient-to-br from-amber-500 via-emerald-500 to-violet-600 flex items-center justify-center text-white shadow-sm">
                  <Shield className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h1 className="text-base sm:text-lg font-bold tracking-tight text-[var(--text-primary)] leading-none">
                      SZTAB
                    </h1>
                    <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                      <Eye className="h-2.5 w-2.5" aria-hidden="true" />
                      Read-Only
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] hidden sm:block">
                    Multi-Sport Intelligence Hub · BiegaTak + Fieldwork + CruxLab
                  </p>
                </div>
              </div>
            </div>

            {/* Quick Telemetry KPIs + Cloud + Theme */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="hidden lg:flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs">
                <span className="text-[var(--text-muted)]">ACWR</span>
                <span className="font-mono-num font-bold text-[var(--text-primary)]">
                  {analysis.complianceReport.acwrPeak.toFixed(2)}
                </span>
                <span className="text-[var(--border-strong)]">|</span>
                <span className="text-[var(--text-muted)]">7d Adherence</span>
                <span className="font-mono-num font-bold text-[var(--text-primary)]">
                  {analysis.adherence7d.completionRatePct}%
                </span>
                <span className="text-[var(--border-strong)]">|</span>
                <span className="text-[var(--text-muted)]">Critical</span>
                <span
                  className={`font-mono-num font-bold ${
                    criticalInterferences > 0 ? 'text-rose-500' : 'text-emerald-500'
                  }`}
                >
                  {criticalInterferences}
                </span>
              </div>

              {snapshot.cloudStatus.signedIn ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void sztabActions.refreshLiveData()}
                    disabled={store.loading}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer disabled:opacity-60"
                    title={snapshot.cloudStatus.userEmail || 'Refresh live cloud data'}
                  >
                    {store.loading ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span className="hidden sm:inline">Refresh Live Data</span>
                  </button>
                  <a
                    href="/#mcp-keys"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    title="Manage MCP access keys on PAWEL-DOS"
                  >
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">MCP Keys</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => void sztabActions.signOut()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    title="Sign out"
                    aria-label="Sign out"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAuthError(null);
                    setAuthDialogOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="Demo Snapshot mode — sign in to load live cloud state"
                >
                  <CloudOff className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  <span>Sign In (Live Data)</span>
                </button>
              )}

              <ThemeToggle />
            </div>
          </div>

          {/* 5-Tab Navigation */}
          <nav
            role="tablist"
            aria-label="SZTAB Intelligence Hub Views"
            onKeyDown={handleTabKeyDown}
            className="flex items-center gap-1 overflow-x-auto pb-0.5"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  aria-selected={isSelected}
                  id={`tab-${tab.id}`}
                  aria-controls={`panel-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--accent-command)] text-[var(--text-inverse)] shadow-sm'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {tab.id === 'intel' && snapshot.intel.peerNotes.length > 0 && (
                    <span className="rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold">
                      {snapshot.intel.peerNotes.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main id="main-content" className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-6">
        {activeTab === 'overview' && (
          <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview">
            <OverviewDashboard
              snapshot={snapshot}
              analysis={analysis}
              analystMessages={store.analystMessages}
              analystLoading={store.analystLoading}
              prefs={store.prefs}
              onAskAnalyst={(q) => void sztabActions.askAnalyst(q)}
              onGenerateBriefing={() => void sztabActions.generateWeeklyBriefing()}
              onClearChat={() => sztabActions.clearAnalystChat()}
              onUpdatePrefs={(patch) => sztabActions.setPrefs(patch)}
            />
          </div>
        )}

        {activeTab === 'calendar' && (
          <div role="tabpanel" id="panel-calendar" aria-labelledby="tab-calendar">
            <UnifiedCalendar
              weekStartIso={snapshot.weekStartIso}
              sessions={snapshot.sessions}
              edges={analysis.edges}
              intervalsEvents={snapshot.intervalsEvents}
              onChangeWeek={(next) => sztabActions.setWeekStartIso(next)}
            />
          </div>
        )}

        {activeTab === 'telemetry' && (
          <div role="tabpanel" id="panel-telemetry" aria-labelledby="tab-telemetry">
            <TelemetryLab
              config={snapshot.config}
              sessions={snapshot.sessions.filter(
                (s) => s.date >= weekDates[0] && s.date <= weekDates[6],
              )}
              edges={analysis.edges}
              loadForecast={analysis.forecast}
              scenarios={DEFAULT_WHAT_IF_SCENARIOS}
              selectedScenarioId={selectedScenarioId}
              whatIfComparison={activeWhatIf}
              onSelectScenario={(id) => {
                setSelectedScenarioId(id);
                const sc = DEFAULT_WHAT_IF_SCENARIOS.find((x) => x.id === id);
                if (sc) sztabActions.runWhatIf(sc);
              }}
            />
          </div>
        )}

        {activeTab === 'intel' && (
          <div role="tabpanel" id="panel-intel" aria-labelledby="tab-intel">
            <CoachIntelFeed intel={snapshot.intel} />
          </div>
        )}

        {activeTab === 'reports' && (
          <div role="tabpanel" id="panel-reports" aria-labelledby="tab-reports">
            <ReportsCenter
              report={analysis.complianceReport}
              sessions={snapshot.sessions.filter(
                (s) => s.date >= weekDates[0] && s.date <= weekDates[6],
              )}
              adherence7d={analysis.adherence7d}
              adherence14d={analysis.adherence14d}
              onExportMarkdown={() =>
                exportToMarkdown(snapshot.sessions, analysis.complianceReport)
              }
              onExportIcs={() => exportToIcs(snapshot.sessions)}
              onExportJson={() =>
                exportToJson(snapshot.sessions, snapshot.config, analysis.complianceReport)
              }
              onExportCsv={() => exportToCsv(snapshot.sessions)}
              onExportIntervalsSteps={() =>
                JSON.stringify(exportToIntervalsIcu(snapshot.sessions), null, 2)
              }
            />
          </div>
        )}
      </main>

      <footer className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] py-3 text-center text-[11px] text-[var(--text-muted)]">
        <div className="mx-auto max-w-7xl px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span>
            SZTAB · Read-Only Multi-Sport Intelligence Hub · BiegaTak · Fieldwork · CruxLab
          </span>
          <div className="flex items-center gap-3">
            <span data-testid="app-version-meta" className="font-mono-num">
              {versionLabel}
            </span>
            <span className="font-mono-num">Week {snapshot.weekStartIso}</span>
          </div>
        </div>
      </footer>

      {/* Sign-In Dialog */}
      <dialog
        ref={authDialogRef}
        onClose={() => setAuthDialogOpen(false)}
        className="m-auto w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/50"
      >
        <form onSubmit={handleAuthSubmit} method="post" action="/#" className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold">Sign in to PAWEL-DOS Cloud</h2>
              <p className="text-xs text-[var(--text-muted)]">
                Read-only live hydration from BiegaTak, Fieldwork, CruxLab &amp; Coach Ledger.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAuthDialogOpen(false)}
              aria-label="Close sign-in dialog"
              className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {authError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
              {authError}
            </div>
          )}

          <div className="space-y-3">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              Email
              <input
                type="email"
                name="email"
                required
                autoComplete="username"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)]"
              />
            </label>

            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              Password
              <input
                type="password"
                name="password"
                required
                autoComplete="current-password"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1 w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)]"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAuthDialogOpen(false)}
              className="rounded-xl border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={authSubmitting}
              className="rounded-xl bg-[var(--accent-command)] px-4 py-2 text-xs font-semibold text-[var(--text-inverse)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {authSubmitting ? 'Signing in...' : 'Sign In'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
