import { describe, expect, it, vi } from 'vitest';
import {
  createDemoSnapshotState,
  hydrateCloudSecrets,
  normalizeSztabState,
  pullSztabFromCloud,
  saveCloudSecrets,
  syncSztabToCloud,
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
});
