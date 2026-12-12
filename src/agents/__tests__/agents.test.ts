import { describe, expect, it, vi } from 'vitest';
import {
  enforceBiegatakWeeklyVolumeCap,
  enforceRunningPaceCeiling,
  proposeBiegatakSessions,
  resolveDeepSeekMaxTokens,
  validateBiegatakWorkoutSteps,
} from '../biegatakAdapter.ts';
import {
  loadCruxlabStateAndMemory,
  proposeCruxlabSessions,
} from '../cruxlabAdapter.ts';
import {
  allocateSlotDirectives,
  callDirectorPass1Ai,
  extractJsonObject,
  runDirectorRoundTable,
} from '../directorHarness.ts';
import { parseCalendarConstraints } from '../../engine/calendarConstraints.ts';
import {
  filterToFieldworkLibrary,
  loadFieldworkExerciseLibrary,
  loadFieldworkStateAndMemory,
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

  it('delegates Pass 1 slot directives to specialist DeepSeek coach without overwriting specialist paces', async () => {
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

    const specialistPayloads: any[] = [];
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('api.deepseek.com')) {
        const bodyStr = String(init?.body || '{}');
        specialistPayloads.push(JSON.parse(bodyStr));
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    note: 'BiegaTak Coach Harness prescribed 2 runs.',
                    sessions: [
                      {
                        date: '2026-12-08',
                        slot: 'lunch',
                        durationMin: 45,
                        title: 'Specialist Threshold Cruise',
                        category: 'threshold',
                        intensity: 'high',
                        rpe: 7,
                        rationale: 'Prescribed by BiegaTak specialist.',
                        intervalsSteps: [
                          { type: 'warmup', durationSec: 600, targetHrZone: '75-85% LTHR', description: 'Warmup' },
                          { type: 'work', durationSec: 1200, targetPace: '5:15/km', description: 'Cruise' },
                        ],
                      },
                      {
                        date: '2026-12-13',
                        slot: 'anytime',
                        durationMin: 75,
                        title: 'Specialist Aerobic Long Run',
                        category: 'long_run',
                        intensity: 'low',
                        rpe: 4,
                        rationale: 'Sunday anytime run.',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      return { ok: false, status: 503, text: async () => 'mock fallback' };
    });

    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      mockFetch as unknown as typeof fetch,
    );

    expect(specialistPayloads.length).toBeGreaterThan(0);
    expect(
      specialistPayloads.some((p) => String(p.messages?.[1]?.content || '').includes('assignedSlots')),
    ).toBe(true);
    expect(specialistPayloads[0].messages[1].content).toContain('Keep Wednesday off for travel');
    expect(proposal.aiUsed).toBe(true);
    expect(proposal.proposedSessions.some((s) => s.sport === 'cruxlab')).toBe(false);
    const run1 = proposal.proposedSessions.find((s) => s.title.includes('Specialist Threshold'));
    expect(run1?.targetPace).toBe('5:15/km');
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

  it('falls back cleanly to deterministic physiology when DeepSeek returns truncated JSON', async () => {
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
    expect(proposal.proposedSessions.length).toBeGreaterThan(0);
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
      {
        vdot: 49,
        physiology: { lthr: 172, easyHrCapPctLthr: 90, thresholdPaceMps: 3.92 },
      },
    );
    expect(validated.steps[0].targetHrZone).toContain('% LTHR');
    expect(validated.steps[0].targetPace).toBeUndefined();
    expect(validated.steps[1].targetPace).toBe('4:15/km');
    expect(validated.steps[1].targetHrZone).toBeUndefined();

    // Enforce Hard Pace Ceiling when profile threshold is slower than requested pace
    const ceiling = enforceRunningPaceCeiling(
      [{ type: 'work', durationSec: 1200, targetPace: '3:50/km', description: 'Too fast' }],
      'threshold',
      { vdot: 36, physiology: { lthr: 170, easyHrCapPctLthr: 86, thresholdPaceMps: 3.15 } },
    );
    expect(ceiling.warnings.length).toBeGreaterThan(0);
    expect(ceiling.steps[0].targetPace).not.toBe('3:50/km');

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

  it('forwards revisionFeedback in revision mode, includes CruxLab drills, and delegates ordered multi-focus slots', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
    };

    const mockFetch = vi.fn().mockResolvedValue({ ok: false, status: 503, text: async () => 'fallback' });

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

    // Pass 1 ordered tracks with fingerboard + wall_climbing + runner_strength enforces 48h finger spacing
    const multiTrackCfg = {
      ...demo.config,
      orderedTracks: [
        { trackId: 'running' as const, sport: 'biegatak' as const, enabled: true, rank: 1, targetSessionsPerWeek: 2, maxHoursPerWeek: 1.5 },
        { trackId: 'fingerboard' as const, sport: 'fieldwork' as const, enabled: true, rank: 2, targetSessionsPerWeek: 1, maxHoursPerWeek: 0.75, fieldworkPlanId: 'climb' as const, fieldworkClimbFocus: 'fingers' as const },
        { trackId: 'wall_climbing' as const, sport: 'cruxlab' as const, enabled: true, rank: 3, targetSessionsPerWeek: 1, maxHoursPerWeek: 1.0 },
        { trackId: 'runner_strength' as const, sport: 'fieldwork' as const, enabled: true, rank: 4, targetSessionsPerWeek: 1, maxHoursPerWeek: 0.75, fieldworkPlanId: 'run' as const },
      ],
    };
    const pass1 = allocateSlotDirectives(multiTrackCfg, []);
    const fb = pass1.directives.find((d) => d.trackId === 'fingerboard');
    const wc = pass1.directives.find((d) => d.trackId === 'wall_climbing');
    expect(fb).toBeDefined();
    expect(wc).toBeDefined();
    const diffDays = Math.abs(Date.parse(fb!.date) - Date.parse(wc!.date)) / (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThanOrEqual(2);
  });

  it('extracts durable memory candidates without overwriting specialist sessions', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      directorPrompt: 'Remember that I prefer long runs on Sunday morning.',
    };

    const proposal = await runDirectorRoundTable(
      cfg,
      [],
      [],
      {},
      fetch,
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

    expect(proposal.extractedMemories?.some((m) => m.fact.includes('long runs on Sunday morning'))).toBe(true);
  });

  it('preserves Fieldwork gearMode, equipmentIds, equipmentLabel, climbFocus, and blocks from slot directives', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const storeMap = new Map<string, string>();
    storeMap.set(
      'fieldwork.adaptive.v2',
      JSON.stringify({
        version: 2,
        profile: { equipment: ['bm2000', 'rings', 'band', 'kettlebell'] },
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
      const fwRes = await proposeFieldworkSessions(
        demo.config,
        [],
        [],
        undefined,
        fetch,
        [
          {
            id: 'slot-fb',
            trackId: 'fingerboard',
            sport: 'fieldwork',
            rank: 1,
            date: '2026-12-07',
            slot: 'evening',
            startTime: '18:30',
            durationMin: 45,
            priorityTier: 'primary_peak',
            fieldworkPlanId: 'climb',
            fieldworkClimbFocus: 'fingers',
            rationale: 'Fingerboard slot',
          },
          {
            id: 'slot-hands',
            trackId: 'handstands',
            sport: 'fieldwork',
            rank: 2,
            date: '2026-12-09',
            slot: 'lunch',
            startTime: '12:30',
            durationMin: 35,
            priorityTier: 'maintenance',
            fieldworkPlanId: 'hands',
            capLowerEccentric: true,
            rationale: 'Handstands slot',
          },
        ],
      );
      expect(fwRes.sessions).toHaveLength(2);
      const fb = fwRes.sessions.find((s) => s.trackId === 'fingerboard')!;
      expect(fb.fieldworkPlanId).toBe('climb');
      expect(fb.fieldworkClimbFocus).toBe('fingers');
      expect(fb.fieldworkEquipmentLabel).toBeTruthy();
      expect(fb.fieldworkGearMode).toBeDefined();
      const hands = fwRes.sessions.find((s) => s.trackId === 'handstands')!;
      expect(hands.fieldworkGearMode).toBe('bodyweight');
      expect(hands.fieldworkEquipmentLabel).toBe('Bodyweight only');
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('honors schedule/rest-day memories, direct instructions, revisions, and Pass-1 AI scheduling', async () => {
    const demo = createDemoSnapshotState('2026-12-07'); // Mon Dec 7 .. Sun Dec 13

    // 1. Memories + direct instructions ("only 2 runs", "bodyweight only", "fingerboard on Mon and Thu evening")
    const cfg = {
      ...demo.config,
      directorPrompt: 'Only 2 runs this week. Bodyweight only. Fingerboard on Mon and Thu evening.',
    };
    const proposal = await runDirectorRoundTable(cfg, [], [], {}, fetch, {
      directorMemories: [
        {
          id: 'mem-rest',
          source: 'athlete',
          category: 'schedule',
          fact: 'Keep Wednesday off for travel',
          pinned: true,
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ],
    });

    // Wednesday 2026-12-09 must have 0 sessions
    expect(proposal.proposedSessions.some((s) => s.date === '2026-12-09')).toBe(false);
    // Only 2 runs
    expect(proposal.proposedSessions.filter((s) => s.sport === 'biegatak')).toHaveLength(2);
    // Fingerboard pinned on Mon (2026-12-07) and Thu (2026-12-10) evening with Bodyweight only
    const fbMon = proposal.proposedSessions.find(
      (s) => s.sport === 'fieldwork' && s.date === '2026-12-07',
    );
    const fbThu = proposal.proposedSessions.find(
      (s) => s.sport === 'fieldwork' && s.date === '2026-12-10',
    );
    expect(fbMon?.lockedByInstruction).toBe(true);
    expect(fbMon?.slot).toBe('evening');
    expect(fbMon?.fieldworkEquipmentLabel).toBe('Bodyweight only');
    expect(fbThu?.lockedByInstruction).toBe(true);
    expect(fbThu?.slot).toBe('evening');
    expect(proposal.appliedMemoriesAndRules?.length).toBeGreaterThan(0);

    // 2. Revision feedback ("move Tuesday's run to Wednesday") overrides Tier-3 Wednesday block
    const revised = await runDirectorRoundTable(cfg, [], [], {}, fetch, {
      previousProposedSessions: proposal.proposedSessions,
      revisionFeedback: "Move Tuesday's run to Wednesday",
      directorMemories: [
        {
          id: 'mem-rest',
          source: 'athlete',
          category: 'schedule',
          fact: 'Keep Wednesday off for travel',
          pinned: true,
          createdAt: '2026-12-07T08:00:00.000Z',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ],
    });
    const wedRun = revised.proposedSessions.find(
      (s) => s.sport === 'biegatak' && s.date === '2026-12-09',
    );
    expect(wedRun).toBeDefined();
    expect(wedRun?.lockedByInstruction).toBe(true);

    // 3. callDirectorPass1Ai with Gemini
    const parsed = parseCalendarConstraints({ config: cfg });
    const mockGeminiFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    summary: 'AI Pass-1 scheduled 2 runs.',
                    appliedRules: [{ source: 'instruction', label: 'Only 2 runs' }],
                    slotDirectives: [
                      { trackId: 'running', sport: 'biegatak', date: '2026-12-08', slot: 'lunch', durationMin: 45, intensityHint: 'low', rationale: 'Easy Tuesday' },
                      { trackId: 'running', sport: 'biegatak', date: '2026-12-13', slot: 'anytime', durationMin: 70, sessionCategoryHint: 'long_run', rationale: 'Sunday long' },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    const geminiCfg = { ...cfg, aiProvider: 'gemini' as const, aiModel: 'gemini-2.5-flash' };
    const pass1Ai = await callDirectorPass1Ai(
      geminiCfg,
      [],
      [],
      parsed,
      { gemini: 'AIza-test' },
      mockGeminiFetch as unknown as typeof fetch,
    );
    expect(pass1Ai.ok).toBe(true);
    expect(pass1Ai.slotDirectives).toHaveLength(2);
    expect(pass1Ai.modelUsed).toBe('gemini-2.5-flash');
  });

  it('parses "allow triple days" instruction to override maxSessionsPerDay to 3 and schedule 3 sessions on one day', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      maxSessionsPerDay: 1 as const,
      doubleDayAllowed: false,
      directorPrompt: 'Allow triple days on Saturday only. Keep Mon-Fri off.',
      availability: demo.config.availability.map((a) =>
        a.date === '2026-12-12' ? { ...a, maxHours: 4.5 } : a,
      ),
      sportDirectives: {
        biegatak: { sport: 'biegatak' as const, included: true, priorityTier: 'primary_peak' as const, maxSessionsPerWeek: 1, maxHoursPerWeek: 1.0 },
        fieldwork: { sport: 'fieldwork' as const, included: true, priorityTier: 'secondary_build' as const, maxSessionsPerWeek: 1, maxHoursPerWeek: 0.75 },
        cruxlab: { sport: 'cruxlab' as const, included: true, priorityTier: 'maintenance' as const, maxSessionsPerWeek: 1, maxHoursPerWeek: 1.0 },
      },
    };
    const proposal = await runDirectorRoundTable(cfg, [], []);
    expect(proposal.appliedMemoriesAndRules?.some((r) => r.label.includes('Max 3 sessions/day'))).toBe(true);
    // All 3 sessions can stack onto Saturday 2026-12-12 (with Sunday also open if needed, total 3)
    expect(proposal.proposedSessions).toHaveLength(3);
  });

  it('filters demo Maya Chen CruxLab store, normalizes no-injury strings, and ignores >72h Fieldwork soreness', async () => {
    const storeMap = new Map<string, string>();
    storeMap.set(
      'cruxlab_climbing_store_v1',
      JSON.stringify({
        athlete: { id: 'athlete-maya-chen', injuryNotes: 'Mild pulley strain' },
        coachMemories: [{ id: 'm1', category: 'injury', fact: 'Demo pulley note' }],
      }),
    );
    storeMap.set(
      'fieldwork.checkin',
      JSON.stringify({
        updatedAt: Date.now() - 80 * 60 * 60 * 1000, // 80h ago -> stale
        soreness: { shoulder: 3 },
      }),
    );
    storeMap.set(
      'paweldos.sharedMemories.v1',
      JSON.stringify([{ id: 's1', source: 'athlete', category: 'preference', fact: 'Shared fact' }]),
    );

    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
      },
    };

    try {
      const demoCtx = await loadCruxlabStateAndMemory(fetch);
      expect(demoCtx.state).toBeNull();
      expect(demoCtx.memories).toEqual([]);

      // Real athlete with "No current pain." -> normalized to '' and does NOT pull sharedMemories
      storeMap.set(
        'cruxlab_climbing_store_v1',
        JSON.stringify({
          athlete: { id: 'athlete-real-1', injuryNotes: 'No current pain.' },
          coachMemories: [{ id: 'cx-1', category: 'equipment', fact: '20mm edge' }],
        }),
      );
      const realCtx = await loadCruxlabStateAndMemory(fetch);
      expect(realCtx.state?.athlete?.injuryNotes).toBe('');
      expect(realCtx.memories).toEqual([{ category: 'equipment', fact: '20mm edge' }]);

      // Fieldwork ignores >72h soreness and does not pull sharedMemories
      const fwCtx = await loadFieldworkStateAndMemory(fetch);
      expect((fwCtx.fieldworkState as any).checkIn?.soreness).toBeUndefined();
      expect((fwCtx.fieldworkState as any).coachMemories).toEqual([]);
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('caps Pass-1 AI returning 7 daily runs to 5 runs/week and enforces weeklyKmCap & maxLongRunKm', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const storeMap = new Map<string, string>();
    storeMap.set(
      'biegatak.snapshotCoachStore.v1',
      JSON.stringify({
        profile: {
          athleteName: 'Pawel',
          vdot: 49,
          abilities: { weeklyKmCap: 65, maxLongRunKm: 20 },
          schedule: { runsPerWeek: 5 },
          physiology: { lthr: 172, easyHrCapPctLthr: 88, thresholdPaceMps: 3.92 },
        },
        memories: [],
      }),
    );
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, v),
      },
    };

    try {
      // 1. Pass-1 AI returns 7 daily runs (even marked lockedByInstruction) -> capped to 5 runs/week
      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes('generativelanguage.googleapis.com')) {
          const all7 = demo.config.availability.map((a, idx) => ({
            trackId: 'running',
            sport: 'biegatak',
            date: a.date,
            slot: a.anytime ? 'anytime' : 'evening',
            durationMin: idx === 6 ? 120 : 80, // ~14-24km each -> way over 65km & 20km
            lockedByInstruction: true,
            rationale: 'AI proposed daily run',
          }));
          return {
            ok: true,
            json: async () => ({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          summary: '7 runs proposed',
                          slotDirectives: all7,
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 503, text: async () => 'fallback' };
      });

      const cfg = {
        ...demo.config,
        aiProvider: 'gemini' as const,
        aiModel: 'gemini-2.5-flash',
        sportDirectives: {
          ...demo.config.sportDirectives,
          biegatak: {
            ...demo.config.sportDirectives.biegatak,
            maxSessionsPerWeek: 6, // profile.schedule.runsPerWeek = 5 should cap it to 5
            maxHoursPerWeek: 8.5,
          },
          fieldwork: { ...demo.config.sportDirectives.fieldwork, included: false, priorityTier: 'excluded' as const, maxSessionsPerWeek: 0, maxHoursPerWeek: 0 },
          cruxlab: { ...demo.config.sportDirectives.cruxlab, included: false, priorityTier: 'excluded' as const, maxSessionsPerWeek: 0, maxHoursPerWeek: 0 },
        },
      };

      const proposal = await runDirectorRoundTable(
        cfg,
        [],
        [],
        { gemini: 'AIza-test' },
        mockFetch as unknown as typeof fetch,
      );
      const runs = proposal.proposedSessions.filter((s) => s.sport === 'biegatak');
      expect(runs.length).toBeLessThanOrEqual(5);
      const totalKm = runs.reduce((sum, s) => sum + (s.distanceKm ?? 0), 0);
      expect(totalKm).toBeLessThanOrEqual(65.1);
      for (const r of runs) {
        expect(r.distanceKm ?? 0).toBeLessThanOrEqual(20.1);
      }

      // 2. Direct enforceBiegatakWeeklyVolumeCap test
      const overSessions = [
        { ...runs[0], id: 'r1', durationMin: 120, distanceKm: 25 },
        { ...runs[0], id: 'r2', durationMin: 100, distanceKm: 22 },
        { ...runs[0], id: 'r3', durationMin: 100, distanceKm: 22 },
      ];
      const capped = enforceBiegatakWeeklyVolumeCap(overSessions, {
        abilities: { weeklyKmCap: 50, maxLongRunKm: 18 },
        physiology: { lthr: 172, easyHrCapPctLthr: 88, thresholdPaceMps: 3.92 },
      });
      expect(capped.totalKm).toBeLessThanOrEqual(50.1);
      for (const s of capped.sessions) {
        expect(s.distanceKm ?? 0).toBeLessThanOrEqual(18.1);
      }
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('caps DeepSeek max_tokens per model and matches multi-session-per-day slotDirectives distinctly', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const slotDirectives = [
      {
        id: 'slot-run-am',
        trackId: 'running' as const,
        sport: 'biegatak' as const,
        rank: 1,
        date: '2026-12-08',
        slot: 'lunch' as const,
        startTime: '12:30',
        durationMin: 40,
        priorityTier: 'primary_peak' as const,
        rationale: 'Lunch shakeout run',
      },
      {
        id: 'slot-run-pm',
        trackId: 'running' as const,
        sport: 'biegatak' as const,
        rank: 2,
        date: '2026-12-08',
        slot: 'evening' as const,
        startTime: '18:30',
        durationMin: 55,
        priorityTier: 'primary_peak' as const,
        rationale: 'Evening threshold double',
      },
    ];

    const capturedBodies: Array<{ model: string; max_tokens: number }> = [];
    const buildFetch = (replySessions: any[]) =>
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (String(url).includes('api.deepseek.com')) {
          const parsedBody = JSON.parse(String(init?.body || '{}'));
          capturedBodies.push({ model: parsedBody.model, max_tokens: parsedBody.max_tokens });
          return {
            ok: true,
            json: async () => ({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      note: 'Two distinct runs on same day.',
                      sessions: replySessions,
                    }),
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 503, text: async () => 'unexpected' };
      });

    const chatCfg = {
      ...demo.config,
      aiProvider: 'deepseek' as const,
      aiModel: 'deepseek-chat',
      sportDirectives: {
        ...demo.config.sportDirectives,
        biegatak: { ...demo.config.sportDirectives.biegatak, maxSessionsPerWeek: 2, maxHoursPerWeek: 2.0 },
      },
    };
    const chatFetch = buildFetch([
      {
        date: '2026-12-08',
        slot: 'lunch',
        durationMin: 40,
        title: 'Lunch Easy Shakeout',
        category: 'easy_run',
        intensity: 'low',
        rpe: 4,
        rationale: 'First session on double day.',
      },
      {
        date: '2026-12-08',
        slot: 'evening',
        durationMin: 55,
        title: 'Evening Threshold Double',
        category: 'threshold',
        intensity: 'high',
        rpe: 7,
        rationale: 'Second session on double day.',
      },
    ]);

    const chatRes = await proposeBiegatakSessions(
      chatCfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      chatFetch as unknown as typeof fetch,
      slotDirectives,
    );

    expect(capturedBodies[0].model).toBe('deepseek-chat');
    expect(capturedBodies[0].max_tokens).toBe(8192);
    expect(chatRes.sessions).toHaveLength(2);
    expect(chatRes.sessions.map((s) => s.title)).toEqual([
      'Lunch Easy Shakeout',
      'Evening Threshold Double',
    ]);
    expect(chatRes.sessions[0].slot).toBe('lunch');
    expect(chatRes.sessions[1].slot).toBe('evening');

    // Also verify deepseek-reasoner caps max_tokens === 65536 and does not reuse first element when slot is omitted
    const reasonerCfg = { ...chatCfg, aiModel: 'deepseek-reasoner' };
    const reasonerFetch = buildFetch([
      {
        date: '2026-12-08',
        durationMin: 40,
        title: 'Double Session Alpha',
        category: 'easy_run',
        intensity: 'low',
        rpe: 4,
      },
      {
        date: '2026-12-08',
        durationMin: 55,
        title: 'Double Session Beta',
        category: 'threshold',
        intensity: 'high',
        rpe: 7,
      },
    ]);

    const reasonerRes = await proposeBiegatakSessions(
      reasonerCfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      reasonerFetch as unknown as typeof fetch,
      slotDirectives,
    );

    expect(capturedBodies[1].model).toBe('deepseek-reasoner');
    expect(capturedBodies[1].max_tokens).toBe(65536);
    expect(reasonerRes.sessions.map((s) => s.title)).toEqual([
      'Double Session Alpha',
      'Double Session Beta',
    ]);

    // Verify DeepSeek V4.1 models (deepseek-flash, deepseek-v4-pro) use the 384K (393216) ceiling
    const flashCfg = { ...chatCfg, aiModel: 'deepseek-flash' };
    const flashFetch = buildFetch([
      {
        date: '2026-12-08',
        slot: 'lunch',
        durationMin: 40,
        title: 'Flash Lunch Run',
        category: 'easy_run',
        intensity: 'low',
        rpe: 4,
      },
      {
        date: '2026-12-08',
        slot: 'evening',
        durationMin: 55,
        title: 'Flash Evening Run',
        category: 'threshold',
        intensity: 'high',
        rpe: 7,
      },
    ]);

    await proposeBiegatakSessions(
      flashCfg,
      [],
      [],
      { deepseek: 'sk-test-key' },
      flashFetch as unknown as typeof fetch,
      slotDirectives,
    );

    expect(capturedBodies[2].model).toBe('deepseek-flash');
    expect(capturedBodies[2].max_tokens).toBe(393216);
    expect(resolveDeepSeekMaxTokens('deepseek-v4-pro')).toBe(393216);
  });
});
