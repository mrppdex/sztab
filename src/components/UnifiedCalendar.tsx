import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar as CalendarIcon,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Flag,
  Sparkles,
  X,
} from 'lucide-react';
import { getIrishBankHoliday } from '../engine/irishHolidays';
import { addDaysIso } from '../engine/loadForecast';
import type {
  CausalEdge,
  IntervalsPlannedEvent,
  SessionOrigin,
  UnifiedSession,
} from '../types/sztab';
import { SYSTEM_KEYS, SYSTEM_META, TIER_LABELS, getSportMeta, resolveSportDeepLink } from './sportMeta';

interface UnifiedCalendarProps {
  weekStartIso: string;
  sessions: UnifiedSession[];
  edges: CausalEdge[];
  intervalsEvents: IntervalsPlannedEvent[];
  onChangeWeek: (nextWeekStartIso: string) => void;
}

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function originBadgeLabel(origin: SessionOrigin, orchestratedBy?: string): string {
  if (orchestratedBy === 'mcp') return 'MCP';
  if (origin === 'coach') return 'Coach';
  if (origin === 'athlete') return 'Athlete';
  if (origin === 'sync') return 'Sync';
  return 'Prior';
}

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

function getArcStroke(edge: CausalEdge): string {
  if (edge.kind === 'synergy') return '#10b981';
  return edge.severity === 'critical' ? '#e11d48' : '#f59e0b';
}

