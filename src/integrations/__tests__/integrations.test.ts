import { describe, expect, it, vi } from 'vitest';
import {
  BIEGATAK_COACH_STORE_KEY,
  CRUXLAB_STORE_KEY,
  FIELDWORK_ADAPTIVE_KEY,
  SHARED_CALENDAR_KEY,
  SHARED_MEMORIES_KEY,
  SZTAB_ACCEPTANCE_LEDGER_KEY,
  buildBiegatakOrchestratedPlan,
  buildCruxlabWeekSessions,
  buildFieldworkOrchestratedSchedule,
  createDemoSnapshotState,
  hydrateAcceptanceStatus,
  hydrateCloudSecrets,
  loadIntervalsPlannedEvents,
  mergeSztabStates,
  normalizeSztabState,
  pullSztabFromCloud,
  saveCloudSecrets,
  storeBrowserPasswordCredential,
  syncCrossCoachMemories,
  syncSztabToCloud,
  writeCrossAppLocalMirrors,
} from '../cloudSync.ts';
import {
  buildGCalEventBody,
  computeGCalSyncDiff,
  ensureSztabCalendar,
  readPrimaryBusySlots,
  requestGoogleCalendarToken,
  syncPlanToGoogleCalendar,
} from '../googleCalendar.ts';
import { sztabActions, useSztabStore } from '../../store/useSztabStore.ts';
import { resolveSportDeepLink } from '../../components/sportMeta.ts';

describe('Google Calendar REST v3 integration', () => {
  it('reads primary busy slots and ensures SZTAB calendar', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            {
              id: 'ev-1',
              summary: 'Deep Work',
              start: { dateTime: '2026-12-08T09:00:00Z' },
              end: { dateTime: '2026-12-08T10:30:00Z' },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [{ id: 'cal-sztab', summary: 'SZTAB Training' }],
        }),
      });

    const busy = await readPrimaryBusySlots('tok', '2026-12-07', mockFetch as unknown as typeof fetch);
    expect(busy).toHaveLength(1);
    expect(busy[0].summary).toBe('Deep Work');

    const calId = await ensureSztabCalendar('tok', mockFetch as unknown as typeof fetch);
    expect(calId).toBe('cal-sztab');
  });

  it('performs idempotent sync using extendedProperties.private.sztabSessionId', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const existing = [
      {
        id: 'gcal-existing-1',
        extendedProperties: { private: { sztabSessionId: demo.sessions[0].id } },
      },
      {
        id: 'gcal-stale-1',
        extendedProperties: { private: { sztabSessionId: 'removed-session-id' } },
      },
    ];

    const diff = computeGCalSyncDiff(demo.sessions, existing, demo.busyBlocks);
    expect(diff.toUpdate).toHaveLength(1);
    expect(diff.toCreate).toHaveLength(demo.sessions.length - 1);
    expect(diff.toDeleteIds).toEqual(['gcal-stale-1']);

    const mockFetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return { ok: true, json: async () => ({ items: existing }) };
      }
      return { ok: true, json: async () => ({ id: 'ok' }) };
    });

    const res = await syncPlanToGoogleCalendar(
      'tok',
      'cal-sztab',
      demo.sessions,
      '2026-12-07',
      mockFetch as unknown as typeof fetch,
    );
    expect(res.updated).toBe(1);
    expect(res.created).toBe(demo.sessions.length - 1);
    expect(res.deleted).toBe(1);
    expect(Object.keys(res.eventIds).length).toBe(demo.sessions.length);

    const eventBody = buildGCalEventBody(demo.sessions[0]);
    expect(eventBody.start.timeZone).toBeTruthy();
    expect(eventBody.start.dateTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00$/);
  });

  it('requests OAuth token via Google Identity Services initTokenClient', async () => {
    const mockRequest = vi.fn();
    (globalThis as any).window = {
      google: {
        accounts: {
          oauth2: {
            initTokenClient: vi.fn((cfg: any) => {
              mockRequest.mockImplementation(() => {
                cfg.callback({ access_token: 'ya29.mock-token', expires_in: 3600 });
              });
              return { requestAccessToken: mockRequest };
            }),
          },
        },
      },
    };
    try {
      const tokenRes = await requestGoogleCalendarToken('12345.apps.googleusercontent.com');
      expect(tokenRes.accessToken).toBe('ya29.mock-token');
      expect(tokenRes.expiresIn).toBe(3600);
      expect(mockRequest).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as any).window;
    }
  });
});

