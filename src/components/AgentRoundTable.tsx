import { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Dumbbell,
  Flame,
  Footprints,
  Mountain,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  LifeHappenedEvent,
  NegotiationTurn,
  OrchestrationProposal,
  PendingMemoryCandidate,
  PlanDiffItem,
  SztabAcceptanceLedger,
  SztabSession,
} from '../types/sztab';
import { formatDayLabel, SPORT_META } from './sportMeta';

interface AgentRoundTableProps {
  sessions: SztabSession[];
  weekDates: string[];
  stagedProposal: OrchestrationProposal | null;
  acceptanceLedger?: SztabAcceptanceLedger;
  pendingMemoryCandidates?: PendingMemoryCandidate[];
  isNegotiating: boolean;
  lastApprovedAt?: string;
  directorPrompt?: string;
  onSetDirectorPrompt?: (text: string) => void;
  onRunRoundTable: () => void;
  onApproveProposal: () => void;
  onDiscardProposal: () => void;
  onReviseProposal?: (feedback: string) => void | Promise<void>;
  onReviewInCalendar?: () => void;
  onLifeHappened: (event: LifeHappenedEvent) => void;
  onConfirmPendingMemory?: (id: string, editedFact?: string) => void;
  onDismissPendingMemory?: (id: string) => void;
  onRebalanceAroundSkipped?: () => void;
}

const STANCE_STYLE: Record<NegotiationTurn['stance'], string> = {
  propose: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
  challenge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
  concede: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35',
  approve: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  veto: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
};

const DIFF_STYLE: Record<PlanDiffItem['action'], { label: string; cls: string }> = {
  added: {
    label: 'ADDED',
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  },
  removed: {
    label: 'REMOVED',
    cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
  },
  moved: {
    label: 'MOVED',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
  },
  modified: {
    label: 'MODIFIED',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
  },
  unchanged: {
    label: 'KEPT',
    cls: 'bg-[var(--bg-surface-muted)] text-[var(--text-muted)] border-[var(--border-subtle)]',
  },
};

const LIFE_EVENTS: Array<{
  type: LifeHappenedEvent['type'];
  label: string;
  desc: string;
  icon: typeof Flame;
}> = [
  {
    type: 'missed_session',
    label: 'Missed Session',
    desc: 'Re-slot or drop missed workout cleanly',
    icon: AlertCircle,
  },
  {
    type: 'high_fatigue',
    label: 'High Fatigue / Poor Sleep',
    desc: 'Down-regulate intensity & protect CNS/tendons',
    icon: Flame,
  },
  {
    type: 'illness_recovery',
    label: 'Illness / Return',
    desc: 'Zero high-intensity for 48–72h, Z1/mobility only',
    icon: ShieldAlert,
  },
  {
    type: 'travel_crunch',
    label: 'Travel / Time Crunch',
    desc: 'Compress remaining days to ≤45m sessions',
    icon: Zap,
  },
  {
    type: 'gcal_conflict',
    label: 'GCal Meeting Conflict',
    desc: 'Shift workouts around newly blocked windows',
    icon: RefreshCw,
  },
];

