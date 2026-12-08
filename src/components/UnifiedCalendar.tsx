import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Calendar as CalendarIcon,
  CalendarPlus,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  GitBranch,
  GripVertical,
  Info,
  Link2,
  Link2Off,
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
  OrchestrationProposal,
  SztabSession,
  TimeSlot,
} from '../types/sztab';
import { isWeekendIso } from '../engine/irishHolidays';
import {
  formatDayLabel,
  formatMinutes,
  SPORT_META,
  SYSTEM_KEYS,
  SYSTEM_META,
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
  onMoveSession: (sessionId: string, newDate: string, newSlot: TimeSlot) => void;
  onApproveProposal?: () => void;
  onDiscardProposal?: () => void;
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
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function getArcStroke(edge: CausalEdge): string {
  if (edge.kind === 'synergy') return '#10b981';
  if (edge.severity === 'critical') return '#e11d48';
  if (edge.severity === 'warning') return '#f59e0b';
  return '#38bdf8';
}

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
  onMoveSession,
  onApproveProposal,
  onDiscardProposal,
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
        </section>
      )}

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
            <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              Direct two-way sync requires a Google OAuth Web Client ID in{' '}
              <strong>Command → Cloud Vault &amp; API Keys</strong> (Authorized JS Origin:{' '}
              <code>https://www.pawelpiela.com</code>), or use <strong>Download .ics</strong> for instant one-click import.
            </p>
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

      {/* Active Edge Tooltip / Inspector Banner */}
      {activeEdge && viewMode === 'week' && (
        <div
          role="status"
          className="sztab-card p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-l-4"
          style={{ borderLeftColor: getArcStroke(activeEdge) }}
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
              <span className="uppercase font-mono-num px-1.5 py-0.5 rounded bg-[var(--bg-surface-muted)]">
                {activeEdge.kind} · {activeEdge.severity}
              </span>
              <span>{activeEdge.title}</span>
              <span className="font-mono-num text-[var(--text-muted)]">
                ({activeEdge.hoursApart}h apart · {SYSTEM_META[activeEdge.system].short})
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">{activeEdge.explanation}</p>
            {activeEdge.recommendation && (
              <p className="text-xs font-medium text-[var(--text-primary)]">
                Recommendation: {activeEdge.recommendation}
              </p>
            )}
          </div>
          {selectedEdgeId && (
            <button
              type="button"
              onClick={() => setSelectedEdgeId(null)}
              className="self-start sm:self-center rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              aria-label="Clear selected causal edge"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {/* WEEK TIME-GRID */}
      {viewMode === 'week' ? (
        <div className="sztab-card p-3 sm:p-4 overflow-x-auto">
          <div ref={gridContainerRef} className="relative min-w-[820px]">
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
                    <g key={edge.id} className="pointer-events-auto cursor-pointer">
                      <path
                        d={`M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isHighlighted ? 3 : 2}
                        strokeDasharray={edge.kind === 'interference' ? '5 4' : undefined}
                        strokeOpacity={isHighlighted ? 0.95 : 0.65}
                        markerEnd={marker}
                        onMouseEnter={() => setHoveredEdgeId(edge.id)}
                        onMouseLeave={() => setHoveredEdgeId(null)}
                        onClick={() =>
                          setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id))
                        }
                      />
                      <circle
                        cx={midX}
                        cy={midY}
                        r={isHighlighted ? 7 : 5}
                        fill={stroke}
                        stroke="var(--bg-surface)"
                        strokeWidth={2}
                        onMouseEnter={() => setHoveredEdgeId(edge.id)}
                        onMouseLeave={() => setHoveredEdgeId(null)}
                        onClick={() =>
                          setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id))
                        }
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
                                <span
                                  className="text-[10px] font-bold uppercase tracking-wide"
                                  style={{ color: meta.accentVar }}
                                >
                                  {meta.shortName}
                                </span>
                                <div className="flex items-center gap-1">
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

                              <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] font-mono-num">
                                <span className="text-[var(--text-secondary)]">
                                  {formatMinutes(session.durationMin)} · {session.systemLoad.totalTss} TSS
                                </span>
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
                            <div
                              key={`${date}-${s.id}`}
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium truncate border-l-2 bg-[var(--bg-surface)]"
                              style={{ borderLeftColor: SPORT_META[s.sport].accentVar }}
                              title={s.title}
                            >
                              {s.title}
                            </div>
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
      >
        {inspectedSession && (
          <div className="p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                      SPORT_META[inspectedSession.sport].badgeClass
                    }`}
                  >
                    {SPORT_META[inspectedSession.sport].name}
                  </span>
                  <span className="font-mono-num text-xs text-[var(--text-muted)]">
                    {inspectedSession.date} · {inspectedSession.startTime} ({formatMinutes(inspectedSession.durationMin)})
                  </span>
                </div>
                <h1
                  id="session-dialog-title"
                  className="mt-1.5 text-lg font-bold text-[var(--text-primary)]"
                >
                  {inspectedSession.title}
                </h1>
              </div>

              <button
                type="button"
                onClick={() => setInspectedSession(null)}
                aria-label="Close session inspector"
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              <Info className="inline h-3.5 w-3.5 mr-1 text-sky-500" aria-hidden="true" />
              {inspectedSession.rationale}
            </p>

            {/* 4-System Load Breakdown */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {SYSTEM_KEYS.map((sys) => (
                <div
                  key={sys}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2"
                >
                  <div className="text-[10px] text-[var(--text-muted)]">
                    {SYSTEM_META[sys].short}
                  </div>
                  <div className="font-mono-num text-sm font-bold text-[var(--text-primary)]">
                    {inspectedSession.systemLoad[sys]}
                  </div>
                </div>
              ))}
            </div>

            {/* Exercises or Intervals Steps */}
            {inspectedSession.exercises && inspectedSession.exercises.length > 0 && (
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5">
                  Exercises
                </h2>
                <ul className="list-disc pl-5 text-xs text-[var(--text-primary)] space-y-0.5">
                  {inspectedSession.exercises.map((ex, i) => (
                    <li key={i}>{ex}</li>
                  ))}
                </ul>
              </div>
            )}

            {inspectedSession.intervalsSteps && inspectedSession.intervalsSteps.length > 0 && (
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-1.5">
                  Intervals.icu Workout Steps
                </h2>
                <div className="space-y-1">
                  {inspectedSession.intervalsSteps.map((step, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-medium text-[var(--text-primary)]">
                        <span className="uppercase font-mono-num text-[10px] text-[var(--text-muted)] mr-2">
                          {step.type}
                        </span>
                        {step.description}
                      </span>
                      <span className="font-mono-num text-[var(--text-secondary)]">
                        {Math.round(step.durationSec / 60)}m {step.targetPace ?? step.targetHrZone ?? ''}
                      </span>
                    </div>
                  ))}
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

            <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)]">
              <a
                href={inspectedSession.deepLink || SPORT_META[inspectedSession.sport].defaultDeepLink}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-600 dark:text-sky-400 hover:underline"
              >
                <span>Open in {SPORT_META[inspectedSession.sport].name}</span>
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
        )}
      </dialog>
    </div>
  );
}
