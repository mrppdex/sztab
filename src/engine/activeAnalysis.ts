import type {
  ActiveAnalysisReport,
  ActiveInsightCard,
  AdherenceWindowMetrics,
  CompletedWorkoutLog,
  InsightSeverity,
  ReadinessCheckIn,
  ReadinessSummary,
  ReadOnlyLiveSnapshot,
  SportId,
  UnifiedSession,
} from '../types/sztab.ts';
import { isSportId } from '../components/sportMeta.ts';
import { analyzeCausalEdges } from './interference.ts';
import { addDaysIso, computeLoadForecast, summarizeSystemTotals } from './loadForecast.ts';
import { generateComplianceAuditReport } from './reporting.ts';

function computeAdherenceWindow(
  days: 7 | 14,
  sessions: UnifiedSession[],
  completedLogs: CompletedWorkoutLog[],
  endDateIso: string,
): AdherenceWindowMetrics {
  const startDateIso = addDaysIso(endDateIso, -(days - 1));

  const windowPlanned = sessions.filter(
    (s) => s.date >= startDateIso && s.date <= endDateIso,
  );
  const windowLogs = completedLogs.filter(
    (l) => l.localDate >= startDateIso && l.localDate <= endDateIso,
  );

  const plannedCount = windowPlanned.length;
  const completedCount = windowPlanned.filter((s) => s.completed).length;
  const missedCount = windowPlanned.filter(
    (s) => !s.completed && s.date < endDateIso,
  ).length;

  const matchedIds = new Set(
    windowPlanned
      .map((s) => s.actualSession?.id)
      .filter((id): id is string => Boolean(id)),
  );
  const unplannedCount = windowLogs.filter(
    (l) => !matchedIds.has(l.id) && !l.matchedSessionId,
  ).length;

  const completionRatePct =
    plannedCount > 0 ? Math.round((completedCount / plannedCount) * 100) : 100;

  const plannedMinutes = windowPlanned.reduce((sum, s) => sum + s.durationMin, 0);
  const actualMinutes = windowLogs.reduce((sum, l) => sum + l.durationMin, 0);
  const volumeDriftPct =
    plannedMinutes > 0
      ? Math.round(((actualMinutes - plannedMinutes) / plannedMinutes) * 100)
      : 0;

  const plannedTss = windowPlanned.reduce((sum, s) => sum + s.systemLoad.totalTss, 0);
  const actualTss = windowLogs.reduce((sum, l) => sum + l.loadScore, 0);

  const rpeDiffs = windowPlanned
    .filter((s) => s.completed && typeof s.actualSession?.rpe === 'number')
    .map((s) => (s.actualSession!.rpe as number) - s.rpe);
  const rpeDrift =
    rpeDiffs.length > 0
      ? Math.round((rpeDiffs.reduce((a, b) => a + b, 0) / rpeDiffs.length) * 10) / 10
      : null;

  return {
    days,
    plannedCount,
    completedCount,
    missedCount,
    unplannedCount,
    completionRatePct,
    plannedMinutes,
    actualMinutes,
    volumeDriftPct,
    plannedTss,
    actualTss,
    rpeDrift,
  };
}

function avg(nums: Array<number | undefined>): number | undefined {
  const valid = nums.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (valid.length === 0) return undefined;
  return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
}

export function summarizeReadiness(readinessLogs: ReadinessCheckIn[]): ReadinessSummary {
  if (readinessLogs.length === 0) {
    return {
      status: 'unknown',
      notes: ['No recent readiness check-ins recorded across CruxLab or Fieldwork.'],
    };
  }

  const sorted = [...readinessLogs].sort((a, b) => b.date.localeCompare(a.date));
  const recent = sorted.slice(0, 7);
  const latestDate = recent[0].date;

  const fingerStiffnessAvg = avg(recent.map((r) => r.fingerStiffness));
  const skinConditionAvg = avg(recent.map((r) => r.skinCondition));
  const sorenessAvg = avg(recent.map((r) => r.soreness));
  const energyAvg = avg(recent.map((r) => r.energy));

  const notes: string[] = [];
  let status: ReadinessSummary['status'] = 'optimal';

  if (fingerStiffnessAvg !== undefined && fingerStiffnessAvg >= 3.5) {
    status = 'fatigued';
    notes.push(`Elevated finger stiffness (${fingerStiffnessAvg}/5) — avoid consecutive crimp/hangboard days.`);
  }
  if (skinConditionAvg !== undefined && skinConditionAvg <= 2.2) {
    status = status === 'fatigued' ? 'fatigued' : 'caution';
    notes.push(`Low climbing skin condition (${skinConditionAvg}/5) — prefer open-hand or aerobic volume.`);
  }
  if (sorenessAvg !== undefined && sorenessAvg >= 3.8) {
    status = 'fatigued';
    notes.push(`High muscular soreness (${sorenessAvg}/5) — protect quality run spacing.`);
  }
  if (energyAvg !== undefined && energyAvg <= 2.4) {
    status = status === 'fatigued' ? 'fatigued' : 'caution';
    notes.push(`Suppressed energy (${energyAvg}/5) — monitor sleep and fueling.`);
  }

  if (notes.length === 0) {
    notes.push('Readiness markers are within normal training tolerance.');
  }

  return {
    latestDate,
    status,
    fingerStiffnessAvg,
    skinConditionAvg,
    sorenessAvg,
    energyAvg,
    notes,
  };
}

