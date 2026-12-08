import type {
  ComplianceAuditReport,
  DailyLoadPoint,
  OrchestrationConfig,
  SportId,
  SztabSession,
} from '../types/sztab.ts';
import { analyzeCausalEdges } from './interference.ts';
import { summarizeSystemTotals } from './loadForecast.ts';

export function generateComplianceAuditReport(
  sessions: SztabSession[],
  config: OrchestrationConfig,
  forecast: DailyLoadPoint[],
): ComplianceAuditReport {
  const systemTotals = summarizeSystemTotals(sessions);
  const totalPlannedHours =
    Math.round((sessions.reduce((s, x) => s + x.durationMin, 0) / 60) * 10) / 10;
  const totalPlannedTss = systemTotals.totalTss;

  const sportBreakdown = (['biegatak', 'fieldwork', 'cruxlab'] as SportId[]).reduce(
    (acc, sport) => {
      const list = sessions.filter((s) => s.sport === sport);
      const hours =
        Math.round((list.reduce((s, x) => s + x.durationMin, 0) / 60) * 10) / 10;
      const tss = list.reduce((s, x) => s + x.systemLoad.totalTss, 0);
      acc[sport] = {
        sessions: list.length,
        hours,
        tss,
        sharePct: totalPlannedTss > 0 ? Math.round((tss / totalPlannedTss) * 100) : 0,
      };
      return acc;
    },
    {} as ComplianceAuditReport['sportBreakdown'],
  );

  const plannedDays = forecast.slice(-7);
  const acwrPeak = plannedDays.reduce((m, d) => Math.max(m, d.acwr), 0);
  const tsbMin = plannedDays.reduce((m, d) => Math.min(m, d.tsb), 0);

  const edges = analyzeCausalEdges(sessions);
  const criticalInterferences = edges.filter((e) => e.severity === 'critical');
  const synergies = edges.filter((e) => e.kind === 'synergy');

  const redsNotes: string[] = [];
  let redsRiskFlag: 'green' | 'amber' | 'red' = 'green';

  if (acwrPeak > 1.5 || tsbMin < -28) {
    redsRiskFlag = 'red';
    redsNotes.push(
      `High acute-to-chronic spike (ACWR ${acwrPeak.toFixed(2)}, min TSB ${tsbMin.toFixed(1)}). Increase fueling or trim secondary volume.`,
    );
  } else if (acwrPeak > 1.3 || tsbMin < -18 || totalPlannedHours > 11) {
    redsRiskFlag = 'amber';
    redsNotes.push(
      `Moderate overload window (ACWR ${acwrPeak.toFixed(2)}, ${totalPlannedHours}h). Ensure >=35-45 kcal/kg FFM energy availability.`,
    );
  } else {
    redsNotes.push(
      `Balanced load distribution (ACWR ${acwrPeak.toFixed(2)}, min TSB ${tsbMin.toFixed(1)}). Low RED-S / overreaching risk.`,
    );
  }

  if (criticalInterferences.length > 0) {
    redsNotes.push(
      `${criticalInterferences.length} critical cross-sport interference edge(s) detected — resolve before approving.`,
    );
  }

  const overallVerdict =
    criticalInterferences.length === 0 && redsRiskFlag === 'green'
      ? 'GREEN — Ready for approval and cross-app sync.'
      : criticalInterferences.length > 0
        ? `ACTION REQUIRED — ${criticalInterferences.length} critical interference(s) to resolve.`
        : `CAUTION — ${redsRiskFlag.toUpperCase()} load watch; monitor morning readiness.`;

  return {
    weekStartIso: config.weekStartIso,
    generatedAt: new Date().toISOString(),
    totalPlannedHours,
    totalPlannedTss,
    sportBreakdown,
    systemTotals,
    acwrPeak: Math.round(acwrPeak * 100) / 100,
    tsbMin: Math.round(tsbMin * 10) / 10,
    redsRiskFlag,
    redsNotes,
    criticalInterferences,
    synergies,
    overallVerdict,
  };
}
