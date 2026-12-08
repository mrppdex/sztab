import { analyzeCausalEdges, findBusyConflicts } from '../engine/interference.ts';
import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  CalendarBusyBlock,
  NegotiationTurn,
  OrchestrationConfig,
  OrchestrationProposal,
  PlanDiffItem,
  SztabSession,
} from '../types/sztab.ts';
import { proposeBiegatakSessions } from './biegatakAdapter.ts';
import { proposeCruxlabSessions } from './cruxlabAdapter.ts';
import { proposeFieldworkSessions } from './fieldworkAdapter.ts';

function computePlanDiff(
  beforeSessions: SztabSession[],
  afterSessions: SztabSession[],
): PlanDiffItem[] {
  const beforeMap = new Map(beforeSessions.map((s) => [s.id, s]));
  const afterMap = new Map(afterSessions.map((s) => [s.id, s]));
  const diff: PlanDiffItem[] = [];

  for (const [id, after] of afterMap) {
    const before = beforeMap.get(id);
    if (!before) {
      diff.push({
        sessionId: id,
        action: 'added',
        after,
        reason: after.rationale,
      });
    } else if (
      before.date !== after.date ||
      before.slot !== after.slot ||
      before.startTime !== after.startTime
    ) {
      diff.push({
        sessionId: id,
        action: 'moved',
        before,
        after,
        reason: `Rescheduled from ${before.date} ${before.startTime} to ${after.date} ${after.startTime}`,
      });
    } else if (
      before.durationMin !== after.durationMin ||
      before.title !== after.title
    ) {
      diff.push({
        sessionId: id,
        action: 'modified',
        before,
        after,
        reason: after.rationale,
      });
    }
  }

  for (const [id, before] of beforeMap) {
    if (!afterMap.has(id)) {
      diff.push({
        sessionId: id,
        action: 'removed',
        before,
        reason: 'Removed or replaced by Head-Coach Director orchestration.',
      });
    }
  }

  return diff;
}

