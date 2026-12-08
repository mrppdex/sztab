import { describe, expect, it, vi } from 'vitest';
import { createDemoSnapshotState } from '../cloudSync.ts';
import {
  computeGCalSyncDiff,
  ensureSztabCalendar,
  readPrimaryBusySlots,
  syncPlanToGoogleCalendar,
} from '../googleCalendar.ts';
import { sztabActions } from '../../store/useSztabStore.ts';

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
});