export function UnifiedCalendar({
  weekStartIso,
  sessions,
  edges,
  intervalsEvents,
  onChangeWeek,
}: UnifiedCalendarProps) {
  const [viewMode, setViewMode] = useState<'week' | 'mesocycle'>('week');
  const [arcMode, setArcMode] = useState<'all' | 'interference' | 'synergy' | 'off'>('all');
  const [selectedSession, setSelectedSession] = useState<UnifiedSession | null>(null);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [arcGeometries, setArcGeometries] = useState<ArcGeometry[]>([]);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const weekDates = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDaysIso(weekStartIso, i)),
    [weekStartIso],
  );

  const mesocycleDates = useMemo(
    () => Array.from({ length: 28 }, (_, i) => addDaysIso(weekStartIso, i)),
    [weekStartIso],
  );

  const weekSessions = useMemo(
    () =>
      sessions
        .filter((s) => s.date >= weekDates[0] && s.date <= weekDates[6])
        .sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [sessions, weekDates],
  );

  const visibleEdges = useMemo(() => {
    if (arcMode === 'off') return [];
    return edges.filter((e) => (arcMode === 'all' ? true : e.kind === arcMode));
  }, [edges, arcMode]);

  const activeEdge = useMemo(
    () => edges.find((e) => e.id === (hoveredEdgeId ?? selectedEdgeId)) ?? null,
    [edges, hoveredEdgeId, selectedEdgeId],
  );

  const setCardRef = useCallback(
    (id: string) => (el: HTMLElement | null) => {
      if (el) cardRefs.current.set(id, el);
      else cardRefs.current.delete(id);
    },
    [],
  );

  const computeArcs = useCallback(() => {
    const container = gridContainerRef.current;
    if (!container || viewMode !== 'week' || visibleEdges.length === 0) {
      setArcGeometries([]);
      return;
    }
    const cRect = container.getBoundingClientRect();
    const next: ArcGeometry[] = [];

    visibleEdges.forEach((edge, idx) => {
      const srcEl = cardRefs.current.get(edge.sourceSessionId);
      const tgtEl = cardRefs.current.get(edge.targetSessionId);
      if (!srcEl || !tgtEl) return;

      const sRect = srcEl.getBoundingClientRect();
      const tRect = tgtEl.getBoundingClientRect();

      const sCenterX = sRect.left - cRect.left + sRect.width * 0.5;
      const sCenterY = sRect.top - cRect.top + sRect.height * 0.5;
      const tCenterX = tRect.left - cRect.left + tRect.width * 0.5;
      const tCenterY = tRect.top - cRect.top + tRect.height * 0.5;
      const dxRaw = tCenterX - sCenterX;

      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      let cx1: number;
      let cy1: number;
      let cx2: number;
      let cy2: number;

      if (Math.abs(dxRaw) < 20) {
        // Same-day stacked cards: bow outward to the side so the arc stays clear
        const bow = (idx % 2 === 0 ? 1 : -1) * (26 + (idx % 2) * 12);
        const anchorX = sCenterX + (bow > 0 ? sRect.width * 0.38 : -sRect.width * 0.38);
        x1 = anchorX;
        y1 = sCenterY;
        x2 = tCenterX + (bow > 0 ? tRect.width * 0.38 : -tRect.width * 0.38);
        y2 = tCenterY;
        cx1 = x1 + bow;
        cy1 = y1 + (y2 - y1) * 0.25;
        cx2 = x2 + bow;
        cy2 = y1 + (y2 - y1) * 0.75;
      } else {
        // Cross-day cards: anchor near inner card edges and arch cleanly above
        const dir = dxRaw > 0 ? 1 : -1;
        x1 = sCenterX + dir * Math.min(28, sRect.width * 0.28);
        y1 = sRect.top - cRect.top + Math.min(18, sRect.height * 0.25);
        x2 = tCenterX - dir * Math.min(28, tRect.width * 0.28);
        y2 = tRect.top - cRect.top + Math.min(18, tRect.height * 0.25);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const archLift = 26 + (idx % 3) * 14;
        cx1 = x1 + dx * 0.25;
        cy1 = Math.min(y1, y2) - archLift;
        cx2 = x1 + dx * 0.75;
        cy2 = Math.min(y1, y2) - archLift + dy * 0.1;
      }

      const midX = (x1 + 3 * cx1 + 3 * cx2 + x2) / 8;
      const midY = (y1 + 3 * cy1 + 3 * cy2 + y2) / 8;

      next.push({ edge, x1, y1, x2, y2, cx1, cy1, cx2, cy2, midX, midY });
    });

    setArcGeometries(next);
  }, [visibleEdges, viewMode]);

  useLayoutEffect(() => {
    computeArcs();
    const raf = requestAnimationFrame(() => computeArcs());
    return () => cancelAnimationFrame(raf);
  }, [computeArcs, weekSessions, weekStartIso]);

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
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (selectedSession && !dlg.open) {
      dlg.showModal();
    } else if (!selectedSession && dlg.open) {
      dlg.close();
    }
  }, [selectedSession]);

  const selectedEdges = useMemo(() => {
    if (!selectedSession) return [];
    return edges.filter(
      (e) => e.sourceSessionId === selectedSession.id || e.targetSessionId === selectedSession.id,
    );
  }, [edges, selectedSession]);

  return (
    <div className="space-y-5">
      {/* Calendar Toolbar */}
      <section className="sztab-card p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeWeek(addDaysIso(weekStartIso, -7))}
            aria-label="Previous week"
            className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="font-mono-num text-xs font-bold text-[var(--text-primary)] px-2">
            {weekDates[0]} → {weekDates[6]}
          </span>
          <button
            type="button"
            onClick={() => onChangeWeek(addDaysIso(weekStartIso, 7))}
            aria-label="Next week"
            className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>

          <div className="ml-2 inline-flex rounded-lg border border-[var(--border-subtle)] p-0.5 bg-[var(--bg-surface-elevated)]">
            <button
              type="button"
              onClick={() => setViewMode('week')}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                viewMode === 'week'
                  ? 'bg-[var(--accent-command)] text-[var(--text-inverse)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              7-Day Week
            </button>
            <button
              type="button"
              onClick={() => setViewMode('mesocycle')}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                viewMode === 'mesocycle'
                  ? 'bg-[var(--accent-command)] text-[var(--text-inverse)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              4-Week Mesocycle
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[var(--text-muted)] font-semibold">Causal Arcs:</span>
          {(['all', 'interference', 'synergy', 'off'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setArcMode(mode)}
              className={`rounded-md border px-2 py-1 text-[11px] font-semibold capitalize cursor-pointer ${
                arcMode === mode
                  ? 'bg-[var(--accent-command)] text-[var(--text-inverse)] border-transparent'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      </section>

      {/* Week View */}
      {viewMode === 'week' ? (
        <section className="sztab-card p-4 space-y-3 overflow-x-auto">
          <div ref={gridContainerRef} className="relative min-w-[780px] pt-3">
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
                        strokeWidth={12}
                      />
                      <circle cx={midX} cy={midY} r={11} fill="transparent" />
                      <path
                        className="pointer-events-none"
                        d={`M ${x1} ${y1} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isHighlighted ? 3 : 2}
                        strokeDasharray={edge.kind === 'interference' ? '5 4' : undefined}
                        strokeOpacity={isHighlighted ? 0.95 : 0.72}
                        markerEnd={marker}
                      />
                      <circle
                        className="pointer-events-none"
                        cx={midX}
                        cy={midY}
                        r={isHighlighted ? 6.5 : 4.5}
                        fill={stroke}
                        stroke="var(--bg-surface)"
                        strokeWidth={2}
                      />
                    </g>
                  );
                })}
              </svg>
            )}

            <div className="grid grid-cols-7 gap-3 relative z-10">
              {weekDates.map((date, idx) => {
                const holiday = getIrishBankHoliday(date);
                const daySessions = weekSessions.filter((s) => s.date === date);
                return (
                  <div
                    key={date}
                    className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2.5 flex flex-col gap-2 min-h-[190px]"
                  >
                    <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
                      <div>
                        <div className="text-[11px] font-bold uppercase text-[var(--text-muted)]">
                          {DAY_LABELS[idx]}
                        </div>
                        <div className="font-mono-num text-xs font-semibold text-[var(--text-primary)]">
                          {date.slice(5)}
                        </div>
                      </div>
                      {holiday && (
                        <span
                          title={holiday.name}
                          className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                        >
                          <Flag className="h-2.5 w-2.5" aria-hidden="true" />
                          Bank Hol
                        </span>
                      )}
                    </div>

                    {daySessions.length === 0 ? (
                      <div className="flex-1 flex items-center justify-center text-[11px] text-[var(--text-muted)]">
                        Rest / Open
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {daySessions.map((s) => {
                          const meta = getSportMeta(s.sport);
                          const hasCritical = visibleEdges.some(
                            (e) =>
                              e.severity === 'critical' &&
                              (e.sourceSessionId === s.id || e.targetSessionId === s.id),
                          );
                          const isArcConnected =
                            activeEdge &&
                            (activeEdge.sourceSessionId === s.id ||
                              activeEdge.targetSessionId === s.id);
                          return (
                            <button
                              key={s.id}
                              ref={setCardRef(s.id)}
                              type="button"
                              onClick={() => setSelectedSession(s)}
                              className={`w-full text-left rounded-lg border p-2 transition hover:bg-[var(--bg-surface-hover)] cursor-pointer ${
                                isArcConnected
                                  ? 'ring-2 ring-[var(--accent-command)] border-[var(--accent-command)] bg-[var(--bg-surface)]'
                                  : hasCritical
                                    ? 'border-rose-500/60 bg-rose-500/5'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${meta.badgeClass}`}>
                                  {meta.shortName}
                                </span>
                                <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--text-secondary)]">
                                  {originBadgeLabel(s.origin, s.orchestratedBy)}
                                </span>
                              </div>
                              <div className="mt-1 text-xs font-semibold text-[var(--text-primary)] line-clamp-2">
                                {s.title}
                              </div>
                              <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono-num">
                                <span>
                                  {s.startTime} · {s.durationMin}m
                                </span>
                                {s.completed && (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-label="Completed" />
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {activeEdge && (
            <div className="rounded-xl border border-[var(--accent-command)]/40 bg-[var(--bg-surface-elevated)] p-3 flex items-start justify-between gap-2 text-xs">
              <div>
                <div className="font-bold text-[var(--text-primary)]">
                  {activeEdge.title} ({activeEdge.hoursApart}h)
                </div>
                <div className="text-[var(--text-secondary)] mt-0.5">{activeEdge.explanation}</div>
              </div>
              {selectedEdgeId === activeEdge.id && (
                <button
                  type="button"
                  onClick={() => setSelectedEdgeId(null)}
                  className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer shrink-0"
                  aria-label="Clear selected causal edge"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {/* Cross-Sport Causal Edges List */}
          {visibleEdges.length > 0 && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--text-primary)]">
                  Cross-Sport Causal Arcs ({visibleEdges.length})
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  Hover or click any arc on the grid to highlight connected sessions
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {visibleEdges.map((edge) => {
                  const isEdgeActive = activeEdge?.id === edge.id;
                  return (
                    <button
                      key={edge.id}
                      type="button"
                      onMouseEnter={() => setHoveredEdgeId(edge.id)}
                      onMouseLeave={() => setHoveredEdgeId(null)}
                      onClick={() =>
                        setSelectedEdgeId((prev) => (prev === edge.id ? null : edge.id))
                      }
                      className={`text-left flex items-start gap-2 rounded-lg border p-2 text-xs cursor-pointer transition ${
                        isEdgeActive
                          ? 'border-[var(--accent-command)] bg-[var(--bg-surface-hover)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                      }`}
                    >
                      {edge.kind === 'synergy' ? (
                        <Sparkles className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" aria-hidden="true" />
                      ) : (
                        <AlertTriangle
                          className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                            edge.severity === 'critical' ? 'text-rose-500' : 'text-amber-500'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <div>
                        <div className="font-semibold text-[var(--text-primary)]">
                          {edge.title} ({edge.hoursApart}h)
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{edge.explanation}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      ) : (
        /* 4-Week Mesocycle Grid */
        <section className="sztab-card p-4 space-y-3 overflow-x-auto">
          <div className="grid grid-cols-7 gap-2 min-w-[780px]">
            {DAY_LABELS.map((d) => (
              <div key={d} className="text-center text-[11px] font-bold uppercase text-[var(--text-muted)]">
                {d}
              </div>
            ))}
            {mesocycleDates.map((date) => {
              const daySessions = sessions.filter((s) => s.date === date);
              const holiday = getIrishBankHoliday(date);
              return (
                <div
                  key={date}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-2 min-h-[96px] space-y-1"
                >
                  <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
                    <span>{date.slice(5)}</span>
                    {holiday && <span className="text-emerald-600 dark:text-emerald-400">Hol</span>}
                  </div>
                  {daySessions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSession(s)}
                      className={`w-full text-left rounded border px-1.5 py-0.5 text-[10px] font-semibold truncate cursor-pointer ${getSportMeta(s.sport).badgeClass}`}
                    >
                      {s.completed ? '✓ ' : ''}
                      {s.title}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Intervals.icu Compliance Feed */}
      <section className="sztab-card p-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[var(--text-primary)]">
            Intervals.icu Planned &amp; Paired Compliance Feed
          </h3>
        </div>
        {intervalsEvents.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            No Intervals.icu planned events loaded in current snapshot (sign in with live BiegaTak bridge to view).
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {intervalsEvents.slice(0, 9).map((ev) => (
              <div
                key={ev.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 text-xs space-y-1"
              >
                <div className="flex items-center justify-between text-[11px] font-mono-num text-[var(--text-muted)]">
                  <span>{ev.date}</span>
                  {ev.compliance !== null && ev.compliance !== undefined && (
                    <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                      {Math.round(ev.compliance)}% compliance
                    </span>
                  )}
                </div>
                <div className="font-semibold text-[var(--text-primary)]">{ev.name}</div>
                {ev.target && <div className="text-[11px] text-[var(--text-secondary)]">Target: {ev.target}</div>}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Read-Only Session Inspector <dialog> */}
      <dialog
        ref={dialogRef}
        onClose={() => setSelectedSession(null)}
        className="m-auto w-full max-w-xl rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] p-0 text-[var(--text-primary)] shadow-2xl backdrop:bg-black/50"
      >
        {selectedSession && (
          <div className="p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${getSportMeta(selectedSession.sport).badgeClass}`}>
                    {getSportMeta(selectedSession.sport).name}
                  </span>
                  <span className="rounded bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[10px] font-semibold">
                    Origin: {originBadgeLabel(selectedSession.origin, selectedSession.orchestratedBy)}
                  </span>
                  <span className="rounded bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[10px] font-semibold">
                    {TIER_LABELS[selectedSession.priorityTier]?.short ?? selectedSession.priorityTier}
                  </span>
                </div>
                <h3 className="mt-1.5 text-lg font-bold">{selectedSession.title}</h3>
                <div className="text-xs text-[var(--text-muted)] font-mono-num">
                  {selectedSession.date} · {selectedSession.startTime} · {selectedSession.durationMin}m · RPE {selectedSession.rpe}/10
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSession(null)}
                aria-label="Close session inspector"
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {/* Planned vs Actual Comparison */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 text-xs space-y-1">
              <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <CalendarIcon className="h-3.5 w-3.5" aria-hidden="true" />
                Planned vs Actual
              </div>
              {selectedSession.actualSession ? (
                <div className="text-emerald-700 dark:text-emerald-300">
                  Completed on {selectedSession.actualSession.localDate}:{' '}
                  {selectedSession.actualSession.durationMin}m (planned {selectedSession.durationMin}m), Load{' '}
                  {selectedSession.actualSession.loadScore} (planned {selectedSession.systemLoad.totalTss})
                  {selectedSession.actualSession.rpe !== undefined &&
                    ` · Actual RPE ${selectedSession.actualSession.rpe}/10`}
                </div>
              ) : (
                <div className="text-[var(--text-secondary)]">
                  Not yet completed. Planned TSS: {selectedSession.systemLoad.totalTss}.
                </div>
              )}
            </div>

            {/* 4-System Bars */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                4-System Physiological Load
              </div>
              {SYSTEM_KEYS.map((sysKey) => {
                const val = selectedSession.systemLoad[sysKey];
                return (
                  <div key={sysKey} className="space-y-0.5 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-[var(--text-secondary)]">{SYSTEM_META[sysKey].label}</span>
                      <span className="font-mono-num font-semibold">{val}</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, val)}%`,
                          backgroundColor: SYSTEM_META[sysKey].color,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Steps or Exercises */}
            {selectedSession.intervalsSteps && selectedSession.intervalsSteps.length > 0 && (
              <div className="space-y-1 text-xs">
                <div className="font-semibold">Workout Steps</div>
                <ul className="list-disc pl-5 text-[var(--text-secondary)] space-y-0.5">
                  {selectedSession.intervalsSteps.map((st, i) => (
                    <li key={i}>{st.description}</li>
                  ))}
                </ul>
              </div>
            )}
            {selectedSession.exercises && selectedSession.exercises.length > 0 && (
              <div className="space-y-1 text-xs">
                <div className="font-semibold">Exercises</div>
                <ul className="list-disc pl-5 text-[var(--text-secondary)] space-y-0.5">
                  {selectedSession.exercises.map((ex, i) => (
                    <li key={i}>{ex}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Rationale & Causal Edges */}
            <div className="text-xs text-[var(--text-secondary)]">
              <span className="font-semibold text-[var(--text-primary)]">Rationale: </span>
              {selectedSession.rationale}
            </div>

            {selectedEdges.length > 0 && (
              <div className="space-y-1 text-xs">
                <div className="font-semibold">Connected Causal Edges</div>
                {selectedEdges.map((e) => (
                  <div key={e.id} className="rounded-lg border border-[var(--border-subtle)] p-2 text-[11px]">
                    <span className="font-semibold">{e.title}</span> — {e.explanation}
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <a
                href={resolveSportDeepLink(selectedSession.sport, selectedSession.deepLink)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-command)] px-3.5 py-2 text-xs font-semibold text-[var(--text-inverse)]"
              >
                Open in {getSportMeta(selectedSession.sport).name}
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