async function maybeEnrichSummaryWithByok(
  config: OrchestrationConfig,
  baseSummary: string,
  sessionCount: number,
  criticalCount: number,
  apiKeys?: { deepseek?: string; gemini?: string },
): Promise<string> {
  if (config.aiProvider === 'deepseek' && apiKeys?.deepseek) {
    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKeys.deepseek}`,
        },
        body: JSON.stringify({
          model: config.aiModel || 'deepseek-chat',
          messages: [
            {
              role: 'system',
              content:
                'You are the Head Coach Director of SZTAB. Summarize the multi-sport weekly plan in 2 concise sentences.',
            },
            {
              role: 'user',
              content: `Summary: ${baseSummary}. Sessions: ${sessionCount}, Critical interferences: ${criticalCount}.`,
            },
          ],
          max_tokens: 140,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = json.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      }
    } catch {
      // Fallback to deterministic summary
    }
  }

  if (config.aiProvider === 'gemini' && apiKeys?.gemini) {
    try {
      const model = config.aiModel || 'gemini-2.0-flash';
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKeys.gemini)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `As Head Coach Director of SZTAB, write a crisp 2-sentence sign-off for: ${baseSummary} (${sessionCount} sessions, ${criticalCount} critical interferences).`,
                  },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return text;
      }
    } catch {
      // Fallback to deterministic summary
    }
  }

  return baseSummary;
}

export async function runDirectorRoundTable(
  config: OrchestrationConfig,
  currentSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[] = [],
  apiKeys?: { deepseek?: string; gemini?: string },
): Promise<OrchestrationProposal> {
  const now = () => new Date().toISOString();
  const trace: NegotiationTurn[] = [];

  trace.push({
    id: 'turn-0-director',
    round: 1,
    speaker: 'director',
    speakerLabel: 'Head-Coach Director',
    stance: 'propose',
    message: `Opening Round-Table for week ${config.weekStartIso}. Priorities: BiegaTak=${config.sportDirectives.biegatak.priorityTier}, Fieldwork=${config.sportDirectives.fieldwork.priorityTier} (${config.fieldworkSubFocus}), CruxLab=${config.sportDirectives.cruxlab.priorityTier}.`,
    timestamp: now(),
  });

  // Round 1: Domain Proposals
  const biegatakRes = await proposeBiegatakSessions(config);
  trace.push({
    id: 'turn-1-biegatak',
    round: 1,
    speaker: 'biegatak',
    speakerLabel: 'BiegaTak Run Coach',
    stance: 'propose',
    message: biegatakRes.note,
    affectedSessionIds: biegatakRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  const cruxlabRes = await proposeCruxlabSessions(config);
  trace.push({
    id: 'turn-1-cruxlab',
    round: 1,
    speaker: 'cruxlab',
    speakerLabel: 'CruxLab Climb Coach',
    stance: 'propose',
    message: cruxlabRes.note,
    affectedSessionIds: cruxlabRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  const fieldworkRes = await proposeFieldworkSessions(config, [
    ...biegatakRes.sessions,
    ...cruxlabRes.sessions,
  ]);
  trace.push({
    id: 'turn-1-fieldwork',
    round: 1,
    speaker: 'fieldwork',
    speakerLabel: 'Fieldwork Strength Coach',
    stance: 'propose',
    message: fieldworkRes.note,
    affectedSessionIds: fieldworkRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  let combined: SztabSession[] = [
    ...biegatakRes.sessions,
    ...cruxlabRes.sessions,
    ...fieldworkRes.sessions,
  ];

  // Round 2: Cross-Sport Causal & Calendar Conflict Resolution
  let edges = analyzeCausalEdges(combined);
  const critical = edges.filter((e) => e.severity === 'critical');

  if (critical.length > 0) {
    for (const edge of critical) {
      trace.push({
        id: `turn-2-challenge-${edge.id}`,
        round: 2,
        speaker: 'director',
        speakerLabel: 'Head-Coach Director',
        stance: 'challenge',
        message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Adjusting lower-priority session.`,
        affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
        timestamp: now(),
      });

      // Shift the source or target session by +1 day if safe
      combined = combined.map((s) => {
        if (s.id !== edge.targetSessionId) return s;
        const shifted = addDaysIso(s.date, 1);
        return {
          ...s,
          date: shifted,
          rationale: `${s.rationale} [Director shifted +1d to clear ${edge.ruleId}]`,
        };
      });
    }
    edges = analyzeCausalEdges(combined);
  }

  const busyConflicts = findBusyConflicts(combined, busyBlocks);
  if (busyConflicts.length > 0) {
    for (const { session, busyBlock } of busyConflicts) {
      const nextSlot = session.slot === 'am' ? 'evening' : 'am';
      const nextStart = nextSlot === 'am' ? '06:30' : '18:30';
      trace.push({
        id: `turn-2-gcal-${session.id}`,
        round: 2,
        speaker: 'director',
        speakerLabel: 'Head-Coach Director',
        stance: 'challenge',
        message: `"${session.title}" overlaps Google Calendar "${busyBlock.summary}" (${busyBlock.startTime}-${busyBlock.endTime}). Shifting to ${nextSlot.toUpperCase()} (${nextStart}).`,
        affectedSessionIds: [session.id],
        timestamp: now(),
      });
      combined = combined.map((s) =>
        s.id === session.id ? { ...s, slot: nextSlot, startTime: nextStart } : s,
      );
    }
    edges = analyzeCausalEdges(combined);
  }

  // Round 3: Sign-Off
  const remainingCritical = edges.filter((e) => e.severity === 'critical').length;
  const totalHours =
    Math.round((combined.reduce((sum, s) => sum + s.durationMin, 0) / 60) * 10) / 10;

  const baseSummary = `Orchestrated ${combined.length} sessions (${totalHours}h total) across ${
    [
      biegatakRes.sessions.length > 0 ? 'BiegaTak' : null,
      fieldworkRes.sessions.length > 0 ? 'Fieldwork' : null,
      cruxlabRes.sessions.length > 0 ? 'CruxLab' : null,
    ]
      .filter(Boolean)
      .join(' + ') || '0 sports'
  } with ${remainingCritical} critical interference(s).`;

  const summary = await maybeEnrichSummaryWithByok(
    config,
    baseSummary,
    combined.length,
    remainingCritical,
    apiKeys,
  );

  trace.push({
    id: 'turn-3-approve',
    round: 3,
    speaker: 'director',
    speakerLabel: 'Head-Coach Director',
    stance: 'approve',
    message: summary,
    timestamp: now(),
  });

  return {
    proposedSessions: combined,
    negotiationTrace: trace,
    diff: computePlanDiff(currentSessions, combined),
    edges,
    summary,
    generatedAt: now(),
    modeUsed: biegatakRes.usedLiveApi ? 'live_biegatak' : config.aiProvider,
  };
}
