import { findBusyConflicts } from '../engine/interference.ts';
import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  CalendarBusyBlock,
  GCalSyncDiff,
  SztabSession,
} from '../types/sztab.ts';

const GCAL_API_BASE = 'https://www.googleapis.com/calendar/v3';
const SZTAB_CALENDAR_SUMMARY = 'SZTAB Training';
const GCAL_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleIdentityWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient: (config: {
          client_id: string;
          scope: string;
          callback: (resp: GisTokenResponse) => void;
          error_callback?: (err: { type?: string; message?: string }) => void;
        }) => GisTokenClient;
      };
    };
  };
}

let gisLoadPromise: Promise<void> | null = null;

export function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Identity Services requires a browser environment.'));
  }
  const win = window as GoogleIdentityWindow;
  if (win.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Google Identity Services requires a browser environment.'));
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`,
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          gisLoadPromise = null;
          reject(new Error('Failed to load Google Identity Services script.'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Failed to load Google Identity Services script (check network/adblocker).'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

export async function requestGoogleCalendarToken(
  clientId: string,
): Promise<{ accessToken: string; expiresIn: number }> {
  const trimmed = clientId.trim();
  if (!trimmed) {
    throw new Error('Google OAuth Client ID is required (set it in Command -> Cloud Vault & API Keys).');
  }
  await loadGoogleIdentityScript();
  const win = window as GoogleIdentityWindow;
  const oauth2 = win.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google Identity Services OAuth2 client is unavailable.');
  }

  return new Promise<{ accessToken: string; expiresIn: number }>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: trimmed,
      scope: GCAL_SCOPE,
      callback: (resp: GisTokenResponse) => {
        if (resp.error || !resp.access_token) {
          reject(
            new Error(
              resp.error_description || resp.error || 'Google Calendar authorization failed.',
            ),
          );
          return;
        }
        resolve({
          accessToken: resp.access_token,
          expiresIn: Number(resp.expires_in) || 3600,
        });
      },
      error_callback: (err) => {
        reject(
          new Error(
            err?.message || `Google Calendar OAuth popup closed or blocked (${err?.type ?? 'error'}).`,
          ),
        );
      },
    });
    client.requestAccessToken({ prompt: '' });
  });
}

export interface GCalRemoteEvent {
  id: string;
  summary?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  extendedProperties?: {
    private?: Record<string, string>;
  };
}

function parseGCalIsoDateTime(
  dateTimeStr: string,
  targetTimeZone: string,
): { date: string; time: string } | null {
  const trimmed = dateTimeStr.trim();
  if (!trimmed) return null;
  const hasExplicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  if (hasExplicitOffset) {
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) {
      try {
        const parts = new Intl.DateTimeFormat('en-CA', {
          timeZone: targetTimeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).formatToParts(new Date(ms));
        const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
        const y = get('year');
        const m = get('month');
        const d = get('day');
        const rawH = get('hour');
        const hh = rawH === '24' ? '00' : rawH;
        const mm = get('minute');
        if (y && m && d && hh && mm) {
          return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` };
        }
      } catch {
        // Fallback to string extraction below
      }
    }
  }
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!match) return null;
  return { date: match[1], time: match[2] };
}

export async function readPrimaryBusySlots(
  accessToken: string,
  weekStartIso: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CalendarBusyBlock[]> {
  const timeZone = getLocalTimeZone();
  const timeMin = `${weekStartIso}T00:00:00Z`;
  const timeMax = `${addDaysIso(weekStartIso, 7)}T23:59:59Z`;
  const url = `${GCAL_API_BASE}/calendars/primary/events?singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&timeZone=${encodeURIComponent(timeZone)}`;

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Google Calendar readPrimaryBusySlots failed (${res.status})`);
  }

  const data = (await res.json()) as { items?: GCalRemoteEvent[] };
  const items = data.items ?? [];
  const blocks: CalendarBusyBlock[] = [];

  for (const ev of items) {
    if (ev.transparency === 'transparent') continue;

    if (ev.start?.date && ev.end?.date) {
      const startDate = ev.start.date.slice(0, 10);
      const endDate = ev.end.date.slice(0, 10);
      let cursor = startDate;
      for (let i = 0; i < 14 && cursor < endDate; i++) {
        blocks.push({
          id: i === 0 && addDaysIso(startDate, 1) >= endDate ? ev.id : `${ev.id}-${cursor}`,
          date: cursor,
          startTime: '00:00',
          endTime: '23:59',
          summary: ev.summary ?? 'Busy (All Day)',
          source: 'gcal_primary',
        });
        cursor = addDaysIso(cursor, 1);
      }
      continue;
    }

    if (ev.start?.dateTime && ev.end?.dateTime) {
      const startParsed = parseGCalIsoDateTime(ev.start.dateTime, ev.start.timeZone || timeZone);
      const endParsed = parseGCalIsoDateTime(ev.end.dateTime, ev.end.timeZone || timeZone);
      if (!startParsed || !endParsed) continue;

      if (startParsed.date === endParsed.date) {
        blocks.push({
          id: ev.id,
          date: startParsed.date,
          startTime: startParsed.time,
          endTime: endParsed.time,
          summary: ev.summary ?? 'Busy',
          source: 'gcal_primary',
        });
      } else if (endParsed.date > startParsed.date) {
        blocks.push({
          id: ev.id,
          date: startParsed.date,
          startTime: startParsed.time,
          endTime: '23:59',
          summary: ev.summary ?? 'Busy',
          source: 'gcal_primary',
        });
        if (endParsed.time > '00:00') {
          blocks.push({
            id: `${ev.id}-${endParsed.date}`,
            date: endParsed.date,
            startTime: '00:00',
            endTime: endParsed.time,
            summary: ev.summary ?? 'Busy',
            source: 'gcal_primary',
          });
        }
      }
    }
  }

  return blocks;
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

function getLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Dublin';
  } catch {
    return 'Europe/Dublin';
  }
}

function addMinutesToLocalDateTime(
  date: string,
  startTime: string,
  durationMin: number,
): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = startTime.split(':').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, hh || 9, mm || 0, 0));
  dt.setUTCMinutes(dt.getUTCMinutes() + durationMin);
  return dt.toISOString().slice(0, 19);
}

export function buildGCalEventBody(session: SztabSession) {
  const timeZone = getLocalTimeZone();
  const safeStartTime = /^\d{2}:\d{2}$/.test(session.startTime || '')
    ? session.startTime
    : '09:00';
  const startLocal = `${session.date}T${safeStartTime}:00`;
  const endLocal = addMinutesToLocalDateTime(
    session.date,
    safeStartTime,
    session.durationMin,
  );
  return {
    summary: `[${session.sport.toUpperCase()}] ${session.title}`,
    description: `${session.rationale}\n\nIntensity: ${session.intensity} | RPE: ${session.rpe}/10 | TSS: ${session.systemLoad.totalTss}`,
    start: { dateTime: startLocal, timeZone },
    end: { dateTime: endLocal, timeZone },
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
): Promise<{
  created: number;
  updated: number;
  deleted: number;
  eventIds: Record<string, string>;
}> {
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
  const eventIds: Record<string, string> = {};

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
      if (res.ok) {
        updated++;
        eventIds[s.id] = existing.id;
      }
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
      if (res.ok) {
        created++;
        const createdJson = (await res.json().catch(() => null)) as { id?: string } | null;
        if (createdJson?.id) {
          eventIds[s.id] = createdJson.id;
        }
      }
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

  return { created, updated, deleted, eventIds };
}
