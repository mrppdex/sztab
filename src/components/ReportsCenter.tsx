import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  Printer,
  ShieldCheck,
} from 'lucide-react';
import type {
  AdherenceWindowMetrics,
  ComplianceAuditReport,
  SztabSession,
} from '../types/sztab';
import { SPORT_IDS, SYSTEM_KEYS, SYSTEM_META, getSportMeta } from './sportMeta';

interface ReportsCenterProps {
  report: ComplianceAuditReport;
  sessions: SztabSession[];
  adherence7d?: AdherenceWindowMetrics;
  adherence14d?: AdherenceWindowMetrics;
  onExportMarkdown: () => string;
  onExportIcs: () => string;
  onExportJson: () => string;
  onExportCsv: () => string;
  onExportIntervalsSteps: () => string;
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ReportsCenter({
  report,
  sessions,
  adherence7d,
  adherence14d,
  onExportMarkdown,
  onExportIcs,
  onExportJson,
  onExportCsv,
  onExportIntervalsSteps,
}: ReportsCenterProps) {
  const [copiedKind, setCopiedKind] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);

  const handleCopy = async (kind: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 1800);
    } catch {
      setPreviewText(text);
    }
  };

  const redsColor =
    report.redsRiskFlag === 'green'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      : report.redsRiskFlag === 'amber'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
        : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300';

  return (
    <div className="space-y-6">
      {/* Audit Header & Verdict */}
      <section className="sztab-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-command)]" aria-hidden="true" />
              <span>Block Compliance &amp; Interference Audit</span>
              <span className="font-mono-num">Week {report.weekStartIso}</span>
            </div>
            <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)]">
              {report.overallVerdict}
            </h2>
          </div>

          <div className={`rounded-xl border px-3.5 py-2 text-xs font-bold uppercase ${redsColor}`}>
            RED-S Guardrail: {report.redsRiskFlag}
          </div>
        </div>

        {/* Key KPIs */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Planned Volume</div>
            <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
              {report.totalPlannedHours.toFixed(1)}h
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Planned TSS</div>
            <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
              {Math.round(report.totalPlannedTss)}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">ACWR Peak</div>
            <div
              className={`mt-1 font-mono-num text-xl font-bold ${
                report.acwrPeak > 1.4
                  ? 'text-rose-500'
                  : report.acwrPeak > 1.25
                    ? 'text-amber-500'
                    : 'text-emerald-500'
              }`}
            >
              {report.acwrPeak.toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
            <div className="text-[11px] text-[var(--text-muted)]">Min TSB (Form)</div>
            <div className="mt-1 font-mono-num text-xl font-bold text-[var(--text-primary)]">
              {report.tsbMin.toFixed(1)}
            </div>
          </div>
        </div>

        {/* Sport Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {SPORT_IDS.map((sport) => {
            const b = report.sportBreakdown[sport];
            const meta = getSportMeta(sport);
            return (
              <div
                key={sport}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3"
                style={{ borderLeftWidth: '3px', borderLeftColor: meta.accentVar }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--text-primary)]">{meta.name}</span>
                  <span className="font-mono-num text-xs font-semibold text-[var(--text-secondary)]">
                    {Math.round(b.sharePct)}% share
                  </span>
                </div>
                <div className="mt-1 font-mono-num text-xs text-[var(--text-muted)]">
                  {b.sessions} sessions · {b.hours.toFixed(1)}h · {Math.round(b.tss)} TSS
                </div>
              </div>
            );
          })}
        </div>

        {/* Plan vs Actual Adherence Audit */}
        {adherence7d && adherence14d && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[adherence7d, adherence14d].map((win) => (
              <div
                key={win.days}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5 text-xs space-y-1"
              >
                <div className="flex items-center justify-between font-semibold">
                  <span>{win.days}-Day Plan vs Actual</span>
                  <span className="font-mono-num text-emerald-600 dark:text-emerald-400">
                    {win.completionRatePct}% ({win.completedCount}/{win.plannedCount})
                  </span>
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Actual {win.actualMinutes}m vs Planned {win.plannedMinutes}m ({win.volumeDriftPct >= 0 ? '+' : ''}
                  {win.volumeDriftPct}% drift) · {win.missedCount} missed · {win.unplannedCount} unplanned
                </div>
              </div>
            ))}
          </div>
        )}

        {/* RED-S & ACWR Notes */}
        {report.redsNotes.length > 0 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5 space-y-1.5">
            <div className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              RED-S &amp; ACWR Guardrail Notes
            </div>
            <ul className="list-disc pl-5 text-xs text-[var(--text-secondary)] space-y-1">
              {report.redsNotes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Critical Interferences & Synergies Audit */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="sztab-card p-5 space-y-2.5">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            Critical Interferences ({report.criticalInterferences.length})
          </h3>
          {report.criticalInterferences.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">
              Zero critical physiological collisions detected in this microcycle.
            </p>
          ) : (
            <ul className="space-y-2">
              {report.criticalInterferences.map((edge) => (
                <li
                  key={edge.id}
                  className="rounded-lg border border-rose-500/30 bg-rose-500/8 p-2.5 text-xs"
                >
                  <div className="font-bold text-[var(--text-primary)]">{edge.title}</div>
                  <div className="text-[var(--text-secondary)] mt-0.5">{edge.explanation}</div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="sztab-card p-5 space-y-2.5">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            Verified Synergies ({report.synergies.length})
          </h3>
          {report.synergies.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">No cross-sport synergies logged yet.</p>
          ) : (
            <ul className="space-y-2">
              {report.synergies.map((edge) => (
                <li
                  key={edge.id}
                  className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 p-2.5 text-xs"
                >
                  <div className="font-bold text-[var(--text-primary)]">{edge.title}</div>
                  <div className="text-[var(--text-secondary)] mt-0.5">{edge.explanation}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 1-Click Export Center */}
      <section className="sztab-card p-5 space-y-4 no-print" aria-labelledby="exports-heading">
        <div>
          <h3
            id="exports-heading"
            className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            1-Click Export Center
          </h3>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Export {sessions.length} planned sessions for coaches, calendars, or Intervals.icu.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => {
              const md = onExportMarkdown();
              downloadTextFile(`sztab-${report.weekStartIso}.md`, md, 'text/markdown');
              setPreviewText(md);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            Markdown (.md)
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" aria-hidden="true" />
            Print / PDF Dossier
          </button>

          <button
            type="button"
            onClick={() =>
              downloadTextFile(`sztab-${report.weekStartIso}.ics`, onExportIcs(), 'text/calendar')
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Calendar (.ics)
          </button>

          <button
            type="button"
            onClick={() =>
              downloadTextFile(`sztab-${report.weekStartIso}.json`, onExportJson(), 'application/json')
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <FileJson className="h-3.5 w-3.5" aria-hidden="true" />
            JSON
          </button>

          <button
            type="button"
            onClick={() =>
              downloadTextFile(`sztab-${report.weekStartIso}.csv`, onExportCsv(), 'text/csv')
            }
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
            CSV
          </button>

          <button
            type="button"
            onClick={() => {
              const steps = onExportIntervalsSteps();
              handleCopy('intervals', steps);
              setPreviewText(steps);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer"
          >
            {copiedKind === 'intervals' ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copiedKind === 'intervals' ? 'Copied Intervals.icu!' : 'Intervals.icu Steps'}
          </button>
        </div>

        {previewText && (
          <div className="relative rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
            <button
              type="button"
              onClick={() => handleCopy('preview', previewText)}
              className="absolute right-3 top-3 inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium cursor-pointer"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              {copiedKind === 'preview' ? 'Copied' : 'Copy'}
            </button>
            <pre className="max-h-64 overflow-auto font-mono-num text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap pr-16">
              {previewText}
            </pre>
          </div>
        )}
      </section>

      {/* Print-only 4-System Summary Table */}
      <section className="sztab-card p-5">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-3">
          4-System Physiological Load Totals
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {SYSTEM_KEYS.map((sys) => (
            <div
              key={sys}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3"
            >
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                {SYSTEM_META[sys].label}
              </div>
              <div className="mt-1 font-mono-num text-lg font-bold" style={{ color: SYSTEM_META[sys].color }}>
                {Math.round(report.systemTotals[sys])}
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">{SYSTEM_META[sys].desc}</div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
