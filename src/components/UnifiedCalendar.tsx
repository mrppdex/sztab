import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Calendar as CalendarIcon,
  CalendarPlus,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  GripVertical,
  Info,
  Link2,
  Link2Off,
  MessageSquareText,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CalendarBusyBlock,
  CausalEdge,
  DayAvailability,
  GCalSyncDiff,
  IntervalsPlannedEvent,
  OrchestrationProposal,
  SztabAcceptanceLedger,
  SztabSession,
  TimeSlot,
} from '../types/sztab';
import { isWeekendIso } from '../engine/irishHolidays';
import {
  formatDayLabel,
  formatMinutes,
  resolveSportDeepLink,
  SPORT_META,
  SYSTEM_KEYS,
  SYSTEM_META,
  TIER_LABELS,
} from './sportMeta';

interface UnifiedCalendarProps {
  weekStartIso: string;
  sessions: SztabSession[];
  edges: CausalEdge[];
  busyBlocks: CalendarBusyBlock[];
  availability: DayAvailability[];
  gcalDiff: GCalSyncDiff;
  gcalSyncing: boolean;
  gcalConnected?: boolean;
  gcalClientIdConfigured?: boolean;
  gcalLastSyncAt?: string;
  stagedProposal?: OrchestrationProposal | null;
  acceptanceLedger?: SztabAcceptanceLedger;
  isNegotiating?: boolean;
  onRebalanceAroundSkipped?: () => void;
  intervalsEvents?: IntervalsPlannedEvent[];
  intervalsEventsLoading?: boolean;
  onRefreshIntervalsEvents?: () => void;
  onMoveSession: (sessionId: string, newDate: string, newSlot: TimeSlot) => void;
  onApproveProposal?: () => void;
  onDiscardProposal?: () => void;
  onReviseProposal?: (feedback: string) => void | Promise<void>;
  onViewNegotiation?: () => void;
  onConnectGCal?: () => void;
  onDisconnectGCal?: () => void;
  onReadGCalBusy: () => void;
  onSyncGCal: () => void;
  onDownloadIcs?: () => void;
}

type ArcFilter = 'all' | 'interference' | 'synergy' | 'off';

interface ArcGeometry {
  edge: CausalEdge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx1: number;
  cy1: number;
  cx2: number;
  cy2: number;
  midX: number;
  midY: number;
}

const SLOTS: Array<{ id: TimeSlot; label: string; window: string }> = [
  { id: 'lunch', label: 'LUNCH', window: '45–60m · 12:30' },
  { id: 'evening', label: 'EVE', window: 'After 18:00' },
  { id: 'anytime', label: 'ANYTIME', window: 'Wknd / IE Hol' },
];

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function getLocalTodayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getArcStroke(edge: CausalEdge): string {
  if (edge.kind === 'synergy') return '#10b981';
  if (edge.severity === 'critical') return '#e11d48';
  if (edge.severity === 'warning') return '#f59e0b';
  return '#38bdf8';
}

function computeEndTime(startTime: string, durationMin: number): string {
  const [hh, mm] = startTime.split(':').map((n) => Number(n));
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return '';
  const total = hh * 60 + mm + Math.max(0, durationMin);
  const endH = Math.floor(total / 60) % 24;
  const endM = total % 60;
  return `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`;
}

