import { describe, expect, it, vi } from 'vitest';
import {
  proposeBiegatakSessions,
  validateBiegatakWorkoutSteps,
} from '../biegatakAdapter.ts';
import { proposeCruxlabSessions } from '../cruxlabAdapter.ts';
import { extractJsonObject, runDirectorRoundTable } from '../directorHarness.ts';
import {
  filterToFieldworkLibrary,
  loadFieldworkExerciseLibrary,
  proposeFieldworkSessions,
  resolveEffectiveFieldworkSubFocus,
} from '../fieldworkAdapter.ts';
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
      directorPrompt: 'Keep Wednesday off for travel',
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

    const directorPayloads: any[] = [];
    const mockFetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const bodyStr = String(init?.body || '');
      if (bodyStr.includes('Head-Coach Director of SZTAB')) {
        directorPayloads.push(JSON.parse(bodyStr));
        return {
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
                        id: 'ai-fw-1',
                        sport: 'fieldwork',
                        date: '2026-12-11',
                        slot: 'evening',
                        startTime: '18:30',
                        durationMin: 45,
                        title: 'Library-Filtered Strength',
                        category: 'strength_upper',
                        intensity: 'moderate',
                        rpe: 6,
                        exercises: ['Trap Bar Deadlift 3x5', 'Push-up (4x10)', 'Seated band row (4x12)'],
                        rationale: 'Non-library exercise should be stripped.',
                        systemLoad: { totalTss: 42 },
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
        };
      }
      // BiegaTak / Fieldwork inner calls fall back to deterministic harnesses cleanly
      return { ok: false, status: 503, text: async () => 'mock fallback' };
    });

    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      mockFetch as unknown as typeof fetch,
    );

    const reqBody = directorPayloads[0];
    expect(reqBody).toBeDefined();
    expect(reqBody.max_tokens).toBe(393216);
    expect(reqBody.messages[1].content).toContain('Keep Wednesday off for travel');
    expect(reqBody.messages[1].content).toContain('fieldworkExerciseLibrary');
    expect(proposal.negotiationTrace[0].message).toContain('Keep Wednesday off for travel');

    expect(proposal.aiUsed).toBe(true);
    expect(proposal.aiModelUsed).toBe('deepseek-chat');
    expect(proposal.summary).toContain('AI Director scheduled');
    expect(proposal.proposedSessions.some((s) => s.sport === 'cruxlab')).toBe(false);
    const lunchRun = proposal.proposedSessions.find((s) => s.id === 'ai-run-1')!;
    expect(lunchRun.durationMin).toBeLessThanOrEqual(60);
    const fwSession = proposal.proposedSessions.find((s) => s.sport === 'fieldwork')!;
    expect(fwSession.exercises?.some((e) => e.includes('Trap Bar'))).toBe(false);
    expect(fwSession.exercises?.some((e) => e.includes('Push-up'))).toBe(true);
    expect(fwSession.exerciseIds?.length).toBeGreaterThan(0);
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
    const mockFetch = vi.fn().mockResolvedValue({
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

  it('runs Fieldwork real coach harness and strictly enforces 149-exercise library', async () => {
    const library = await loadFieldworkExerciseLibrary();
    expect(library.catalog.length).toBeGreaterThanOrEqual(140);

    const filtered = filterToFieldworkLibrary(
      ['Trap Bar Deadlift 3x5', 'Bulgarian split squat (3x6)', 'Dead bug 3x12'],
      library,
    );
    expect(filtered.droppedCount).toBe(1);
    expect(filtered.exerciseIds).toEqual(['bulgarian-split-squat', 'dead-bug']);

    const demo = createDemoSnapshotState('2026-12-07');
    const fwRes = await proposeFieldworkSessions(demo.config, []);
    expect(fwRes.harnessUsed).toBe('fieldwork-coach-harness');
    expect(fwRes.sessions.length).toBeGreaterThan(0);
    for (const s of fwRes.sessions) {
      expect(s.exerciseIds?.length).toBeGreaterThan(0);
      for (const exId of s.exerciseIds ?? []) {
        expect(library.byId.has(exId)).toBe(true);
      }
    }
  });

  it('loads BiegaTak memories into BiegaTak Coach Agent and validates Intervals.icu/LTHR steps', async () => {
    const validated = validateBiegatakWorkoutSteps(
      [
        {
          type: 'warmup',
          durationSec: 600,
          targetHrZone: '145 bpm',
          targetPace: '5:30/km',
          description: 'Warmup',
        },
        {
          type: 'work',
          durationSec: 1200,
          targetPace: '4:15/km',
          targetHrZone: '95% LTHR',
          description: 'Threshold',
        },
      ],
      'Threshold Run',
    );
    expect(validated.steps[0].targetHrZone).toContain('% LTHR');
    expect(validated.steps[0].targetPace).toBeUndefined();
    expect(validated.steps[1].targetPace).toBe('4:15/km');
    expect(validated.steps[1].targetHrZone).toBeUndefined();

    // Mock window.localStorage with BiegaTak memories
    const storeMap = new Map<string, string>();
    storeMap.set(
      'biegatak.snapshotCoachStore.v1',
      JSON.stringify({
        profile: {
          athleteName: 'Pawel',
          vdot: 51,
          physiology: { lthr: 174, easyHrCapPctLthr: 88, thresholdPaceMps: 4.0 },
        },
        memories: [
          { id: 1, category: 'injury', fact: 'Keep easy runs strictly <=88% LTHR after left Achilles tightness' },
        ],
      }),
    );
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
      },
    };

    try {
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
        },
      };

      let capturedUserPrompt = '';
      const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes('deepseek.com')) {
          const body = JSON.parse(String(init?.body || '{}'));
          capturedUserPrompt = body.messages?.[1]?.content || '';
          return {
            ok: true,
            json: async () => ({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      note: 'BiegaTak Coach scheduled 2 runs respecting Achilles memory.',
                      sessions: [
                        {
                          date: '2026-12-08',
                          slot: 'lunch',
                          durationMin: 55,
                          title: 'Threshold Cruise',
                          category: 'threshold',
                          intensity: 'high',
                          rpe: 7,
                          rationale: 'Threshold on Tuesday lunch.',
                        },
                        {
                          date: '2026-12-13',
                          slot: 'anytime',
                          durationMin: 65,
                          title: 'Easy Long Run',
                          category: 'long_run',
                          intensity: 'low',
                          rpe: 4,
                          rationale: 'Protected <=88% LTHR per Achilles memory.',
                        },
                      ],
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });

      const res = await proposeBiegatakSessions(
        cfg,
        [],
        [],
        { deepseek: 'sk-test' },
        mockFetch as unknown as typeof fetch,
      );
      expect(res.harnessUsed).toBe('biegatak-coach-harness');
      expect(res.sessions).toHaveLength(2);
      expect(capturedUserPrompt).toContain('left Achilles tightness');
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('forwards previousProposedSessions and revisionFeedback in revision mode and includes CruxLab drills', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
    };

    const capturedBodies: any[] = [];
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('api.deepseek.com')) {
        const body = JSON.parse(String(init?.body || '{}'));
        capturedBodies.push(body);
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    summary: 'Revised plan per athlete feedback.',
                    negotiation: [
                      {
                        round: 2,
                        speaker: 'director',
                        stance: 'approve',
                        message: 'Applied revision feedback.',
                      },
                    ],
                    sessions: [
                      {
                        id: 'rev-run-1',
                        sport: 'biegatak',
                        date: '2026-12-08',
                        slot: 'lunch',
                        startTime: '12:30',
                        durationMin: 45,
                        title: 'Easy Aerobic Run',
                        category: 'easy_run',
                        intensity: 'low',
                        rpe: 4,
                        rationale: 'Moved per feedback.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 503, text: async () => 'fallback' };
    });

    const proposal = await runDirectorRoundTable(
      cfg,
      demo.sessions,
      [],
      { deepseek: 'sk-test' },
      mockFetch as unknown as typeof fetch,
      {
        previousProposedSessions: demo.sessions,
        revisionFeedback: 'Swap Tuesday threshold to Wednesday easy run',
      },
    );

    const directorCall = capturedBodies.find((b) =>
      String(b.messages?.[0]?.content || '').includes('REVISION MODE'),
    );
    expect(directorCall).toBeDefined();
    expect(directorCall.messages[1].content).toContain('Swap Tuesday threshold to Wednesday easy run');
    expect(directorCall.messages[1].content).toContain('currentProposedPlan');
    expect(
      proposal.negotiationTrace.some((t) =>
        t.message.includes('Swap Tuesday threshold to Wednesday easy run'),
      ),
    ).toBe(true);

    // Offline CruxLab sessions include structured exercises and canonical deepLink
    const offline = await runDirectorRoundTable(demo.config, demo.sessions, demo.busyBlocks);
    const climb = offline.proposedSessions.find((s) => s.sport === 'cruxlab');
    expect(climb).toBeDefined();
    expect(climb?.deepLink).toBe('/cruxlab/dist/index.html');
    expect(climb?.exercises?.length).toBeGreaterThan(0);
    expect(climb?.orchestratedBy).toBe('sztab');

    const run = offline.proposedSessions.find((s) => s.sport === 'biegatak');
    expect(run).toBeDefined();
    expect(run?.distanceKm).toBeGreaterThan(0);
    expect(run?.targetPace).toBeTruthy();
    expect(run?.targetHrZone).toBeTruthy();
    expect(run?.intervalsSteps?.length).toBeGreaterThan(0);
    expect(run?.orchestratedBy).toBe('sztab');
  });

  it('passes directorMemoryBank to AI Director and extracts durable new memories', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
      directorPrompt: 'Remember that I prefer long runs on Sunday morning.',
    };

    const capturedBodies: any[] = [];
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('api.deepseek.com')) {
        capturedBodies.push(JSON.parse(String(init?.body || '{}')));
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    summary: 'Honored Memory Bank and athlete rule.',
                    newMemories: [
                      { category: 'goal', fact: 'Targeting sub-1:28 Autumn Half Marathon' },
                    ],
                    negotiation: [
                      { round: 2, speaker: 'director', stance: 'approve', message: 'Checked memory bank.' },
                    ],
                    sessions: [
                      {
                        id: 'mem-run-1',
                        sport: 'biegatak',
                        date: '2026-12-13',
                        slot: 'anytime',
                        startTime: '09:00',
                        durationMin: 80,
                        title: 'Sunday Long Run',
                        category: 'long_run',
                        intensity: 'low',
                        rpe: 5,
                        rationale: 'Honors memory bank.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 503, text: async () => 'fallback' };
    });

    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      { deepseek: 'sk-test' },
      mockFetch as unknown as typeof fetch,
      {
        directorMemories: [
          {
            id: 'm1',
            source: 'cruxlab',
            category: 'injury',
            fact: 'Avoid max-hangs when right A2 pulley is sore',
            pinned: true,
            createdAt: '2026-12-08T10:00:00.000Z',
            updatedAt: '2026-12-08T10:00:00.000Z',
          },
        ],
      },
    );

    const directorCall = capturedBodies.find((b) =>
      String(b.messages?.[1]?.content || '').includes('directorMemoryBank'),
    );
    expect(directorCall).toBeDefined();
    expect(directorCall.messages[1].content).toContain('Avoid max-hangs when right A2 pulley is sore');
    expect(proposal.extractedMemories?.some((m) => m.fact.includes('long runs on Sunday morning'))).toBe(true);
    expect(proposal.extractedMemories?.some((m) => m.fact.includes('sub-1:28 Autumn Half Marathon'))).toBe(true);
  });
});
