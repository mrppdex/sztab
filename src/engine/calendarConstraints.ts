import type {
  DirectorMemoryItem,
  OrchestrationConfig,
  SportId,
  SztabSession,
  TimeSlot,
  TrainingTrackId,
} from '../types/sztab.ts';

export interface AppliedRule {
  source: 'revision' | 'instruction' | 'memory';
  label: string;
}

export interface PinnedAssignment {
  date: string;
  slot?: TimeSlot;
  durationMin?: number;
  sport: SportId;
  trackId: TrainingTrackId;
  sessionCategoryHint?: string;
  intensityHint?: 'low' | 'moderate' | 'high';
  forceBodyweight?: boolean;
  sourceText: string;
}

export interface ParsedCalendarConstraints {
  blockedDates: Set<string>;
  blockedSportDates: Map<SportId, Set<string>>;
  blockedTrackDates: Map<TrainingTrackId, Set<string>>;
  allowedOnlyDates: Set<string> | null;
  allowedOnlySportDates: Map<SportId, Set<string>>;
  blockedDaySlots: Map<string, Set<TimeSlot>>;
  preferredTrackSlots: Map<TrainingTrackId, TimeSlot[]>;
  preferredDaySlots: Map<string, TimeSlot>;
  pinnedAssignments: PinnedAssignment[];
  sportCountOverrides: Partial<Record<SportId, number>>;
  trackCountOverrides: Partial<Record<TrainingTrackId, number>>;
  maxDurationByDate: Map<string, number>;
  maxDurationBySport: Partial<Record<SportId, number>>;
  weekdayMaxDurationMin?: number;
  maxSessionsPerDayOverride?: 1 | 2 | 3;
  weeklyKmCapOverride?: number;
  injuryAndModalityFlags: {
    easyRunsOnly: boolean;
    suppressFingerboard: boolean;
    capLowerEccentric: boolean;
    forceBodyweight: boolean;
  };
  appliedRules: AppliedRule[];
}

const WEEKDAY_PATTERNS: Array<{ dayIndex: number; regex: RegExp }> = [
  { dayIndex: 1, regex: /\b(?:mon(?:day)?)\b/gi },
  { dayIndex: 2, regex: /\b(?:tue(?:sday)?|tues)\b/gi },
  { dayIndex: 3, regex: /\b(?:wed(?:nesday)?)\b/gi },
  { dayIndex: 4, regex: /\b(?:thu(?:rsday)?|thur|thurs)\b/gi },
  { dayIndex: 5, regex: /\b(?:fri(?:day)?)\b/gi },
  { dayIndex: 6, regex: /\b(?:sat(?:urday)?)\b/gi },
  { dayIndex: 0, regex: /\b(?:sun(?:day)?)\b/gi },
];

function getWeekdayDatesMap(config: OrchestrationConfig): {
  byDayIndex: Map<number, string>;
  weekdays: string[];
  weekends: string[];
  allDates: string[];
} {
  const byDayIndex = new Map<number, string>();
  const weekdays: string[] = [];
  const weekends: string[] = [];
  const allDates: string[] = [];
  for (const a of config.availability) {
    allDates.push(a.date);
    const d = new Date(`${a.date}T12:00:00Z`);
    const day = Number.isNaN(d.getTime()) ? -1 : d.getUTCDay();
    if (day >= 0) {
      byDayIndex.set(day, a.date);
      if (day === 0 || day === 6) weekends.push(a.date);
      else weekdays.push(a.date);
    }
  }
  return { byDayIndex, weekdays, weekends, allDates };
}