describe('useSztabStore actions', () => {
  it('runs round-table, approves staged proposal, and triggers What-If', async () => {
    sztabActions.resetToDemo();
    const proposal = await sztabActions.runRoundTable();
    expect(proposal.proposedSessions.length).toBeGreaterThan(0);
    await sztabActions.approveStagedProposal();
    const comp = sztabActions.runWhatIf();
    expect(comp.scenarioId).toBe('run-peak-no-climb');
  });

  it('previews staged proposal in activeSessions, allows moving staged sessions, and restores committed sessions on reject', async () => {
    sztabActions.resetToDemo();
    // Before running round-table, change directive so staged plan differs from demo
    sztabActions.updateSportDirective('cruxlab', {
      included: false,
      priorityTier: 'excluded',
      maxSessionsPerWeek: 0,
      maxHoursPerWeek: 0,
    });
    const proposal = await sztabActions.runRoundTable();
    expect(proposal.proposedSessions.some((s) => s.sport === 'cruxlab')).toBe(false);

    // Move first staged session and verify stagedProposal updates without mutating committed sessions
    const firstStaged = proposal.proposedSessions[0];
    const moveRes = sztabActions.moveSession(firstStaged.id, firstStaged.date, 'evening', '19:00');
    expect(moveRes.updatedSessions.find((s) => s.id === firstStaged.id)?.startTime).toBe('19:00');

    // Reject staged proposal -> restores committed demo sessions (which include cruxlab)
    sztabActions.discardStagedProposal();
    const reb = sztabActions.triggerLifeHappened({
      type: 'high_fatigue',
      date: firstStaged.date,
      severity: 'mild',
    });
    expect(reb.sessions.some((s) => s.sport === 'cruxlab')).toBe(true);

    // Re-run and accept -> commits staged sessions
    await sztabActions.runRoundTable();
    await sztabActions.approveStagedProposal();
    const afterApprove = sztabActions.triggerLifeHappened({
      type: 'high_fatigue',
      date: firstStaged.date,
      severity: 'mild',
    });
    expect(afterApprove.sessions.some((s) => s.sport === 'cruxlab')).toBe(false);
    expect(typeof useSztabStore).toBe('function');
  });
});

