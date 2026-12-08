import { useMemo, useState } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, GitCompare, Layers, Network, TrendingUp } from 'lucide-react';
import type {
  CausalEdge,
  DailyLoadPoint,
  OrchestrationConfig,
  PhysiologicalSystem,
  SportId,
  SztabSession,
  WhatIfComparison,
  WhatIfScenario,
} from '../types/sztab';
import {
  SPORT_IDS,
  SPORT_META,
  SYSTEM_KEYS,
  SYSTEM_META,
  TIER_LABELS,
} from './sportMeta';

interface TelemetryLabProps {
  config: OrchestrationConfig;
  sessions: SztabSession[];
  edges: CausalEdge[];
  loadForecast: DailyLoadPoint[];
  scenarios: WhatIfScenario[];
  selectedScenarioId: string;
  whatIfComparison: WhatIfComparison | null;
  onSelectScenario: (scenarioId: string) => void;
  onApplyScenario?: (scenario: WhatIfScenario) => void;
}

export function TelemetryLab({
  config,
  sessions,
  edges,
  loadForecast,
  scenarios,
  selectedScenarioId,
  whatIfComparison,
  onSelectScenario,
  onApplyScenario,
}: TelemetryLabProps) {
  const [chartMode, setChartMode] = useState<'pmc' | 'systems'>('pmc');
  const [hoveredLink, setHoveredLink] = useState<string | null>(null);

  // Boundary date where actuals transition to planned
  const boundaryDate = useMemo(() => {
    const firstPlanned = loadForecast.find((p) => !p.isActual);
    return firstPlanned?.date;
  }, [loadForecast]);

  const chartData = useMemo(
    () =>
      loadForecast.map((pt) => ({
        dateLabel: pt.date.slice(5),
        fullDate: pt.date,
        isActual: pt.isActual,
        tss: pt.isActual ? pt.actualTss : pt.plannedTss,
        ctl: Number(pt.ctl.toFixed(1)),
        atl: Number(pt.atl.toFixed(1)),
        tsb: Number(pt.tsb.toFixed(1)),
        acwr: Number(pt.acwr.toFixed(2)),
        aerobic_cardio: Math.round(pt.systems.aerobic_cardio),
        muscular_eccentric: Math.round(pt.systems.muscular_eccentric),
        tendon_pulley: Math.round(pt.systems.tendon_pulley),
        cns_metabolic: Math.round(pt.systems.cns_metabolic),
      })),
    [loadForecast],
  );

  // Compute Sport -> System Sankey flow values
  const sankeyData = useMemo(() => {
    const flows: Array<{
      id: string;
      sport: SportId;
      system: PhysiologicalSystem;
      value: number;
    }> = [];
    const sportTotals: Record<SportId, number> = { biegatak: 0, fieldwork: 0, cruxlab: 0 };
    const systemTotals: Record<PhysiologicalSystem, number> = {
      aerobic_cardio: 0,
      muscular_eccentric: 0,
      tendon_pulley: 0,
      cns_metabolic: 0,
    };

    for (const s of sessions) {
      for (const sys of SYSTEM_KEYS) {
        const val = s.systemLoad[sys] || 0;
        sportTotals[s.sport] += val;
        systemTotals[sys] += val;
        const existing = flows.find((f) => f.sport === s.sport && f.system === sys);
        if (existing) existing.value += val;
        else flows.push({ id: `${s.sport}->${sys}`, sport: s.sport, system: sys, value: val });
      }
    }

    const maxFlow = Math.max(1, ...flows.map((f) => f.value));
    return { flows, sportTotals, systemTotals, maxFlow };
  }, [sessions]);

  // Cross-Sport Interference Matrix
  const matrix = useMemo(() => {
    const sessionSport = new Map<string, SportId>();
    sessions.forEach((s) => sessionSport.set(s.id, s.sport));

    const cells: Record<
      string,
      { interference: number; critical: number; synergy: number }
    > = {};

    for (const a of SPORT_IDS) {
      for (const b of SPORT_IDS) {
        cells[`${a}:${b}`] = { interference: 0, critical: 0, synergy: 0 };
      }
    }

    for (const edge of edges) {
      const sa = sessionSport.get(edge.sourceSessionId);
      const sb = sessionSport.get(edge.targetSessionId);
      if (!sa || !sb) continue;
      const keys = sa === sb ? [`${sa}:${sb}`] : [`${sa}:${sb}`, `${sb}:${sa}`];
      for (const k of keys) {
        if (edge.kind === 'synergy') cells[k].synergy += 1;
        else {
          cells[k].interference += 1;
          if (edge.severity === 'critical') cells[k].critical += 1;
        }
      }
    }
    return cells;
  }, [sessions, edges]);

  const selectedScenario = scenarios.find((s) => s.id === selectedScenarioId) ?? scenarios[0];

  return (
    <div className="space-y-6">
      {/* 1. 4-System Physiological Load & CTL/ATL/TSB Forecast */}
      <section className="sztab-card p-5 space-y-4" aria-labelledby="pmc-heading">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <TrendingUp className="h-3.5 w-3.5 text-[var(--accent-command)]" aria-hidden="true" />
              <span>Actuals &rarr; Planned Telemetry</span>
            </div>
            <h2 id="pmc-heading" className="mt-0.5 text-lg font-bold text-[var(--text-primary)]">
              4-System Physiological Load &amp; CTL / ATL / TSB Forecast
            </h2>
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-0.5 self-start">
            <button
              type="button"
              onClick={() => setChartMode('pmc')}
              aria-pressed={chartMode === 'pmc'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold cursor-pointer ${
                chartMode === 'pmc'
                  ? 'bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              CTL / ATL / TSB
            </button>
            <button
              type="button"
              onClick={() => setChartMode('systems')}
              aria-pressed={chartMode === 'systems'}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold cursor-pointer ${
                chartMode === 'systems'
                  ? 'bg-slate-900 dark:bg-sky-400 text-white dark:text-slate-950'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              4-System Load
            </button>
          </div>
        </div>

        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            {chartMode === 'pmc' ? (
              <ComposedChart data={chartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                <XAxis dataKey="dateLabel" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: '0.75rem',
                    fontSize: '12px',
                  }}
                />
                {boundaryDate && (
                  <ReferenceLine
                    x={boundaryDate.slice(5)}
                    stroke="#38bdf8"
                    strokeDasharray="4 4"
                    label={{ value: 'Planned →', fill: '#38bdf8', fontSize: 10, position: 'top' }}
                  />
                )}
                <Bar dataKey="tss" name="Daily TSS" fill="#64748b" opacity={0.35} radius={[4, 4, 0, 0]} />
                <Line type="monotone" dataKey="ctl" name="CTL (Fitness)" stroke="#10b981" strokeWidth={2.5} dot={false} />
                <Line type="monotone" dataKey="atl" name="ATL (Fatigue)" stroke="#f59e0b" strokeWidth={2} dot={false} />
                <Area type="monotone" dataKey="tsb" name="TSB (Form)" stroke="#38bdf8" fill="#38bdf8" fillOpacity={0.14} strokeWidth={2} />
              </ComposedChart>
            ) : (
              <ComposedChart data={chartData} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" />
                <XAxis dataKey="dateLabel" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: '0.75rem',
                    fontSize: '12px',
                  }}
                />
                {SYSTEM_KEYS.map((sys) => (
                  <Bar
                    key={sys}
                    dataKey={sys}
                    stackId="sys"
                    name={SYSTEM_META[sys].label}
                    fill={SYSTEM_META[sys].color}
                  />
                ))}
              </ComposedChart>
            )}
          </ResponsiveContainer>
        </div>
      </section>

      {/* 2. Priority-to-System Sankey/Flow + Cross-Sport Interference Matrix */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Sankey / Flow SVG */}
        <section className="sztab-card p-5 space-y-3" aria-labelledby="sankey-heading">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h3
              id="sankey-heading"
              className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              Priority-to-System Load Flow
            </h3>
          </div>

          <svg viewBox="0 0 560 250" className="w-full h-auto" role="img" aria-label="Sport priority to physiological system load flow diagram">
            {/* Flow curves */}
            {sankeyData.flows.map((flow) => {
              if (flow.value <= 0) return null;
              const sIdx = SPORT_IDS.indexOf(flow.sport);
              const tIdx = SYSTEM_KEYS.indexOf(flow.system);
              const y1 = 44 + sIdx * 78;
              const y2 = 34 + tIdx * 58;
              const width = Math.max(2, (flow.value / sankeyData.maxFlow) * 14);
              const isHot = hoveredLink === flow.id;
              const color = SPORT_META[flow.sport].hexDark;

              return (
                <path
                  key={flow.id}
                  d={`M 145 ${y1} C 260 ${y1}, 300 ${y2}, 410 ${y2}`}
                  fill="none"
                  stroke={color}
                  strokeWidth={isHot ? width + 2 : width}
                  strokeOpacity={hoveredLink && !isHot ? 0.16 : isHot ? 0.9 : 0.45}
                  onMouseEnter={() => setHoveredLink(flow.id)}
                  onMouseLeave={() => setHoveredLink(null)}
                  className="cursor-pointer transition-opacity"
                >
                  <title>{`${SPORT_META[flow.sport].name} → ${SYSTEM_META[flow.system].label}: ${Math.round(flow.value)} load`}</title>
                </path>
              );
            })}

            {/* Left Nodes: Sports */}
            {SPORT_IDS.map((sport, i) => {
              const y = 20 + i * 78;
              const meta = SPORT_META[sport];
              const tier = TIER_LABELS[config.sportDirectives[sport].priorityTier];
              return (
                <g key={sport}>
                  <rect
                    x={8}
                    y={y}
                    width={137}
                    height={48}
                    rx={8}
                    fill="var(--bg-surface-elevated)"
                    stroke={meta.hexDark}
                    strokeWidth={1.5}
                  />
                  <text x={18} y={y + 19} fontSize={12} fontWeight={700} fill="var(--text-primary)">
                    {meta.name}
                  </text>
                  <text x={18} y={y + 36} fontSize={10} fill="var(--text-muted)">
                    {tier.short} · {Math.round(sankeyData.sportTotals[sport])} pts
                  </text>
                </g>
              );
            })}

            {/* Right Nodes: 4 Systems */}
            {SYSTEM_KEYS.map((sys, i) => {
              const y = 14 + i * 58;
              const meta = SYSTEM_META[sys];
              return (
                <g key={sys}>
                  <rect
                    x={410}
                    y={y}
                    width={142}
                    height={40}
                    rx={8}
                    fill="var(--bg-surface-elevated)"
                    stroke={meta.color}
                    strokeWidth={1.5}
                  />
                  <text x={420} y={y + 17} fontSize={11} fontWeight={700} fill="var(--text-primary)">
                    {meta.short}
                  </text>
                  <text x={420} y={y + 31} fontSize={10} fill="var(--text-muted)">
                    {Math.round(sankeyData.systemTotals[sys])} total load
                  </text>
                </g>
              );
            })}
          </svg>
        </section>

        {/* Cross-Sport Interference Matrix */}
        <section className="sztab-card p-5 space-y-3" aria-labelledby="matrix-heading">
          <h3
            id="matrix-heading"
            className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            Cross-Sport Interference &amp; Synergy Matrix
          </h3>
          <p className="text-xs text-[var(--text-muted)]">
            Pairwise collision &amp; synergy counts across the current microcycle.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr>
                  <th className="p-2 text-left text-[var(--text-muted)]">Sport</th>
                  {SPORT_IDS.map((col) => (
                    <th key={col} className="p-2 text-center font-bold text-[var(--text-primary)]">
                      {SPORT_META[col].name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SPORT_IDS.map((row) => (
                  <tr key={row} className="border-t border-[var(--border-subtle)]">
                    <td className="p-2 font-bold text-[var(--text-primary)]">
                      {SPORT_META[row].name}
                    </td>
                    {SPORT_IDS.map((col) => {
                      const c = matrix[`${row}:${col}`];
                      const bg =
                        c.critical > 0
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
                          : c.interference > 0
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
                            : c.synergy > 0
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                              : 'bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] border-[var(--border-subtle)]';
                      return (
                        <td key={col} className="p-1.5 text-center">
                          <div className={`rounded-lg border px-2 py-2 font-mono-num ${bg}`}>
                            {c.interference === 0 && c.synergy === 0 ? (
                              <span>Clean</span>
                            ) : (
                              <span>
                                {c.interference > 0 ? `${c.interference}⚠ ` : ''}
                                {c.synergy > 0 ? `${c.synergy}✦` : ''}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* 3. "What-If" Scenario Comparator */}
      <section className="sztab-card p-5 space-y-4" aria-labelledby="whatif-heading">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <GitCompare className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
              <h3
                id="whatif-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                &ldquo;What-If&rdquo; Scenario Comparator
              </h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Simulate priority shifts or double-day changes before committing.
            </p>
          </div>

          {selectedScenario && onApplyScenario && (
            <button
              type="button"
              onClick={() => onApplyScenario(selectedScenario)}
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer self-start"
            >
              Apply &ldquo;{selectedScenario.label}&rdquo; to Command Deck
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {scenarios.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => onSelectScenario(sc.id)}
              aria-pressed={sc.id === selectedScenarioId}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                sc.id === selectedScenarioId
                  ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
              }`}
            >
              {sc.label}
            </button>
          ))}
        </div>

        {whatIfComparison && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">Weekly Hours</div>
                <div className="mt-1 font-mono-num text-base font-bold text-[var(--text-primary)]">
                  {whatIfComparison.baselineHours.toFixed(1)}h &rarr;{' '}
                  <span className="text-sky-500">{whatIfComparison.scenarioHours.toFixed(1)}h</span>
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">Weekly TSS</div>
                <div className="mt-1 font-mono-num text-base font-bold text-[var(--text-primary)]">
                  {Math.round(whatIfComparison.baselineTss)} &rarr;{' '}
                  <span className="text-sky-500">{Math.round(whatIfComparison.scenarioTss)}</span>
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">End-of-Week TSB</div>
                <div className="mt-1 font-mono-num text-base font-bold text-[var(--text-primary)]">
                  {whatIfComparison.endTsbBaseline.toFixed(1)} &rarr;{' '}
                  <span className="text-emerald-500">
                    {whatIfComparison.endTsbScenario.toFixed(1)}
                  </span>
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3">
                <div className="text-[11px] text-[var(--text-muted)]">Critical Interferences</div>
                <div className="mt-1 font-mono-num text-base font-bold text-[var(--text-primary)]">
                  {whatIfComparison.criticalInterferencesBaseline} &rarr;{' '}
                  <span
                    className={
                      whatIfComparison.criticalInterferencesScenario <=
                      whatIfComparison.criticalInterferencesBaseline
                        ? 'text-emerald-500'
                        : 'text-rose-500'
                    }
                  >
                    {whatIfComparison.criticalInterferencesScenario}
                  </span>
                </div>
              </div>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">{whatIfComparison.summary}</p>
          </div>
        )}
      </section>
    </div>
  );
}
