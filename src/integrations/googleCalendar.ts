import { findBusyConflicts } from '../engine/interference.ts';
import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  CalendarBusyBlock,
  GCalSyncDiff,
  SztabSession,
} from '../types/sztab.ts';

const GCAL_API_BASE = 'https://www.googleapis.com/calendar/v3';
const SZTAB_CALENDAR_SUMMARY = 'SZTAB Training';

export interface GCalRemoteEvent {
  id: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  extendedProperties?: {
    private?: Record<string, string>;
  };
}

export async function readPrimaryBusySlots(
  accessToken: string,
  weekStartIso: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CalendarBusyBlock[]> {
  const timeMin = `${weekStartIso}T00:00:00Z`;
  const timeMax = `${addDaysIso(weekStartIso, 7)}T23:59:59Z`;
  const url = `${GCAL_API_BASE}/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}`;

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Google Calendar readPrimaryBusySlots failed (${res.status})`);
  }

  const data = (await res.json()) as { items?: GCalRemoteEvent[] };
  const items = data.items ?? [];

  return items
    .filter((ev) => ev.start?.dateTime && ev.end?.dateTime)
    .map((ev) => ({
      id: ev.id,
      date: ev.start!.dateTime!.slice(0, 10),
      startTime: ev.start!.dateTime!.slice(11, 16),
      endTime: ev.end!.dateTime!.slice(11, 16),
      summary: ev.summary ?? 'Busy',
      source: 'gcal_primary' as const,
    }));
}

export async function ensureSztabCalendar(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const listRes = await fetchImpl(`${GCAL_API_BASE}/users/me/calendarList`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!listRes.ok) {
    throw new Error(`Google Calendar list failed (${listRes.status})`);
  }

  const listData = (await listRes.json()) as {
    items?: Array<{ id: string; summary?: string }>;
  };
  const existing = (listData.items ?? []).find(
    (c) => c.summary === SZTAB_CALENDAR_SUMMARY,
  );
  if (existing) return existing.id;

  const createRes = await fetchImpl(`${GCAL_API_BASE}/calendars`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary: SZTAB_CALENDAR_SUMMARY,
      description: 'Multi-sport training schedule orchestrated by SZTAB',
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Google Calendar create failed (${createRes.status})`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export function computeGCalSyncDiff(
  sessions: SztabSession[],
  existingEvents: GCalRemoteEvent[],
  busyBlocks: CalendarBusyBlock[],
): GCalSyncDiff {
  const bySessionId = new Map<string, GCalRemoteEvent>();
  for (const ev of existingEvents) {
    const szId = ev.extendedProperties?.private?.sztabSessionId;
    if (szId) bySessionId.set(szId, ev);
  }

  const toCreate: SztabSession[] = [];
  const toUpdate: SztabSession[] = [];
  const currentIds = new Set(sessions.map((s) => s.id));

  for (const s of sessions) {
    if (bySessionId.has(s.id)) {
      toUpdate.push(s);
    } else {
      toCreate.push(s);
    }
  }

  const toDeleteIds = existingEvents
    .filter((ev) => {
      const szId = ev.extendedProperties?.private?.sztabSessionId;
      return Boolean(szId && !currentIds.has(szId));
    })
    .map((ev) => ev.id);

  const conflicts = findBusyConflicts(sessions, busyBlocks);

  return { toCreate, toUpdate, toDeleteIds, conflicts };
}

function buildGCalEventBody(session: SztabSession) {
  const startDt = new Date(`${session.date}T${session.startTime}:00`);
  const endDt = new Date(startDt.getTime() + session.durationMin * 60_000);
  return {
    summary: `[${session.sport.toUpperCase()}] ${session.title}`,
    description: `${session.rationale}\n\nIntensity: ${session.intensity} | RPE: ${session.rpe}/10 | TSS: ${session.systemLoad.totalTss}`,
    start: { dateTime: startDt.toISOString() },
    end: { dateTime: endDt.toISOString() },
    extendedProperties: {
      private: {
        sztabSessionId: session.id,
        sztabSport: session.sport,
      },
    },
  };
}

export async function syncPlanToGoogleCalendar(
  accessToken: string,
  calendarId: string,
  sessions: SztabSession[],
  weekStartIso: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ created: number; updated: number; deleted: number }> {
  const timeMin = `${weekStartIso}T00:00:00Z`;
  const timeMax = `${addDaysIso(weekStartIso, 7)}T23:59:59Z`;

  const listRes = await fetchImpl(
    `${GCAL_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events?singleEvents=true&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!listRes.ok) {
    throw new Error(`Failed to fetch SZTAB calendar events (${listRes.status})`);
  }
  const listJson = (await listRes.json()) as { items?: GCalRemoteEvent[] };
  const existingEvents = listJson.items ?? [];

  const bySessionId = new Map<string, GCalRemoteEvent>();
  for (const ev of existingEvents) {
    const szId = ev.extendedProperties?.private?.sztabSessionId;
    if (szId) bySessionId.set(szId, ev);
  }

  let created = 0;
  let updated = 0;
  let deleted = 0;

  for (const s of sessions) {
    const existing = bySessionId.get(s.id);
    const body = buildGCalEventBody(s);
    if (existing) {
      const res = await fetchImpl(
        `${GCAL_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(existing.id)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (res.ok) updated++;
    } else {
      const res = await fetchImpl(
        `${GCAL_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
      );
      if (res.ok) created++;
    }
  }

  const activeIds = new Set(sessions.map((s) => s.id));
  for (const ev of existingEvents) {
    const szId = ev.extendedProperties?.private?.sztabSessionId;
    if (szId && !activeIds.has(szId)) {
      const res = await fetchImpl(
        `${GCAL_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(ev.id)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${accessToken}` },
        },
      );
      if (res.ok) deleted++;
    }
  }

  return { created, updated, deleted };
}
