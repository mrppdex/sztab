import { describe, expect, it, vi } from 'vitest';
import { proposeCruxlabSessions } from '../cruxlabAdapter.ts';
import { extractJsonObject, runDirectorRoundTable } from '../directorHarness.ts';
import { proposeFieldworkSessions, resolveEffectiveFieldworkSubFocus } from '../fieldworkAdapter.ts';
import { analyzeCausalEdges } from '../../engine/interference.ts';
import { createDemoSnapshotState } from '../../integrations/cloudSync.ts';

describe('domain adapters & director round-table', () => {
  it('suppresses climbing antagonist and Beastmaker when CruxLab is excluded', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      fieldworkSubFocus: 'climbing_antagonist' as const,
      sportDirectives: {
        ...demo.config.sportDirectives,
        cruxlab: {
          ...demo.config.sportDirectives.cruxlab,
          included: false,
          priorityTier: 'excluded' as const,
        },
      },
    };

    expect(resolveEffectiveFieldworkSubFocus(cfg)).toBe('running_support');
    const fw = await proposeFieldworkSessions(cfg, []);
    expect(fw.effectiveSubFocus).toBe('running_support');
    expect(fw.note).toContain('Beastmaker fingerboard suppressed');
  });

  it('enforces >=48h pulley spacing in CruxLab primary_peak proposals', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      sportDirectives: {
        ...demo.config.sportDirectives,
        cruxlab: {
          ...demo.config.sportDirectives.cruxlab,
          included: true,
          priorityTier: 'primary_peak' as const,
          maxSessionsPerWeek: 3,
          maxHoursPerWeek: 4,
        },
      },
    };
    const res = await proposeCruxlabSessions(cfg);
    expect(res.sessions).toHaveLength(3);
    const edges = analyzeCausalEdges(res.sessions);
    expect(edges.filter((e) => e.ruleId === 'PULLEY_48H')).toHaveLength(0);
  });

  it('strictly obeys user-specified session counts, hour budgets, and Lunch (<=60m) / Evening (>=18:00) / Anytime slots', async () => {
    const demo = createDemoSnapshotState('2026-03-16'); // Tue 2026-03-17 is St. Patrick's Day (IE Bank Holiday)
    const cfg = {
      ...demo.config,
      sportDirectives: {
        biegatak: {
          sport: 'biegatak' as const,
          included: true,
          priorityTier: 'primary_peak' as const,
          maxSessionsPerWeek: 3,
          maxHoursPerWeek: 2.5,
        },
        fieldwork: {
          sport: 'fieldwork' as const,
          included: true,
          priorityTier: 'secondary_build' as const,
          maxSessionsPerWeek: 3,
          maxHoursPerWeek: 2.0,
        },
        cruxlab: {
          sport: 'cruxlab' as const,
          included: true,
          priorityTier: 'maintenance' as const,
          maxSessionsPerWeek: 2,
          maxHoursPerWeek: 1.5,
        },
      },
    };

    const proposal = await runDirectorRoundTable(cfg, [], []);
    const runSessions = proposal.proposedSessions.filter((s) => s.sport === 'biegatak');
    const fwSessions = proposal.proposedSessions.filter((s) => s.sport === 'fieldwork');
    const climbSessions = proposal.proposedSessions.filter((s) => s.sport === 'cruxlab');

    expect(runSessions.length).toBeLessThanOrEqual(3);
    expect(runSessions.length).toBe(3);
    expect(runSessions.reduce((a, s) => a + s.durationMin, 0)).toBeLessThanOrEqual(150);

    expect(fwSessions.length).toBe(3);
    expect(fwSessions.reduce((a, s) => a + s.durationMin, 0)).toBeLessThanOrEqual(120);

    expect(climbSessions.length).toBe(2);
    expect(climbSessions.reduce((a, s) => a + s.durationMin, 0)).toBeLessThanOrEqual(90);

    for (const s of proposal.proposedSessions) {
      if (s.slot === 'lunch') {
        expect(s.durationMin).toBeLessThanOrEqual(60);
      }
      if (s.slot === 'evening') {
        expect(s.startTime >= '18:00').toBe(true);
      }
    }
  });

  it('uses DeepSeek AI to orchestrate full plan and enforces hard constraints on AI output', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
      sportDirectives: {
        ...demo.config.sportDirectives,
        biegatak: {
          ...demo.config.sportDirectives.biegatak,
          maxSessionsPerWeek: 2,
          maxHoursPerWeek: 2.0,
        },
        cruxlab: {
          ...demo.config.sportDirectives.cruxlab,
          included: false,
          priorityTier: 'excluded' as const,
        },
      },
    };

    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: 'AI Director scheduled 2 focused runs and 1 strength session around lunch and evening windows.',
                negotiation: [
                  {
                    round: 2,
                    speaker: 'director',
                    stance: 'approve',
                    message: 'Balanced Tuesday lunch threshold with Friday evening strength.',
                  },
                ],
                sessions: [
                  {
                    id: 'ai-run-1',
                    sport: 'biegatak',
                    date: '2026-12-08',
                    slot: 'lunch',
                    startTime: '12:30',
                    durationMin: 75, // Exceeds 60m lunch cap -> enforcer should clamp to <=60m
                    title: 'AI Threshold Cruise',
                    category: 'threshold',
                    intensity: 'high',
                    rpe: 7,
                    rationale: 'Lunch tempo.',
                    systemLoad: { totalTss: 70 },
                  },
                  {
                    id: 'ai-run-2',
                    sport: 'biegatak',
                    date: '2026-12-13',
                    slot: 'anytime',
                    startTime: '09:30',
                    durationMin: 60,
                    title: 'AI Sunday Aerobic Run',
                    category: 'easy_run',
                    intensity: 'low',
                    rpe: 4,
                    rationale: 'Sunday anytime run.',
                    systemLoad: { totalTss: 50 },
                  },
                  {
                    id: 'ai-climb-should-drop',
                    sport: 'cruxlab', // Excluded -> enforcer must drop
                    date: '2026-12-09',
                    slot: 'evening',
                    startTime: '18:30',
                    durationMin: 60,
                    title: 'Should Be Dropped',
                    category: 'bouldering',
                    intensity: 'moderate',
                    rpe: 6,
                    rationale: 'Excluded sport',
                  },
                ],
              }),
            },
          },
        ],
      }),
    });

    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      mockFetch as unknown as typeof fetch,
    );

    const reqInit = mockFetch.mock.calls[0]?.[1] as RequestInit;
    const reqBody = JSON.parse(String(reqInit.body));
    expect(reqBody.max_tokens).toBe(393216);

    expect(proposal.aiUsed).toBe(true);
    expect(proposal.aiModelUsed).toBe('deepseek-chat');
    expect(proposal.summary).toContain('AI Director scheduled');
    expect(proposal.proposedSessions.some((s) => s.sport === 'cruxlab')).toBe(false);
    const lunchRun = proposal.proposedSessions.find((s) => s.id === 'ai-run-1')!;
    expect(lunchRun.durationMin).toBeLessThanOrEqual(60);
  });

  it('reports explicit fallback reason when DeepSeek is selected without an API key', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
    };
    const proposal = await runDirectorRoundTable(cfg, [], [], {});
    expect(proposal.aiUsed).toBe(false);
    expect(proposal.aiFallbackReason).toContain('No DeepSeek API key');
  });

  it('runs 3-round Director Round-Table deterministically offline', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const proposal = await runDirectorRoundTable(
      demo.config,
      demo.sessions,
      demo.busyBlocks,
    );
    expect(proposal.proposedSessions.length).toBeGreaterThan(0);
    expect(proposal.aiUsed).toBe(false);
    expect(proposal.negotiationTrace.some((t) => t.round === 1)).toBe(true);
    expect(proposal.negotiationTrace.some((t) => t.round === 3 && t.stance === 'approve')).toBe(true);
    expect(proposal.edges.filter((e) => e.severity === 'critical')).toHaveLength(0);
  });

  it('extracts JSON from <think> blocks, markdown fences, trailing commas, and alternate keys', () => {
    const raw = `<think>Reasoning about slots...</think>
\`\`\`json
{
  "summary": "Balanced week.",
  "proposedSessions": [
    { "sport": "biegatak", "title": "Easy Run", },
  ],
}
\`\`\``;
    const parsed = extractJsonObject(raw);
    expect(parsed?.summary).toBe('Balanced week.');
    expect(parsed?.sessions).toHaveLength(1);
    expect(parsed?.sessions?.[0]?.title).toBe('Easy Run');
  });

  it('reports finish_reason truncation diagnostic when DeepSeek hits max_tokens', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-reasoner',
    };
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: 'length',
            message: { content: '{"summary":"partial' },
          },
        ],
      }),
    });
    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      { deepseek: 'sk-test' },
      mockFetch as unknown as typeof fetch,
    );
    expect(proposal.aiUsed).toBe(false);
    expect(proposal.aiFallbackReason).toContain('truncated at max_tokens');
  });

  it('preserves target weekly hours by shifting lunch-capped shortfall onto anytime/evening sessions', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      sportDirectives: {
        biegatak: {
          sport: 'biegatak' as const,
          included: true,
          priorityTier: 'primary_peak' as const,
          maxSessionsPerWeek: 3,
          maxHoursPerWeek: 3.0, // 180m target; 2 weekday lunch runs <=60m -> Sunday anytime absorbs remaining
        },
        fieldwork: {
          sport: 'fieldwork' as const,
          included: false,
          priorityTier: 'excluded' as const,
          maxSessionsPerWeek: 0,
          maxHoursPerWeek: 0,
        },
        cruxlab: {
          sport: 'cruxlab' as const,
          included: false,
          priorityTier: 'excluded' as const,
          maxSessionsPerWeek: 0,
          maxHoursPerWeek: 0,
        },
      },
    };
    const proposal = await runDirectorRoundTable(cfg, [], []);
    expect(proposal.proposedSessions).toHaveLength(3);
    const totalMin = proposal.proposedSessions.reduce((sum, s) => sum + s.durationMin, 0);
    expect(totalMin).toBe(180);
    for (const s of proposal.proposedSessions) {
      if (s.slot === 'lunch') expect(s.durationMin).toBeLessThanOrEqual(60);
    }
  });
});
