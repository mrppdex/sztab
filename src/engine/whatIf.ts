import type {
  DailyLoadPoint,
  OrchestrationConfig,
  SztabSession,
  WhatIfComparison,
  WhatIfScenario,
} from '../types/sztab.ts';
import { analyzeCausalEdges } from './interference.ts';
import { computeLoadForecast, summarizeSystemTotals } from './loadForecast.ts';

export const DEFAULT_WHAT_IF_SCENARIOS: WhatIfScenario[] = [
  {
    id: 'run-peak-no-climb',
    label: 'Peak Running (Exclude Climbing)',
    description:
      'Exclude CruxLab and shift Fieldwork to Running Support to maximize marathon/10K freshness.',
    configPatch: {
      sportDirectives: {
        biegatak: { included: true, priorityTier: 'primary_peak', maxSessionsPerWeek: 5 },
        fieldwork: { included: true, priorityTier: 'secondary_build', maxSessionsPerWeek: 2 },
        cruxlab: { included: false, priorityTier: 'excluded', maxSessionsPerWeek: 0 },
      },
      fieldworkSubFocus: 'running_support',
    },
  },
  {
    id: 'climb-focus-run-maint',
    label: 'Climbing Peak (Maintenance Run)',
    description:
      'Elevate CruxLab to Primary Peak and drop BiegaTak to 2 aerobic maintenance runs.',
    configPatch: {
      sportDirectives: {
        cruxlab: { included: true, priorityTier: 'primary_peak', maxSessionsPerWeek: 4 },
        biegatak: { included: true, priorityTier: 'maintenance', maxSessionsPerWeek: 2 },
        fieldwork: { included: true, priorityTier: 'secondary_build', maxSessionsPerWeek: 2 },
      },
      fieldworkSubFocus: 'climbing_antagonist',
    },
  },
  {
    id: 'time-crunch-no-doubles',
    label: 'Time-Crunched (No Double Days)',
    description:
      'Disable AM/PM double days and cap sessions to preserve sleep and work bandwidth.',
    configPatch: {
      doubleDayAllowed: false,
      sportDirectives: {
        biegatak: { included: true, priorityTier: 'primary_peak', maxSessionsPerWeek: 3 },
        fieldwork: { included: true, priorityTier: 'maintenance', maxSessionsPerWeek: 1 },
        cruxlab: { included: true, priorityTier: 'maintenance', maxSessionsPerWeek: 2 },
      },
    },
  },
  {
    id: 'hybrid-double-push',
    label: 'Hybrid Overload Push',
    description:
      'Allow AM/PM double days across all 3 sports with hybrid power strength focus.',
    configPatch: {
      doubleDayAllowed: true,
      fieldworkSubFocus: 'hybrid_power',
      sportDirectives: {
        biegatak: { included: true, priorityTier: 'primary_peak', maxSessionsPerWeek: 4 },
        fieldwork: { included: true, priorityTier: 'secondary_build', maxSessionsPerWeek: 3 },
        cruxlab: { included: true, priorityTier: 'secondary_build', maxSessionsPerWeek: 3 },
      },
    },
  },
];

export function applyScenarioPatch(
  base: OrchestrationConfig,
  scenario: WhatIfScenario,
): OrchestrationConfig {
  const nextDirectives = { ...base.sportDirectives };
  if (scenario.configPatch.sportDirectives) {
    for (const key of ['biegatak', 'fieldwork', 'cruxlab'] as const) {
      const patch = scenario.configPatch.sportDirectives[key];
      if (patch) {
        nextDirectives[key] = { ...nextDirectives[key], ...patch };
      }
    }
  }
  const nextMaxPerDay: 1 | 2 | 3 =
    scenario.configPatch.maxSessionsPerDay !== undefined
      ? scenario.configPatch.maxSessionsPerDay
      : scenario.configPatch.doubleDayAllowed !== undefined
        ? scenario.configPatch.doubleDayAllowed
          ? Math.max(2, base.maxSessionsPerDay ?? 2) as 2 | 3
          : 1
        : base.maxSessionsPerDay ?? (base.doubleDayAllowed ? 2 : 1);

  return {
    ...base,
    sportDirectives: nextDirectives,
    fieldworkSubFocus:
      scenario.configPatch.fieldworkSubFocus ?? base.fieldworkSubFocus,
    maxSessionsPerDay: nextMaxPerDay,
    doubleDayAllowed: nextMaxPerDay >= 2,
  };
}

export function compareWhatIfScenario(
  baselineSessions: SztabSession[],
  baseConfig: OrchestrationConfig,
  historicalLoad: DailyLoadPoint[],
  scenario: WhatIfScenario,
  simulatePlan: (cfg: OrchestrationConfig) => SztabSession[],
): { comparison: WhatIfComparison; scenarioSessions: SztabSession[] } {
  const patchedConfig = applyScenarioPatch(baseConfig, scenario);
  const scenarioSessions = simulatePlan(patchedConfig);

  const baseTotals = summarizeSystemTotals(baselineSessions);
  const scenTotals = summarizeSystemTotals(scenarioSessions);

  const baseHours =
    Math.round(
      (baselineSessions.reduce((s, x) => s + x.durationMin, 0) / 60) * 10,
    ) / 10;
  const scenHours =
    Math.round(
      (scenarioSessions.reduce((s, x) => s + x.durationMin, 0) / 60) * 10,
    ) / 10;

  const baseForecast = computeLoadForecast(
    historicalLoad,
    baselineSessions,
    baseConfig.weekStartIso,
  );
  const scenForecast = computeLoadForecast(
    historicalLoad,
    scenarioSessions,
    patchedConfig.weekStartIso,
  );

  const endTsbBaseline = baseForecast[baseForecast.length - 1]?.tsb ?? 0;
  const endTsbScenario = scenForecast[scenForecast.length - 1]?.tsb ?? 0;

  const critBase = analyzeCausalEdges(baselineSessions).filter(
    (e) => e.severity === 'critical',
  ).length;
  const critScen = analyzeCausalEdges(scenarioSessions).filter(
    (e) => e.severity === 'critical',
  ).length;

  const tssDiff = scenTotals.totalTss - baseTotals.totalTss;
  const tsbDiff = Math.round((endTsbScenario - endTsbBaseline) * 10) / 10;

  const summary = `${scenario.label}: ${scenHours}h (${scenTotals.totalTss} TSS, ${tssDiff >= 0 ? '+' : ''}${tssDiff} vs baseline), end-of-week TSB ${endTsbScenario} (${tsbDiff >= 0 ? '+' : ''}${tsbDiff}), ${critScen} critical interference(s).`;

  return {
    scenarioSessions,
    comparison: {
      scenarioId: scenario.id,
      label: scenario.label,
      baselineHours: baseHours,
      scenarioHours: scenHours,
      baselineTss: baseTotals.totalTss,
      scenarioTss: scenTotals.totalTss,
      endTsbBaseline,
      endTsbScenario,
      criticalInterferencesBaseline: critBase,
      criticalInterferencesScenario: critScen,
      systemDelta: {
        aerobic_cardio: scenTotals.aerobic_cardio - baseTotals.aerobic_cardio,
        muscular_eccentric:
          scenTotals.muscular_eccentric - baseTotals.muscular_eccentric,
        tendon_pulley: scenTotals.tendon_pulley - baseTotals.tendon_pulley,
        cns_metabolic: scenTotals.cns_metabolic - baseTotals.cns_metabolic,
        totalTss: tssDiff,
      },
      summary,
    },
  };
}