const SEVERITY_RANK: Record<InsightSeverity, number> = {
  critical: 0,
  warning: 1,
  positive: 2,
  info: 3,
};

export function buildMcpContextBrief(
  snapshot: ReadOnlyLiveSnapshot,
  analysis: Omit<ActiveAnalysisReport, 'mcpContextBrief'>,
): string {
  const weekEnd = addDaysIso(snapshot.weekStartIso, 6);
  const weekSessions = snapshot.sessions.filter(
    (s) => s.date >= snapshot.weekStartIso && s.date <= weekEnd,
  );
  const lastForecast = analysis.forecast[analysis.forecast.length - 1];

  const lines: string[] = [
    `# SZTAB Read-Only Context Brief (Week ${snapshot.weekStartIso})`,
    `Mode: ${snapshot.cloudStatus.signedIn ? 'Cloud Live' : 'Demo Snapshot'} | Generated: ${analysis.generatedAt.slice(0, 16)}Z`,
    '',
    `## Load & Readiness`,
    `- End-of-week CTL: ${lastForecast?.ctl ?? 'n/a'} | ATL: ${lastForecast?.atl ?? 'n/a'} | TSB: ${lastForecast?.tsb ?? 'n/a'} | Peak ACWR: ${analysis.complianceReport.acwrPeak}`,
    `- RED-S Flag: ${analysis.complianceReport.redsRiskFlag.toUpperCase()} (${analysis.complianceReport.totalPlannedHours}h / ${analysis.complianceReport.totalPlannedTss} TSS planned)`,
    `- Readiness: ${analysis.readiness.status.toUpperCase()} (${analysis.readiness.notes[0] ?? 'n/a'})`,
    '',
    `## Adherence (7d / 14d)`,
    `- 7d: ${analysis.adherence7d.completedCount}/${analysis.adherence7d.plannedCount} completed (${analysis.adherence7d.completionRatePct}%), missed ${analysis.adherence7d.missedCount}, unplanned ${analysis.adherence7d.unplannedCount}, volume drift ${analysis.adherence7d.volumeDriftPct}%`,
    `- 14d: ${analysis.adherence14d.completedCount}/${analysis.adherence14d.plannedCount} completed (${analysis.adherence14d.completionRatePct}%), actual ${analysis.adherence14d.actualTss} TSS vs planned ${analysis.adherence14d.plannedTss} TSS`,
    '',
    `## Week Schedule (${weekSessions.length} sessions)`,
    ...weekSessions.map(
      (s) =>
        `- ${s.date} ${s.startTime} [${s.sport}] ${s.title} (${s.durationMin}m, ${s.intensity}, origin=${s.origin}, ${s.completed ? 'COMPLETED' : 'PLANNED'})`,
    ),
  ];

  if (analysis.edges.length > 0) {
    lines.push('', `## Causal Edges (${analysis.edges.length})`);
    for (const e of analysis.edges.slice(0, 8)) {
      lines.push(`- [${e.severity.toUpperCase()} ${e.kind}] ${e.title} (${e.hoursApart}h): ${e.explanation}`);
    }
  }

  const activeNotes = snapshot.intel.peerNotes.filter((n) => !n.acknowledgedAt);
  if (activeNotes.length > 0) {
    lines.push('', `## Active Peer Notes (${activeNotes.length})`);
    for (const n of activeNotes.slice(0, 6)) {
      lines.push(`- [${n.priority.toUpperCase()}] ${n.fromApp} -> ${n.toApp}: ${n.message}`);
    }
  }

  return lines.join('\n');
}