export function resolveDatesInText(text: string, config: OrchestrationConfig): string[] {
  const { byDayIndex, weekdays, weekends, allDates } = getWeekdayDatesMap(config);
  const found: string[] = [];
  const pushUnique = (d: string | undefined) => {
    if (d && allDates.includes(d) && !found.includes(d)) found.push(d);
  };

  // Explicit YYYY-MM-DD
  const isoMatches = text.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [];
  for (const iso of isoMatches) pushUnique(iso);

  // Weekday names
  for (const wp of WEEKDAY_PATTERNS) {
    wp.regex.lastIndex = 0;
    if (wp.regex.test(text)) {
      pushUnique(byDayIndex.get(wp.dayIndex));
    }
  }

  if (/\bweekdays?\b/i.test(text)) {
    for (const d of weekdays) pushUnique(d);
  }
  if (/\bweekends?\b/i.test(text)) {
    for (const d of weekends) pushUnique(d);
  }
  if (/\btoday\b/i.test(text)) {
    const todayIso = new Date().toISOString().slice(0, 10);
    pushUnique(allDates.includes(todayIso) ? todayIso : allDates[0]);
  }
  if (/\btomorrow\b/i.test(text)) {
    const tom = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    pushUnique(allDates.includes(tom) ? tom : allDates[1]);
  }

  return found;
}

function detectSlotInText(text: string): TimeSlot | undefined {
  if (/\blunch\b|\bmidday\b|\bnoon\b/i.test(text)) return 'lunch';
  if (/\bevening\b|\bnight\b|\bpm\b|\bafter\s+work\b/i.test(text)) return 'evening';
  if (/\bmorning\b|\banytime\b|\bam\b/i.test(text)) return 'anytime';
  return undefined;
}

function detectTrackAndSport(text: string): { trackId: TrainingTrackId; sport: SportId } | null {
  if (/\bfingerboard\b|\bhangboard\b|\bbeastmaker\b|\bmax\s*hang\b/i.test(text)) {
    return { trackId: 'fingerboard', sport: 'fieldwork' };
  }
  if (/\bhandstand/i.test(text)) {
    return { trackId: 'handstands', sport: 'fieldwork' };
  }
  if (/\bmobility\b|\bprehab\b|\bstretch/i.test(text)) {
    return { trackId: 'mobility', sport: 'fieldwork' };
  }
  if (/\bcalisthenics\b/i.test(text)) {
    return { trackId: 'calisthenics', sport: 'fieldwork' };
  }
  if (/\bclimbing\s+strength\b|\bantagonist\b/i.test(text)) {
    return { trackId: 'climbing_strength', sport: 'fieldwork' };
  }
  if (/\brunner\s+strength\b|\bleg\s+strength\b|\bstrength\b|\bfieldwork\b|\bcore\b/i.test(text)) {
    return { trackId: 'runner_strength', sport: 'fieldwork' };
  }
  if (/\bclimb(?:ing)?\b|\bboulder(?:ing)?\b|\bcruxlab\b|\bwall\b|\blead\b/i.test(text)) {
    return { trackId: 'wall_climbing', sport: 'cruxlab' };
  }
  if (/\brun(?:ning|s)?\b|\bjog\b|\bthreshold\b|\btempo\b|\binterval\b|\blong\s+run\b|\bbiegatak\b/i.test(text)) {
    return { trackId: 'running', sport: 'biegatak' };
  }
  return null;
}

function detectCategoryAndIntensity(text: string): {
  sessionCategoryHint?: string;
  intensityHint?: 'low' | 'moderate' | 'high';
} {
  if (/\b(?:easy|recovery|zone\s*2|z2|aerobic)\b/i.test(text)) {
    return { sessionCategoryHint: 'easy_run', intensityHint: 'low' };
  }
  if (/\blong\s+run\b/i.test(text)) {
    return { sessionCategoryHint: 'long_run', intensityHint: 'moderate' };
  }
  if (/\b(?:threshold|tempo|cruise)\b/i.test(text)) {
    return { sessionCategoryHint: 'threshold', intensityHint: 'high' };
  }
  if (/\b(?:interval|vo2|track|speed)\b/i.test(text)) {
    return { sessionCategoryHint: 'intervals', intensityHint: 'high' };
  }
  if (/\b(?:arc|technique|slab|open[- ]hand)\b/i.test(text)) {
    return { sessionCategoryHint: 'endurance_arc', intensityHint: 'low' };
  }
  if (/\b(?:limit|project|boulder)\b/i.test(text)) {
    return { sessionCategoryHint: 'bouldering', intensityHint: 'high' };
  }
  return {};
}

