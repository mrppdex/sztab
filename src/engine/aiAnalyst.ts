import type {
  ActiveAnalysisReport,
  AiProviderMode,
  ReadOnlyLiveSnapshot,
} from '../types/sztab.ts';

export const WEEKLY_EXECUTIVE_BRIEFING_PROMPT =
  'Generate a concise weekly executive briefing covering: (1) load & ACWR/TSB trajectory, (2) 7d/14d plan-vs-actual adherence, (3) cross-sport interference or pulley risks, and (4) readiness + actionable questions for my MCP coaches.';

export function buildLocalAnalystReply(
  question: string,
  snapshot: ReadOnlyLiveSnapshot,
  analysis: ActiveAnalysisReport,
): string {
  const q = question.toLowerCase();
  const lastPoint = analysis.forecast[analysis.forecast.length - 1];
  const critical = analysis.edges.filter((e) => e.severity === 'critical');
  const warnings = analysis.edges.filter((e) => e.severity === 'warning');
  const synergies = analysis.edges.filter((e) => e.kind === 'synergy');

  if (q.includes('briefing') || q.includes('executive') || q.includes('summary')) {
    return [
      `### Weekly Executive Briefing (${snapshot.weekStartIso})`,
      `- **Load Trajectory**: ${analysis.complianceReport.totalPlannedHours}h / ${analysis.complianceReport.totalPlannedTss} TSS planned. Projected end-of-week CTL **${lastPoint?.ctl ?? 'n/a'}**, ATL **${lastPoint?.atl ?? 'n/a'}**, TSB **${lastPoint?.tsb ?? 'n/a'}**, Peak ACWR **${analysis.complianceReport.acwrPeak.toFixed(2)}** (RED-S: **${analysis.complianceReport.redsRiskFlag.toUpperCase()}**).`,
      `- **Adherence**: 7d completion **${analysis.adherence7d.completionRatePct}%** (${analysis.adherence7d.completedCount}/${analysis.adherence7d.plannedCount}), volume drift **${analysis.adherence7d.volumeDriftPct >= 0 ? '+' : ''}${analysis.adherence7d.volumeDriftPct}%**, unplanned sessions: **${analysis.adherence7d.unplannedCount}**.`,
      `- **Interference & Synergy**: ${critical.length} critical, ${warnings.length} warning, ${synergies.length} synergy edge(s).`,
      `- **Readiness**: **${analysis.readiness.status.toUpperCase()}** — ${analysis.readiness.notes[0] ?? 'No recent check-ins.'}`,
      critical.length > 0
        ? `- **Top Action**: Resolve **${critical[0].title}** (${critical[0].explanation})`
        : `- **Top Action**: Schedule spacing looks clean; copy the MCP Context Brief if you want to fine-tune volume.`,
    ].join('\n');
  }

  if (q.includes('pulley') || q.includes('finger') || q.includes('climb') || q.includes('tendon')) {
    const tendonEdges = analysis.edges.filter((e) => e.system === 'tendon_pulley');
    const fingerText =
      analysis.readiness.fingerStiffnessAvg !== undefined
        ? `Recent finger stiffness avg: ${analysis.readiness.fingerStiffnessAvg}/5, skin: ${analysis.readiness.skinConditionAvg ?? 'n/a'}/5.`
        : 'No recent CruxLab finger stiffness check-ins.';
    return tendonEdges.length > 0
      ? `${fingerText}\n\nDetected ${tendonEdges.length} tendon/pulley causal edge(s):\n${tendonEdges.map((e) => `- **${e.title}** (${e.hoursApart}h): ${e.explanation}`).join('\n')}`
      : `${fingerText}\n\nNo <48h pulley spacing violations detected in the current week (${snapshot.weekStartIso}).`;
  }

  if (q.includes('adherence') || q.includes('miss') || q.includes('actual') || q.includes('drift')) {
    return [
      `7-Day Adherence: **${analysis.adherence7d.completionRatePct}%** (${analysis.adherence7d.completedCount}/${analysis.adherence7d.plannedCount} completed, ${analysis.adherence7d.missedCount} missed, ${analysis.adherence7d.unplannedCount} unplanned).`,
      `Actual vs Planned Volume (7d): **${analysis.adherence7d.actualMinutes}m** vs **${analysis.adherence7d.plannedMinutes}m** (${analysis.adherence7d.volumeDriftPct >= 0 ? '+' : ''}${analysis.adherence7d.volumeDriftPct}% drift).`,
      `14-Day TSS: **${analysis.adherence14d.actualTss}** actual vs **${analysis.adherence14d.plannedTss}** planned.`,
    ].join('\n');
  }

  if (q.includes('risk') || q.includes('interfer') || q.includes('acwr') || q.includes('fatigue')) {
    return [
      `Peak ACWR: **${analysis.complianceReport.acwrPeak.toFixed(2)}** | Min TSB: **${analysis.complianceReport.tsbMin.toFixed(1)}** | RED-S Flag: **${analysis.complianceReport.redsRiskFlag.toUpperCase()}**.`,
      critical.length > 0
        ? `Critical risks:\n${critical.map((e) => `- **${e.title}**: ${e.explanation}`).join('\n')}`
        : 'Zero critical cross-sport interference edges detected.',
    ].join('\n');
  }

  return [
    `**Read-Only Local Analyst (${snapshot.weekStartIso})**`,
    `- Verdict: ${analysis.complianceReport.overallVerdict}`,
    `- 7d Adherence: ${analysis.adherence7d.completionRatePct}% | ACWR Peak: ${analysis.complianceReport.acwrPeak.toFixed(2)} | Readiness: ${analysis.readiness.status}`,
    `- Top Insight: ${analysis.insights[0]?.title ?? 'All systems balanced'} — ${analysis.insights[0]?.detail ?? ''}`,
  ].join('\n');
}

export async function askReadOnlyAnalyst(params: {
  question: string;
  snapshot: ReadOnlyLiveSnapshot;
  analysis: ActiveAnalysisReport;
  provider: AiProviderMode;
  model: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ content: string; providerUsed: AiProviderMode; modelUsed: string }> {
  const { question, snapshot, analysis, provider, model, apiKey } = params;
  const fetchImpl = params.fetchImpl ?? fetch;

  if (provider === 'local' || !apiKey?.trim()) {
    return {
      content: buildLocalAnalystReply(question, snapshot, analysis),
      providerUsed: 'local',
      modelUsed: 'deterministic-v1',
    };
  }

  const systemPrompt =
    'You are the SZTAB Read-Only Sports Science Analyst. You have zero mutation tools and never modify training plans. Answer concisely using only the provided telemetry, adherence, readiness, and causal edge context.';
  const userPrompt = `${analysis.mcpContextBrief}\n\nUser Question: ${question}`;

  try {
    if (provider === 'gemini') {
      const targetModel = model.trim() || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        targetModel,
      )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
            },
          ],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) {
          return { content: text, providerUsed: 'gemini', modelUsed: targetModel };
        }
      }
    }

    if (provider === 'deepseek') {
      const targetModel = model.trim() || 'deepseek-chat';
      const res = await fetchImpl('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: targetModel,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: 0.3,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          return { content: text, providerUsed: 'deepseek', modelUsed: targetModel };
        }
      }
    }
  } catch {
    // Fall back to deterministic local analyst
  }

  return {
    content: buildLocalAnalystReply(question, snapshot, analysis),
    providerUsed: 'local',
    modelUsed: 'deterministic-fallback',
  };
}
