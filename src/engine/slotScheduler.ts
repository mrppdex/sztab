import type {
  CalendarBusyBlock,
  DayAvailability,
  OrchestrationConfig,
  SportId,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';
import type { ParsedCalendarConstraints } from './calendarConstraints.ts';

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

export function resolveMaxSessionsPerDay(
  config: Pick<OrchestrationConfig, 'maxSessionsPerDay' | 'doubleDayAllowed'>,
): 1 | 2 | 3 {
  if (
    config.maxSessionsPerDay === 1 ||
    config.maxSessionsPerDay === 2 ||
    config.maxSessionsPerDay === 3
  ) {
    return config.maxSessionsPerDay;
  }
  return config.doubleDayAllowed ? 2 : 1;
}

export function defaultStartTimeForSlot(
  slot: TimeSlot,
  existingOnDay: SztabSession[] = [],
): string {
  if (slot === 'lunch') return '12:30';
  if (slot === 'evening') {
    const eveningCount = existingOnDay.filter((s) => s.slot === 'evening').length;
    if (eveningCount === 0) return '18:00';
    if (eveningCount === 1) return '19:30';
    return '20:30';
  }
  // Anytime slot (weekend or Irish Bank Holiday): stagger across up to 3 sessions
  const anytimeCount = existingOnDay.filter((s) => s.slot === 'anytime').length;
  if (anytimeCount === 0) return '09:00';
  if (anytimeCount === 1) return '13:30';
  return '17:30';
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
    return mins >= 12 * 60 && mins <= 13 * 60 + 30 ? requestedStart : '12:30';
  }
  if (slot === 'evening') {
    return mins >= 18 * 60 && mins <= 21 * 60 + 30 ? requestedStart : '18:30';
  }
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

/**
 * Down-regulates a session's physiological LOAD (intensity, RPE, TSS/system loads)
 * while PRESERVING its duration/volume.
 */
export function modulateSessionLoad(
  session: SztabSession,
  factor: number,
  reason: string,
): SztabSession {
  const safeFactor = Math.max(0.55, Math.min(1, factor));
  return {
    ...session,
    intensity:
      safeFactor <= 0.72
        ? 'low'
        : session.intensity === 'max'
          ? 'high'
          : session.intensity === 'high'
            ? 'moderate'
            : session.intensity,
    rpe: Math.max(3, Math.round(session.rpe * safeFactor)),
    systemLoad: {
      aerobic_cardio: Math.max(6, Math.round(session.systemLoad.aerobic_cardio * safeFactor)),
      muscular_eccentric: Math.max(4, Math.round(session.systemLoad.muscular_eccentric * safeFactor)),
      tendon_pulley: Math.max(4, Math.round(session.systemLoad.tendon_pulley * safeFactor)),
      cns_metabolic: Math.max(6, Math.round(session.systemLoad.cns_metabolic * safeFactor)),
      totalTss: Math.max(15, Math.round(session.systemLoad.totalTss * safeFactor)),
    },
    rationale: `${session.rationale} [Load adjusted: ${reason}]`,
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
 * Finds the best valid (date, slot, startTime, durationMin) inside the 7-day microcycle.
 * Preserves target session count by trying progressively more flexible placement passes:
 *  - Pass 0: single-session preferred days, respects avoidDates, day.maxHours, busyBlocks
 *  - Pass 1: allows double-days (when doubleDayAllowed) & relaxes avoidDates, still respects open slots & day.maxHours
 *  - Pass 2: preserves target volume even if daily hour soft cap is tight, still strictly obeying open slots & Lunch <= 60m
 */
export function findBestPlacement(
  config: OrchestrationConfig,
  existingSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[],
  req: PlacementRequest,
): PlacementResult | null {
  const days = config.availability;
  if (days.length === 0) return null;

  const orderedIndices: number[] = [];
  for (const idx of req.preferredDayOffsets) {
    if (idx >= 0 && idx < days.length && !orderedIndices.includes(idx)) {
      orderedIndices.push(idx);
    }
  }
  for (let i = 0; i < days.length; i++) {
    if (!orderedIndices.includes(i)) orderedIndices.push(i);
  }

  for (const pass of [0, 1, 2]) {
    for (const dayIdx of orderedIndices) {
      const avail = days[dayIdx];
      if (!avail || avail.maxHours <= 0) continue;
      if (pass === 0 && req.avoidDates?.has(avail.date)) continue;

      const daySessions = existingSessions.filter((s) => s.date === avail.date);
      const configuredMax = resolveMaxSessionsPerDay(config);
      const maxPerDay = pass === 2 ? Math.max(2, configuredMax) : configuredMax;
      if (pass === 0 && daySessions.length > 0) continue;
      if (daySessions.length >= maxPerDay) continue;
      if (
        pass < 2 &&
        req.avoidSameSportOnDay &&
        daySessions.some((s) => s.sport === req.avoidSameSportOnDay)
      ) {
        continue;
      }

      const usedDayMin = daySessions.reduce((sum, s) => sum + s.durationMin, 0);
      const remainingDayMin = Math.floor(avail.maxHours * 60) - usedDayMin;
      if (pass < 2 && remainingDayMin < 30) continue;

      const openSlots = getOpenSlotsForDay(avail);
      if (openSlots.length === 0) continue;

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
        const slotCount = daySessions.filter((s) => s.slot === slot).length;
        const slotCap =
          slot === 'anytime'
            ? maxPerDay
            : slot === 'evening' && maxPerDay >= 3
              ? 2
              : 1;
        if (slotCount >= slotCap) continue;

        let durationMin =
          pass < 2 ? Math.min(req.desiredDurationMin, remainingDayMin) : req.desiredDurationMin;
        if (slot === 'lunch') {
          durationMin = Math.max(LUNCH_MIN_MINUTES, Math.min(durationMin, LUNCH_MAX_MINUTES));
          if (req.desiredDurationMin < LUNCH_MIN_MINUTES) {
            durationMin = Math.max(25, req.desiredDurationMin);
          }
        }
        durationMin = Math.max(25, Math.round(durationMin / 5) * 5);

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
 * `baseDurations.length` sessions HIT the athlete's target weekly hours (`targetHoursPerWeek`),
 * treating hours as a training volume direction rather than an upper cap to slash.
 */
export function allocateSportDurations(
  baseDurations: number[],
  targetHoursPerWeek: number,
  minSessionMin = 30,
  maxSessionMin = 150,
): number[] {
  if (baseDurations.length === 0 || targetHoursPerWeek <= 0) return [];
  const targetMin = Math.round((targetHoursPerWeek * 60) / 5) * 5;
  const rawTotal = baseDurations.reduce((a, b) => a + b, 0);
  if (rawTotal <= 0) return baseDurations;

  const scale = targetMin / rawTotal;
  const scaled = baseDurations.map((d) => {
    const raw = Math.round((d * scale) / 5) * 5;
    return Math.max(minSessionMin, Math.min(maxSessionMin, raw));
  });

  // Reconcile rounding difference so sum matches targetMin cleanly
  let total = scaled.reduce((a, b) => a + b, 0);
  let guard = 0;
  while (total !== targetMin && guard < 100) {
    guard++;
    if (total < targetMin) {
      let bestIdx = -1;
      let minVal = maxSessionMin;
      for (let i = 0; i < scaled.length; i++) {
        if (scaled[i] < maxSessionMin && scaled[i] <= minVal) {
          minVal = scaled[i];
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      scaled[bestIdx] += 5;
      total += 5;
    } else {
      let bestIdx = -1;
      let maxVal = minSessionMin;
      for (let i = 0; i < scaled.length; i++) {
        if (scaled[i] > maxVal) {
          maxVal = scaled[i];
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      scaled[bestIdx] -= 5;
      total -= 5;
    }
  }

  return scaled;
}

/**
 * Redistributes minutes across a sport's scheduled sessions so that if any weekday Lunch
 * session was capped at 60m, the remaining target minutes shift to Evening or Anytime
 * sessions — preserving the athlete's target weekly volume!
 */
export function rebalanceSportTargetVolume(
  sessions: SztabSession[],
  sport: SportId,
  targetHoursPerWeek: number,
): SztabSession[] {
  const sportIndices: number[] = [];
  for (let i = 0; i < sessions.length; i++) {
    if (sessions[i].sport === sport) sportIndices.push(i);
  }
  if (sportIndices.length === 0 || targetHoursPerWeek <= 0) return sessions;

  const targetMin = Math.round((targetHoursPerWeek * 60) / 5) * 5;
  const out = [...sessions];

  const currentTotal = () =>
    sportIndices.reduce((sum, idx) => sum + out[idx].durationMin, 0);

  let diff = targetMin - currentTotal();
  let guard = 0;

  while (diff >= 5 && guard < 120) {
    guard++;
    let bestIdx = -1;
    let bestScore = -1;
    for (const idx of sportIndices) {
      const s = out[idx];
      const cap = s.slot === 'lunch' ? LUNCH_MAX_MINUTES : 150;
      if (s.durationMin + 5 > cap) continue;
      const slotWeight = s.slot === 'anytime' ? 300 : s.slot === 'evening' ? 200 : 100;
      const score = slotWeight + (cap - s.durationMin);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    if (bestIdx === -1) break;
    out[bestIdx] = scaleDurationAndLoad(out[bestIdx], out[bestIdx].durationMin + 5);
    diff = targetMin - currentTotal();
  }

  while (diff <= -15 && guard < 240) {
    guard++;
    let bestIdx = -1;
    let longest = 35;
    for (const idx of sportIndices) {
      const s = out[idx];
      const floor = s.slot === 'lunch' ? LUNCH_MIN_MINUTES : 35;
      if (s.durationMin - 5 >= floor && s.durationMin > longest) {
        longest = s.durationMin;
        bestIdx = idx;
      }
    }
    if (bestIdx === -1) break;
    out[bestIdx] = scaleDurationAndLoad(out[bestIdx], out[bestIdx].durationMin - 5);
    diff = targetMin - currentTotal();
  }

  return out;
}

/**
 * Enforces slot/availability/Irish-holiday rules on AI-generated or deterministic sessions
 * while PRESERVING the athlete's target weekly volume (sessions & hours) per sport:
 * - Drops excluded sports
 * - Keeps all sessions inside the 7-day microcycle and in open slots
 * - Enforces Lunch <= 60m, Evening >= 18:00, and Weekend/IE Bank Holiday Anytime
 * - Redistributes any lunch-capped minutes to Evening/Anytime sessions of the same sport
 *   so total weekly hours stay aligned with the athlete's target volume.
 */
export function enforcePlanConstraints(
  sessions: SztabSession[],
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[] = [],
  constraints?: ParsedCalendarConstraints,
): SztabSession[] {
  const availByDate = new Map(config.availability.map((a) => [a.date, a]));
  let accepted: SztabSession[] = [];
  const sportCounts: Record<SportId, number> = { biegatak: 0, fieldwork: 0, cruxlab: 0 };

  // Compute effective per-sport caps honoring overrides, locked sessions, and enabled orderedTracks
  const sportCaps: Record<SportId, number> = {
    biegatak: config.sportDirectives.biegatak.maxSessionsPerWeek,
    fieldwork: config.sportDirectives.fieldwork.maxSessionsPerWeek,
    cruxlab: config.sportDirectives.cruxlab.maxSessionsPerWeek,
  };
  for (const sport of ['biegatak', 'fieldwork', 'cruxlab'] as SportId[]) {
    const dir = config.sportDirectives[sport];
    const override = constraints?.sportCountOverrides?.[sport];
    if (typeof override === 'number') {
      sportCaps[sport] = override;
    } else {
      const lockedCount = sessions.filter((s) => s.sport === sport && s.lockedByInstruction).length;
      const trackSum = (config.orderedTracks ?? [])
        .filter((t) => t.sport === sport && t.enabled)
        .reduce((sum, t) => sum + t.targetSessionsPerWeek, 0);
      if (sport === 'biegatak' || sport === 'cruxlab') {
        sportCaps[sport] =
          trackSum > 0 ? Math.min(dir.maxSessionsPerWeek, trackSum) : dir.maxSessionsPerWeek;
      } else {
        sportCaps[sport] = Math.max(dir.maxSessionsPerWeek, lockedCount);
      }
    }
  }

  const orderedSessions = [
    ...sessions.filter((s) => s.lockedByInstruction),
    ...sessions.filter((s) => !s.lockedByInstruction),
  ];

  for (const raw of orderedSessions) {
    const dir = config.sportDirectives[raw.sport];
    if (!dir || !dir.included || dir.priorityTier === 'excluded') continue;
    const cap = sportCaps[raw.sport];
    if (cap <= 0 || dir.maxHoursPerWeek <= 0) continue;
    if (sportCounts[raw.sport] >= cap) continue;

    let desiredDuration = Math.max(25, Math.round(raw.durationMin / 5) * 5);
    const dateCap = constraints?.maxDurationByDate?.get(raw.date);
    const sportCap = constraints?.maxDurationBySport?.[raw.sport];
    const avail = availByDate.get(raw.date);
    const isWeekday = avail ? !avail.anytime : false;
    const wdCap = isWeekday ? constraints?.weekdayMaxDurationMin : undefined;
    for (const c of [dateCap, sportCap, wdCap]) {
      if (typeof c === 'number' && c > 0) desiredDuration = Math.min(desiredDuration, c);
    }

    const dayAvail = availByDate.get(raw.date);
    const daySessions = accepted.filter((s) => s.date === raw.date);
    const blockedDaySlots = constraints?.blockedDaySlots?.get(raw.date);
    const openSlots = getOpenSlotsForDay(dayAvail).filter((sl) => !blockedDaySlots?.has(sl));
    const maxPerDay = resolveMaxSessionsPerDay(config);

    const isDateBlocked =
      !raw.lockedByInstruction &&
      (Boolean(constraints?.blockedDates?.has(raw.date)) ||
        Boolean(constraints?.blockedSportDates?.get(raw.sport)?.has(raw.date)));

    const canKeepDate =
      Boolean(dayAvail) &&
      !isDateBlocked &&
      openSlots.length > 0 &&
      (raw.lockedByInstruction || daySessions.length < maxPerDay);

    let finalDate = raw.date;
    let finalSlot: TimeSlot = raw.slot;
    let finalStart = raw.startTime;

    if (canKeepDate && dayAvail) {
      const slotCapacity = (sl: TimeSlot) =>
        sl === 'anytime' ? maxPerDay : sl === 'evening' && maxPerDay >= 3 ? 2 : 1;
      const slotCount = daySessions.filter((s) => s.slot === finalSlot).length;
      const slotTaken = !raw.lockedByInstruction && slotCount >= slotCapacity(finalSlot);
      if ((!openSlots.includes(finalSlot) || slotTaken) && !raw.lockedByInstruction) {
        const alt = openSlots.find(
          (sl) => daySessions.filter((s) => s.slot === sl).length < slotCapacity(sl),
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
      const avoidDates = new Set<string>([
        ...(constraints?.blockedDates ?? []),
        ...(constraints?.blockedSportDates?.get(raw.sport) ?? []),
      ]);
      const preferredIdx = config.availability.findIndex((a) => a.date === raw.date);
      const placement = findBestPlacement(config, accepted, busyBlocks, {
        preferredDayOffsets: preferredIdx >= 0 ? [preferredIdx] : [1, 3, 5, 0, 2, 4, 6],
        preferredSlots: [raw.slot],
        desiredDurationMin: desiredDuration,
        avoidDates,
        avoidSameSportOnDay: raw.sport,
      });
      if (!placement) continue;
      finalDate = placement.date;
      finalSlot = placement.slot;
      finalStart = placement.startTime;
      desiredDuration = placement.durationMin;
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
  }

  const hasDurationCaps = Boolean(
    constraints &&
      (constraints.maxDurationByDate.size > 0 ||
        Object.keys(constraints.maxDurationBySport).length > 0 ||
        constraints.weekdayMaxDurationMin !== undefined),
  );
  const hasPinnedDuration = accepted.some((s) => s.lockedByInstruction);

  for (const sport of ['biegatak', 'fieldwork', 'cruxlab'] as SportId[]) {
    const dir = config.sportDirectives[sport];
    const hasCountOverride = typeof constraints?.sportCountOverrides?.[sport] === 'number';
    if (
      dir.included &&
      dir.priorityTier !== 'excluded' &&
      dir.maxHoursPerWeek > 0 &&
      !hasCountOverride &&
      !hasDurationCaps &&
      !hasPinnedDuration
    ) {
      accepted = rebalanceSportTargetVolume(accepted, sport, dir.maxHoursPerWeek);
    }
  }

  return accepted;
}