function splitClauses(text: string): string[] {
  return text
    .split(/[.;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseCalendarConstraints(params: {
  config: OrchestrationConfig;
  revisionFeedback?: string;
  directorMemories?: DirectorMemoryItem[];
  previousProposedSessions?: SztabSession[];
  biegatakSchedule?: { restDays?: string[]; standingRules?: string[]; runsPerWeek?: number } | null;
}): ParsedCalendarConstraints {
  const { config, revisionFeedback, directorMemories = [], previousProposedSessions = [], biegatakSchedule } = params;

  const result: ParsedCalendarConstraints = {
    blockedDates: new Set<string>(),
    blockedSportDates: new Map<SportId, Set<string>>(),
    blockedTrackDates: new Map<TrainingTrackId, Set<string>>(),
    allowedOnlyDates: null,
    allowedOnlySportDates: new Map<SportId, Set<string>>(),
    blockedDaySlots: new Map<string, Set<TimeSlot>>(),
    preferredTrackSlots: new Map<TrainingTrackId, TimeSlot[]>(),
    preferredDaySlots: new Map<string, TimeSlot>(),
    pinnedAssignments: [],
    sportCountOverrides: {},
    trackCountOverrides: {},
    maxDurationByDate: new Map<string, number>(),
    maxDurationBySport: {},
    injuryAndModalityFlags: {
      easyRunsOnly: false,
      suppressFingerboard: false,
      capLowerEccentric: false,
      forceBodyweight: false,
    },
    appliedRules: [],
  };

  const addRule = (source: AppliedRule['source'], label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    if (!result.appliedRules.some((r) => r.label.toLowerCase() === trimmed.toLowerCase())) {
      result.appliedRules.push({ source, label: trimmed });
    }
  };

  const addBlockedSportDate = (sport: SportId, date: string) => {
    const set = result.blockedSportDates.get(sport) ?? new Set<string>();
    set.add(date);
    result.blockedSportDates.set(sport, set);
  };

  const addBlockedDaySlot = (date: string, slot: TimeSlot) => {
    const set = result.blockedDaySlots.get(date) ?? new Set<TimeSlot>();
    set.add(slot);
    result.blockedDaySlots.set(date, set);
  };

  const upsertPinned = (pin: PinnedAssignment) => {
    // Higher tier overrides any prior pin on the same track+date or same sport+date
    result.pinnedAssignments = result.pinnedAssignments.filter(
      (p) => !(p.trackId === pin.trackId && p.date === pin.date),
    );
    result.pinnedAssignments.push(pin);
    // Explicitly pinning a date unblocks it for that sport/date
    result.blockedDates.delete(pin.date);
    result.blockedSportDates.get(pin.sport)?.delete(pin.date);
    result.blockedTrackDates.get(pin.trackId)?.delete(pin.date);
  };

  const applyClause = (clause: string, source: AppliedRule['source']) => {
    if (!clause.trim()) return;
    const lower = clause.toLowerCase();
    const dates = resolveDatesInText(clause, config);
    const slot = detectSlotInText(clause);
    const target = detectTrackAndSport(clause);
    const { sessionCategoryHint, intensityHint } = detectCategoryAndIntensity(clause);
    const forceBw = /\b(?:bodyweight\s+only|no\s+equipment|without\s+equipment)\b/i.test(clause);

    // 1. Modality & injury flags
    if (/\b(?:easy\s+runs?\s+only|only\s+easy\s+runs?|no\s+(?:threshold|intervals|speedwork|hard\s+runs?))\b/i.test(clause)) {
      result.injuryAndModalityFlags.easyRunsOnly = true;
      addRule(source, `Easy runs only (${clause})`);
    }
    if (/\b(?:suppress|avoid|no|skip)\s+(?:max[- ]?hangs?|fingerboard|hangboard|crimp)\b/i.test(clause)) {
      result.injuryAndModalityFlags.suppressFingerboard = true;
      result.trackCountOverrides.fingerboard = 0;
      addRule(source, `Suppress fingerboard (${clause})`);
    }
    if (/\b(?:cap\s+lower\s+eccentric|no\s+heavy\s+(?:squats?|legs?)|protect\s+(?:legs?|achilles|knee))\b/i.test(clause)) {
      result.injuryAndModalityFlags.capLowerEccentric = true;
      addRule(source, `Cap lower-body eccentrics (${clause})`);
    }
    if (forceBw) {
      result.injuryAndModalityFlags.forceBodyweight = true;
      addRule(source, `Bodyweight only (${clause})`);
    }

    // 1b. Max sessions per day overrides
    if (/\b(?:triple\s+days?|3\s+sessions?\s+(?:a|per)\s+day)\b/i.test(clause)) {
      result.maxSessionsPerDayOverride = 3;
      addRule(source, `Max 3 sessions/day (${clause})`);
    } else if (/\b(?:double\s+days?\s+max|max\s+2\s+sessions?\s+(?:a|per)\s+day)\b/i.test(clause)) {
      result.maxSessionsPerDayOverride = 2;
      addRule(source, `Max 2 sessions/day (${clause})`);
    } else if (/\b(?:no\s+double\s+days?|single\s+sessions?\s+only|1\s+session\s+(?:a|per)\s+day)\b/i.test(clause)) {
      result.maxSessionsPerDayOverride = 1;
      addRule(source, `Max 1 session/day (${clause})`);
    }

    // 2. Duration & weekly km caps
    const kmCapMatch = clause.match(
      /(?:(?:weekly\s+(?:km\s+)?cap|max(?:imum)?|cap)\s*(\d{2,3})\s*km(?:\s*\/\s*wk|\s*per\s*week)?|(\d{2,3})\s*km\s*(?:\/\s*wk|per\s*week|weekly\s*cap))/i,
    );
    if (kmCapMatch) {
      const kmCap = Math.max(5, Math.min(300, Number(kmCapMatch[1] || kmCapMatch[2])));
      result.weeklyKmCapOverride = kmCap;
      addRule(source, `Weekly km cap ${kmCap} km/wk`);
    }

    const durCapMatch = clause.match(/(?:max|cap|under|<=|no\s+more\s+than)\s*(\d{2,3})\s*(?:m|min|minutes)\b/i);
    if (durCapMatch) {
      const capMin = Math.max(20, Math.min(180, Number(durCapMatch[1])));
      if (/\bweekdays?\b/i.test(clause)) {
        result.weekdayMaxDurationMin = capMin;
        addRule(source, `Weekday max ${capMin}m`);
      } else if (dates.length > 0) {
        for (const d of dates) result.maxDurationByDate.set(d, capMin);
        addRule(source, `Max ${capMin}m on ${dates.join(', ')}`);
      } else if (target) {
        result.maxDurationBySport[target.sport] = capMin;
        addRule(source, `Max ${capMin}m for ${target.sport}`);
      }
    }

    // 3. Count overrides: "only 2 runs", "no climbing this week", "2 fingerboard sessions"
    if (/\b(?:no|skip|zero|exclude)\s+(?:running|runs?)\b/i.test(clause) && dates.length === 0) {
      result.sportCountOverrides.biegatak = 0;
      result.trackCountOverrides.running = 0;
      addRule(source, `0 runs (${clause})`);
    }
    if (/\b(?:no|skip|zero|exclude)\s+(?:climbing|bouldering|cruxlab)\b/i.test(clause) && dates.length === 0) {
      result.sportCountOverrides.cruxlab = 0;
      result.trackCountOverrides.wall_climbing = 0;
      addRule(source, `0 climbing (${clause})`);
    }
    if (/\b(?:no|skip|zero|exclude)\s+(?:strength|fieldwork)\b/i.test(clause) && dates.length === 0) {
      result.sportCountOverrides.fieldwork = 0;
      addRule(source, `0 Fieldwork (${clause})`);
    }
    const countMatch = clause.match(/\b(?:only\s+)?(\d)\s*(?:x\s*)?(runs?|running|climb(?:ing)?|bouldering|fingerboard|strength|handstands?|mobility)\b/i);
    if (countMatch && dates.length === 0) {
      const cnt = Number(countMatch[1]);
      const t = detectTrackAndSport(countMatch[2]);
      if (t) {
        result.trackCountOverrides[t.trackId] = cnt;
        if (t.sport === 'biegatak' || t.sport === 'cruxlab') {
          result.sportCountOverrides[t.sport] = cnt;
        }
        addRule(source, `${cnt}x ${t.trackId.replace(/_/g, ' ')}`);
      }
    }

    // 4. Move / swap directives against previousProposedSessions
    const swapMatch = clause.match(/\bswap\s+(\w+)\s+(?:and|with)\s+(\w+)/i);
    if (swapMatch && dates.length >= 2 && previousProposedSessions.length > 0) {
      const [dA, dB] = dates;
      const fromA = previousProposedSessions.filter((s) => s.date === dA);
      const fromB = previousProposedSessions.filter((s) => s.date === dB);
      for (const s of fromA) {
        upsertPinned({
          date: dB,
          slot: s.slot,
          durationMin: s.durationMin,
          sport: s.sport,
          trackId: s.trackId ?? (s.sport === 'biegatak' ? 'running' : s.sport === 'cruxlab' ? 'wall_climbing' : 'runner_strength'),
          sessionCategoryHint: s.category,
          intensityHint: s.intensity === 'max' ? 'high' : s.intensity,
          sourceText: clause,
        });
      }
      for (const s of fromB) {
        upsertPinned({
          date: dA,
          slot: s.slot,
          durationMin: s.durationMin,
          sport: s.sport,
          trackId: s.trackId ?? (s.sport === 'biegatak' ? 'running' : s.sport === 'cruxlab' ? 'wall_climbing' : 'runner_strength'),
          sessionCategoryHint: s.category,
          intensityHint: s.intensity === 'max' ? 'high' : s.intensity,
          sourceText: clause,
        });
      }
      addRule(source, `Swapped ${dA} <-> ${dB}`);
      return;
    }

    if (/\bmove\b/i.test(lower) && dates.length >= 2 && previousProposedSessions.length > 0) {
      const fromDate = dates[0];
      const toDate = dates[1];
      const matching = previousProposedSessions.filter(
        (s) => s.date === fromDate && (!target || s.sport === target.sport),
      );
      if (matching.length > 0) {
        for (const s of matching) {
          addBlockedSportDate(s.sport, fromDate);
          upsertPinned({
            date: toDate,
            slot: slot ?? s.slot,
            durationMin: s.durationMin,
            sport: s.sport,
            trackId: s.trackId ?? (s.sport === 'biegatak' ? 'running' : s.sport === 'cruxlab' ? 'wall_climbing' : 'runner_strength'),
            sessionCategoryHint: sessionCategoryHint ?? s.category,
            intensityHint: intensityHint ?? (s.intensity === 'max' ? 'high' : s.intensity),
            sourceText: clause,
          });
        }
        addRule(source, `Moved ${fromDate} -> ${toDate}`);
        return;
      }
    }

    // 5. Blocked day / rest / off / travel / no-slot
    const isNegativeDay =
      /\b(?:off|rest\s+day|unavailable|travel|busy|no\s+training|skip|keep\s+\w+\s+off|avoid)\b/i.test(lower) ||
      /\bno\s+(?:lunch|evening|morning)\b/i.test(lower) ||
      /\bno\s+(?:run(?:ning)?|climb(?:ing)?|strength|fingerboard)\s+on\b/i.test(lower);

    if (isNegativeDay && dates.length > 0) {
      if (/\bno\s+(?:lunch|evening|morning)\b/i.test(lower) && slot) {
        for (const d of dates) addBlockedDaySlot(d, slot);
        addRule(source, `Blocked ${slot} on ${dates.join(', ')}`);
      } else if (target && /\b(?:avoid|no|skip)\b/i.test(lower)) {
        for (const d of dates) addBlockedSportDate(target.sport, d);
        addRule(source, `No ${target.sport} on ${dates.join(', ')}`);
      } else {
        for (const d of dates) result.blockedDates.add(d);
        addRule(source, `Rest/off on ${dates.join(', ')}`);
      }
      return;
    }

    // 6. Preferred slot for track
    if (slot && target && dates.length === 0 && /\b(?:prefer|only|always)\b/i.test(lower)) {
      result.preferredTrackSlots.set(target.trackId, [slot]);
      addRule(source, `Prefer ${slot} for ${target.trackId}`);
    }

    // 7. Pinned assignment: explicit sport/track + weekday/date(s)
    if (target && dates.length > 0 && !isNegativeDay) {
      for (const d of dates) {
        upsertPinned({
          date: d,
          ...(slot ? { slot } : {}),
          sport: target.sport,
          trackId: target.trackId,
          ...(sessionCategoryHint ? { sessionCategoryHint } : {}),
          ...(intensityHint ? { intensityHint } : {}),
          ...(forceBw ? { forceBodyweight: true } : {}),
          sourceText: clause,
        });
      }
      addRule(source, `Pinned ${target.trackId.replace(/_/g, ' ')} on ${dates.join(', ')}${slot ? ` (${slot})` : ''}`);
    }
  };

  // Tier 3 (lowest priority): BiegaTak restDays + standingRules + runsPerWeek + ALL ranked directorMemories (up to 40)
  if (typeof biegatakSchedule?.runsPerWeek === 'number' && biegatakSchedule.runsPerWeek > 0) {
    const rpw = Math.max(1, Math.min(7, Math.round(biegatakSchedule.runsPerWeek)));
    result.sportCountOverrides.biegatak = rpw;
    result.trackCountOverrides.running = rpw;
    addRule('memory', `BiegaTak schedule cap: max ${rpw} runs/week`);
  }
  if (Array.isArray(biegatakSchedule?.restDays)) {
    for (const rd of biegatakSchedule.restDays) {
      const dates = resolveDatesInText(rd, config);
      for (const d of dates) {
        addBlockedSportDate('biegatak', d);
        addRule('memory', `BiegaTak rest day: ${d}`);
      }
    }
  }
  if (Array.isArray(biegatakSchedule?.standingRules)) {
    for (const rule of biegatakSchedule.standingRules) {
      for (const clause of splitClauses(rule)) applyClause(clause, 'memory');
    }
  }
  for (const mem of directorMemories.slice(0, 40)) {
    for (const clause of splitClauses(mem.fact)) {
      applyClause(clause, 'memory');
    }
  }

  // Tier 2: config.directorPrompt (Athlete Brief)
  if (config.directorPrompt?.trim()) {
    for (const clause of splitClauses(config.directorPrompt)) {
      applyClause(clause, 'instruction');
    }
  }

  // Tier 1 (highest priority): revisionFeedback
  if (revisionFeedback?.trim()) {
    for (const clause of splitClauses(revisionFeedback)) {
      applyClause(clause, 'revision');
    }
  }

  return result;
}
