import type {
  CalendarBusyBlock,
  DayAvailability,
  OrchestrationConfig,
  SportId,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

export const LUNCH_MIN_MINUTES = 45;
export const LUNCH_MAX_MINUTES = 60;

export const SLOT_DEFAULT_TIME: Record<TimeSlot, string> = {
  lunch: '12:30',
  evening: '18:30',
  anytime: '09:00',
};

export function toMinutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function getOpenSlotsForDay(avail: DayAvailability | undefined): TimeSlot[] {
  if (!avail || avail.maxHours <= 0) return [];
  const slots: TimeSlot[] = [];
  if (avail.anytime) slots.push('anytime');
  if (avail.lunch) slots.push('lunch');
  if (avail.evening) slots.push('evening');
  return slots;
}

export function defaultStartTimeForSlot(
  slot: TimeSlot,
  existingOnDay: SztabSession[] = [],
): string {
  if (slot === 'lunch') return '12:30';
  if (slot === 'evening') return '18:30';
  // Anytime slot (weekend or Irish Bank Holiday): space out if stacking a second session
  const hasMorning = existingOnDay.some((s) => toMinutesOfDay(s.startTime) < 13 * 60);
  return hasMorning ? '16:00' : '09:00';
}

export function normalizeStartTimeForSlot(
  slot: TimeSlot,
  requestedStart: string | undefined,
  existingOnDay: SztabSession[] = [],
): string {
  const fallback = defaultStartTimeForSlot(slot, existingOnDay);
  if (!requestedStart || !/^\d{2}:\d{2}$/.test(requestedStart)) return fallback;
  const mins = toMinutesOfDay(requestedStart);
  if (slot === 'lunch') {
    // Lunch window 12:00 - 13:30
    return mins >= 12 * 60 && mins <= 13 * 60 + 30 ? requestedStart : '12:30';
  }
  if (slot === 'evening') {
    // Evening strictly after 6pm (18:00+)
    return mins >= 18 * 60 && mins <= 21 * 60 + 30 ? requestedStart : '18:30';
  }
  // Anytime: 06:00 - 21:30
  return mins >= 6 * 60 && mins <= 21 * 60 + 30 ? requestedStart : fallback;
}

export function overlapsBusyBlock(
  date: string,
  startTime: string,
  durationMin: number,
  busyBlocks: CalendarBusyBlock[],
): boolean {
  const sStart = toMinutesOfDay(startTime);
  const sEnd = sStart + durationMin;
  return busyBlocks.some((b) => {
    if (b.date !== date) return false;
    const bStart = toMinutesOfDay(b.startTime);
    const bEnd = toMinutesOfDay(b.endTime);
    return sStart < bEnd && bStart < sEnd;
  });
}

export function scaleDurationAndLoad(
  session: SztabSession,
  nextDurationMin: number,
): SztabSession {
  const clamped = Math.max(20, Math.round(nextDurationMin / 5) * 5);
  if (clamped === session.durationMin || session.durationMin <= 0) {
    return { ...session, durationMin: clamped };
  }
  const factor = clamped / session.durationMin;
  return {
    ...session,
    durationMin: clamped,
    systemLoad: {
      aerobic_cardio: Math.max(4, Math.round(session.systemLoad.aerobic_cardio * factor)),
      muscular_eccentric: Math.max(4, Math.round(session.systemLoad.muscular_eccentric * factor)),
      tendon_pulley: Math.max(2, Math.round(session.systemLoad.tendon_pulley * factor)),
      cns_metabolic: Math.max(4, Math.round(session.systemLoad.cns_metabolic * factor)),
      totalTss: Math.max(10, Math.round(session.systemLoad.totalTss * factor)),
    },
  };
}

export interface PlacementRequest {
  preferredDayOffsets: number[];
  preferredSlots?: TimeSlot[];
  desiredDurationMin: number;
  avoidDates?: Set<string>;
  avoidSameSportOnDay?: SportId;
}

export interface PlacementResult {
  date: string;
  slot: TimeSlot;
  startTime: string;
  durationMin: number;
}

/**
 * Finds the best valid (date, slot, startTime, durationMin) inside the 7-day microcycle
 * strictly obeying availability, Lunch (45-60m) vs Evening (18:00+) vs Anytime (wknd/IE hol),
 * day.maxHours, doubleDayAllowed, and Google Calendar busy blocks.
 */
export function findBestPlacement(
  config: OrchestrationConfig,
  existingSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[],
  req: PlacementRequest,
): PlacementResult | null {
  const days = config.availability;
  if (days.length === 0) return null;

  // Build ordered candidate indices: preferred first, then remaining days
  const orderedIndices: number[] = [];
  for (const idx of req.preferredDayOffsets) {
    if (idx >= 0 && idx < days.length && !orderedIndices.includes(idx)) {
      orderedIndices.push(idx);
    }
  }
  for (let i = 0; i < days.length; i++) {
    if (!orderedIndices.includes(i)) orderedIndices.push(i);
  }

  // Two passes: pass 0 respects avoidDates & busyBlocks & single-session-per-day preference;
  // pass 1 relaxes avoidDates & allows double days (when doubleDayAllowed) if needed.
  for (const pass of [0, 1]) {
    for (const dayIdx of orderedIndices) {
      const avail = days[dayIdx];
      if (!avail || avail.maxHours <= 0) continue;
      if (pass === 0 && req.avoidDates?.has(avail.date)) continue;

      const daySessions = existingSessions.filter((s) => s.date === avail.date);
      if (pass === 0 && daySessions.length > 0 && !config.doubleDayAllowed) continue;
      if (daySessions.length > 0 && !config.doubleDayAllowed) continue;
      if (daySessions.length >= 2) continue;
      if (
        pass === 0 &&
        req.avoidSameSportOnDay &&
        daySessions.some((s) => s.sport === req.avoidSameSportOnDay)
      ) {
        continue;
      }

      const usedDayMin = daySessions.reduce((sum, s) => sum + s.durationMin, 0);
      const remainingDayMin = Math.floor(avail.maxHours * 60) - usedDayMin;
      if (remainingDayMin < 25) continue;

      const openSlots = getOpenSlotsForDay(avail);
      if (openSlots.length === 0) continue;

      // Order slots: if desiredDurationMin > 60, prefer 'anytime' or 'evening' over 'lunch'
      const defaultOrder: TimeSlot[] =
        req.desiredDurationMin > LUNCH_MAX_MINUTES
          ? ['anytime', 'evening', 'lunch']
          : ['anytime', 'lunch', 'evening'];
      const slotPriority = req.preferredSlots?.length
        ? [
            ...req.preferredSlots,
            ...defaultOrder.filter((s) => !req.preferredSlots!.includes(s)),
          ]
        : defaultOrder;

      for (const slot of slotPriority) {
        if (!openSlots.includes(slot)) continue;
        // Avoid two sessions in the same weekday slot
        if (slot !== 'anytime' && daySessions.some((s) => s.slot === slot)) continue;

        let durationMin = Math.min(req.desiredDurationMin, remainingDayMin);
        if (slot === 'lunch') {
          durationMin = Math.min(durationMin, LUNCH_MAX_MINUTES);
        }
        durationMin = Math.max(25, Math.floor(durationMin / 5) * 5);
        if (durationMin > remainingDayMin) continue;

        const startTime = defaultStartTimeForSlot(slot, daySessions);
        if (pass === 0 && overlapsBusyBlock(avail.date, startTime, durationMin, busyBlocks)) {
          continue;
        }

        return {
          date: avail.date,
          slot,
          startTime,
          durationMin,
        };
      }
    }
  }

  return null;
}

/**
 * Computes per-session target durations (in 5-min increments) for a sport so that
 * `count` sessions fit cleanly inside `maxHoursPerWeek` and utilize the requested budget.
 */
export function allocateSportDurations(
  baseDurations: number[],
  maxHoursPerWeek: number,
  minSessionMin = 30,
  maxSessionMin = 120,
): number[] {
  if (baseDurations.length === 0 || maxHoursPerWeek <= 0) return [];
  const budgetMin = Math.round(maxHoursPerWeek * 60);
  const rawTotal = baseDurations.reduce((a, b) => a + b, 0);
  if (rawTotal <= 0) return baseDurations;

  const scale = budgetMin / rawTotal;
  const scaled = baseDurations.map((d) => {
    const raw = Math.round((d * scale) / 5) * 5;
    return Math.max(minSessionMin, Math.min(maxSessionMin, raw));
  });

  // Ensure total never exceeds budgetMin
  let total = scaled.reduce((a, b) => a + b, 0);
  while (total > budgetMin) {
    // Trim 5m from the longest session above 25m
    let maxIdx = -1;
    let maxVal = 25;
    for (let i = 0; i < scaled.length; i++) {
      if (scaled[i] > maxVal) {
        maxVal = scaled[i];
        maxIdx = i;
      }
    }
    if (maxIdx === -1) break;
    scaled[maxIdx] -= 5;
    total -= 5;
  }

  return scaled;
}

/**
 * Hard constraint enforcer applied to AI-generated (or deterministic) session lists:
 * - Drops excluded sports
 * - Enforces maxSessionsPerWeek & maxHoursPerWeek per sport
 * - Enforces availability dates, open slots, Lunch <= 60m, Evening >= 18:00,
 *   day.maxHours, and doubleDayAllowed.
 */
export function enforcePlanConstraints(
  sessions: SztabSession[],
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[] = [],
): SztabSession[] {
  const availByDate = new Map(config.availability.map((a) => [a.date, a]));
  const accepted: SztabSession[] = [];
  const sportCounts: Record<SportId, number> = { biegatak: 0, fieldwork: 0, cruxlab: 0 };
  const sportMinutes: Record<SportId, number> = { biegatak: 0, fieldwork: 0, cruxlab: 0 };

  for (const raw of sessions) {
    const dir = config.sportDirectives[raw.sport];
    if (!dir || !dir.included || dir.priorityTier === 'excluded') continue;
    if (dir.maxSessionsPerWeek <= 0 || dir.maxHoursPerWeek <= 0) continue;
    if (sportCounts[raw.sport] >= dir.maxSessionsPerWeek) continue;

    const maxSportMin = Math.round(dir.maxHoursPerWeek * 60);
    const remainingSportMin = maxSportMin - sportMinutes[raw.sport];
    if (remainingSportMin < 20) continue;

    let desiredDuration = Math.min(raw.durationMin, remainingSportMin);
    const dayAvail = availByDate.get(raw.date);
    const daySessions = accepted.filter((s) => s.date === raw.date);
    const usedDayMin = daySessions.reduce((sum, s) => sum + s.durationMin, 0);
    const openSlots = getOpenSlotsForDay(dayAvail);

    const canKeepDate =
      Boolean(dayAvail) &&
      openSlots.length > 0 &&
      (config.doubleDayAllowed ? daySessions.length < 2 : daySessions.length === 0) &&
      Math.floor((dayAvail?.maxHours ?? 0) * 60) - usedDayMin >= 20;

    let finalDate = raw.date;
    let finalSlot: TimeSlot = raw.slot;
    let finalStart = raw.startTime;

    if (canKeepDate && dayAvail) {
      const remainingDayMin = Math.floor(dayAvail.maxHours * 60) - usedDayMin;
      desiredDuration = Math.min(desiredDuration, remainingDayMin);

      // Validate slot is open and not duplicated on same weekday
      const slotTaken =
        finalSlot !== 'anytime' && daySessions.some((s) => s.slot === finalSlot);
      if (!openSlots.includes(finalSlot) || slotTaken) {
        const alt = openSlots.find(
          (sl) => sl === 'anytime' || !daySessions.some((s) => s.slot === sl),
        );
        if (alt) {
          finalSlot = alt;
        }
      }

      if (finalSlot === 'lunch') {
        desiredDuration = Math.min(desiredDuration, LUNCH_MAX_MINUTES);
      }
      finalStart = normalizeStartTimeForSlot(finalSlot, raw.startTime, daySessions);
    } else {
      const preferredIdx = config.availability.findIndex((a) => a.date === raw.date);
      const placement = findBestPlacement(config, accepted, busyBlocks, {
        preferredDayOffsets: preferredIdx >= 0 ? [preferredIdx] : [1, 3, 5, 0, 2, 4, 6],
        preferredSlots: [raw.slot],
        desiredDurationMin: desiredDuration,
        avoidSameSportOnDay: raw.sport,
      });
      if (!placement) continue;
      finalDate = placement.date;
      finalSlot = placement.slot;
      finalStart = placement.startTime;
      desiredDuration = Math.min(placement.durationMin, remainingSportMin);
    }

    const scaled = scaleDurationAndLoad(
      {
        ...raw,
        date: finalDate,
        slot: finalSlot,
        startTime: finalStart,
        priorityTier: dir.priorityTier,
      },
      desiredDuration,
    );

    accepted.push(scaled);
    sportCounts[raw.sport] += 1;
    sportMinutes[raw.sport] += scaled.durationMin;
  }

  return accepted;
}
