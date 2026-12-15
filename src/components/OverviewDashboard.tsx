import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  HeartPulse,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ActiveAnalysisReport,
  AiProviderMode,
  AnalystMessage,
  ReadOnlyLiveSnapshot,
  SztabDashboardPrefs,
} from '../types/sztab';
import { getSportMeta } from './sportMeta';

interface OverviewDashboardProps {
  snapshot: ReadOnlyLiveSnapshot;
  analysis: ActiveAnalysisReport;
  analystMessages: AnalystMessage[];
  analystLoading: boolean;
  prefs: SztabDashboardPrefs;
  onAskAnalyst: (question: string) => void;
  onGenerateBriefing: () => void;
  onClearChat: () => void;
  onUpdatePrefs: (patch: Partial<SztabDashboardPrefs>) => void;
}

export function OverviewDashboard({
  snapshot,
  analysis,
  analystMessages,
  analystLoading,
  prefs,
  onAskAnalyst,
  onGenerateBriefing,
  onClearChat,
  onUpdatePrefs,
}: OverviewDashboardProps) {
  const [question, setQuestion] = useState('');
  const [copiedBrief, setCopiedBrief] = useState(false);

  const todayIso = new Date().toISOString().slice(0, 10);
  const todayPlanned = snapshot.sessions.filter((s) => s.date === todayIso);
  const todayCompleted = snapshot.completedLogs.filter((l) => l.localDate === todayIso);
  const lastForecast = analysis.forecast[analysis.forecast.length - 1];

  const handleCopyBrief = async () => {
    try {
      await navigator.clipboard.writeText(analysis.mcpContextBrief);
      setCopiedBrief(true);
      setTimeout(() => setCopiedBrief(false), 1800);
    } catch {
      // Clipboard may be unavailable in test/headless environments
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim() || analystLoading) return;
    onAskAnalyst(question);
    setQuestion('');
  };

  const hasVaultKey =
    (prefs.aiProvider === 'gemini' && Boolean(snapshot.hydratedSecrets.gemini)) ||
    (prefs.aiProvider === 'deepseek' && Boolean(snapshot.hydratedSecrets.deepseek));

  return (
    <div className="space-y-6">
      {/* Executive KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="sztab-card p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Projected CTL / TSB
          </div>
          <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
            {lastForecast ? `${lastForecast.ctl.toFixed(0)} / ${lastForecast.tsb >= 0 ? '+' : ''}${lastForecast.tsb.toFixed(1)}` : '—'}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            ATL {lastForecast ? lastForecast.atl.toFixed(1) : '—'}
          </div>
        </div>

        <div className="sztab-card p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Peak ACWR
          </div>
          <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
            {analysis.complianceReport.acwrPeak.toFixed(2)}
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            RED-S: {analysis.complianceReport.redsRiskFlag.toUpperCase()}
          </div>
        </div>

        <div className="sztab-card p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            7d Adherence
          </div>
          <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
            {analysis.adherence7d.completionRatePct}%
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            {analysis.adherence7d.completedCount}/{analysis.adherence7d.plannedCount} planned
          </div>
        </div>

        <div className="sztab-card p-3.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Readiness
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-lg font-bold capitalize text-[var(--text-primary)]">
            <HeartPulse className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <span>{analysis.readiness.status}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
            {analysis.readiness.latestDate ? `Latest ${analysis.readiness.latestDate}` : 'No check-ins'}
          </div>
        </div>

        <div className="sztab-card p-3.5 col-span-2 sm:col-span-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            MCP Context Brief
          </div>
          <button
            type="button"
            onClick={handleCopyBrief}
            className="mt-1.5 w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            {copiedBrief ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                Copied Brief
              </>
            ) : (
              <>
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy Context Brief for MCP Experts
              </>
            )}
          </button>
        </div>
      </section>

      {/* Today's Spotlight & Plan-vs-Actual Adherence */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="sztab-card p-5 lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Today&apos;s Planned &amp; Completed Spotlight ({todayIso})
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Read-only view of today&apos;s scheduled sessions and logged workouts. Open source apps to log or adjust.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <a
                href="/biegatak/dist/index.html"
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                BiegaTak <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
              <a
                href="/cruxlab/dist/index.html"
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                CruxLab <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
              <a
                href="/strength/index.html"
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                Fieldwork <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          </div>

          {todayPlanned.length === 0 && todayCompleted.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
              No planned or completed workouts recorded for {todayIso}. Check the Calendar tab for the full microcycle.
            </div>
          ) : (
            <div className="space-y-2.5">
              {todayPlanned.map((s) => {
                const meta = getSportMeta(s.sport);
                return (
                  <div
                    key={s.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                          {meta.name}
                        </span>
                        <span className="font-mono-num text-xs text-[var(--text-muted)]">
                          {s.completed && s.actualSession && s.actualSession.durationMin !== s.durationMin
                            ? `${s.startTime} · ${s.actualSession.durationMin}m (planned ${s.durationMin}m)`
                            : `${s.startTime} · ${s.durationMin}m`}
                        </span>
                        {s.completed ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Completed
                          </span>
                        ) : (
                          <span className="rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                            Planned ({s.origin})
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-sm font-semibold text-[var(--text-primary)]">{s.title}</div>
                      <div className="text-xs text-[var(--text-secondary)]">{s.rationale}</div>
                    </div>
                    <a
                      href={meta.defaultDeepLink}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]"
                    >
                      Open {meta.name} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                );
              })}

              {todayCompleted
                .filter((l) => !l.matchedSessionId && !todayPlanned.some((p) => p.actualSession?.id === l.id))
                .map((log) => {
                  const meta = getSportMeta(log.sourceApp);
                  return (
                    <div
                      key={log.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                            {meta.name}
                          </span>
                          <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                            Completed (Unplanned) · {log.durationMin}m · Load {log.loadScore}
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-[var(--text-primary)]">
                          {log.summary || log.modality}
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </section>

        {/* Plan vs Actual Adherence */}
        <section className="sztab-card p-5 lg:col-span-5 space-y-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              Plan vs Actual Adherence
            </h2>
          </div>

          {[analysis.adherence7d, analysis.adherence14d].map((win) => (
            <div
              key={win.days}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-[var(--text-primary)]">Last {win.days} Days</span>
                <span className="font-mono-num text-[var(--accent-command)]">
                  {win.completionRatePct}% completion
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, win.completionRatePct))}%` }}
                />
              </div>
              <div className="grid grid-cols-3 gap-2 text-[11px] text-[var(--text-secondary)]">
                <div>
                  Volume: <span className="font-mono-num font-semibold">{win.actualMinutes}m</span> / {win.plannedMinutes}m
                </div>
                <div>
                  TSS: <span className="font-mono-num font-semibold">{win.actualTss}</span> / {win.plannedTss}
                </div>
                <div>
                  Drift:{' '}
                  <span className="font-mono-num font-semibold">
                    {win.volumeDriftPct >= 0 ? '+' : ''}
                    {win.volumeDriftPct}%
                  </span>
                </div>
              </div>
            </div>
          ))}
        </section>
      </div>

      {/* Active Analysis Insight Cards */}
      <section className="sztab-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-[var(--text-primary)]">
            Active Physiological &amp; Adherence Insights
          </h2>
          <span className="text-xs text-[var(--text-muted)]">
            {analysis.insights.length} signal(s)
          </span>
        </div>

        {analysis.insights.length === 0 ? (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-700 dark:text-emerald-300">
            All physiological systems, adherence metrics, and cross-sport spacing look balanced.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {analysis.insights.map((card) => {
              const badgeStyle =
                card.severity === 'critical'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  : card.severity === 'warning'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    : card.severity === 'positive'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300';

              return (
                <div
                  key={card.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase ${badgeStyle}`}>
                      {card.severity === 'critical' ? (
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                      ) : card.severity === 'warning' ? (
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                      )}
                      {card.category}
                    </span>
                    <div className="flex gap-1">
                      {card.relatedSports.map((sp) => (
                        <span
                          key={sp}
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold border ${getSportMeta(sp).badgeClass}`}
                        >
                          {getSportMeta(sp).shortName}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="text-sm font-semibold text-[var(--text-primary)]">{card.title}</div>
                  <p className="text-xs text-[var(--text-secondary)]">{card.detail}</p>
                  {card.recommendation && (
                    <p className="text-[11px] font-medium text-[var(--text-primary)]">
                      Tip: {card.recommendation}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Interactive Read-Only AI Analyst */}
      <section className="sztab-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-[var(--accent-command)]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Read-Only AI Sports Science Analyst
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Zero mutation tools. Uses BYOK Gemini/DeepSeek (from vault or browser prefs) with instant deterministic fallback.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Analyst AI Provider"
              value={prefs.aiProvider}
              onChange={(e) => {
                const next = e.target.value as AiProviderMode;
                onUpdatePrefs({
                  aiProvider: next,
                  aiModel:
                    next === 'gemini'
                      ? 'gemini-2.5-flash'
                      : next === 'deepseek'
                        ? 'deepseek-chat'
                        : 'deterministic-v1',
                });
              }}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="local">Local Deterministic</option>
              <option value="gemini">Gemini (BYOK)</option>
              <option value="deepseek">DeepSeek (BYOK)</option>
            </select>

            <button
              type="button"
              onClick={onGenerateBriefing}
              disabled={analystLoading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-command)] px-3 py-1.5 text-xs font-semibold text-[var(--text-inverse)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Generate Weekly Executive Briefing
            </button>

            {analystMessages.length > 0 && (
              <button
                type="button"
                onClick={onClearChat}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            )}
          </div>
        </div>

        {prefs.aiProvider !== 'local' && !hasVaultKey && (
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 text-xs">
            <span className="text-[var(--text-secondary)]">
              Optional browser-only {prefs.aiProvider === 'gemini' ? 'Gemini' : 'DeepSeek'} key (stored only in <code>sztab_dashboard_prefs_v1</code>):
            </span>
            <input
              type="password"
              value={
                prefs.aiProvider === 'gemini'
                  ? prefs.localGeminiKey ?? ''
                  : prefs.localDeepseekKey ?? ''
              }
              onChange={(e) =>
                onUpdatePrefs(
                  prefs.aiProvider === 'gemini'
                    ? { localGeminiKey: e.target.value }
                    : { localDeepseekKey: e.target.value },
                )
              }
              placeholder="Paste API key or leave blank for deterministic fallback"
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
            />
          </div>
        )}

        {analystMessages.length > 0 && (
          <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
            {analystMessages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-xl p-3 text-xs whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'bg-[var(--bg-surface-muted)] text-[var(--text-primary)] ml-8'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] mr-8'
                }`}
              >
                <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                  <span>{msg.role === 'user' ? 'You' : 'SZTAB Analyst'}</span>
                  {msg.providerUsed && (
                    <span>
                      {msg.providerUsed} · {msg.modelUsed}
                    </span>
                  )}
                </div>
                {msg.content}
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex gap-2">
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about pulley spacing, ACWR risk, adherence drift, or readiness..."
            className="flex-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)]"
          />
          <button
            type="submit"
            disabled={!question.trim() || analystLoading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-command)] px-3.5 py-2 text-xs font-semibold text-[var(--text-inverse)] hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Ask
          </button>
        </form>
      </section>
    </div>
  );
}