export function runActiveAnalysis(
  snapshot: ReadOnlyLiveSnapshot,
  refDateIso = new Date().toISOString().slice(0, 10),
): ActiveAnalysisReport {
  const weekStartIso = snapshot.weekStartIso;
  const weekEndIso = addDaysIso(weekStartIso, 6);
  const weekSessions = snapshot.sessions.filter(
    (s) => s.date >= weekStartIso && s.date <= weekEndIso,
  );

  const edges = analyzeCausalEdges(weekSessions);
  const forecast = computeLoadForecast(
    snapshot.historicalLoad,
    weekSessions,
    weekStartIso,
  );
  const systemTotals = summarizeSystemTotals(weekSessions);
  const complianceReport = generateComplianceAuditReport(
    weekSessions,
    snapshot.config,
    forecast,
  );

  const adherence7d = computeAdherenceWindow(
    7,
    snapshot.sessions,
    snapshot.completedLogs,
    refDateIso,
  );
  const adherence14d = computeAdherenceWindow(
    14,
    snapshot.sessions,
    snapshot.completedLogs,
    refDateIso,
  );
  const readiness = summarizeReadiness(snapshot.readinessLogs);

  const insights: ActiveInsightCard[] = [];

  // 1. Interference & Synergy edges
  for (const edge of edges) {
    const relatedSports = Array.from(
      new Set(
        weekSessions
          .filter((s) => s.id === edge.sourceSessionId || s.id === edge.targetSessionId)
          .map((s) => s.sport)
          .filter((sp): sp is SportId => isSportId(sp)),
      ),
    );

    insights.push({
      id: `insight-${edge.id}`,
      category: edge.kind === 'synergy' ? 'synergy' : edge.severity === 'critical' ? 'risk' : 'watch',
      severity: edge.severity,
      title: edge.title,
      detail: edge.explanation,
      recommendation: edge.recommendation,
      relatedSports: relatedSports.length > 0 ? relatedSports : ['biegatak'],
    });
  }

  // 2. RED-S / ACWR overload watch
  if (complianceReport.redsRiskFlag !== 'green') {
    insights.push({
      id: 'insight-reds-acwr',
      category: complianceReport.redsRiskFlag === 'red' ? 'risk' : 'watch',
      severity: complianceReport.redsRiskFlag === 'red' ? 'critical' : 'warning',
      title: `Load Spike Watch (ACWR ${complianceReport.acwrPeak.toFixed(2)}, min TSB ${complianceReport.tsbMin.toFixed(1)})`,
      detail: complianceReport.redsNotes[0] ?? 'Elevated acute-to-chronic load ratio.',
      recommendation: 'Monitor morning HR/readiness and ensure post-session carbohydrate/protein fueling.',
      relatedSports: ['biegatak', 'fieldwork', 'cruxlab'],
    });
  }

  // 3. Readiness correlation
  if (readiness.status === 'fatigued' || readiness.status === 'caution') {
    insights.push({
      id: 'insight-readiness',
      category: 'readiness',
      severity: readiness.status === 'fatigued' ? 'warning' : 'info',
      title: `Readiness ${readiness.status === 'fatigued' ? 'Fatigued' : 'Caution'}`,
      detail: readiness.notes.join(' '),
      recommendation: 'Consider asking your MCP coach to dial back high-tendon or threshold intensity.',
      relatedSports: ['cruxlab', 'fieldwork'],
    });
  }

  // 4. Adherence drift
  if (adherence7d.missedCount > 0 || Math.abs(adherence7d.volumeDriftPct) >= 25) {
    insights.push({
      id: 'insight-adherence-7d',
      category: 'adherence',
      severity: adherence7d.missedCount >= 2 ? 'warning' : 'info',
      title: `7-Day Adherence: ${adherence7d.completionRatePct}% (${adherence7d.volumeDriftPct >= 0 ? '+' : ''}${adherence7d.volumeDriftPct}% volume drift)`,
      detail: `${adherence7d.completedCount}/${adherence7d.plannedCount} planned sessions completed, ${adherence7d.missedCount} missed, ${adherence7d.unplannedCount} unplanned.`,
      recommendation: 'Use the MCP Context Brief to sync missed or unplanned sessions with your coaches.',
      relatedSports: ['biegatak', 'fieldwork', 'cruxlab'],
    });
  }

  // 5. High-priority unacknowledged peer notes
  for (const note of snapshot.intel.peerNotes.filter((n) => !n.acknowledgedAt && n.priority === 'high')) {
    const relatedSports: SportId[] = [];
    if (isSportId(note.fromApp)) relatedSports.push(note.fromApp);
    if (isSportId(note.toApp) && !relatedSports.includes(note.toApp)) {
      relatedSports.push(note.toApp);
    }
    insights.push({
      id: `insight-note-${note.id}`,
      category: 'watch',
      severity: 'warning',
      title: `Coach Note (${note.fromApp} → ${note.toApp})`,
      detail: note.message,
      relatedSports,
    });
  }

  insights.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

  const baseReport: Omit<ActiveAnalysisReport, 'mcpContextBrief'> = {
    generatedAt: new Date().toISOString(),
    weekStartIso,
    adherence7d,
    adherence14d,
    insights,
    readiness,
    complianceReport,
    edges,
    forecast,
    systemTotals,
  };

  return {
    ...baseReport,
    mcpContextBrief: buildMcpContextBrief(snapshot, baseReport),
  };
}
