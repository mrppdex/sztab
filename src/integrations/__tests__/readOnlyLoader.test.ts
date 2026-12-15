import { describe, expect, it, vi } from 'vitest';
import {
  estimateSystemLoad,
  loadReadOnlyLiveSnapshot,
  normalizeNoteContext,
} from '../readOnlyLoader.ts';
import { parseTabFromHash } from '../../App.tsx';

describe('readOnlyLoader & strict read-only guarantees', () => {
  it('makes ZERO network requests when signed out (getCloudIdentityUser === null)', async () => {
    const fetchMock = vi.fn();
    const snapshot = await loadReadOnlyLiveSnapshot({
      weekStartIso: '2026-12-07',
      getUserFn: async () => null,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(snapshot.cloudStatus.signedIn).toBe(false);
    expect(snapshot.cloudStatus.mode).toBe('demo_snapshot');
    expect(snapshot.sessions.length).toBeGreaterThan(0);
  });

  it('performs strictly GET requests, writes zero sibling localStorage keys, and hydrates MCP schemas', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const setItemSpy = vi.fn();
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: setItemSpy,
        removeItem: vi.fn(),
        clear: vi.fn(),
        key: () => null,
        length: 0,
      },
    });

    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ url, method });

      if (url === '/api/sync/state/biegatak') {
        return new Response(
          JSON.stringify({
            state: {
              profile: {
                athleteName: 'Pawel',
                goals: [{ name: 'Sub-1:28 HM', date: '2026-12-20' }],
                standingRules: ['Lunch runs 45-60m'],
              },
              memories: [{ id: 'bm1', category: 'schedule', fact: 'Prefers Tue/Thu quality' }],
              coachStore: {
                orchestratedPlan: {
                  sessions: [
                    {
                      id: 'bt-1',
                      date: '2026-12-08',
                      startTime: '12:30',
                      durationMin: 55,
                      title: 'Threshold 20m',
                      category: 'threshold',
                      intensity: 'high',
                      orchestratedBy: 'mcp',
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === '/api/sync/state/cruxlab') {
        return new Response(
          JSON.stringify({
            state: {
              activeGoal: { title: 'V6 Boulder', targetDate: '2026-12-28' },
              coachMemories: [{ id: 'cm1', category: 'injury', fact: 'Left A2 pulley watch' }],
              activePlan: {
                weeks: [
                  {
                    sessions: [
                      {
                        id: 'cl-1',
                        date: '2026-12-07',
                        title: 'ARC Endurance',
                        durationMin: 60,
                        orchestratedMeta: { orchestratedBy: 'mcp', ownership: 'coach' },
                      },
                    ],
                  },
                ],
              },
              sessionLogs: [
                {
                  id: 'cl-log-1',
                  localDate: '2026-12-07',
                  durationMin: 62,
                  modality: 'endurance_arc',
                  rpe: 5,
                },
              ],
              readinessLogs: [{ id: 'cr-1', date: '2026-12-08', fingerStiffness: 2, skinCondition: 4 }],
            },
          }),
          { status: 200 },
        );
      }

      if (url === '/api/sync/state/fieldwork') {
        return new Response(
          JSON.stringify({
            state: {
              adaptive: {
                mesocycle: { goal: 'Runner Durability' },
                orchestratedSchedule: [
                  { date: '2026-12-07', isRest: true },
                  { date: '2026-12-08', status: 'cancelled', title: 'Cancelled' },
                  {
                    date: '2026-12-09',
                    sessions: [
                      { id: 'fw-1', title: 'Lower Power', durationMin: 45, planId: 'run' },
                    ],
                  },
                ],
                sessions: [],
                checkIns: [{ id: 'fc-1', date: '2026-12-08', energy: 4, soreness: 2 }],
                coachMemories: [],
              },
            },
          }),
          { status: 200 },
        );
      }

      if (url === '/api/coach/load?days=30') {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: 'syn-1',
                source_app: 'biegatak',
                external_event_id: 'i900101',
                local_date: '2026-12-06',
                duration_min: 40,
                load_score: 40,
                modality: 'easy_run',
              },
              {
                id: 'real-1',
                source_app: 'biegatak',
                external_event_id: 'act-999',
                local_date: '2026-12-08',
                duration_min: 55,
                load_score: 78,
                modality: 'threshold',
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === '/api/coach/notes?include_acknowledged=true') {
        return new Response(
          JSON.stringify({
            notes: [
              {
                id: 'n1',
                from_app: 'biegatak',
                to_app: 'fieldwork',
                category: 'volume_adjustment',
                priority: 'high',
                message: 'Keep Tuesday heavy',
                context_json: '{"day":"Tue"}',
              },
              {
                id: 'n2',
                from_app: 'cruxlab',
                to_app: 'biegatak',
                category: 'fatigue_warning',
                priority: 'low',
                message: 'Pulley OK',
                context: { pulley: 'ok' },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === '/biegatak-api/api/overview') {
        return new Response('unreachable', { status: 502 });
      }

      if (url === '/api/sync/secrets?mode=decrypt') {
        return new Response(
          JSON.stringify({ secrets: { gemini_api_key: 'gem-secret' } }),
          { status: 200 },
        );
      }

      return new Response('{}', { status: 404 });
    };

    try {
      const snapshot = await loadReadOnlyLiveSnapshot({
        weekStartIso: '2026-12-07',
        getUserFn: async () => ({ id: 'u1', email: 'pawel@example.com' }),
        fetchImpl: mockFetch as unknown as typeof fetch,
      });

      // 1. Strictly GET-only (6 calls; skips /biegatak-api/api/overview when no token)
      expect(calls.length).toBe(6);
      expect(calls.every((c) => c.method === 'GET')).toBe(true);
      expect(calls.some((c) => c.url === '/biegatak-api/api/overview')).toBe(false);

      // 2. Zero sibling localStorage writes
      expect(setItemSpy).not.toHaveBeenCalled();

      // 3. Accurate MCP schema hydration & tombstones & synthetic exclusion
      expect(snapshot.sessions.map((s) => s.id)).toEqual(['bt-1', 'cl-1', 'fw-1']);
      expect(snapshot.sessions.find((s) => s.id === 'bt-1')?.completed).toBe(true);
      expect(snapshot.sessions.find((s) => s.id === 'cl-1')?.completed).toBe(true);
      expect(snapshot.completedLogs.some((l) => l.externalEventId === 'i900101')).toBe(false);

      // 4. context + context_json normalization
      expect(snapshot.intel.peerNotes[0].context).toEqual({ day: 'Tue' });
      expect(snapshot.intel.peerNotes[1].context).toEqual({ pulley: 'ok' });
      expect(normalizeNoteContext({ context_json: '{"a":1}' })).toEqual({ a: 1 });
      expect(snapshot.hydratedSecrets.gemini).toBe('gem-secret');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it('calls /biegatak-api/api/overview with Bearer token when biegatak_backend_token exists', async () => {
    const overviewHeaders: Array<Record<string, string> | undefined> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sync/secrets?mode=decrypt') {
        return new Response(
          JSON.stringify({ secrets: { biegatak_backend_token: 'bt-secret-123' } }),
          { status: 200 },
        );
      }
      if (url === '/biegatak-api/api/overview') {
        overviewHeaders.push(init?.headers as Record<string, string> | undefined);
        return new Response(
          JSON.stringify({ events: [{ id: 'ev-1', start_date_local: '2026-12-09', name: 'Tempo' }] }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const snapshot = await loadReadOnlyLiveSnapshot({
      weekStartIso: '2026-12-07',
      getUserFn: async () => ({ id: 'u1', email: 'pawel@example.com' }),
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(overviewHeaders.length).toBe(1);
    expect(overviewHeaders[0]?.Authorization).toBe('Bearer bt-secret-123');
    expect(snapshot.intervalsEvents.length).toBe(1);
  });

  it('resolves CruxLab sessions from orchestratedMeta.sessionDate and week.startDate + dayOfWeek', async () => {
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sync/state/cruxlab') {
        return new Response(
          JSON.stringify({
            state: {
              activePlan: {
                orchestratedMeta: { orchestratedBy: 'climbing', origin: 'coach', syncedAt: '2026-12-07T08:00:00Z' },
                weeks: [
                  {
                    weekNumber: 1,
                    startDate: '2026-12-07',
                    sessions: [
                      {
                        id: 'cl-meta-date',
                        dayOfWeek: 0,
                        discipline: 'boulder',
                        title: 'Power Bouldering',
                        focus: 'Limit recruitment',
                        targetDurationMin: 75,
                        targetRpe: 8,
                        estimatedSrpe: 600,
                        estimatedFingerLoad: 48,
                        blocks: [{ name: 'Max Hangs 20mm' }, { title: 'Limit Bouldering' }],
                        orchestratedMeta: {
                          orchestratedBy: 'climbing',
                          origin: 'coach',
                          sessionDate: '2026-12-09',
                        },
                      },
                      {
                        id: 'cl-dow-only',
                        dayOfWeek: 4,
                        discipline: 'lead',
                        title: 'Aerobic Cap Circuits',
                        focus: '4x4 endurance',
                        targetDurationMin: 60,
                        targetRpe: 6,
                      },
                    ],
                  },
                ],
              },
              sessionLogs: [
                {
                  id: 'log-meta',
                  plannedDate: '2026-12-09',
                  loggedAt: '2026-12-09T20:00:00Z',
                  durationMinutes: 75,
                  srpe: 580,
                  rpe: 8,
                  discipline: 'boulder',
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const snapshot = await loadReadOnlyLiveSnapshot({
      weekStartIso: '2026-12-07',
      getUserFn: async () => ({ id: 'u1', email: 'pawel@example.com' }),
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const s1 = snapshot.sessions.find((s) => s.id === 'cl-meta-date');
    const s2 = snapshot.sessions.find((s) => s.id === 'cl-dow-only');
    expect(s1).toBeDefined();
    expect(s1?.date).toBe('2026-12-09');
    expect(s1?.durationMin).toBe(75);
    expect(s1?.rpe).toBe(8);
    expect(s1?.completed).toBe(true);
    expect(s1?.exercises).toEqual(['Max Hangs 20mm', 'Limit Bouldering']);

    expect(s2).toBeDefined();
    expect(s2?.date).toBe('2026-12-11');
    expect(s2?.durationMin).toBe(60);
    expect(s2?.origin).toBe('coach');
    // sRPE 600 / FLI 48 must never inflate CruxLab TSS or tendon load to 600
    expect(s1?.systemLoad.totalTss).toBeLessThan(65);
    expect(s1?.systemLoad.tendon_pulley).toBeLessThanOrEqual(54);
    expect(s1?.systemLoad.aerobic_cardio).toBeLessThan(20);
  });

  it('calibrates running > high-density climbing > rest-heavy climbing and keeps strength predictable', async () => {
    const run = estimateSystemLoad('biegatak', 60, 'high', 'threshold');
    const denseClimb = estimateSystemLoad(
      'cruxlab',
      60,
      'high',
      'boulder',
      undefined,
      '4x4 Power Endurance Circuits',
    );
    const boulder = estimateSystemLoad(
      'cruxlab',
      60,
      'high',
      'boulder',
      undefined,
      'Limit Bouldering long rests',
    );
    const strength = estimateSystemLoad('fieldwork', 60, 'moderate', 'strength_lower');

    expect(run.totalTss).toBeGreaterThan(denseClimb.totalTss);
    expect(denseClimb.totalTss).toBeGreaterThan(boulder.totalTss);
    expect(denseClimb.aerobic_cardio).toBeGreaterThan(boulder.aerobic_cardio);
    expect(strength.totalTss).toBeGreaterThan(30);
    expect(strength.totalTss).toBeLessThan(60);

    // Also verify /api/coach/load raw sRPE (490) normalizes to TSS scale
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/coach/load?days=30') {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: 'raw-srpe-1',
                source_app: 'cruxlab',
                local_date: '2026-12-08',
                duration_min: 70,
                rpe: 7,
                load_score: 490,
                finger_load: 240,
                modality: 'climbing_boulder',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const snap = await loadReadOnlyLiveSnapshot({
      weekStartIso: '2026-12-07',
      getUserFn: async () => ({ id: 'u1', email: 'pawel@example.com' }),
      fetchImpl: mockFetch as unknown as typeof fetch,
    });
    expect(snap.completedLogs[0].loadScore).toBeLessThan(60);
    expect(snap.completedLogs[0].fingerLoad).toBeLessThanOrEqual(54);
  });

  it('maps backward-compat hash aliases accurately', () => {
    expect(parseTabFromHash('#overview')).toBe('overview');
    expect(parseTabFromHash('#command')).toBe('overview');
    expect(parseTabFromHash('#roundtable')).toBe('overview');
    expect(parseTabFromHash('#memory')).toBe('intel');
    expect(parseTabFromHash('#calendar')).toBe('calendar');
    expect(parseTabFromHash('#telemetry')).toBe('telemetry');
    expect(parseTabFromHash('#reports')).toBe('reports');
  });

  it('deduplicates CruxLab & Fieldwork planned completions with edited durations and produces 0 unplanned logs', async () => {
    const mockFetch = async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sync/state/cruxlab') {
        return new Response(
          JSON.stringify({
            state: {
              activePlan: {
                id: 'cx-plan-1',
                weeks: [
                  {
                    weekNumber: 1,
                    startDate: '2026-12-07',
                    sessions: [
                      {
                        id: 'cx-planned-mon',
                        dayOfWeek: 0,
                        discipline: 'boulder',
                        title: 'Boulder circuits (aerobic, open hand)',
                        targetDurationMin: 60,
                        targetRpe: 6,
                        completed: true,
                      },
                    ],
                  },
                ],
              },
              sessionLogs: [
                {
                  id: 'planned-cx-planned-mon',
                  localDate: '2026-12-07',
                  plannedDate: '2026-12-07',
                  durationMin: 30, // User edited 60m -> 30m
                  rpe: 6,
                  discipline: 'boulder',
                  summary: 'Boulder circuits (aerobic, open hand)',
                  completionSource: 'planned_checkbox',
                },
                {
                  id: 'uuid-cx-2',
                  localDate: '2026-12-08',
                  durationMin: 40,
                  rpe: 7,
                  discipline: 'lead',
                  summary: 'Endurance ARC traverse',
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/sync/state/fieldwork') {
        return new Response(
          JSON.stringify({
            state: {
              adaptive: {
                orchestratedSchedule: {
                  '2026-12-09': {
                    id: 'fw-planned-wed',
                    date: '2026-12-09',
                    planId: 'cali',
                    minutes: 45,
                    title: 'Upper Body & Core',
                  },
                },
                sessions: [
                  {
                    id: 'fw-log-1',
                    date: '2026-12-09',
                    planId: 'cali',
                    minutes: 35, // Edited 45m -> 35m
                    rpe: 6,
                    title: 'Upper Body & Core',
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url === '/api/coach/load?days=30') {
        return new Response(
          JSON.stringify({
            events: [
              {
                id: 'load-cx-1',
                source_app: 'cruxlab',
                external_event_id: 'planned-cx-planned-mon',
                local_date: '2026-12-07',
                duration_min: 60,
                rpe: 6,
                load_score: 48,
                finger_load: 28,
                modality: 'boulder',
                summary: '60m cruxlab boulder circuits (aerobic, open hand)',
                meta_json: { plannedDate: '2026-12-07', completionSource: 'planned_checkbox' },
              },
              {
                id: 'load-cx-2',
                source_app: 'cruxlab',
                external_event_id: 'other-uuid-from-coach', // UUID mismatch -> summary containment match
                local_date: '2026-12-08',
                duration_min: 45,
                rpe: 7,
                load_score: 40,
                finger_load: 22,
                modality: 'lead',
                summary: '45m cruxlab endurance arc traverse',
              },
              {
                id: 'load-fw-1',
                source_app: 'fieldwork',
                external_event_id: 'fw-log-1',
                local_date: '2026-12-09',
                duration_min: 45,
                rpe: 6,
                load_score: 36,
                upper_body_load: 24,
                modality: 'cali',
                summary: 'Upper Body & Core',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const snapshot = await loadReadOnlyLiveSnapshot({
      weekStartIso: '2026-12-07',
      getUserFn: async () => ({ id: 'u1', email: 'pawel@example.com' }),
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    // CruxLab planned session matched with edited 30m duration & fingerLoad filled from load event
    const cxPlanned = snapshot.sessions.find((s) => s.id === 'cx-planned-mon');
    expect(cxPlanned?.completed).toBe(true);
    expect(cxPlanned?.actualSession?.durationMin).toBe(30);
    expect(cxPlanned?.actualSession?.fingerLoad).toBe(28);

    // Fieldwork planned session matched with edited 35m duration & upperBodyLoad filled from load event
    const fwPlanned = snapshot.sessions.find((s) => s.id === 'fw-planned-wed');
    expect(fwPlanned?.completed).toBe(true);
    expect(fwPlanned?.actualSession?.durationMin).toBe(35);
    expect(fwPlanned?.actualSession?.upperBodyLoad).toBe(24);

    // Total deduplicated logs = 3 (Mon CruxLab, Tue CruxLab, Wed Fieldwork), NOT 6
    expect(snapshot.completedLogs).toHaveLength(3);
    // Only Tue CruxLab (2026-12-08, no planned session) is unmatched; Mon & Wed have 0 unplanned duplicates
    const unmatched = snapshot.completedLogs.filter((l) => !l.matchedSessionId);
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0].localDate).toBe('2026-12-08');
    expect(unmatched[0].durationMin).toBe(40);
    expect(unmatched[0].fingerLoad).toBe(22);
  });
});