describe('Cloud Sync API protocol', () => {
  it('pushes wrapped state envelope with credentials: same-origin, strips secrets, handles 409, and posts valid coach notes', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    demo.localApiKeys = { deepseek: 'sk-secret-do-not-upload' };
    const calls: Array<{ url: string; init?: RequestInit }> = [];

    let putAttempt = 0;
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/sync/state/sztab' && init?.method === 'PUT') {
        putAttempt += 1;
        if (putAttempt === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({ serverRevision: 3, serverState: null }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, revision: 4 }),
        };
      }
      if (url === '/api/coach/notes' && init?.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const status = await syncSztabToCloud(demo, {
      fetchImpl: mockFetch as unknown as typeof fetch,
      getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
    });

    expect(status.signedIn).toBe(true);
    expect(status.mode).toBe('cloud');
    expect(status.error).toBeUndefined();

    const putCalls = calls.filter((c) => c.url === '/api/sync/state/sztab' && c.init?.method === 'PUT');
    expect(putCalls).toHaveLength(2);
    expect(putCalls[0].init?.credentials).toBe('same-origin');
    const firstBody = JSON.parse(String(putCalls[0].init?.body));
    expect(firstBody.state).toBeDefined();
    expect(firstBody.state.localApiKeys).toBeUndefined();
    expect(firstBody.schemaVersion).toBe(1);
    const secondBody = JSON.parse(String(putCalls[1].init?.body));
    expect(secondBody.baseRevision).toBe(3);

    const noteCalls = calls.filter((c) => c.url === '/api/coach/notes' && c.init?.method === 'POST');
    expect(noteCalls).toHaveLength(3);
    const noteBody = JSON.parse(String(noteCalls[0].init?.body));
    expect(noteBody.fromApp).toBe('sztab');
    expect(['biegatak', 'fieldwork', 'cruxlab']).toContain(noteBody.toApp);
    expect(noteBody.category).toBe('goal_alignment');
    expect(typeof noteBody.message).toBe('string');
  });

  it('pulls remote state via cookie session without Bearer header', async () => {
    const remoteState = createDemoSnapshotState('2026-12-07');
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ revision: 5, state: remoteState }),
    });

    const res = await pullSztabFromCloud({
      fetchImpl: mockFetch as unknown as typeof fetch,
      getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
    });

    expect(res.status.signedIn).toBe(true);
    expect(res.status.mode).toBe('cloud');
    expect(res.state.sessions).toHaveLength(remoteState.sessions.length);
    expect(mockFetch).toHaveBeenCalledWith(
      '/api/sync/state/sztab',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  it('hydrates DeepSeek & Intervals.icu credentials from Cloud Vault with BiegaTak athleteId fallback', async () => {
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url === '/api/sync/secrets?mode=decrypt') {
        return {
          ok: true,
          json: async () => ({
            secrets: {
              deepseek_api_key: 'sk-cloud-deepseek',
              intervals_api_key: 'iv-cloud-key',
            },
          }),
        };
      }
      if (url === '/api/sync/state/biegatak') {
        return {
          ok: true,
          json: async () => ({
            state: { runtimeConfig: { athleteId: 'i99887' } },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const secrets = await hydrateCloudSecrets({
      fetchImpl: mockFetch as unknown as typeof fetch,
      getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
    });

    expect(secrets?.deepseek).toBe('sk-cloud-deepseek');
    expect(secrets?.intervalsApiKey).toBe('iv-cloud-key');
    expect(secrets?.intervalsAthleteId).toBe('i99887');

    const putFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ok: true }),
    });
    const saveRes = await saveCloudSecrets(
      { deepseek: 'sk-new', intervalsAthleteId: 'i99887', intervalsApiKey: 'iv-new' },
      {
        fetchImpl: putFetch as unknown as typeof fetch,
        getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
      },
    );
    expect(saveRes.ok).toBe(true);
    expect(saveRes.savedKeys).toContain('intervals_athlete_id');
  });

  it('migrates legacy am/pm availability and sessions to lunch/evening/anytime', () => {
    const legacy = {
      ...createDemoSnapshotState('2026-03-16'),
      config: {
        ...createDemoSnapshotState('2026-03-16').config,
        availability: [
          { date: '2026-03-16', am: true, pm: false, evening: true, maxHours: 2 },
          { date: '2026-03-17', am: true, pm: true, evening: true, maxHours: 2 }, // St. Patrick's Day
          { date: '2026-03-18', am: true, pm: false, evening: true, maxHours: 2 },
          { date: '2026-03-19', am: true, pm: false, evening: true, maxHours: 2 },
          { date: '2026-03-20', am: true, pm: false, evening: true, maxHours: 2 },
          { date: '2026-03-21', am: true, pm: true, evening: false, maxHours: 3 },
          { date: '2026-03-22', am: true, pm: true, evening: false, maxHours: 3 },
        ] as any,
      },
    };
    const migrated = normalizeSztabState(legacy);
    expect(migrated.config.availability[0].lunch).toBe(true);
    expect(migrated.config.availability[0].anytime).toBe(false);
    expect(migrated.config.availability[1].isIrishBankHoliday).toBe(true);
    expect(migrated.config.availability[1].anytime).toBe(true);
  });

  it('restores remote sportDirectives and directorPrompt from cloud even when updatedAt is newer than lastApprovedAt', async () => {
    const remoteState = createDemoSnapshotState('2026-12-07');
    remoteState.updatedAt = '2026-12-08T12:00:00.000Z';
    remoteState.config.directorPrompt = 'Keep Wednesday off for travel';
    remoteState.config.sportDirectives.cruxlab = {
      sport: 'cruxlab',
      included: true,
      priorityTier: 'primary_peak',
      maxSessionsPerWeek: 4,
      maxHoursPerWeek: 6.0,
    };

    const staleLocal = createDemoSnapshotState('2026-12-07');
    staleLocal.lastApprovedAt = '2026-12-08T08:00:00.000Z';
    expect(
      mergeSztabStates(staleLocal, remoteState).config.sportDirectives.cruxlab.maxHoursPerWeek,
    ).toBe(6.0);

    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ revision: 7, state: remoteState }),
    });
    const res = await pullSztabFromCloud({
      fetchImpl: mockFetch as unknown as typeof fetch,
      getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
    });
    expect(res.state.config.sportDirectives.cruxlab.priorityTier).toBe('primary_peak');
    expect(res.state.config.sportDirectives.cruxlab.maxSessionsPerWeek).toBe(4);
    expect(res.state.config.directorPrompt).toBe('Keep Wednesday off for travel');
  });

  it('writes approved plans into BiegaTak, Fieldwork & CruxLab local stores and cloud states', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    demo.lastApprovedAt = '2026-12-08T12:05:00.000Z';

    const btPlan = buildBiegatakOrchestratedPlan(demo);
    expect(btPlan.orchestratedBy).toBe('sztab');
    expect(btPlan.sessions.length).toBeGreaterThan(0);

    const fwSched = buildFieldworkOrchestratedSchedule(demo);
    expect(Object.keys(fwSched).length).toBeGreaterThan(0);

    const cxSessions = buildCruxlabWeekSessions(demo);
    expect(cxSessions.length).toBeGreaterThan(0);
    expect(cxSessions[0].orchestratedMeta.orchestratedBy).toBe('sztab');

    // Mock window.localStorage to verify writeCrossAppLocalMirrors patches real sibling keys
    const storeMap = new Map<string, string>();
    storeMap.set(BIEGATAK_COACH_STORE_KEY, JSON.stringify({ threads: [], memories: [] }));
    storeMap.set(FIELDWORK_ADAPTIVE_KEY, JSON.stringify({ version: 2, sessions: [] }));
    storeMap.set(
      CRUXLAB_STORE_KEY,
      JSON.stringify({
        activePlan: { id: 'p1', weeks: [{ weekNumber: 1, startDate: '2026-12-01', sessions: [] }] },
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
      writeCrossAppLocalMirrors(demo);
      const btSaved = JSON.parse(storeMap.get(BIEGATAK_COACH_STORE_KEY)!);
      expect(btSaved.orchestratedPlan).toBeUndefined();
      expect(btSaved.pendingSztabPlan.id).toBe('sztab-run-2026-12-07');
      expect(btSaved.pendingSztabPlan.proposalId).toContain('sztab-prop-');
      const fwSaved = JSON.parse(storeMap.get(FIELDWORK_ADAPTIVE_KEY)!);
      expect(fwSaved.orchestratedSchedule).toBeUndefined();
      expect(Object.keys(fwSaved.pendingSztabProposal.schedule).length).toBeGreaterThan(0);
      const cxSaved = JSON.parse(storeMap.get(CRUXLAB_STORE_KEY)!);
      expect(cxSaved.activePlan.weeks[0].sessions.length).toBe(0);
      expect(cxSaved.pendingSztabProposal.sessions.length).toBe(cxSessions.length);
    } finally {
      delete (globalThis as any).window;
    }

    // Verify syncSztabToCloud pushes sibling states when pushToApps is true
    const putUrls: string[] = [];
    const mockFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putUrls.push(url);
        return { ok: true, status: 200, json: async () => ({ ok: true, revision: 2 }) };
      }
      if (url === '/api/sync/state/biegatak') {
        return { ok: true, status: 200, json: async () => ({ revision: 1, state: { coachStore: {} } }) };
      }
      if (url === '/api/sync/state/fieldwork') {
        return { ok: true, status: 200, json: async () => ({ revision: 1, state: { adaptive: { version: 2 } } }) };
      }
      if (url === '/api/sync/state/cruxlab') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ revision: 1, state: { activePlan: { id: 'p1', weeks: [{ weekNumber: 1, sessions: [] }] } } }),
        };
      }
      return { ok: true, status: 201, json: async () => ({ ok: true }) };
    });

    await syncSztabToCloud(demo, {
      fetchImpl: mockFetch as unknown as typeof fetch,
      getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
    });
    expect(putUrls).toContain('/api/sync/state/biegatak');
    expect(putUrls).toContain('/api/sync/state/fieldwork');
    expect(putUrls).toContain('/api/sync/state/cruxlab');
  });

  it('normalizes legacy and /sztab/ deepLinks to canonical root-relative app URLs', () => {
    expect(resolveSportDeepLink('biegatak', '../biegatak/dist/index.html')).toBe(
      '/biegatak/dist/index.html',
    );
    expect(resolveSportDeepLink('biegatak', '/sztab/biegatak/dist/index.html')).toBe(
      '/biegatak/dist/index.html',
    );
    expect(resolveSportDeepLink('fieldwork', '../strength/')).toBe('/strength/index.html');
    expect(resolveSportDeepLink('cruxlab', '/climbing/')).toBe('/cruxlab/dist/index.html');

    const legacy = createDemoSnapshotState('2026-12-07');
    legacy.sessions[0].deepLink = '/sztab/cruxlab/dist/index.html';
    legacy.sessions[1].deepLink = '../biegatak/dist/index.html';
    legacy.sessions[2].deepLink = '../strength/';
    const normalized = normalizeSztabState(legacy);
    expect(normalized.sessions[0].deepLink).toBe('/cruxlab/dist/index.html');
    expect(normalized.sessions[1].deepLink).toBe('/biegatak/dist/index.html');
    expect(normalized.sessions[2].deepLink).toBe('/strength/index.html');
  });

  it('restores daily availability maxHours (including 0 and decimals) from cloud even with envelope timestamp', async () => {
    const remoteState = createDemoSnapshotState('2026-12-07');
    delete remoteState.updatedAt;
    delete remoteState.lastApprovedAt;
    remoteState.config.availability[0].maxHours = 0;
    remoteState.config.availability[2].maxHours = 1.5;
    remoteState.config.availability[5].maxHours = 4.5;

    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        revision: 12,
        serverUpdatedAt: '2026-12-08T12:30:00.000Z',
        state: remoteState,
      }),
    });

    const localCurrent = createDemoSnapshotState('2026-12-07');
    localCurrent.updatedAt = '2026-12-08T10:00:00.000Z';

    const res = await pullSztabFromCloud(
      {
        fetchImpl: mockFetch as unknown as typeof fetch,
        getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
      },
      localCurrent,
    );
    expect(res.state.config.availability[0].maxHours).toBe(0);
    expect(res.state.config.availability[2].maxHours).toBe(1.5);
    expect(res.state.config.availability[5].maxHours).toBe(4.5);
    expect(res.needsPush).toBe(false);
  });

  it('invokes onMergedState with newer remote daily maxHours on HTTP 409 conflict', async () => {
    const localState = createDemoSnapshotState('2026-12-07');
    localState.updatedAt = '2026-12-08T09:00:00.000Z';

    const remoteState = createDemoSnapshotState('2026-12-07');
    remoteState.updatedAt = '2026-12-08T12:45:00.000Z';
    remoteState.config.availability[1].maxHours = 3.5;

    let mergedCallbackState: any = null;
    let putCount = 0;
    const mockFetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        putCount++;
        if (putCount === 1) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              serverRevision: 9,
              serverUpdatedAt: '2026-12-08T12:45:00.000Z',
              serverState: remoteState,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, revision: 10 }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    });

    await syncSztabToCloud(
      localState,
      {
        fetchImpl: mockFetch as unknown as typeof fetch,
        getUserFn: async () => ({ id: 'u-1', email: 'athlete@example.com' }),
      },
      {
        pushToApps: false,
        onMergedState: (m) => {
          mergedCallbackState = m;
        },
      },
    );
    expect(putCount).toBe(2);
    expect(mergedCallbackState).not.toBeNull();
    expect(mergedCallbackState.config.availability[1].maxHours).toBe(3.5);
  });

  it('includes distanceKm, targetPace, targetHrZone in BiegaTak plan, expands CruxLab blocks, and loads all Intervals.icu workouts', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    demo.sessions[0].exercises = [
      'Warmup Traversing (12m)',
      'Max Hang 20mm (5x10s)',
      'Antagonist Push-ups (3x12)',
    ];
    const btPlan = buildBiegatakOrchestratedPlan(demo);
    expect(btPlan.sessions[0].distanceKm).toBeGreaterThan(0);
    expect(btPlan.sessions[0].targetPace).toBeTruthy();
    expect(btPlan.sessions[0].targetHrZone).toBeTruthy();
    expect(btPlan.sessions[0].steps.length).toBeGreaterThan(0);

    const cxSessions = buildCruxlabWeekSessions(demo);
    expect(cxSessions[0].blocks.length).toBe(3);
    expect(cxSessions[0].blocks[1].name).toBe('Max Hang 20mm (5x10s)');

    // Create 15 mock Intervals.icu events to verify no 8-item truncation
    const manyEvents = Array.from({ length: 15 }, (_, idx) => ({
      id: idx + 1,
      start_date_local: `2026-12-${String((idx % 28) + 1).padStart(2, '0')}T12:30:00`,
      category: 'WORKOUT',
      type: 'Run',
      name: `Intervals Run #${idx + 1}`,
      description: '10km @ 4:30/km',
      workout_doc: { distance: 10000, duration: 2700, steps: [{ text: 'Main', duration: 2700, pace: '4:30/km' }] },
      paired_activity_id: idx === 0 ? 'act-1' : null,
    }));
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        events: manyEvents,
        activities: [{ id: 'act-1', compliance: 96 }],
      }),
    });
    const loaded = await loadIntervalsPlannedEvents({}, mockFetch as unknown as typeof fetch);
    expect(loaded).toHaveLength(15);
    expect(loaded[0].distanceKm).toBe(10);
    expect(loaded[0].compliance).toBe(96);
    expect(loaded[0].steps?.[0]?.targetPace).toBe('4:30/km');

    // Verify object hr/pace/target and nested reps blocks never render [object Object]
    const objFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        events: [
          {
            id: 99,
            start_date_local: '2026-12-08T12:30:00',
            category: 'WORKOUT',
            type: 'Run',
            name: 'RC W7 Tue Easy + strides (capped)',
            target: { start: 72, end: 86, units: '%lthr' },
            workout_doc: {
              distance: 9900,
              duration: 3360,
              steps: [
                { duration: 2700, warmup: true, hr: { start: 72, end: 86, units: '%lthr' } },
                {
                  reps: 6,
                  steps: [
                    { text: 'Stride', duration: 20, pace: { start: 210, end: 225, units: 'secs/km' } },
                    { text: 'Easy jog', duration: 60, hr: { start: 65, end: 78, units: '%lthr' } },
                  ],
                },
                { duration: 180, cooldown: true, hr: { start: 68, end: 80, units: '%lthr' } },
              ],
            },
          },
        ],
        activities: [],
      }),
    });
    const objLoaded = await loadIntervalsPlannedEvents({}, objFetch as unknown as typeof fetch);
    expect(objLoaded).toHaveLength(1);
    expect(objLoaded[0].target).toBe('72–86% LTHR');
    expect(objLoaded[0].steps?.[0]?.label).toBe('Warmup');
    expect(objLoaded[0].steps?.[0]?.targetHrZone).toBe('72–86% LTHR');
    expect(objLoaded[0].steps?.[1]?.label).toContain('6× (20s Stride @ 3:30–3:45/km');
    expect(JSON.stringify(objLoaded)).not.toContain('[object Object]');
  });

  it('union-merges directorMemories, honors deletedMemoryIds tombstones, and syncs across all coaches', async () => {
    const localState = createDemoSnapshotState('2026-12-07');
    localState.updatedAt = '2026-12-08T10:00:00.000Z';
    localState.directorMemories = [
      {
        id: 'mem-athlete-1',
        source: 'athlete',
        category: 'preference',
        fact: 'Never schedule heavy squats before Thursday intervals',
        pinned: true,
        createdAt: '2026-12-08T09:00:00.000Z',
        updatedAt: '2026-12-08T09:00:00.000Z',
      },
      {
        id: 'mem-deleted-remote',
        source: 'director',
        category: 'coach_note',
        fact: 'Old note that remote deleted',
        createdAt: '2026-12-08T08:00:00.000Z',
        updatedAt: '2026-12-08T08:00:00.000Z',
      },
    ];

    const remoteState = createDemoSnapshotState('2026-12-07');
    remoteState.updatedAt = '2026-12-08T11:00:00.000Z';
    remoteState.deletedMemoryIds = {
      'mem-deleted-remote': Date.parse('2026-12-08T10:30:00.000Z'),
    };
    remoteState.directorMemories = [
      {
        id: 'mem-remote-coach',
        source: 'cruxlab',
        category: 'injury',
        fact: 'Protect right A2 pulley for 10 days',
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
      },
    ];

    const merged = mergeSztabStates(localState, remoteState);
    expect(merged.directorMemories?.some((m) => m.id === 'mem-athlete-1')).toBe(true);
    expect(merged.directorMemories?.some((m) => m.id === 'mem-remote-coach')).toBe(true);
    expect(merged.directorMemories?.some((m) => m.id === 'mem-deleted-remote')).toBe(false);

    // Harvest from all 3 coach cloud states + peer notes, skipping tombstoned externalKey
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url === '/api/sync/state/biegatak') {
        return {
          ok: true,
          json: async () => ({
            state: {
              coachStore: {
                profile: { vdot: 51, physiology: { lthr: 170, easyHrCapPctLthr: 88, thresholdPaceMps: 3.9 } },
                memories: [{ id: 101, category: 'injury', fact: 'Left Achilles tightness on cold mornings' }],
              },
            },
          }),
        };
      }
      if (url === '/api/sync/state/fieldwork') {
        return {
          ok: true,
          json: async () => ({
            state: {
              adaptive: { profile: { constraints: ['left_achilles'] } },
              coachHistory: [{ role: 'assistant', content: 'Keep soleus isometrics 3x45s on Tuesday.' }],
            },
          }),
        };
      }
      if (url === '/api/sync/state/cruxlab') {
        return {
          ok: true,
          json: async () => ({
            state: {
              athlete: { injuryNotes: 'Mild right ring-finger A2 pulley stiffness', equipmentAccess: ['hangboard'] },
            },
          }),
        };
      }
      if (String(url).includes('/api/coach/context')) {
        return {
          ok: true,
          json: async () => ({
            activePeerNotes: [
              { id: 'n1', from_app: 'biegatak', category: 'fatigue_warning', message: 'High 7d running strain — cap leg eccentrics.' },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const synced = await syncCrossCoachMemories(
      merged.directorMemories ?? [],
      { 'bt-mem-101': Date.now() + 1000 },
      mockFetch as unknown as typeof fetch,
    );
    expect(synced.memories.some((m) => m.externalKey === 'bt-mem-101')).toBe(false);
    expect(synced.memories.some((m) => m.source === 'biegatak' && m.category === 'physiology')).toBe(true);
    expect(synced.memories.some((m) => m.source === 'fieldwork' && m.category === 'injury')).toBe(true);
    expect(synced.memories.some((m) => m.source === 'cruxlab' && m.category === 'injury')).toBe(true);
    expect(synced.memories.some((m) => m.externalKey === 'peer-n1')).toBe(true);

    // Re-running sync deduplicates cleanly with addedCount = 0
    const resynced = await syncCrossCoachMemories(
      synced.memories,
      { 'bt-mem-101': Date.now() + 1000 },
      mockFetch as unknown as typeof fetch,
    );
    expect(resynced.addedCount).toBe(0);
    expect(resynced.memories.length).toBe(synced.memories.length);
  });

  it('hydrates acceptance ledger from sibling pending proposals and plan_acceptance notes', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const proposalId = 'sztab-prop-2026-12-07-1';
    demo.activeProposalId = proposalId;

    const runSession = demo.sessions.find((s) => s.sport === 'biegatak')!;
    const fwSession = demo.sessions.find((s) => s.sport === 'fieldwork')!;
    const cxSession = demo.sessions.find((s) => s.sport === 'cruxlab')!;

    const storeMap = new Map<string, string>();
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
      },
    };

    try {
      writeCrossAppLocalMirrors(demo);
      const ledgerBefore = JSON.parse(storeMap.get(SZTAB_ACCEPTANCE_LEDGER_KEY)!);
      expect(ledgerBefore[runSession.id].status).toBe('pending');
      const sharedCal = JSON.parse(storeMap.get(SHARED_CALENDAR_KEY)!);
      expect(sharedCal.sessions.length).toBe(demo.sessions.length);

      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        if (url === '/api/sync/state/biegatak') {
          return {
            ok: true,
            json: async () => ({
              state: {
                coachStore: {
                  pendingSztabPlan: {
                    proposalId,
                    pushedAt: '2026-12-07T12:00:00.000Z',
                    decisions: { [runSession.id]: 'accepted' },
                  },
                },
              },
            }),
          };
        }
        if (url === '/api/sync/state/fieldwork') {
          return {
            ok: true,
            json: async () => ({
              state: {
                adaptive: {
                  pendingSztabProposal: {
                    proposalId,
                    pushedAt: '2026-12-07T12:05:00.000Z',
                    decisions: { [fwSession.date]: 'rejected' },
                  },
                },
              },
            }),
          };
        }
        if (String(url).includes('/api/coach/context')) {
          return {
            ok: true,
            json: async () => ({
              activePeerNotes: [
                {
                  from_app: 'cruxlab',
                  created_at: '2026-12-07T12:10:00.000Z',
                  context: {
                    kind: 'plan_acceptance',
                    proposalId,
                    decisions: { [cxSession.id]: 'accepted' },
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });

      const hydrated = await hydrateAcceptanceStatus(demo, mockFetch as unknown as typeof fetch);
      expect(hydrated.changed).toBe(true);
      expect(hydrated.acceptanceLedger[runSession.id].status).toBe('accepted');
      expect(hydrated.acceptanceLedger[fwSession.id].status).toBe('rejected');
      expect(hydrated.acceptanceLedger[cxSession.id].status).toBe('accepted');
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('stages opt-in memory candidates without auto-saving and harvests confirmed coachMemories only', async () => {
    const storeMap = new Map<string, string>();
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
      },
    };

    try {
      sztabActions.resetToDemo();
      sztabActions.setDirectorPrompt('Remember that I prefer long runs on Sunday morning.');
      await sztabActions.runRoundTable();

      const afterRun = useSztabStoreSnapshotForTest();
      expect(afterRun.pendingMemoryCandidates.length).toBeGreaterThan(0);
      expect(
        afterRun.directorMemories.some((m) => m.fact.includes('long runs on Sunday morning')),
      ).toBe(false);

      const candId = afterRun.pendingMemoryCandidates[0].id;
      sztabActions.confirmPendingMemory(candId);
      const afterConfirm = useSztabStoreSnapshotForTest();
      expect(afterConfirm.pendingMemoryCandidates.some((c) => c.id === candId)).toBe(false);
      expect(
        afterConfirm.directorMemories.some((m) => m.fact.includes('long runs on Sunday morning')),
      ).toBe(true);
      expect(storeMap.has(SHARED_MEMORIES_KEY)).toBe(true);

      // syncCrossCoachMemories harvests confirmed coachMemories and ignores raw chat history
      const mockFetch = vi.fn().mockImplementation(async (url: string) => {
        if (url === '/api/sync/state/fieldwork') {
          return {
            ok: true,
            json: async () => ({
              state: {
                coachHistory: [{ id: 'raw-1', role: 'assistant', content: 'Unconfirmed raw chat message should be ignored' }],
                adaptive: {
                  coachMemories: [{ id: 'fw-c1', category: 'injury', fact: 'Confirmed Fieldwork shoulder note' }],
                },
              },
            }),
          };
        }
        if (url === '/api/sync/state/cruxlab') {
          return {
            ok: true,
            json: async () => ({
              state: {
                coachHistory: [{ id: 'raw-2', role: 'assistant', content: 'Unconfirmed CruxLab chat message should be ignored' }],
                coachMemories: [{ id: 'cx-c1', category: 'equipment', fact: 'Confirmed CruxLab 20mm edge note' }],
              },
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });

      const synced = await syncCrossCoachMemories([], {}, mockFetch as unknown as typeof fetch);
      expect(synced.memories.some((m) => m.fact.includes('Confirmed Fieldwork shoulder note'))).toBe(true);
      expect(synced.memories.some((m) => m.fact.includes('Confirmed CruxLab 20mm edge note'))).toBe(true);
      expect(synced.memories.some((m) => m.fact.includes('Unconfirmed raw chat'))).toBe(false);
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('pushes Fieldwork pendingSztabProposal with sessions, schedule, climbFocus, and equipment fields', () => {
    const demo = createDemoSnapshotState('2026-12-07');
    demo.activeProposalId = 'sztab-prop-equip-1';
    demo.sessions = demo.sessions.map((s) =>
      s.sport === 'fieldwork'
        ? {
            ...s,
            trackId: 'fingerboard',
            fieldworkPlanId: 'climb',
            fieldworkClimbFocus: 'fingers',
            fieldworkGearMode: 'equipment',
            fieldworkEquipmentIds: ['bm2000', 'band'],
            fieldworkEquipmentLabel: 'bm2000, band',
            fieldworkEquipmentRationale: 'Fingerboard & band selected.',
            fieldworkBlocks: [{ id: 'blk-1', name: 'Max Hang', exercises: [] }],
          }
        : s,
    );

    const storeMap = new Map<string, string>();
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storeMap.set(k, v);
        },
      },
    };
    try {
      writeCrossAppLocalMirrors(demo);
      const fwAdaptive = JSON.parse(storeMap.get(FIELDWORK_ADAPTIVE_KEY)!);
      const prop = fwAdaptive.pendingSztabProposal;
      expect(prop.status).toBe('pending');
      expect(prop.acceptanceStatus).toBe('pending');
      expect(Array.isArray(prop.sessions)).toBe(true);
      expect(prop.sessions.length).toBeGreaterThan(0);
      expect(prop.schedule[prop.sessions[0].date]).toBeDefined();
      expect(prop.sessions[0].climbFocus).toBe('fingers');
      expect(prop.sessions[0].gearMode).toBe('equipment');
      expect(prop.sessions[0].equipmentIds).toEqual(['bm2000', 'band']);
      expect(prop.sessions[0].equipmentLabel).toBe('bm2000, band');
      expect(Array.isArray(prop.sessions[0].blocks)).toBe(true);

      const sharedCal = JSON.parse(storeMap.get(SHARED_CALENDAR_KEY)!);
      const fwCal = sharedCal.sessions.find((x: any) => x.sport === 'fieldwork');
      expect(fwCal.specSummary).toContain('bm2000, band');
    } finally {
      delete (globalThis as any).window;
    }
  });

  it('stores browser PasswordCredential safely when supported and swallows errors', async () => {
    try {
      // Missing API -> returns false without throwing
      vi.stubGlobal('window', {});
      vi.stubGlobal('navigator', {});
      expect(await storeBrowserPasswordCredential({ id: 'a@b.com', password: 'secret' })).toBe(false);

      // Happy path
      const stored: any[] = [];
      class MockPasswordCredential {
        data: any;
        constructor(data: any) {
          this.data = data;
        }
      }
      vi.stubGlobal('window', { PasswordCredential: MockPasswordCredential });
      vi.stubGlobal('navigator', {
        credentials: {
          store: vi.fn(async (cred: any) => {
            stored.push(cred.data);
          }),
        },
      });
      expect(
        await storeBrowserPasswordCredential({
          id: ' pawel@example.com ',
          password: 'secret123',
          name: 'Pawel',
        }),
      ).toBe(true);
      expect(stored).toEqual([{ id: 'pawel@example.com', password: 'secret123', name: 'Pawel' }]);

      // Empty password -> false
      expect(await storeBrowserPasswordCredential({ id: 'pawel@example.com', password: '' })).toBe(false);

      // Rejected store() -> swallowed, returns false
      vi.stubGlobal('navigator', {
        credentials: {
          store: vi.fn().mockRejectedValue(new Error('not allowed')),
        },
      });
      expect(await storeBrowserPasswordCredential({ id: 'pawel@example.com', password: 'secret123' })).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function useSztabStoreSnapshotForTest() {
  // Access current store snapshot via subscribe/getSnapshot pattern is exposed on useSztabStore,
  // or via sztabActions + loadLocalSztabState; here we read the persisted state + derived fields.
  const raw = (globalThis as any).window?.localStorage?.getItem('sztab_state_v1');
  const parsed = raw ? JSON.parse(raw) : {};
  return {
    directorMemories: (parsed.directorMemories ?? []) as Array<{ id: string; fact: string }>,
    pendingMemoryCandidates: (parsed.pendingMemoryCandidates ?? []) as Array<{ id: string; fact: string }>,
  };
}
