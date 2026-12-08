import type {
  ComplianceAuditReport,
  OrchestrationConfig,
  SztabSession,
} from '../types/sztab.ts';

export function exportToMarkdown(
  sessions: SztabSession[],
  report: ComplianceAuditReport,
): string {
  const lines: string[] = [
    `# SZTAB Multi-Sport Microcycle Dossier (${report.weekStartIso})`,
    '',
    `**Verdict:** ${report.overallVerdict}`,
    `**Total Volume:** ${report.totalPlannedHours}h | **Total Load:** ${report.totalPlannedTss} TSS | **Peak ACWR:** ${report.acwrPeak} | **Min TSB:** ${report.tsbMin}`,
    '',
    '## Sport Breakdown',
    `- **BiegaTak (Running):** ${report.sportBreakdown.biegatak.sessions} sessions, ${report.sportBreakdown.biegatak.hours}h (${report.sportBreakdown.biegatak.sharePct}% TSS)`,
    `- **Fieldwork (Strength):** ${report.sportBreakdown.fieldwork.sessions} sessions, ${report.sportBreakdown.fieldwork.hours}h (${report.sportBreakdown.fieldwork.sharePct}% TSS)`,
    `- **CruxLab (Climbing):** ${report.sportBreakdown.cruxlab.sessions} sessions, ${report.sportBreakdown.cruxlab.hours}h (${report.sportBreakdown.cruxlab.sharePct}% TSS)`,
    '',
    '## Planned Sessions',
    '| Date | Time | Sport | Title | Duration | Intensity | TSS |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  const sorted = [...sessions].sort((a, b) =>
    `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`),
  );
  for (const s of sorted) {
    lines.push(
      `| ${s.date} | ${s.startTime} (${s.slot.toUpperCase()}) | ${s.sport} | ${s.title} | ${s.durationMin}m | ${s.intensity} | ${s.systemLoad.totalTss} |`,
    );
  }

  if (report.criticalInterferences.length > 0) {
    lines.push('', '## Critical Interferences');
    for (const edge of report.criticalInterferences) {
      lines.push(`- **${edge.title}** (${edge.hoursApart}h): ${edge.explanation}`);
    }
  }

  return lines.join('\n');
}

export function exportToPrintableHtml(
  sessions: SztabSession[],
  report: ComplianceAuditReport,
): string {
  const sorted = [...sessions].sort((a, b) =>
    `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`),
  );
  const rows = sorted
    .map(
      (s) =>
        `<tr><td>${s.date}</td><td>${s.startTime}</td><td>${s.sport.toUpperCase()}</td><td><strong>${escapeHtml(s.title)}</strong><br/><small>${escapeHtml(s.rationale)}</small></td><td>${s.durationMin}m</td><td>${s.systemLoad.totalTss}</td></tr>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>SZTAB Dossier ${report.weekStartIso}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #111827; margin: 2rem; line-height: 1.45; }
  h1 { margin-bottom: 0.25rem; }
  .meta { color: #4b5563; margin-bottom: 1.5rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 1rem; }
  th, td { border: 1px solid #d1d5db; padding: 0.5rem 0.65rem; text-align: left; vertical-align: top; }
  th { background: #f3f4f6; font-size: 0.85rem; text-transform: uppercase; }
  @media print { body { margin: 0.5in; } }
</style>
</head>
<body>
  <h1>SZTAB Multi-Sport Training Dossier</h1>
  <div class="meta">Week of ${report.weekStartIso} · ${report.totalPlannedHours}h · ${report.totalPlannedTss} TSS · ${escapeHtml(report.overallVerdict)}</div>
  <table>
    <thead><tr><th>Date</th><th>Start</th><th>App</th><th>Session &amp; Rationale</th><th>Min</th><th>TSS</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportToIcs(sessions: SztabSession[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SZTAB//Multi-Sport Orchestrator//EN',
    'CALSCALE:GREGORIAN',
  ];

  for (const s of sessions) {
    const startCompact = `${s.date.replace(/-/g, '')}T${s.startTime.replace(':', '')}00`;
    const endDt = new Date(`${s.date}T${s.startTime}:00Z`);
    endDt.setUTCMinutes(endDt.getUTCMinutes() + s.durationMin);
    const endCompact = endDt
      .toISOString()
      .replace(/[-:]/g, '')
      .slice(0, 15);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@sztab.pawelpiela.com`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${startCompact}`,
      `DTEND:${endCompact}`,
      `SUMMARY:[${s.sport.toUpperCase()}] ${s.title}`,
      `DESCRIPTION:${s.rationale.replace(/\n/g, '\\n')} (TSS: ${s.systemLoad.totalTss})`,
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

export function exportToJson(
  sessions: SztabSession[],
  config: OrchestrationConfig,
  report: ComplianceAuditReport,
): string {
  return JSON.stringify({ config, sessions, report }, null, 2);
}

export function exportToCsv(sessions: SztabSession[]): string {
  const header =
    'id,date,slot,startTime,sport,title,category,intensity,durationMin,rpe,totalTss,aerobic_cardio,muscular_eccentric,tendon_pulley,cns_metabolic,syncStatus';
  const rows = sessions.map((s) =>
    [
      s.id,
      s.date,
      s.slot,
      s.startTime,
      s.sport,
      `"${s.title.replace(/"/g, '""')}"`,
      s.category,
      s.intensity,
      s.durationMin,
      s.rpe,
      s.systemLoad.totalTss,
      s.systemLoad.aerobic_cardio,
      s.systemLoad.muscular_eccentric,
      s.systemLoad.tendon_pulley,
      s.systemLoad.cns_metabolic,
      s.syncStatus,
    ].join(','),
  );
  return [header, ...rows].join('\n');
}

export function exportToIntervalsIcu(sessions: SztabSession[]): {
  workouts: Array<{
    external_id: string;
    start_date_local: string;
    type: 'Run';
    name: string;
    description: string;
    moving_time: number;
    icu_training_load: number;
  }>;
  textSummary: string;
} {
  const runs = sessions.filter((s) => s.sport === 'biegatak');
  const workouts = runs.map((s) => {
    const stepsText = (s.intervalsSteps ?? [])
      .map((st) => {
        const mins = Math.round(st.durationSec / 60);
        const pace = st.targetPace ? ` @ ${st.targetPace}` : '';
        return `- ${mins}m ${st.description}${pace}`;
      })
      .join('\n');

    return {
      external_id: s.id,
      start_date_local: `${s.date}T${s.startTime}:00`,
      type: 'Run' as const,
      name: s.title,
      description: stepsText || s.rationale,
      moving_time: s.durationMin * 60,
      icu_training_load: s.systemLoad.totalTss,
    };
  });

  const textSummary = workouts
    .map((w) => `### ${w.start_date_local.slice(0, 10)} — ${w.name}\n${w.description}`)
    .join('\n\n');

  return { workouts, textSummary };
}