function SpeakerAvatar({ speaker }: { speaker: NegotiationTurn['speaker'] }) {
  if (speaker === 'director') {
    return (
      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950">
        <Bot className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  const meta = SPORT_META[speaker];
  const Icon =
    speaker === 'biegatak' ? Footprints : speaker === 'fieldwork' ? Dumbbell : Mountain;
  return (
    <span
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
      style={{
        backgroundColor: meta.softVar,
        borderColor: meta.borderVar,
        color: meta.accentVar,
      }}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

export function AgentRoundTable({
  sessions,
  weekDates,
  stagedProposal,
  acceptanceLedger,
  pendingMemoryCandidates = [],
  isNegotiating,
  lastApprovedAt,
  directorPrompt,
  onSetDirectorPrompt,
  onRunRoundTable,
  onApproveProposal,
  onDiscardProposal,
  onReviseProposal,
  onReviewInCalendar,
  onLifeHappened,
  onConfirmPendingMemory,
  onDismissPendingMemory,
  onRebalanceAroundSkipped,
}: AgentRoundTableProps) {
  const [lifeType, setLifeType] = useState<LifeHappenedEvent['type']>('high_fatigue');
  const [lifeSeverity, setLifeSeverity] = useState<LifeHappenedEvent['severity']>('moderate');
  const [lifeDate, setLifeDate] = useState<string>(weekDates[2] ?? weekDates[0] ?? '');
  const [lifeSessionId, setLifeSessionId] = useState<string>('');
  const [revisionText, setRevisionText] = useState('');
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [editingCandidateFact, setEditingCandidateFact] = useState('');

  const handleTriggerLife = () => {
    onLifeHappened({
      type: lifeType,
      severity: lifeSeverity,
      date: lifeDate || weekDates[0],
      affectedSessionId: lifeSessionId || undefined,
    });
  };

  return (
    <div className="space-y-6">
      {/* Header & Primary Action */}
      <section className="sztab-card p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-command)]" aria-hidden="true" />
            <span>Head-Coach Director + 3 Domain Coaches</span>
            {lastApprovedAt && (
              <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono-num">
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Last pushed {new Date(lastApprovedAt).toLocaleTimeString()}
              </span>
            )}
          </div>
          <h2 className="mt-1 text-xl font-bold text-[var(--text-primary)]">
            Agent Round-Table &amp; Staged Plan Diff
          </h2>
          <p className="mt-0.5 text-sm text-[var(--text-secondary)]">
            BiegaTak, Fieldwork, and CruxLab negotiate interference-free placement under the Director&apos;s priority tiers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRunRoundTable}
            disabled={isNegotiating}
            className="inline-flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-4 py-2.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-60 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isNegotiating ? 'Negotiating…' : 'Re-Run Round-Table'}</span>
          </button>

          {stagedProposal && (
            <>
              {onReviewInCalendar && (
                <button
                  type="button"
                  onClick={onReviewInCalendar}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/12 px-3.5 py-2.5 text-xs font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer"
                >
                  <span>Review in Calendar</span>
                </button>
              )}
              <button
                type="button"
                onClick={onDiscardProposal}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Discard</span>
              </button>
              <button
                type="button"
                onClick={onApproveProposal}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 cursor-pointer"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Approve &amp; Push to Apps (+ Intervals.icu &amp; GCal)</span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* Save to Memory? Opt-in Candidates */}
      {pendingMemoryCandidates.length > 0 && (
        <section className="sztab-card p-4 border-sky-500/40 bg-sky-500/8 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
            Save to Memory? ({pendingMemoryCandidates.length} candidate{pendingMemoryCandidates.length > 1 ? 's' : ''})
          </div>
          <div className="space-y-2">
            {pendingMemoryCandidates.map((cand) => (
              <div
                key={cand.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs"
              >
                {editingCandidateId === cand.id ? (
                  <div className="flex flex-1 items-center gap-2 min-w-[220px]">
                    <input
                      type="text"
                      value={editingCandidateFact}
                      onChange={(e) => setEditingCandidateFact(e.target.value)}
                      className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onConfirmPendingMemory?.(cand.id, editingCandidateFact);
                        setEditingCandidateId(null);
                      }}
                      className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCandidateId(null)}
                      className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[var(--text-secondary)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex-1 min-w-[200px]">
                      <span className="mr-1.5 rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                        {cand.category}
                      </span>
                      <span className="text-[var(--text-primary)]">{cand.fact}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onConfirmPendingMemory?.(cand.id)}
                        className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        Memorize
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCandidateId(cand.id);
                          setEditingCandidateFact(cand.fact);
                        }}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => onDismissPendingMemory?.(cand.id)}
                        className="rounded-md border border-rose-500/35 px-2.5 py-1 font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Acceptance Status Summary + Rebalance Around Skipped */}
      {!stagedProposal &&
        sessions.some((s) => {
          const st = acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus;
          return st === 'pending' || st === 'accepted' || st === 'rejected';
        }) && (
          <section className="sztab-card p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-[var(--text-primary)]">Sibling App Acceptance:</span>
              <span className="rounded px-2 py-0.5 bg-amber-500/15 text-amber-700 dark:text-amber-300 font-mono-num">
                {sessions.filter((s) => (acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus) === 'pending').length} Pending in App
              </span>
              <span className="rounded px-2 py-0.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono-num">
                {sessions.filter((s) => (acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus) === 'accepted').length} Accepted
              </span>
              <span className="rounded px-2 py-0.5 bg-rose-500/15 text-rose-700 dark:text-rose-300 font-mono-num">
                {sessions.filter((s) => (acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus) === 'rejected').length} Skipped
              </span>
            </div>
            {sessions.some((s) => (acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus) === 'rejected') &&
              onRebalanceAroundSkipped && (
                <button
                  type="button"
                  onClick={onRebalanceAroundSkipped}
                  disabled={isNegotiating}
                  className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
                >
                  Rebalance Around Skipped
                </button>
              )}
          </section>
        )}

      {/* Text Feedback on Devised Plan (when staged) or Pre-Run Brief */}
      {stagedProposal && onReviseProposal ? (
        <section className="sztab-card p-4 space-y-2 border-sky-500/35 bg-sky-500/5" aria-label="Text Feedback on Devised Plan">
          <label
            htmlFor="rt-revision-feedback"
            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            Text Feedback on Devised Plan
          </label>
          <form
            className="flex flex-col sm:flex-row gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              const trimmed = revisionText.trim();
              if (!trimmed || isNegotiating) return;
              await onReviseProposal(trimmed);
              setRevisionText('');
            }}
          >
            <textarea
              id="rt-revision-feedback"
              rows={2}
              value={revisionText}
              onChange={(e) => setRevisionText(e.target.value)}
              placeholder="Write feedback to revise the proposed plan (e.g., 'Swap Tuesday threshold to Thursday, make Friday strength lighter, keep Sunday long run 80m')…"
              className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-sky-500/40"
            />
            <button
              type="submit"
              disabled={isNegotiating || !revisionText.trim()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50 cursor-pointer shrink-0 self-end sm:self-stretch"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isNegotiating ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{isNegotiating ? 'Revising…' : 'Revise Plan with Feedback'}</span>
            </button>
          </form>
        </section>
      ) : onSetDirectorPrompt ? (
        <section className="sztab-card p-4 space-y-2" aria-label="Proposals for AI Director">
          <label
            htmlFor="rt-director-prompt"
            className="block text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            Your Proposals for Next Round-Table
          </label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="rt-director-prompt"
              type="text"
              value={directorPrompt ?? ''}
              onChange={(e) => onSetDirectorPrompt(e.target.value)}
              placeholder="e.g., Move long run to Saturday morning, keep Wednesday rest, add core work on Friday…"
              className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <button
              type="button"
              onClick={onRunRoundTable}
              disabled={isNegotiating}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 dark:bg-sky-400 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 disabled:opacity-60 cursor-pointer shrink-0"
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Re-Run with Brief</span>
            </button>
          </div>
        </section>
      ) : null}

      {/* Negotiation Trace + Staged Diff */}
      {isNegotiating && (
        <div
          role="status"
          className="sztab-card p-5 border-sky-500/40 bg-sky-500/8 flex items-center gap-3"
        >
          <RefreshCw className="h-5 w-5 text-sky-500 animate-spin shrink-0" aria-hidden="true" />
          <div>
            <div className="text-sm font-bold text-[var(--text-primary)]">
              Head-Coach Director Orchestrating Plan…
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              Negotiating sport caps, Lunch (45–60m) / Evening (18:00+) / Irish Bank Holiday windows, and physiological guardrails.
            </p>
          </div>
        </div>
      )}

      {stagedProposal ? (
        <div className="space-y-4">
          {stagedProposal.appliedMemoriesAndRules && stagedProposal.appliedMemoriesAndRules.length > 0 && (
            <section className="sztab-card p-3.5 border-emerald-500/35 bg-emerald-500/8 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Applied Memories &amp; Instructions ({stagedProposal.appliedMemoriesAndRules.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {stagedProposal.appliedMemoriesAndRules.map((rule, rIdx) => (
                  <span
                    key={`${rule.source}-${rIdx}`}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-primary)]"
                  >
                    <strong className="uppercase text-[9px] text-emerald-600 dark:text-emerald-400">
                      {rule.source}
                    </strong>
                    <span>{rule.label}</span>
                  </span>
                ))}
              </div>
            </section>
          )}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {/* Live Visual Negotiation Trace */}
          <section className="sztab-card p-5 space-y-4" aria-labelledby="trace-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                id="trace-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                Negotiation Trace ({stagedProposal.negotiationTrace.length} turns)
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {stagedProposal.aiUsed ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono-num text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    AI Orchestrated · {stagedProposal.aiModelUsed ?? stagedProposal.modeUsed}
                    {stagedProposal.aiLatencyMs
                      ? ` · ${(stagedProposal.aiLatencyMs / 1000).toFixed(1)}s`
                      : ''}
                  </span>
                ) : stagedProposal.aiFallbackReason ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 font-mono-num text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    <AlertCircle className="h-3 w-3" aria-hidden="true" />
                    Deterministic Fallback
                  </span>
                ) : (
                  <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 font-mono-num text-[11px] text-[var(--text-muted)]">
                    mode: {stagedProposal.modeUsed} (offline rules)
                  </span>
                )}
              </div>
            </div>

            {stagedProposal.aiFallbackReason && !stagedProposal.aiUsed && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                <strong>AI fallback notice:</strong> {stagedProposal.aiFallbackReason}
              </div>
            )}

            <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 text-xs text-[var(--text-primary)]">
              {stagedProposal.summary}
            </p>

            <ol className="space-y-3 max-h-[30rem] overflow-y-auto pr-1">
              {stagedProposal.negotiationTrace.map((turn) => (
                <li
                  key={turn.id}
                  className="flex gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3"
                >
                  <SpeakerAvatar speaker={turn.speaker} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {turn.speakerLabel}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono-num text-[10px] font-semibold uppercase ${
                            STANCE_STYLE[turn.stance]
                          }`}
                        >
                          {turn.stance}
                        </span>
                      </div>
                      <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                        Round {turn.round}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      {turn.message}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {/* Before vs After Plan Diff */}
          <section className="sztab-card p-5 space-y-4" aria-labelledby="diff-heading">
            <div className="flex items-center justify-between">
              <h3
                id="diff-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                Before vs. After Plan Diff
              </h3>
              <span className="font-mono-num text-xs text-[var(--text-muted)]">
                {stagedProposal.proposedSessions.length} sessions staged
              </span>
            </div>

            <div className="space-y-2.5 max-h-[34rem] overflow-y-auto pr-1">
              {stagedProposal.diff.map((item, idx) => {
                const badge = DIFF_STYLE[item.action];
                const sport = item.after?.sport ?? item.before?.sport ?? 'biegatak';
                const meta = SPORT_META[sport];

                return (
                  <div
                    key={`${item.sessionId}-${idx}`}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 space-y-1.5"
                    style={{ borderLeftWidth: '3px', borderLeftColor: meta.accentVar }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono-num text-[10px] font-bold ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs font-bold text-[var(--text-primary)]">
                          {item.after?.title ?? item.before?.title ?? item.sessionId}
                        </span>
                        {sport === 'fieldwork' && item.after?.fieldworkEquipmentLabel && (
                          <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                            {item.after.fieldworkEquipmentLabel}
                          </span>
                        )}
                        {item.after?.lockedByInstruction && (
                          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                            Pinned by Instruction / Memory
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-semibold" style={{ color: meta.accentVar }}>
                        {meta.name}
                      </span>
                    </div>

                    {(item.before || item.after) && (
                      <div className="flex flex-wrap items-center gap-2 font-mono-num text-[11px] text-[var(--text-secondary)]">
                        {item.before?.date && (
                          <span className="line-through opacity-70">
                            {item.before.date} {item.before.slot?.toUpperCase()}
                          </span>
                        )}
                        {item.before?.date && item.after?.date && (
                          <ArrowRight className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
                        )}
                        {item.after?.date && (
                          <span className="font-semibold text-[var(--text-primary)]">
                            {item.after.date} {item.after.slot?.toUpperCase()}
                            {item.after.durationMin ? ` (${item.after.durationMin}m)` : ''}
                          </span>
                        )}
                      </div>
                    )}

                    <p className="text-xs text-[var(--text-muted)]">{item.reason}</p>
                  </div>
                );
              })}
            </div>
          </section>
          </div>
        </div>
      ) : (
        <div className="sztab-card p-8 text-center space-y-3">
          <Bot className="h-10 w-10 mx-auto text-[var(--text-muted)]" aria-hidden="true" />
          <h3 className="text-base font-bold text-[var(--text-primary)]">
            No Staged Proposal Pending
          </h3>
          <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
            Click <strong>Run Agent Round-Table</strong> to let the Director and all 3 sport coaches negotiate an optimal, interference-free microcycle.
          </p>
          <button
            type="button"
            onClick={onRunRoundTable}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-900 dark:bg-sky-400 px-4 py-2 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            Convene Coaches Now
          </button>
        </div>
      )}

      {/* "Life Happened" 1-Click Mid-Week Re-Balancer */}
      <section className="sztab-card p-5 space-y-4" aria-labelledby="life-happened-heading">
        <div>
          <h3
            id="life-happened-heading"
            className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            &ldquo;Life Happened&rdquo; 1-Click Mid-Week Re-Balancer
          </h3>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Instantly adapt the remaining week when sleep crashes, meetings land, or a session is missed.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {LIFE_EVENTS.map((ev) => {
            const Icon = ev.icon;
            const selected = lifeType === ev.type;
            return (
              <button
                key={ev.type}
                type="button"
                onClick={() => setLifeType(ev.type)}
                aria-pressed={selected}
                className={`text-left rounded-xl border p-3 transition-all cursor-pointer ${
                  selected
                    ? 'border-amber-500 bg-amber-500/12 ring-1 ring-amber-500/40'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                  <Icon className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  <span>{ev.label}</span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">{ev.desc}</p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-end gap-3 pt-1">
          <div>
            <label
              htmlFor="life-date"
              className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
            >
              Impact Date
            </label>
            <select
              id="life-date"
              value={lifeDate}
              onChange={(e) => setLifeDate(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              {weekDates.map((d) => (
                <option key={d} value={d}>
                  {formatDayLabel(d).weekday} ({d})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="life-severity"
              className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
            >
              Severity
            </label>
            <select
              id="life-severity"
              value={lifeSeverity}
              onChange={(e) => setLifeSeverity(e.target.value as LifeHappenedEvent['severity'])}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="mild">Mild</option>
              <option value="moderate">Moderate</option>
              <option value="severe">Severe</option>
            </select>
          </div>

          <div className="flex-1 min-w-[12rem]">
            <label
              htmlFor="life-session"
              className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
            >
              Affected Session (optional)
            </label>
            <select
              id="life-session"
              value={lifeSessionId}
              onChange={(e) => setLifeSessionId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">Auto-detect from date</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.date} · {s.title}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={handleTriggerLife}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Re-balance Remaining Week
          </button>
        </div>
      </section>
    </div>
  );
}