function formatCategoryLabel(category: string): string {
  return category
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatStepDuration(durationSec: number): string {
  const sec = Math.max(0, Math.round(durationSec));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}

function parseExerciseDisplay(raw: string): { name: string; dose?: string } {
  const parenMatch = raw.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (parenMatch && parenMatch[1].trim()) {
    return { name: parenMatch[1].trim(), dose: parenMatch[2].trim() };
  }
  const suffixMatch = raw.match(/^(.*?)\s+(\d+\s*[x×]\s*\S+(?:\s+.*)?)$/i);
  if (suffixMatch && suffixMatch[1].trim()) {
    return { name: suffixMatch[1].trim(), dose: suffixMatch[2].trim() };
  }
  return { name: raw.trim() };
}

const INTENSITY_BADGE: Record<SztabSession['intensity'], string> = {
  low: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  moderate: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
  high: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  max: 'border-rose-500/40 bg-rose-500/15 text-rose-700 dark:text-rose-300',
};

const STEP_TYPE_BADGE: Record<string, string> = {
  warmup: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  work: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  rest: 'border-slate-500/35 bg-slate-500/12 text-slate-700 dark:text-slate-300',
  cooldown: 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300',
};

export function UnifiedCalendar({
  weekStartIso,
  sessions,
  edges,
  busyBlocks,
  availability,
  gcalDiff,
  gcalSyncing,
  gcalConnected = false,
  gcalClientIdConfigured = false,
  gcalLastSyncAt,
  stagedProposal,
  acceptanceLedger,
  isNegotiating = false,
  onRebalanceAroundSkipped,
  intervalsEvents = [],
  intervalsEventsLoading = false,
  onRefreshIntervalsEvents,
  onMoveSession,
  onApproveProposal,
  onDiscardProposal,
  onReviseProposal,
  onViewNegotiation,
  onConnectGCal,
  onDisconnectGCal,
  onReadGCalBusy,
  onSyncGCal,
  onDownloadIcs,
}: UnifiedCalendarProps) {
  const [viewMode, setViewMode] = useState<'week' | 'month'>('week');
  const [arcFilter, setArcFilter] = useState<ArcFilter>('all');
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [draggedSessionId, setDraggedSessionId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [inspectedSession, setInspectedSession] = useState<SztabSession | null>(null);
  const [showGcalPanel, setShowGcalPanel] = useState(false);
  const [revisionText, setRevisionText] = useState('');
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [intervalsFilter, setIntervalsFilter] = useState<'upcoming' | 'all' | 'completed'>('upcoming');
  const [expandedIntervalsId, setExpandedIntervalsId] = useState<string | null>(null);

  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [arcGeometries, setArcGeometries] = useState<ArcGeometry[]>([]);

  const weekDates = useMemo(() => {
    if (availability.length === 7) return availability.map((a) => a.date);
    return Array.from({ length: 7 }, (_, i) => addDaysIso(weekStartIso, i));
  }, [availability, weekStartIso]);

  const filteredEdges = useMemo(() => {
    if (arcFilter === 'off') return [];
    if (arcFilter === 'interference') return edges.filter((e) => e.kind === 'interference');
    if (arcFilter === 'synergy') return edges.filter((e) => e.kind === 'synergy');
    return edges;
  }, [edges, arcFilter]);

  const activeEdge = useMemo(
    () =>
      edges.find((e) => e.id === (hoveredEdgeId ?? selectedEdgeId)) ?? null,
    [edges, hoveredEdgeId, selectedEdgeId],
  );

  const activeArc = useMemo(
    () =>
      arcGeometries.find((a) => a.edge.id === (hoveredEdgeId ?? selectedEdgeId)) ?? null,
    [arcGeometries, hoveredEdgeId, selectedEdgeId],
  );

  const computeArcs = useCallback(() => {
    const container = gridContainerRef.current;
    if (!container || viewMode !== 'week' || filteredEdges.length === 0) {
      setArcGeometries([]);
      return;
    }
    const cRect = container.getBoundingClientRect();
    const next: ArcGeometry[] = [];

    filteredEdges.forEach((edge, idx) => {
      const srcEl = cardRefs.current.get(edge.sourceSessionId);
      const tgtEl = cardRefs.current.get(edge.targetSessionId);
      if (!srcEl || !tgtEl) return;

      const sRect = srcEl.getBoundingClientRect();
      const tRect = tgtEl.getBoundingClientRect();

      const x1 = sRect.left - cRect.left + sRect.width * 0.5;
      const y1 = sRect.top - cRect.top + sRect.height * 0.5;
      const x2 = tRect.left - cRect.left + tRect.width * 0.5;
      const y2 = tRect.top - cRect.top + tRect.height * 0.5;

      const dx = x2 - x1;
      const dy = y2 - y1;
      const archLift = 28 + (idx % 3) * 14;
      const cx1 = x1 + dx * 0.25;
      const cy1 = Math.min(y1, y2) - archLift;
      const cx2 = x1 + dx * 0.75;
      const cy2 = Math.min(y1, y2) - archLift + dy * 0.1;

      const midX = (x1 + 3 * cx1 + 3 * cx2 + x2) / 8;
      const midY = (y1 + 3 * cy1 + 3 * cy2 + y2) / 8;

      next.push({ edge, x1, y1, x2, y2, cx1, cy1, cx2, cy2, midX, midY });
    });

    setArcGeometries(next);
  }, [filteredEdges, viewMode]);

  useLayoutEffect(() => {
    computeArcs();
  }, [computeArcs, sessions]);

  useEffect(() => {
    const container = gridContainerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => computeArcs());
    ro.observe(container);
    window.addEventListener('resize', computeArcs);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', computeArcs);
    };
  }, [computeArcs]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (inspectedSession && !dialog.open) {
      dialog.showModal();
    } else if (!inspectedSession && dialog.open) {
      dialog.close();
    }
  }, [inspectedSession]);

  const setCardRef = (id: string) => (el: HTMLElement | null) => {
    if (el) cardRefs.current.set(id, el);
    else cardRefs.current.delete(id);
  };

  const criticalCount = edges.filter((e) => e.kind === 'interference' && e.severity === 'critical').length;
  const warningCount = edges.filter((e) => e.kind === 'interference' && e.severity === 'warning').length;
  const synergyCount = edges.filter((e) => e.kind === 'synergy').length;

  const conflictSessionIds = new Set(gcalDiff.conflicts.map((c) => c.session.id));
  const todayIso = getLocalTodayIso();

  const todaySztabSessions = useMemo(
    () => sessions.filter((s) => s.date === todayIso),
    [sessions, todayIso],
  );
  const todayIntervalsEvents = useMemo(
    () =>
      intervalsEvents.filter(
        (ev) =>
          ev.date === todayIso &&
          !todaySztabSessions.some((s) => s.sport === 'biegatak' && s.date === ev.date),
      ),
    [intervalsEvents, todayIso, todaySztabSessions],
  );
  const nextUpcomingSztab = useMemo(
    () =>
      [...sessions]
        .filter((s) => s.date >= todayIso)
        .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`))[0] ??
      null,
    [sessions, todayIso],
  );

  const mergedIntervalsList = useMemo(() => {
    type MergedWorkout = {
      id: string;
      date: string;
      title: string;
      categoryLabel: string;
      distanceKm?: number | null;
      durationMin?: number | null;
      target?: string | null;
      description?: string | null;
      compliance?: number | null;
      pairedActivityId?: string | null;
      isSztab: boolean;
      steps?: Array<{ label: string; durationSec?: number; distanceM?: number; targetPace?: string; targetHrZone?: string }>;
      sztabSession?: SztabSession;
    };

    const byDate = new Map<string, MergedWorkout[]>();
    for (const ev of intervalsEvents) {
      const item: MergedWorkout = {
        id: ev.id,
        date: ev.date,
        title: ev.name,
        categoryLabel: ev.type || ev.category,
        distanceKm: ev.distanceKm,
        durationMin: ev.durationMin,
        target: ev.target,
        description: ev.description,
        compliance: ev.compliance,
        pairedActivityId: ev.pairedActivityId,
        isSztab: false,
        steps: ev.steps,
      };
      const arr = byDate.get(ev.date) ?? [];
      arr.push(item);
      byDate.set(ev.date, arr);
    }

    for (const s of sessions) {
      if (s.sport !== 'biegatak') continue;
      const szItem: MergedWorkout = {
        id: s.id,
        date: s.date,
        title: s.title,
        categoryLabel: formatCategoryLabel(s.category),
        distanceKm: s.distanceKm ?? null,
        durationMin: s.durationMin,
        target: [s.targetPace, s.targetHrZone].filter(Boolean).join(' · ') || null,
        description: s.rationale,
        compliance: null,
        pairedActivityId: null,
        isSztab: true,
        steps: s.intervalsSteps?.map((st) => ({
          label: st.description || st.type,
          durationSec: st.durationSec,
          targetPace: st.targetPace,
          targetHrZone: st.targetHrZone,
        })),
        sztabSession: s,
      };
      const existing = byDate.get(s.date);
      if (existing && existing.length > 0 && !existing[0].pairedActivityId) {
        existing[0] = {
          ...existing[0],
          title: szItem.title,
          categoryLabel: szItem.categoryLabel,
          distanceKm: szItem.distanceKm ?? existing[0].distanceKm,
          durationMin: szItem.durationMin ?? existing[0].durationMin,
          target: szItem.target || existing[0].target,
          description: szItem.description || existing[0].description,
          isSztab: true,
          steps: szItem.steps?.length ? szItem.steps : existing[0].steps,
          sztabSession: s,
        };
      } else {
        byDate.set(s.date, [...(existing ?? []), szItem]);
      }
    }

    return Array.from(byDate.values())
      .flat()
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [intervalsEvents, sessions]);

  const filteredIntervalsList = useMemo(() => {
    if (intervalsFilter === 'upcoming') {
      return mergedIntervalsList.filter((w) => w.date >= todayIso && !w.pairedActivityId);
    }
    if (intervalsFilter === 'completed') {
      return mergedIntervalsList
        .filter((w) => Boolean(w.pairedActivityId) || w.compliance != null)
        .sort((a, b) => b.date.localeCompare(a.date));
    }
    return mergedIntervalsList;
  }, [mergedIntervalsList, intervalsFilter, todayIso]);

  // 4-week mesocycle projection for Month view
  const mesocycleWeeks = useMemo(() => {
    return [0, 1, 2, 3].map((weekOffset) => {
      const label =
        weekOffset === 0
          ? 'Week 1 · Current Microcycle'
          : weekOffset === 1
            ? 'Week 2 · Build (+6%)'
            : weekOffset === 2
              ? 'Week 3 · Peak Overload (+10%)'
              : 'Week 4 · Deload (-30%)';
      const factor = weekOffset === 0 ? 1 : weekOffset === 1 ? 1.06 : weekOffset === 2 ? 1.1 : 0.7;
      const days = weekDates.map((d) => addDaysIso(d, weekOffset * 7));
      return { weekOffset, label, factor, days };
    });
  }, [weekDates]);

  return (
    <div className="space-y-4">
      {/* Skipped / Rejected Sessions Banner */}
      {!stagedProposal &&
        sessions.some((s) => (acceptanceLedger?.[s.id]?.status ?? s.acceptanceStatus) === 'rejected') && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[var(--text-primary)]">
              <strong className="font-semibold">Some pushed sessions were skipped</strong> in a sibling app. Rebalance the week around the skipped workouts.
            </div>
            {onRebalanceAroundSkipped && (
              <button
                type="button"
                onClick={onRebalanceAroundSkipped}
                disabled={isNegotiating}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
              >
                Rebalance Around Skipped
              </button>
            )}
          </div>
        )}

      {/* Staged Proposal Review Banner */}
      {stagedProposal && (
        <section
          role="region"
          aria-label="Staged plan review"
          className="sztab-card p-4 border-sky-500/45 bg-sky-500/8 space-y-2.5"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {stagedProposal.aiUsed ? (
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono-num text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    AI Orchestrated · {stagedProposal.aiModelUsed ?? stagedProposal.modeUsed}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono-num text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                    <Bot className="h-3 w-3" aria-hidden="true" />
                    Staged Proposal · Review
                  </span>
                )}
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  Proposed Plan Ready for Review
                </h2>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                {stagedProposal.summary}
              </p>
              {stagedProposal.aiFallbackReason && !stagedProposal.aiUsed && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  Fallback notice: {stagedProposal.aiFallbackReason}
                </p>
              )}
              <p className="text-[11px] text-[var(--text-muted)]">
                Calendar below previews the staged plan. You can drag sessions to adjust before accepting, or reject to restore your previous schedule.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {onViewNegotiation && (
                <button
                  type="button"
                  onClick={onViewNegotiation}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Negotiation Trail</span>
                </button>
              )}
              {onDiscardProposal && (
                <button
                  type="button"
                  onClick={onDiscardProposal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reject &amp; Restore</span>
                </button>
              )}
              {onApproveProposal && (
                <button
                  type="button"
                  onClick={onApproveProposal}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 cursor-pointer"
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>Accept &amp; Push Plan</span>
                </button>
              )}
            </div>
          </div>

          {onReviseProposal && (
            <form
              className="border-t border-sky-500/25 pt-2.5 flex flex-col sm:flex-row gap-2"
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmed = revisionText.trim();
                if (!trimmed || isNegotiating) return;
                await onReviseProposal(trimmed);
                setRevisionText('');
              }}
            >
              <label htmlFor="calendar-revision-feedback" className="sr-only">
                Text feedback to revise the proposed plan
              </label>
              <div className="relative flex-1">
                <MessageSquareText
                  className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-sky-600 dark:text-sky-400"
                  aria-hidden="true"
                />
                <textarea
                  id="calendar-revision-feedback"
                  rows={2}
                  value={revisionText}
                  onChange={(e) => setRevisionText(e.target.value)}
                  placeholder="Text feedback on proposed plan (e.g., 'Move Thursday intervals to Wednesday, keep Friday lighter, put climbing on Saturday')…"
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                />
              </div>
              <button
                type="submit"
                disabled={isNegotiating || !revisionText.trim()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50 cursor-pointer shrink-0 self-end sm:self-stretch"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isNegotiating ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{isNegotiating ? 'Revising…' : 'Revise Plan with Feedback'}</span>
              </button>
            </form>
          )}
        </section>
      )}

      {/* Today's Planned Sessions Spotlight */}
      <section
        aria-label="Planned Today"
        className="sztab-card p-3.5 border-amber-500/35 bg-amber-500/5 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 font-mono-num text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
              SZTAB · Today ({todayIso})
            </span>
            <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Today&apos;s Planned Training
            </h2>
          </div>
          <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
            {todaySztabSessions.length + todayIntervalsEvents.length > 0
              ? `${todaySztabSessions.length + todayIntervalsEvents.length} session(s) today`
              : nextUpcomingSztab
                ? `Rest / Open today · Next: ${nextUpcomingSztab.date} (${nextUpcomingSztab.title})`
                : 'No sessions scheduled today'}
          </span>
        </div>

        {(todaySztabSessions.length > 0 || todayIntervalsEvents.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {todaySztabSessions.map((s) => {
              const meta = SPORT_META[s.sport];
              return (
                <button
                  key={`today-${s.id}`}
                  type="button"
                  onClick={() => setInspectedSession(s)}
                  className="text-left rounded-xl border bg-[var(--bg-surface)] p-3 hover:shadow-sm transition-all cursor-pointer space-y-1.5"
                  style={{
                    borderColor: meta.borderVar,
                    borderLeftWidth: '4px',
                    borderLeftColor: meta.accentVar,
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                        {meta.name}
                      </span>
                      <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.5 font-mono-num text-[9px] font-bold uppercase text-amber-700 dark:text-amber-300">
                        SZTAB
                      </span>
                    </div>
                    <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                      {s.startTime} · {formatMinutes(s.durationMin)}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-[var(--text-primary)]">{s.title}</div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono-num text-[10px] text-[var(--text-secondary)]">
                    <span className="rounded bg-[var(--bg-surface-elevated)] px-1.5 py-0.5">
                      {formatCategoryLabel(s.category)}
                    </span>
                    {s.sport === 'biegatak' && s.distanceKm ? (
                      <span className="rounded bg-amber-500/12 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                        {s.distanceKm} km
                      </span>
                    ) : null}
                    {s.targetPace && (
                      <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
                        {s.targetPace}
                      </span>
                    )}
                    {s.targetHrZone && (
                      <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">
                        {s.targetHrZone}
                      </span>
                    )}
                    {s.exercises && s.exercises.length > 0 && (
                      <span className="truncate text-[var(--text-muted)]">
                        {s.exercises.slice(0, 2).join(' · ')}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}

            {todayIntervalsEvents.map((ev) => (
              <div
                key={`today-icu-${ev.id}`}
                className="rounded-xl border border-amber-500/35 bg-[var(--bg-surface)] p-3 space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded border border-sky-500/35 bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-bold text-sky-700 dark:text-sky-300">
                    Intervals.icu
                  </span>
                  <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                    {ev.durationMin ? `${ev.durationMin}m` : ev.category}
                    {ev.distanceKm ? ` · ${ev.distanceKm} km` : ''}
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--text-primary)]">{ev.name}</div>
                {ev.description && (
                  <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                    {ev.description}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Calendar Toolbar */}
      <div className="sztab-card p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Week / Month Toggle */}
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('week')}
              aria-pressed={viewMode === 'week'}
              className={`rounded-md px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                viewMode === 'week'
                  ? 'bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Week Time-Grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode('month')}
              aria-pressed={viewMode === 'month'}
              className={`rounded-md px-3 py-1 text-xs font-semibold cursor-pointer transition-colors ${
                viewMode === 'month'
                  ? 'bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Month Mesocycle
            </button>
          </div>

          {/* Causal Arc Filters */}
          <div className="flex items-center gap-1.5 text-xs">
            <GitBranch className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            <span className="text-[var(--text-secondary)] font-medium">Causal Arcs:</span>
            {(['all', 'interference', 'synergy', 'off'] as ArcFilter[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setArcFilter(mode)}
                aria-pressed={arcFilter === mode}
                className={`rounded-md px-2 py-1 text-[11px] font-semibold capitalize border cursor-pointer ${
                  arcFilter === mode
                    ? 'border-[var(--accent-command)] bg-[var(--bg-surface-muted)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 font-mono-num text-[11px] font-semibold text-rose-600 dark:text-rose-300">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {criticalCount} Critical
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 font-mono-num text-[11px] font-semibold text-amber-700 dark:text-amber-300">
            {warningCount} Warn
          </span>
          <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 font-mono-num text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {synergyCount} Synergy
          </span>

          <button
            type="button"
            onClick={() => setShowGcalPanel((v) => !v)}
            aria-expanded={showGcalPanel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/12 px-3 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-500/20 cursor-pointer"
          >
            <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sync to Google Calendar</span>
          </button>
        </div>
      </div>

      {/* Sync to Google Calendar Diff & Push Panel */}
      {showGcalPanel && (
        <section className="sztab-card p-4 border-blue-500/40 bg-blue-500/5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
                  <CalendarIcon className="h-4 w-4 text-blue-500" aria-hidden="true" />
                  Google Calendar Diff &amp; Two-Way Push
                </h3>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    gcalConnected
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                  }`}
                >
                  {gcalConnected ? 'Connected' : 'Not Connected'}
                </span>
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Idempotent sync using <code>extendedProperties.private.sztabSessionId</code>.
                {gcalLastSyncAt ? ` Last synced: ${new Date(gcalLastSyncAt).toLocaleTimeString()}` : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {gcalConnected && onDisconnectGCal ? (
                <button
                  type="button"
                  onClick={onDisconnectGCal}
                  disabled={gcalSyncing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  <Link2Off className="h-3.5 w-3.5" aria-hidden="true" />
                  Disconnect
                </button>
              ) : (
                onConnectGCal && (
                  <button
                    type="button"
                    onClick={onConnectGCal}
                    disabled={gcalSyncing}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-500/25 cursor-pointer"
                  >
                    <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Connect Google Calendar
                  </button>
                )
              )}
              <button
                type="button"
                onClick={onReadGCalBusy}
                disabled={gcalSyncing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${gcalSyncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                Read Busy Slots
              </button>
              <button
                type="button"
                onClick={onSyncGCal}
                disabled={gcalSyncing}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60 cursor-pointer"
              >
                <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                Push {gcalDiff.toCreate.length + gcalDiff.toUpdate.length} Events
              </button>
              {onDownloadIcs && (
                <button
                  type="button"
                  onClick={onDownloadIcs}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download .ics
                </button>
              )}
            </div>
          </div>

          {!gcalClientIdConfigured && (
            <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-100 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Direct two-way sync requires a Google OAuth Web Client ID in{' '}
                  <strong>Command → Cloud Vault &amp; API Keys</strong>, or use <strong>Download .ics</strong>.
                </span>
                <div className="flex items-center gap-1.5 text-[11px]">
                  <span>Origin:</span>
                  <code className="rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-num">
                    {typeof window !== 'undefined' ? window.location.origin : 'https://www.pawelpiela.com'}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      const origin =
                        typeof window !== 'undefined'
                          ? window.location.origin
                          : 'https://www.pawelpiela.com';
                      void navigator.clipboard?.writeText(origin);
                      setCopiedOrigin(true);
                      setTimeout(() => setCopiedOrigin(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    <span>{copiedOrigin ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <a
                  href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  1. Enable Calendar API <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <a
                  href="https://console.cloud.google.com/apis/credentials/consent"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  2. OAuth Consent Screen <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <a
                  href="https://console.cloud.google.com/apis/credentials"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  3. Create OAuth Client ID <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <a
                  href="https://developers.google.com/calendar/api/quickstart/js"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  4. Google Quickstart Guide <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="text-[var(--text-muted)]">To Create</div>
              <div className="font-mono-num text-lg font-bold text-emerald-600 dark:text-emerald-400">
                +{gcalDiff.toCreate.length}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="text-[var(--text-muted)]">To Update</div>
              <div className="font-mono-num text-lg font-bold text-sky-600 dark:text-sky-400">
                ~{gcalDiff.toUpdate.length}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="text-[var(--text-muted)]">To Delete</div>
              <div className="font-mono-num text-lg font-bold text-rose-600 dark:text-rose-400">
                -{gcalDiff.toDeleteIds.length}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5">
              <div className="text-[var(--text-muted)]">Busy Conflicts</div>
              <div className="font-mono-num text-lg font-bold text-amber-600 dark:text-amber-400">
                {gcalDiff.conflicts.length}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* WEEK TIME-GRID */}
      {viewMode === 'week' ? (
        <div className="sztab-card p-3 sm:p-4 overflow-x-auto">
          <div ref={gridContainerRef} className="relative min-w-[820px]">
            {/* Floating Edge Inspector Overlay (zero vertical layout shift) */}
            {activeEdge && activeArc && (
              <div
                role="status"
                className={`sztab-card absolute z-30 p-3 shadow-xl border-l-4 ${
                  selectedEdgeId === activeEdge.id ? 'pointer-events-auto' : 'pointer-events-none'
                }`}
                style={{
                  borderLeftColor: getArcStroke(activeEdge),
                  top: activeArc.midY < 160 ? activeArc.midY + 14 : activeArc.midY - 14,
                  ...(activeArc.midY >= 160 ? { transform: 'translateY(-100%)' } : {}),
                  left: `clamp(8px, calc(${activeArc.midX}px - 170px), calc(100% - 348px))`,
                  width: 'min(340px, calc(100% - 16px))',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-[var(--text-primary)]">
                      <span className="uppercase font-mono-num px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)] text-[10px]">
                        {activeEdge.kind} · {activeEdge.severity}
                      </span>
                      <span>{activeEdge.title}</span>
                    </div>
                    <div className="font-mono-num text-[10px] text-[var(--text-muted)]">
                      {activeEdge.hoursApart}h apart · {SYSTEM_META[activeEdge.system].short}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">{activeEdge.explanation}</p>
                    {activeEdge.recommendation && (
                      <p className="text-xs font-medium text-[var(--text-primary)]">
                        Recommendation: {activeEdge.recommendation}
                      </p>
                    )}
                    {selectedEdgeId !== activeEdge.id && (
                      <p className="text-[10px] text-[var(--text-muted)]">Click dot to pin</p>
                    )}
                  </div>
                  {selectedEdgeId === activeEdge.id && (
                    <button
                      type="button"
                      onClick={() => setSelectedEdgeId(null)}
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer shrink-0"
                      aria-label="Clear selected causal edge"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}
            {/* SVG Causal Interference & Synergy Arc Overlay */}
            {arcGeometries.length > 0 && (
              <svg
                className="pointer-events-none absolute inset-0 h-full w-full z-20 overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id="sztab-arrow-critical"
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0,0 L6,3 L0,6 Z" fill="#e11d48" />
                  </marker>
                  <marker
                    id="sztab-arrow-warning"
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0,0 L6,3 L0,6 Z" fill="#f59e0b" />
                  </marker>
                  <marker
                    id="sztab-arrow-synergy"
                    markerWidth="6"
                    markerHeight="6"
                    refX="5"
                    refY="3"
                    orient="auto"
                  >
                    <path d="M0,0 L6,3 L0,6 Z" fill="#10b981" />
                  </marker>
                </defs>

                {arcGeometries.map(({ edge, x1, y1, x2, y2, cx1, cy1, cx2, cy2, midX, midY }) => {
                  const stroke = getArcStroke(edge);
                  const isHighlighted =
                    hoveredEdgeId === edge.id || selectedEdgeId === edge.id;
                  const marker =
                    edge.kind === 'synergy'
                      ? 'url(#sztab-arrow-synergy)'
                      : edge.severity === 'critical'
                        ? 'url(#sztab-arrow-critical)'
                        : 'url(#sztab-arrow-warning)';

                  return (
                    <g
                      key={edge.id}
                      className="pointer-events-auto cursor-pointer"
                      onMouseEnter={() => setHoveredEdgeId(edge.id)}
                      onMouseLeave={() => setHoveredEdgeId(null)}
                      onClick={() =>
                        setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id))
                      }
                    >
                      <path
                        d={`M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={10}
                      />
                      <circle cx={midX} cy={midY} r={11} fill="transparent" />
                      <path
                        className="pointer-events-none"
                        d={`M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isHighlighted ? 3 : 2}
                        strokeDasharray={edge.kind === 'interference' ? '5 4' : undefined}
                        strokeOpacity={isHighlighted ? 0.95 : 0.65}
                        markerEnd={marker}
                      />
                      <circle
                        className="pointer-events-none"
                        cx={midX}
                        cy={midY}
                        r={isHighlighted ? 6.5 : 5}
                        fill={stroke}
                        stroke="var(--bg-surface)"
                        strokeWidth={2}
                      />
                    </g>
                  );
                })}
              </svg>
            )}

            {/* Day Headers */}
            <div className="grid grid-cols-[4.5rem_repeat(7,minmax(0,1fr))] gap-2 mb-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] self-end pb-1">
                Slot
              </div>
              {weekDates.map((date) => {
                const { weekday, shortDate } = formatDayLabel(date);
                const dayAvail = availability.find((a) => a.date === date);
                const isHol = Boolean(dayAvail?.isIrishBankHoliday);
                const isWknd = isWeekendIso(date);
                return (
                  <div
                    key={date}
                    title={isHol && dayAvail?.holidayName ? `Irish Bank Holiday: ${dayAvail.holidayName}` : undefined}
                    className={`rounded-lg border px-2.5 py-1.5 text-center ${
                      isHol
                        ? 'bg-emerald-500/10 border-emerald-500/35'
                        : 'bg-[var(--bg-surface-elevated)] border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1 text-xs font-bold text-[var(--text-primary)]">
                      <span>{weekday}</span>
                      {isHol && (
                        <span className="rounded px-1 py-0.5 text-[9px] font-semibold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                          IE Hol
                        </span>
                      )}
                      {!isHol && isWknd && (
                        <span className="rounded px-1 py-0.5 text-[9px] font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300">
                          Wknd
                        </span>
                      )}
                    </div>
                    <div className="font-mono-num text-[11px] text-[var(--text-muted)]">
                      {shortDate}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Slot Rows */}
            <div className="space-y-2">
              {SLOTS.map((slot) => (
                <div
                  key={slot.id}
                  className="grid grid-cols-[4.5rem_repeat(7,minmax(0,1fr))] gap-2 items-stretch"
                >
                  <div className="flex flex-col justify-center rounded-lg bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] px-2 py-2">
                    <span className="font-mono-num text-xs font-bold text-[var(--text-primary)]">
                      {slot.label}
                    </span>
                    <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                      {slot.window}
                    </span>
                  </div>

                  {weekDates.map((date) => {
                    const cellKey = `${date}:${slot.id}`;
                    const cellSessions = sessions.filter(
                      (s) => s.date === date && s.slot === slot.id,
                    );
                    const dayAvail = availability.find((a) => a.date === date);
                    const cellBusy = busyBlocks.filter((b) => {
                      if (b.date !== date) return false;
                      const hour = Number(b.startTime.split(':')[0] ?? 12);
                      if (dayAvail?.anytime && !dayAvail.lunch && !dayAvail.evening) {
                        return slot.id === 'anytime';
                      }
                      if (slot.id === 'lunch') return hour >= 11 && hour < 15;
                      if (slot.id === 'evening') return hour >= 18;
                      return hour < 11 || (hour >= 15 && hour < 18);
                    });
                    const isOpen = dayAvail ? dayAvail[slot.id] : true;
                    const isDropHere = dropTarget === cellKey;

                    return (
                      <div
                        key={cellKey}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDropTarget(cellKey);
                        }}
                        onDragLeave={() => setDropTarget(null)}
                        onDrop={(e) => {
                          e.preventDefault();
                          setDropTarget(null);
                          const sid = e.dataTransfer.getData('text/plain') || draggedSessionId;
                          if (sid) {
                            onMoveSession(sid, date, slot.id);
                          }
                          setDraggedSessionId(null);
                        }}
                        className={`min-h-[6.5rem] rounded-xl border p-1.5 space-y-1.5 transition-colors ${
                          isDropHere
                            ? 'border-sky-500 bg-sky-500/12 border-dashed'
                            : isOpen
                              ? 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)]/60'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)]/60 opacity-75'
                        }`}
                      >
                        {/* Google Calendar Busy Blocks */}
                        {cellBusy.map((block) => (
                          <div
                            key={block.id}
                            className="rounded-md border px-2 py-1 text-[10px]"
                            style={{
                              backgroundColor: 'var(--sport-gcal-soft)',
                              borderColor: 'var(--sport-gcal-border)',
                              color: 'var(--sport-gcal)',
                            }}
                          >
                            <div className="font-mono-num font-semibold">
                              {block.startTime}–{block.endTime} · GCal
                            </div>
                            <div className="truncate font-medium text-[var(--text-primary)]">
                              {block.summary}
                            </div>
                          </div>
                        ))}

                        {/* Planned / Staged Workout Cards */}
                        {cellSessions.map((session) => {
                          const meta = SPORT_META[session.sport];
                          const hasConflict = conflictSessionIds.has(session.id);

                          return (
                            <article
                              key={session.id}
                              ref={setCardRef(session.id)}
                              draggable
                              onDragStart={(e) => {
                                setDraggedSessionId(session.id);
                                e.dataTransfer.setData('text/plain', session.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                              onDragEnd={() => {
                                setDraggedSessionId(null);
                                setDropTarget(null);
                              }}
                              onClick={() => setInspectedSession(session)}
                              className="group relative rounded-lg border bg-[var(--bg-surface)] p-2 shadow-xs hover:shadow-md transition-all cursor-pointer select-none"
                              style={{
                                borderColor: hasConflict ? 'var(--status-critical)' : meta.borderVar,
                                borderLeftWidth: '4px',
                                borderLeftColor: meta.accentVar,
                              }}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span
                                    className="text-[10px] font-bold uppercase tracking-wide"
                                    style={{ color: meta.accentVar }}
                                  >
                                    {meta.shortName}
                                  </span>
                                  <span
                                    title="Session scheduled by SZTAB"
                                    className="rounded-full border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.2 font-mono-num text-[8px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300"
                                  >
                                    SZTAB
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                                    {session.startTime}
                                  </span>
                                  <GripVertical
                                    className="h-3 w-3 text-[var(--text-muted)] opacity-50 group-hover:opacity-100"
                                    aria-hidden="true"
                                  />
                                </div>
                              </div>

                              <div className="mt-0.5 text-xs font-semibold leading-tight text-[var(--text-primary)] line-clamp-2">
                                {session.title}
                              </div>

                              <div className="mt-1 flex flex-wrap items-center gap-1 text-[9px] font-mono-num text-[var(--text-secondary)]">
                                <span className="rounded bg-[var(--bg-surface-elevated)] px-1 py-0.5">
                                  {formatCategoryLabel(session.category)}
                                </span>
                                {session.sport === 'biegatak' && session.distanceKm ? (
                                  <span className="rounded bg-amber-500/12 px-1 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                                    {session.distanceKm} km
                                  </span>
                                ) : null}
                                {session.sport === 'biegatak' && (session.targetPace || session.targetHrZone) ? (
                                  <span className="rounded bg-sky-500/12 px-1 py-0.5 text-sky-700 dark:text-sky-300">
                                    {session.targetPace || session.targetHrZone}
                                  </span>
                                ) : null}
                                {session.sport === 'fieldwork' && session.fieldworkEquipmentLabel ? (
                                  <span className="rounded bg-emerald-500/12 px-1 py-0.5 text-emerald-700 dark:text-emerald-300 truncate max-w-[120px]">
                                    {session.fieldworkEquipmentLabel}
                                  </span>
                                ) : null}
                                {session.sport !== 'biegatak' && session.exercises && session.exercises.length > 0 ? (
                                  <span className="truncate text-[var(--text-muted)]">
                                    {session.exercises.length} {session.sport === 'cruxlab' ? 'drills' : 'ex'}
                                  </span>
                                ) : null}
                              </div>

                              <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] font-mono-num">
                                <span className="text-[var(--text-secondary)]">
                                  {formatMinutes(session.durationMin)} · {session.systemLoad.totalTss} TSS
                                </span>
                                {(() => {
                                  const acc = acceptanceLedger?.[session.id]?.status ?? session.acceptanceStatus;
                                  if (acc === 'accepted') {
                                    return (
                                      <span className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                        Accepted
                                      </span>
                                    );
                                  }
                                  if (acc === 'rejected') {
                                    return (
                                      <span className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase bg-rose-500/15 text-rose-700 dark:text-rose-300">
                                        Skipped
                                      </span>
                                    );
                                  }
                                  if (acc === 'pending' && session.syncStatus === 'synced') {
                                    return (
                                      <span className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                        Pending in App
                                      </span>
                                    );
                                  }
                                  return (
                                    <span
                                      className={`rounded px-1 py-0.5 text-[9px] font-semibold uppercase ${
                                        session.syncStatus === 'synced'
                                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                          : session.syncStatus === 'staged'
                                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                            : 'bg-[var(--bg-surface-muted)] text-[var(--text-muted)]'
                                      }`}
                                    >
                                      {session.syncStatus}
                                    </span>
                                  );
                                })()}
                              </div>

                              {hasConflict && (
                                <div className="mt-1 flex items-center gap-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                  <span>GCal overlap</span>
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <p className="mt-2.5 text-[11px] text-[var(--text-muted)]">
            Tip: Drag &amp; drop any session card to reschedule with live interference re-check, or click a card to inspect steps, deep-link to its app, or move it via keyboard.
          </p>
        </div>
      ) : (
        /* MONTH MESOCYCLE VIEW */
        <div className="space-y-3">
          {mesocycleWeeks.map((wk) => {
            const weekTss = Math.round(
              sessions.reduce((acc, s) => acc + s.systemLoad.totalTss, 0) * wk.factor,
            );
            return (
              <section key={wk.weekOffset} className="sztab-card p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">{wk.label}</h3>
                  <span className="font-mono-num text-xs font-semibold text-[var(--text-secondary)]">
                    Projected ~{weekTss} TSS
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-7 gap-2">
                  {wk.days.map((date, dayIdx) => {
                    const baseDate = weekDates[dayIdx];
                    const daySessions = sessions.filter((s) => s.date === baseDate);
                    const { weekday, shortDate } = formatDayLabel(date);
                    return (
                      <div
                        key={date}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2 min-h-[5rem]"
                      >
                        <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)] mb-1">
                          <span className="font-bold text-[var(--text-primary)]">{weekday}</span>
                          <span>{shortDate}</span>
                        </div>
                        <div className="space-y-1">
                          {daySessions.map((s) => (
                            <button
                              key={`${date}-${s.id}`}
                              type="button"
                              onClick={() => setInspectedSession(s)}
                              className="w-full text-left rounded px-1.5 py-0.5 text-[10px] font-medium truncate border-l-2 bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] cursor-pointer transition-colors"
                              style={{ borderLeftColor: SPORT_META[s.sport].accentVar }}
                              title={`${s.title} (${formatMinutes(s.durationMin)})`}
                            >
                              {s.title}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {/* Native <dialog> Session Inspector */}
      <dialog
        ref={dialogRef}
        aria-labelledby="session-dialog-title"
        onClose={() => setInspectedSession(null)}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            setInspectedSession(null);
          }
        }}
      >
        {inspectedSession && (() => {
          const sportMeta = SPORT_META[inspectedSession.sport];
          const dayInfo = formatDayLabel(inspectedSession.date);
          const endTime = computeEndTime(inspectedSession.startTime, inspectedSession.durationMin);
          const connectedEdges = edges.filter(
            (e) =>
              e.sourceSessionId === inspectedSession.id ||
              e.targetSessionId === inspectedSession.id,
          );
          const sessionConflicts = gcalDiff.conflicts.filter(
            (c) => c.session.id === inspectedSession.id,
          );
          const totalStepSec = (inspectedSession.intervalsSteps ?? []).reduce(
            (sum, st) => sum + st.durationSec,
            0,
          );
          const maxSystemVal = Math.max(
            1,
            ...SYSTEM_KEYS.map((k) => inspectedSession.systemLoad[k]),
          );
          const appHref = resolveSportDeepLink(
            inspectedSession.sport,
            inspectedSession.deepLink,
          );

          return (
            <div className="flex max-h-[90dvh] flex-col">
              {/* Sticky Header */}
              <div
                className="border-b border-[var(--border-subtle)] px-5 py-4 flex items-start justify-between gap-3 shrink-0"
                style={{ borderTopWidth: '4px', borderTopColor: sportMeta.accentVar }}
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded border px-2 py-0.5 text-[11px] font-bold ${sportMeta.badgeClass}`}>
                      {sportMeta.name}
                    </span>
                    <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 font-mono-num text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                      SZTAB
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                      {TIER_LABELS[inspectedSession.priorityTier].label}
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 font-mono-num text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                      {inspectedSession.slot}
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                      {formatCategoryLabel(inspectedSession.category)}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 font-mono-num text-[10px] font-semibold uppercase ${
                        inspectedSession.syncStatus === 'synced'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : inspectedSession.syncStatus === 'staged'
                            ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'bg-[var(--bg-surface-muted)] text-[var(--text-muted)]'
                      }`}
                    >
                      {inspectedSession.syncStatus}
                    </span>
                  </div>

                  <h1
                    id="session-dialog-title"
                    className="text-lg font-bold leading-snug text-[var(--text-primary)]"
                  >
                    {inspectedSession.title}
                  </h1>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                    <span className="font-mono-num font-medium text-[var(--text-secondary)]">
                      {dayInfo.weekday}, {dayInfo.shortDate} ({inspectedSession.date})
                    </span>
                    <span>·</span>
                    <span className="font-mono-num">
                      {inspectedSession.startTime}
                      {endTime ? `–${endTime}` : ''} ({formatMinutes(inspectedSession.durationMin)})
                    </span>
                    {(inspectedSession.subtitle || inspectedSession.harnessUsed) && (
                      <>
                        <span>·</span>
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {inspectedSession.subtitle || inspectedSession.harnessUsed}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setInspectedSession(null)}
                  aria-label="Close session inspector"
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {/* KPI & Effort Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Duration {inspectedSession.sport === 'biegatak' && inspectedSession.distanceKm ? '· Distance' : ''}
                    </div>
                    <div className="mt-0.5 font-mono-num text-base font-bold text-[var(--text-primary)]">
                      {formatMinutes(inspectedSession.durationMin)}
                      {inspectedSession.sport === 'biegatak' && inspectedSession.distanceKm
                        ? ` · ${inspectedSession.distanceKm} km`
                        : ''}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      {inspectedSession.sport === 'biegatak' && (inspectedSession.targetPace || inspectedSession.targetHrZone)
                        ? 'Target Pace / HR'
                        : 'Total Load'}
                    </div>
                    <div className="mt-0.5 font-mono-num text-sm font-bold text-[var(--text-primary)]">
                      {inspectedSession.sport === 'biegatak' && (inspectedSession.targetPace || inspectedSession.targetHrZone)
                        ? [inspectedSession.targetPace, inspectedSession.targetHrZone].filter(Boolean).join(' · ')
                        : `${inspectedSession.systemLoad.totalTss} TSS`}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5">
                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      Intensity
                    </div>
                    <div className="mt-1">
                      <span
                        className={`inline-block rounded border px-2 py-0.5 text-[11px] font-bold uppercase ${
                          INTENSITY_BADGE[inspectedSession.intensity]
                        }`}
                      >
                        {inspectedSession.intensity}
                      </span>
                    </div>
                  </div>
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5">
                    <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                      <span>Target RPE</span>
                      <span className="font-mono-num font-bold text-[var(--text-primary)]">
                        {inspectedSession.rpe}/10
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(10, inspectedSession.rpe * 10))}%`,
                          backgroundColor: sportMeta.accentVar,
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Coaching Rationale */}
                <div className="rounded-xl border border-sky-500/25 bg-sky-500/6 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                      <Info className="h-3.5 w-3.5" aria-hidden="true" />
                      Coach Rationale
                    </span>
                    {inspectedSession.fieldworkPlanId && (
                      <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                        Template: {inspectedSession.fieldworkPlanId}
                      </span>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                    {inspectedSession.rationale}
                  </p>
                </div>

                {/* 4-System Physiological Load Breakdown */}
                <div className="space-y-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    4-System Physiological Load
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {SYSTEM_KEYS.map((sys) => {
                      const val = inspectedSession.systemLoad[sys];
                      const pct = Math.round((val / maxSystemVal) * 100);
                      return (
                        <div
                          key={sys}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-[var(--text-primary)]">
                              {SYSTEM_META[sys].label}
                            </span>
                            <span className="font-mono-num font-bold text-[var(--text-primary)]">
                              {val}
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(4, pct)}%`,
                                backgroundColor: SYSTEM_META[sys].color,
                              }}
                            />
                          </div>
                          <p className="text-[10px] text-[var(--text-muted)]">
                            {SYSTEM_META[sys].desc}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* BiegaTak Structured Workout Steps */}
                {inspectedSession.intervalsSteps && inspectedSession.intervalsSteps.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        Structured Workout Steps (Intervals.icu)
                      </h2>
                      <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                        {inspectedSession.intervalsSteps.length} steps ·{' '}
                        {formatStepDuration(totalStepSec)}
                      </span>
                    </div>
                    <ol className="space-y-1.5">
                      {inspectedSession.intervalsSteps.map((step, i) => (
                        <li
                          key={i}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono-num text-[10px] text-[var(--text-muted)] w-4">
                              {i + 1}.
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono-num text-[10px] font-bold uppercase ${
                                STEP_TYPE_BADGE[step.type] ??
                                'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {step.type}
                            </span>
                            <span className="font-medium text-[var(--text-primary)]">
                              {step.description}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 font-mono-num text-[11px]">
                            <span className="rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                              {formatStepDuration(step.durationSec)}
                            </span>
                            {step.targetPace && (
                              <span className="rounded bg-amber-500/12 border border-amber-500/30 px-1.5 py-0.5 text-amber-700 dark:text-amber-300">
                                {step.targetPace}
                              </span>
                            )}
                            {step.targetHrZone && (
                              <span className="rounded bg-sky-500/12 border border-sky-500/30 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
                                {step.targetHrZone}
                              </span>
                            )}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {/* Fieldwork / CruxLab Structured Exercises & Protocol */}
                {inspectedSession.exercises && inspectedSession.exercises.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                        {inspectedSession.sport === 'cruxlab'
                          ? 'Climbing Session Protocol'
                          : 'Prescribed Exercises'}
                      </h2>
                      {inspectedSession.exerciseIds && inspectedSession.exerciseIds.length > 0 && (
                        <span className="rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Fieldwork Library Verified ({inspectedSession.exerciseIds.length} IDs)
                        </span>
                      )}
                    </div>
                    <ol className="space-y-1.5">
                      {inspectedSession.exercises.map((ex, i) => {
                        const parsed = parseExerciseDisplay(ex);
                        return (
                          <li
                            key={i}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono-num text-[10px] text-[var(--text-muted)] w-4">
                                {i + 1}.
                              </span>
                              <span className="font-medium text-[var(--text-primary)]">
                                {parsed.name}
                              </span>
                            </div>
                            {parsed.dose && (
                              <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono-num text-[11px] font-semibold text-[var(--text-secondary)]">
                                {parsed.dose}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                )}

                {/* Connected Causal Relationships & GCal Conflicts */}
                {(connectedEdges.length > 0 || sessionConflicts.length > 0) && (
                  <div className="space-y-2">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                      Cross-Session Relationships &amp; Calendar Checks
                    </h2>
                    <div className="space-y-1.5">
                      {sessionConflicts.map(({ busyBlock }) => (
                        <div
                          key={busyBlock.id}
                          className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-700 dark:text-rose-200"
                        >
                          <div className="font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            Google Calendar Conflict: {busyBlock.summary} ({busyBlock.startTime}–
                            {busyBlock.endTime})
                          </div>
                        </div>
                      ))}
                      {connectedEdges.map((edge) => {
                        const otherId =
                          edge.sourceSessionId === inspectedSession.id
                            ? edge.targetSessionId
                            : edge.sourceSessionId;
                        const other = sessions.find((s) => s.id === otherId);
                        return (
                          <div
                            key={edge.id}
                            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5 text-xs space-y-1 border-l-4"
                            style={{ borderLeftColor: getArcStroke(edge) }}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[var(--text-primary)]">
                              <span>
                                {edge.kind.toUpperCase()} · {edge.title}
                              </span>
                              <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                                {edge.hoursApart}h apart
                                {other ? ` · ${other.title} (${other.date})` : ''}
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--text-secondary)]">
                              {edge.explanation}
                            </p>
                            {edge.recommendation && (
                              <p className="text-[11px] font-medium text-[var(--text-primary)]">
                                Recommendation: {edge.recommendation}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Keyboard-accessible Reschedule */}
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    Quick Move:
                  </span>
                  <select
                    aria-label="Move session to day"
                    value={inspectedSession.date}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      onMoveSession(inspectedSession.id, nextDate, inspectedSession.slot);
                      setInspectedSession({ ...inspectedSession, date: nextDate });
                    }}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  >
                    {weekDates.map((d) => (
                      <option key={d} value={d}>
                        {formatDayLabel(d).weekday} ({d})
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Move session to time slot"
                    value={inspectedSession.slot}
                    onChange={(e) => {
                      const nextSlot = e.target.value as TimeSlot;
                      onMoveSession(inspectedSession.id, inspectedSession.date, nextSlot);
                      setInspectedSession({ ...inspectedSession, slot: nextSlot });
                    }}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  >
                    {SLOTS.map((sl) => (
                      <option key={sl.id} value={sl.id}>
                        {sl.label} ({sl.window})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Sticky Footer */}
              <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0">
                <a
                  href={appHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                >
                  <span>Open in {sportMeta.name}</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>

                <button
                  type="button"
                  onClick={() => setInspectedSession(null)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-sky-400 px-3.5 py-1.5 text-xs font-semibold text-white dark:text-slate-950 cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Done
                </button>
              </div>
            </div>
          );
        })()}
      </dialog>

      {/* Intervals.icu Planned Workouts & Compliance (All workouts + SZTAB tag) */}
      <section className="sztab-card p-4 space-y-3" aria-label="Intervals.icu Planned Workouts and Compliance">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              Intervals.icu Planned Workouts &amp; Compliance
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              All scheduled Intervals.icu workouts merged with SZTAB running prescriptions. Click any workout to inspect distance, pace, and steps.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                {
                  id: 'upcoming',
                  label: `Today & Upcoming (${mergedIntervalsList.filter((w) => w.date >= todayIso && !w.pairedActivityId).length})`,
                },
                { id: 'all', label: `All (${mergedIntervalsList.length})` },
                {
                  id: 'completed',
                  label: `Completed (${mergedIntervalsList.filter((w) => Boolean(w.pairedActivityId) || w.compliance != null).length})`,
                },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setIntervalsFilter(f.id)}
                aria-pressed={intervalsFilter === f.id}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border cursor-pointer ${
                  intervalsFilter === f.id
                    ? 'border-[var(--accent-command)] bg-[var(--bg-surface-muted)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {f.label}
              </button>
            ))}
            {onRefreshIntervalsEvents && (
              <button
                type="button"
                onClick={onRefreshIntervalsEvents}
                disabled={intervalsEventsLoading}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <RefreshCw
                  className={`h-3 w-3 ${intervalsEventsLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </div>

        {filteredIntervalsList.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-2">
            No workouts match this filter. Open BiegaTak or configure Intervals.icu keys in Command → Cloud Vault to sync your calendar.
          </p>
        ) : (
          <div className="space-y-2 max-h-[26rem] overflow-y-auto pr-1">
            {filteredIntervalsList.map((w) => {
              const isExpanded = expandedIntervalsId === w.id;
              const isToday = w.date === todayIso;
              return (
                <div
                  key={`${w.id}-${w.date}`}
                  className={`rounded-xl border bg-[var(--bg-surface-elevated)] transition-colors ${
                    isToday ? 'border-amber-500/55 bg-amber-500/5' : 'border-[var(--border-subtle)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (w.sztabSession) {
                        setInspectedSession(w.sztabSession);
                      } else {
                        setExpandedIntervalsId(isExpanded ? null : w.id);
                      }
                    }}
                    className="w-full text-left px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono-num text-[11px] font-semibold text-[var(--text-secondary)]">
                          {w.date}
                        </span>
                        {isToday && (
                          <span className="rounded-full bg-amber-500 px-1.5 py-0.2 font-mono-num text-[9px] font-bold uppercase text-white">
                            TODAY
                          </span>
                        )}
                        {w.isSztab && (
                          <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-1.5 py-0.2 font-mono-num text-[9px] font-bold uppercase text-amber-700 dark:text-amber-300">
                            SZTAB
                          </span>
                        )}
                        <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {w.title}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono-num text-[10px] text-[var(--text-muted)]">
                        <span>{w.categoryLabel}</span>
                        {w.distanceKm ? <span>· {w.distanceKm} km</span> : null}
                        {w.durationMin ? <span>· {w.durationMin}m</span> : null}
                        {w.target ? <span>· {w.target}</span> : null}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {w.compliance != null ? (
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono-num text-[10px] font-semibold ${
                            w.compliance >= 88 && w.compliance <= 115
                              ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {w.compliance}%
                        </span>
                      ) : w.pairedActivityId ? (
                        <span className="rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                          Completed
                        </span>
                      ) : (
                        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono-num text-[10px] text-[var(--text-muted)]">
                          Planned
                        </span>
                      )}
                    </div>
                  </button>

                  {isExpanded && !w.sztabSession && (
                    <div className="border-t border-[var(--border-subtle)] px-3 py-2.5 text-xs space-y-2 bg-[var(--bg-surface)] rounded-b-xl">
                      {w.description && (
                        <p className="text-[var(--text-secondary)] whitespace-pre-wrap">
                          {w.description}
                        </p>
                      )}
                      {w.steps && w.steps.length > 0 && (
                        <ol className="space-y-1">
                          {w.steps.map((st, idx) => (
                            <li
                              key={idx}
                              className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-[var(--text-primary)]"
                            >
                              <span>
                                {idx + 1}. {st.label}
                              </span>
                              <span className="text-[var(--text-muted)]">
                                {st.durationSec ? formatStepDuration(st.durationSec) : ''}
                                {st.distanceM ? ` · ${(st.distanceM / 1000).toFixed(2)} km` : ''}
                                {st.targetPace ? ` · ${st.targetPace}` : ''}
                                {st.targetHrZone ? ` · ${st.targetHrZone}` : ''}
                              </span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
