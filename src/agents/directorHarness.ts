import { analyzeCausalEdges, findBusyConflicts } from '../engine/interference.ts';
import {
  parseCalendarConstraints,
  type ParsedCalendarConstraints,
} from '../engine/calendarConstraints.ts';
import {
  defaultStartTimeForSlot,
  enforcePlanConstraints,
  findBestPlacement,
  getOpenSlotsForDay,
  LUNCH_MAX_MINUTES,
  modulateSessionLoad,
  resolveMaxSessionsPerDay,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  DirectorMemoryCategory,
  DirectorMemoryItem,
  NegotiationTurn,
  OrchestrationConfig,
  OrchestrationProposal,
  PlanDiffItem,
  PriorityTier,
  SlotDirective,
  SportId,
  SztabSession,
  TimeSlot,
  TrainingTrackConfig,
  TrainingTrackId,
} from '../types/sztab.ts';
import {
  enforceBiegatakWeeklyVolumeCap,
  loadBiegatakMemoryAndProfile,
  proposeBiegatakSessions,
  resolveDeepSeekMaxTokens,
  type BiegatakCoachProfile,
} from './biegatakAdapter.ts';
import { proposeCruxlabSessions } from './cruxlabAdapter.ts';
import { proposeFieldworkSessions } from './fieldworkAdapter.ts';

function computePlanDiff(
  beforeSessions: SztabSession[],
  afterSessions: SztabSession[],
): PlanDiffItem[] {
  const beforeMap = new Map(beforeSessions.map((s) => [s.id, s]));
  const afterMap = new Map(afterSessions.map((s) => [s.id, s]));
  const diff: PlanDiffItem[] = [];

  for (const [id, after] of afterMap) {
    const before = beforeMap.get(id);
    if (!before) {
      diff.push({
        sessionId: id,
        action: 'added',
        after,
        reason: after.rationale,
      });
    } else if (
      before.date !== after.date ||
      before.slot !== after.slot ||
      before.startTime !== after.startTime
    ) {
      diff.push({
        sessionId: id,
        action: 'moved',
        before,
        after,
        reason: `Rescheduled from ${before.date} ${before.startTime} to ${after.date} ${after.startTime}`,
      });
    } else if (
      before.durationMin !== after.durationMin ||
      before.title !== after.title
    ) {
      diff.push({
        sessionId: id,
        action: 'modified',
        before,
        after,
        reason: after.rationale,
      });
    }
  }

  for (const [id, before] of beforeMap) {
    if (!afterMap.has(id)) {
      diff.push({
        sessionId: id,
        action: 'removed',
        before,
        reason: 'Removed or replaced by Head-Coach Director orchestration.',
      });
    }
  }

  return diff;
}

interface AiOrchestrationPayload {
  summary?: string;
  newMemories?: Array<{
    category?: string;
    fact?: string;
  }>;
  negotiation?: Array<{
    round?: number;
    speaker?: string;
    stance?: string;
    message?: string;
  }>;
  sessions?: Array<{
    id?: string;
    sport?: string;
    date?: string;
    slot?: string;
    startTime?: string;
    durationMin?: number;
    title?: string;
    category?: string;
    intensity?: string;
    rpe?: number;
    rationale?: string;
    exercises?: string[];
    systemLoad?: {
      aerobic_cardio?: number;
      muscular_eccentric?: number;
      tendon_pulley?: number;
      cns_metabolic?: number;
      totalTss?: number;
    };
  }>;
  proposedSessions?: AiOrchestrationPayload['sessions'];
  schedule?: AiOrchestrationPayload['sessions'];
  workouts?: AiOrchestrationPayload['sessions'];
  plan?: { sessions?: AiOrchestrationPayload['sessions'] };
}

export function extractJsonObject(raw: string): AiOrchestrationPayload | null {
  if (!raw || typeof raw !== 'string') return null;
  // 1. Strip <think>...</think> blocks emitted by reasoning models
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!withoutThink) return null;

  // 2. Strip optional markdown code fences
  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : withoutThink;

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  const slice = candidate.slice(start, end + 1);

  let parsed: AiOrchestrationPayload | null = null;
  try {
    parsed = JSON.parse(slice) as AiOrchestrationPayload;
  } catch {
    // 3. Retry after stripping trailing commas before } or ]
    try {
      const cleaned = slice.replace(/,\s*([}\]])/g, '$1');
      parsed = JSON.parse(cleaned) as AiOrchestrationPayload;
    } catch {
      return null;
    }
  }

  if (!parsed || typeof parsed !== 'object') return null;

  // 4. Normalize alternate wrapper keys used by LLMs
  if (!Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
    const alt =
      (Array.isArray(parsed.proposedSessions) && parsed.proposedSessions.length > 0
        ? parsed.proposedSessions
        : null) ??
      (Array.isArray(parsed.schedule) && parsed.schedule.length > 0
        ? parsed.schedule
        : null) ??
      (Array.isArray(parsed.workouts) && parsed.workouts.length > 0
        ? parsed.workouts
        : null) ??
      (Array.isArray(parsed.plan?.sessions) && parsed.plan.sessions.length > 0
        ? parsed.plan.sessions
        : null);
    if (alt) {
      parsed.sessions = alt;
    }
  }

  return parsed;
}

function rankAndSelectMemories(memories: DirectorMemoryItem[] = []): DirectorMemoryItem[] {
  const sourceRank: Record<string, number> = {
    athlete: 0,
    director: 1,
    biegatak: 2,
    fieldwork: 3,
    cruxlab: 4,
  };
  return [...memories]
    .sort((a, b) => {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      const sa = sourceRank[a.source] ?? 5;
      const sb = sourceRank[b.source] ?? 5;
      if (sa !== sb) return sa - sb;
      return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
    })
    .slice(0, 40);
}

function extractDeterministicMemories(
  promptText: string,
  existing: DirectorMemoryItem[] = [],
): DirectorMemoryItem[] {
  if (!promptText.trim()) return [];
  const existingFacts = new Set(existing.map((m) => m.fact.trim().toLowerCase()));
  const out: DirectorMemoryItem[] = [];
  const nowIso = new Date().toISOString();
  const sentences = promptText
    .split(/[\n.;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 10);

  for (const sentence of sentences) {
    const m = sentence.match(/^(?:please\s+)?(?:remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|always|never|prefer)\b[:,]?\s*(.+)$/i);
    const naturalScheduleOrRule =
      /\b(?:rest\s+day|keep\s+\w+\s+off|only\s+\d+\s+runs?|bodyweight\s+only|no\s+equipment|avoid\s+\w+|targeting\s+|achilles|pulley|tendon)\b/i.test(sentence);
    if (!m && !naturalScheduleOrRule) continue;
    const fact = (m && !/^(always|never|prefer)\b/i.test(sentence) ? m[1] : sentence).trim();
    if (fact.length < 6 || existingFacts.has(fact.toLowerCase())) continue;
    existingFacts.add(fact.toLowerCase());
    const cat: DirectorMemoryCategory = /pain|injur|tendon|achilles|knee|pulley|sore|hamstring/i.test(fact)
      ? 'injury'
      : /bodyweight|equipment|barbell|hangboard|rings|kettlebell/i.test(fact)
        ? 'equipment'
        : /mon|tue|wed|thu|fri|sat|sun|lunch|evening|morning|holiday|travel|rest\s+day|off\b/i.test(fact)
          ? 'schedule'
          : /goal|race|marathon|comp|target/i.test(fact)
            ? 'goal'
            : 'preference';
    out.push({
      id: `mem-dir-${Date.now().toString(36)}-${out.length}`,
      source: 'athlete',
      category: cat,
      fact,
      pinned: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    if (out.length >= 4) break;
  }
  return out;
}

export function createDefaultOrderedTracks(
  config?: Partial<OrchestrationConfig>,
): TrainingTrackConfig[] {
  const dirs = config?.sportDirectives;
  const runDir = dirs?.biegatak;
  const fwDir = dirs?.fieldwork;
  const cruxDir = dirs?.cruxlab;
  const subFocus = config?.fieldworkSubFocus ?? 'running_support';

  const runSessions = runDir?.included && runDir.priorityTier !== 'excluded' ? runDir.maxSessionsPerWeek : 0;
  const fwSessions = fwDir?.included && fwDir.priorityTier !== 'excluded' ? fwDir.maxSessionsPerWeek : 0;
  const cruxSessions = cruxDir?.included && cruxDir.priorityTier !== 'excluded' ? cruxDir.maxSessionsPerWeek : 0;

  const primaryFwTrack: TrainingTrackId =
    subFocus === 'climbing_antagonist'
      ? 'climbing_strength'
      : subFocus === 'mobility_prehab'
        ? 'mobility'
        : subFocus === 'hybrid_power'
          ? 'calisthenics'
          : 'runner_strength';

  return [
    {
      trackId: 'running',
      sport: 'biegatak',
      enabled: runSessions > 0,
      rank: 1,
      targetSessionsPerWeek: Math.max(1, runSessions || 4),
      maxHoursPerWeek: runDir?.maxHoursPerWeek ?? 4.5,
    },
    {
      trackId: primaryFwTrack,
      sport: 'fieldwork',
      enabled: fwSessions > 0,
      rank: 2,
      targetSessionsPerWeek: Math.max(1, fwSessions || 2),
      maxHoursPerWeek: fwDir?.maxHoursPerWeek ?? 2.0,
      fieldworkPlanId:
        primaryFwTrack === 'runner_strength'
          ? 'run'
          : primaryFwTrack === 'climbing_strength'
            ? 'climb'
            : 'cali',
      ...(primaryFwTrack === 'climbing_strength' ? { fieldworkClimbFocus: 'full' as const } : {}),
    },
    {
      trackId: 'wall_climbing',
      sport: 'cruxlab',
      enabled: cruxSessions > 0,
      rank: 3,
      targetSessionsPerWeek: Math.max(1, cruxSessions || 2),
      maxHoursPerWeek: cruxDir?.maxHoursPerWeek ?? 2.5,
    },
    {
      trackId: 'fingerboard',
      sport: 'fieldwork',
      enabled: false,
      rank: 4,
      targetSessionsPerWeek: 1,
      maxHoursPerWeek: 0.75,
      fieldworkPlanId: 'climb',
      fieldworkClimbFocus: 'fingers',
    },
    {
      trackId: 'calisthenics',
      sport: 'fieldwork',
      enabled: false,
      rank: 5,
      targetSessionsPerWeek: 1,
      maxHoursPerWeek: 0.75,
      fieldworkPlanId: 'cali',
    },
    {
      trackId: 'handstands',
      sport: 'fieldwork',
      enabled: false,
      rank: 6,
      targetSessionsPerWeek: 1,
      maxHoursPerWeek: 0.5,
      fieldworkPlanId: 'hands',
    },
    {
      trackId: 'mobility',
      sport: 'fieldwork',
      enabled: false,
      rank: 7,
      targetSessionsPerWeek: 1,
      maxHoursPerWeek: 0.5,
      fieldworkPlanId: 'cali',
    },
  ];
}

export function resolveOrderedTracks(config: OrchestrationConfig): TrainingTrackConfig[] {
  const base =
    Array.isArray(config.orderedTracks) && config.orderedTracks.length > 0
      ? [...config.orderedTracks]
      : createDefaultOrderedTracks(config);
  return base.sort((a, b) => a.rank - b.rank);
}

function daysBetweenIso(a: string, b: string): number {
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return 99;
  return Math.round(Math.abs(da - db) / (24 * 60 * 60 * 1000));
}

function tierForRank(rank: number, sportDirTier?: PriorityTier): PriorityTier {
  if (rank === 1) return 'primary_peak';
  if (rank === 2) return 'secondary_build';
  return sportDirTier && sportDirTier !== 'excluded' ? sportDirTier : 'maintenance';
}

/**
 * Pass 1 (Pure Coordinator): Allocates `SlotDirective[]` onto the 7-day calendar
 * in priority order (`orderedTracks` sorted by `rank`), enforcing:
 * - Availability windows & `doubleDayAllowed` & `busyBlocks`
 * - Unified 48h finger/pulley budget across `fingerboard` + `wall_climbing`
 * - 36-48h eccentric-leg budget across quality/long `running` + `runner_strength`/`calisthenics`
 * Outputs Slot Directives ONLY (zero hardcoded paces or exercises).
 */
export function enforceCalendarConstraintsOnDirectives(
  directives: SlotDirective[],
  config: OrchestrationConfig,
  _busyBlocks: CalendarBusyBlock[],
  constraints?: ParsedCalendarConstraints,
): SlotDirective[] {
  if (!constraints) return directives;

  const availByDate = new Map(config.availability.map((a) => [a.date, a]));
  let working = directives.map((d) => ({ ...d }));

  // 1. Remove directives on blocked dates/slots unless locked
  working = working.filter((d) => {
    if (d.lockedByInstruction) return true;
    if (constraints.blockedDates.has(d.date)) return false;
    if (constraints.blockedSportDates.get(d.sport)?.has(d.date)) return false;
    if (constraints.blockedTrackDates.get(d.trackId)?.has(d.date)) return false;
    if (constraints.blockedDaySlots.get(d.date)?.has(d.slot)) return false;
    if (constraints.injuryAndModalityFlags.suppressFingerboard && d.trackId === 'fingerboard') return false;
    if (constraints.sportCountOverrides[d.sport] === 0) return false;
    if (constraints.trackCountOverrides[d.trackId] === 0) return false;
    return true;
  });

  // 2. Guarantee all pinnedAssignments exist and are lockedByInstruction: true
  for (const pin of constraints.pinnedAssignments) {
    if (constraints.sportCountOverrides[pin.sport] === 0) continue;
    if (constraints.trackCountOverrides[pin.trackId] === 0) continue;

    const avail = availByDate.get(pin.date) ?? config.availability[0];
    const openSlots = getOpenSlotsForDay(avail);
    const chosenSlot: TimeSlot =
      pin.slot && openSlots.includes(pin.slot)
        ? pin.slot
        : pin.slot ?? openSlots[0] ?? 'evening';
    const startTime = defaultStartTimeForSlot(chosenSlot);

    const existingIdx = working.findIndex(
      (d) => d.trackId === pin.trackId && d.date === pin.date,
    );
    const unlockedSameTrackIdx =
      existingIdx === -1
        ? working.findIndex((d) => d.trackId === pin.trackId && !d.lockedByInstruction)
        : -1;

    const targetDur = pin.durationMin ??
      (existingIdx >= 0 ? working[existingIdx].durationMin : unlockedSameTrackIdx >= 0 ? working[unlockedSameTrackIdx].durationMin : 50);
    const cappedDur = chosenSlot === 'lunch' ? Math.min(targetDur, LUNCH_MAX_MINUTES) : targetDur;

    const pinnedDirective: SlotDirective = {
      id: `slot-pin-${pin.trackId}-${pin.date}`,
      trackId: pin.trackId,
      sport: pin.sport,
      rank: 1,
      date: pin.date,
      slot: chosenSlot,
      startTime,
      durationMin: Math.max(25, cappedDur),
      priorityTier: config.sportDirectives[pin.sport]?.priorityTier === 'excluded'
        ? 'maintenance'
        : config.sportDirectives[pin.sport]?.priorityTier ?? 'secondary_build',
      ...(pin.trackId === 'fingerboard'
        ? { fieldworkPlanId: 'climb' as const, fieldworkClimbFocus: 'fingers' as const }
        : pin.trackId === 'climbing_strength'
          ? { fieldworkPlanId: 'climb' as const, fieldworkClimbFocus: 'full' as const }
          : pin.trackId === 'runner_strength'
            ? { fieldworkPlanId: 'run' as const }
            : pin.trackId === 'handstands'
              ? { fieldworkPlanId: 'hands' as const }
              : pin.sport === 'fieldwork'
                ? { fieldworkPlanId: 'cali' as const }
                : {}),
      ...(pin.sessionCategoryHint ? { sessionCategoryHint: pin.sessionCategoryHint } : {}),
      ...(pin.intensityHint ? { intensityHint: pin.intensityHint } : {}),
      ...(pin.forceBodyweight ? { forceBodyweight: true } : {}),
      lockedByInstruction: true,
      rationale: `Pinned by instruction/memory: "${pin.sourceText}"`,
    };

    if (existingIdx >= 0) {
      working[existingIdx] = { ...working[existingIdx], ...pinnedDirective };
    } else if (unlockedSameTrackIdx >= 0) {
      working[unlockedSameTrackIdx] = pinnedDirective;
    } else {
      working.push(pinnedDirective);
    }
  }

  // 3. Enforce trackCountOverrides, sportCountOverrides, and configured maxSessionsPerWeek
  // Never allow two running directives on the same date unless explicitly pinned.
  const seenRunDates = new Set<string>();
  const dedupedRunWorking: SlotDirective[] = [];
  const lockedRunsFirst = [
    ...working.filter((d) => d.sport === 'biegatak' && d.lockedByInstruction),
    ...working.filter((d) => d.sport === 'biegatak' && !d.lockedByInstruction),
  ];
  const keptRunIds = new Set<string>();
  for (const d of lockedRunsFirst) {
    if (seenRunDates.has(d.date) && !d.lockedByInstruction) continue;
    seenRunDates.add(d.date);
    keptRunIds.add(d.id);
  }
  for (const d of working) {
    if (d.sport !== 'biegatak' || keptRunIds.has(d.id)) {
      dedupedRunWorking.push(d);
    }
  }
  working = dedupedRunWorking;

  for (const [trackId, cap] of Object.entries(constraints.trackCountOverrides) as Array<[TrainingTrackId, number]>) {
    if (typeof cap !== 'number') continue;
    const matching = working.filter((d) => d.trackId === trackId);
    if (matching.length > cap) {
      const locked = matching.filter((d) => d.lockedByInstruction);
      const unlocked = matching.filter((d) => !d.lockedByInstruction);
      const keepSet = new Set([...locked, ...unlocked].slice(0, cap).map((d) => d.id));
      working = working.filter((d) => d.trackId !== trackId || keepSet.has(d.id));
    }
  }

  for (const sport of ['biegatak', 'fieldwork', 'cruxlab'] as SportId[]) {
    const overrideCap = constraints.sportCountOverrides[sport];
    const dirCap = config.sportDirectives[sport]?.maxSessionsPerWeek ?? 0;
    const cap =
      typeof overrideCap === 'number'
        ? overrideCap
        : sport === 'fieldwork'
          ? Math.max(dirCap, working.filter((d) => d.sport === 'fieldwork' && d.lockedByInstruction).length)
          : dirCap;
    const matching = working.filter((d) => d.sport === sport);
    if (matching.length > cap) {
      const locked = matching.filter((d) => d.lockedByInstruction);
      const unlocked = matching.filter((d) => !d.lockedByInstruction);
      const keepSet = new Set([...locked, ...unlocked].slice(0, cap).map((d) => d.id));
      working = working.filter((d) => d.sport !== sport || keepSet.has(d.id));
    }
  }

  // 4. Enforce duration caps and injury/modality flags
  return working.map((d) => {
    let dur = d.durationMin;
    const dateCap = constraints.maxDurationByDate.get(d.date);
    const sportCap = constraints.maxDurationBySport[d.sport];
    const avail = availByDate.get(d.date);
    const wdCap = avail && !avail.anytime ? constraints.weekdayMaxDurationMin : undefined;
    for (const c of [dateCap, sportCap, wdCap]) {
      if (typeof c === 'number' && c > 0) dur = Math.min(dur, c);
    }
    if (d.slot === 'lunch') dur = Math.min(dur, LUNCH_MAX_MINUTES);

    const isRun = d.sport === 'biegatak';
    const isFw = d.sport === 'fieldwork';
    return {
      ...d,
      durationMin: Math.max(25, dur),
      ...(isRun && constraints.injuryAndModalityFlags.easyRunsOnly
        ? { sessionCategoryHint: 'easy_run', intensityHint: 'low' as const }
        : {}),
      ...(isFw && constraints.injuryAndModalityFlags.capLowerEccentric
        ? { capLowerEccentric: true }
        : {}),
      ...(isFw && constraints.injuryAndModalityFlags.suppressFingerboard
        ? { suppressFingerboard: true }
        : {}),
      ...(isFw && constraints.injuryAndModalityFlags.forceBodyweight
        ? { forceBodyweight: true }
        : {}),
    };
  });
}

interface Pass1AiResult {
  ok: boolean;
  summary?: string;
  appliedRules?: Array<{ source: 'revision' | 'instruction' | 'memory'; label: string }>;
  slotDirectives?: SlotDirective[];
  newMemories?: Array<{ category?: string; fact?: string }>;
  modelUsed?: string;
  latencyMs: number;
  error?: string;
}

export async function callDirectorPass1Ai(
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[],
  directorMemories: DirectorMemoryItem[],
  constraints: ParsedCalendarConstraints,
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  revisionContext?: {
    previousProposedSessions?: SztabSession[];
    revisionFeedback?: string;
    biegatakProfile?: BiegatakCoachProfile;
  },
): Promise<Pass1AiResult> {
  const t0 = Date.now();
  const provider = config.aiProvider;
  const key =
    provider === 'deepseek'
      ? apiKeys?.deepseek?.trim()
      : provider === 'gemini'
        ? apiKeys?.gemini?.trim()
        : '';
  if (!key) {
    return { ok: false, latencyMs: 0, error: `No ${provider} API key configured.` };
  }

  const tracks = resolveOrderedTracks(config);
  const system = `You are the SZTAB Head-Coach Director (Pass 1 Calendar & Load Planner).
Your ONLY job is to assign training slotDirectives onto the 7-day availability calendar. NEVER prescribe running paces, HR zones, or strength exercises (the specialist coaches do that in Pass 2).
Strict priority order:
1. Revision Feedback (highest)
2. Athlete Brief (directorPrompt)
3. Director Memory Bank (all active facts across coaches)
4. Ordered Tracks & Availability
Enforce 48h spacing between fingerboard + wall_climbing, 36-48h spacing between key running and runner_strength, NEVER schedule on blockedDates, and NEVER exceed maxSessionsPerWeek or biegatakLimits.maxRunsPerWeek.
Return ONLY JSON:
{
  "summary": "1-2 concise sentences",
  "appliedRules": [{ "source": "revision|instruction|memory", "label": "rule applied" }],
  "newMemories": [{ "category": "schedule|injury|equipment|preference|goal", "fact": "optional durable fact" }],
  "slotDirectives": [
    {
      "trackId": "running|fingerboard|wall_climbing|climbing_strength|runner_strength|calisthenics|handstands|mobility",
      "sport": "biegatak|fieldwork|cruxlab",
      "date": "YYYY-MM-DD",
      "slot": "lunch|evening|anytime",
      "durationMin": 50,
      "sessionCategoryHint": "optional e.g. easy_run|threshold|long_run|endurance_arc",
      "intensityHint": "optional low|moderate|high",
      "lockedByInstruction": false,
      "forceBodyweight": false,
      "rationale": "1 concise sentence"
    }
  ]
}`;

  const btProfile = revisionContext?.biegatakProfile;
  const maxRunsPerWeek =
    constraints.sportCountOverrides.biegatak ??
    Math.min(
      config.sportDirectives.biegatak.maxSessionsPerWeek,
      btProfile?.schedule?.runsPerWeek ?? 99,
    );
  const user = JSON.stringify({
    weekStartIso: config.weekStartIso,
    maxSessionsPerDay: resolveMaxSessionsPerDay(config),
    biegatakLimits: {
      maxRunsPerWeek,
      weeklyKmCap: constraints.weeklyKmCapOverride ?? btProfile?.abilities?.weeklyKmCap,
      maxLongRunKm: btProfile?.abilities?.maxLongRunKm,
      restDays: btProfile?.schedule?.restDays,
    },
    availability: config.availability,
    busyBlocks,
    orderedTracks: tracks,
    directorPrompt: config.directorPrompt?.trim() || undefined,
    revisionFeedback: revisionContext?.revisionFeedback?.trim() || undefined,
    previousProposedSessions: revisionContext?.previousProposedSessions?.map((s) => ({
      id: s.id,
      sport: s.sport,
      trackId: s.trackId,
      date: s.date,
      slot: s.slot,
      durationMin: s.durationMin,
      category: s.category,
      title: s.title,
    })),
    directorMemoryBank: rankAndSelectMemories(directorMemories).map((m) => ({
      source: m.source,
      category: m.category,
      fact: m.fact,
      pinned: Boolean(m.pinned),
    })),
    parsedConstraints: {
      blockedDates: [...constraints.blockedDates],
      pinnedAssignments: constraints.pinnedAssignments,
      sportCountOverrides: constraints.sportCountOverrides,
      trackCountOverrides: constraints.trackCountOverrides,
      injuryAndModalityFlags: constraints.injuryAndModalityFlags,
      appliedRules: constraints.appliedRules,
    },
  });

  try {
    let rawText = '';
    const model =
      provider === 'deepseek'
        ? config.aiModel?.includes('deepseek')
          ? config.aiModel
          : 'deepseek-chat'
        : config.aiModel?.includes('gemini')
          ? config.aiModel
          : 'gemini-2.5-flash';

    if (provider === 'deepseek') {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: resolveDeepSeekMaxTokens(model),
      };
      if (!model.includes('reasoner')) {
        body.response_format = { type: 'json_object' };
        body.temperature = 0.2;
      }
      const res = await fetchImpl('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) {
        return { ok: false, modelUsed: model, latencyMs: Date.now() - t0, error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawText = json.choices?.[0]?.message?.content ?? '';
    } else {
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.2 },
          }),
          signal: AbortSignal.timeout(60_000),
        },
      );
      if (!res.ok) {
        return { ok: false, modelUsed: model, latencyMs: Date.now() - t0, error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const parsed = extractJsonObject(rawText) as {
      summary?: string;
      appliedRules?: Array<{ source?: string; label?: string }>;
      newMemories?: Array<{ category?: string; fact?: string }>;
      slotDirectives?: Array<Record<string, any>>;
    } | null;

    if (!parsed || !Array.isArray(parsed.slotDirectives) || parsed.slotDirectives.length === 0) {
      return { ok: false, modelUsed: model, latencyMs: Date.now() - t0, error: 'Invalid Pass-1 slotDirectives JSON' };
    }

    const validDates = new Set(config.availability.map((a) => a.date));
    const slotDirectives: SlotDirective[] = parsed.slotDirectives
      .filter((d) => d && validDates.has(String(d.date)) && d.trackId && d.sport)
      .map((d, idx) => {
        const slot: TimeSlot =
          d.slot === 'lunch' || d.slot === 'evening' || d.slot === 'anytime' ? d.slot : 'evening';
        const sport: SportId =
          d.sport === 'biegatak' || d.sport === 'fieldwork' || d.sport === 'cruxlab' ? d.sport : 'biegatak';
        const trackId = String(d.trackId) as TrainingTrackId;
        return {
          id: `slot-ai-${trackId}-${d.date}-${idx}`,
          trackId,
          sport,
          rank: idx + 1,
          date: String(d.date),
          slot,
          startTime: defaultStartTimeForSlot(slot),
          durationMin: Math.max(25, Math.min(150, Math.round(Number(d.durationMin) || 50))),
          priorityTier: config.sportDirectives[sport]?.priorityTier === 'excluded'
            ? 'maintenance'
            : config.sportDirectives[sport]?.priorityTier ?? 'secondary_build',
          ...(trackId === 'fingerboard'
            ? { fieldworkPlanId: 'climb' as const, fieldworkClimbFocus: 'fingers' as const }
            : trackId === 'climbing_strength'
              ? { fieldworkPlanId: 'climb' as const, fieldworkClimbFocus: 'full' as const }
              : trackId === 'runner_strength'
                ? { fieldworkPlanId: 'run' as const }
                : trackId === 'handstands'
                  ? { fieldworkPlanId: 'hands' as const }
                  : sport === 'fieldwork'
                    ? { fieldworkPlanId: 'cali' as const }
                    : {}),
          ...(d.sessionCategoryHint ? { sessionCategoryHint: String(d.sessionCategoryHint) } : {}),
          ...(d.intensityHint === 'low' || d.intensityHint === 'moderate' || d.intensityHint === 'high'
            ? { intensityHint: d.intensityHint }
            : {}),
          ...(d.lockedByInstruction ? { lockedByInstruction: true } : {}),
          ...(d.forceBodyweight ? { forceBodyweight: true } : {}),
          rationale: String(d.rationale || 'AI Pass-1 slot directive'),
        };
      });

    if (slotDirectives.length === 0) {
      return { ok: false, modelUsed: model, latencyMs: Date.now() - t0, error: 'No valid dates in Pass-1 slotDirectives' };
    }

    return {
      ok: true,
      summary: parsed.summary,
      appliedRules: Array.isArray(parsed.appliedRules)
        ? parsed.appliedRules
            .filter((r) => r?.label)
            .map((r) => ({
              source:
                r.source === 'revision' || r.source === 'instruction' || r.source === 'memory'
                  ? r.source
                  : 'instruction',
              label: String(r.label),
            }))
        : undefined,
      slotDirectives,
      newMemories: parsed.newMemories,
      modelUsed: model,
      latencyMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      error: err instanceof Error ? err.message : 'Pass-1 AI error',
    };
  }
}

export function allocateSlotDirectives(
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[] = [],
  constraints?: ParsedCalendarConstraints,
): { directives: SlotDirective[]; notes: string[] } {
  const tracks = resolveOrderedTracks(config).filter(
    (t) => t.enabled && t.targetSessionsPerWeek > 0 && t.maxHoursPerWeek > 0,
  );
  const directives: SlotDirective[] = [];
  const notes: string[] = [];
  const pseudoScheduled: SztabSession[] = [];
  const fingerDates: string[] = [];
  const keyRunDates: string[] = [];

  for (const track of tracks) {
    const sportDir = config.sportDirectives[track.sport];
    if (!sportDir?.included || sportDir.priorityTier === 'excluded') continue;

    const avgDur = Math.max(
      25,
      Math.min(
        120,
        Math.round((track.maxHoursPerWeek * 60) / Math.max(1, track.targetSessionsPerWeek)),
      ),
    );
    const tier = tierForRank(track.rank, sportDir.priorityTier);
    const isFingerTrack = track.trackId === 'fingerboard' || track.trackId === 'wall_climbing';
    const isLegTrack = track.trackId === 'runner_strength' || track.trackId === 'calisthenics';

    const preferredOffsetsByTrack: number[] =
      track.trackId === 'running'
        ? [1, 3, 6, 4, 0, 2, 5]
        : track.trackId === 'wall_climbing'
          ? [0, 3, 5, 2, 4, 1, 6]
          : track.trackId === 'fingerboard'
            ? [0, 3, 2, 5, 1, 4, 6]
            : [1, 4, 2, 5, 0, 3, 6];

    const preferredSlots: TimeSlot[] =
      track.trackId === 'running'
        ? ['lunch', 'anytime', 'evening']
        : track.trackId === 'wall_climbing'
          ? ['evening', 'anytime', 'lunch']
          : ['evening', 'lunch', 'anytime'];

    let placedCount = 0;
    for (let i = 0; i < track.targetSessionsPerWeek; i++) {
      const avoidDates = new Set<string>([
        ...(constraints?.blockedDates ?? []),
        ...(constraints?.blockedSportDates?.get(track.sport) ?? []),
        ...(constraints?.blockedTrackDates?.get(track.trackId) ?? []),
      ]);
      for (const sd of directives) {
        if (sd.trackId === track.trackId) avoidDates.add(sd.date);
      }
      if (constraints?.allowedOnlyDates && constraints.allowedOnlyDates.size > 0) {
        for (const a of config.availability) {
          if (!constraints.allowedOnlyDates.has(a.date)) avoidDates.add(a.date);
        }
      }

      // Enforce 48h finger/pulley budget across fingerboard + wall_climbing
      if (isFingerTrack && fingerDates.length > 0) {
        for (const avail of config.availability) {
          if (fingerDates.some((fd) => daysBetweenIso(avail.date, fd) < 2)) {
            avoidDates.add(avail.date);
          }
        }
      }

      // Enforce 36-48h eccentric-leg budget across key running + runner_strength
      if (track.trackId === 'runner_strength' && keyRunDates.length > 0) {
        for (const avail of config.availability) {
          if (keyRunDates.some((rd) => daysBetweenIso(avail.date, rd) === 1)) {
            avoidDates.add(avail.date);
          }
        }
      }

      const desiredDuration =
        track.trackId === 'running' && i === track.targetSessionsPerWeek - 1 && track.targetSessionsPerWeek >= 2
          ? Math.min(110, Math.round(avgDur * 1.35))
          : avgDur;

      let placement = findBestPlacement(config, pseudoScheduled, busyBlocks, {
        preferredDayOffsets: preferredOffsetsByTrack,
        preferredSlots,
        desiredDurationMin: desiredDuration,
        avoidDates,
        avoidSameSportOnDay: track.sport,
      });

      // Relax finger/leg avoidance only if calendar has no remaining open day
      if (!placement && avoidDates.size > 0) {
        const strictTrackDates = new Set(
          directives.filter((sd) => sd.trackId === track.trackId).map((sd) => sd.date),
        );
        placement = findBestPlacement(config, pseudoScheduled, busyBlocks, {
          preferredDayOffsets: preferredOffsetsByTrack,
          preferredSlots,
          desiredDurationMin: desiredDuration,
          avoidDates: strictTrackDates,
          avoidSameSportOnDay: track.sport,
        });
      }

      if (!placement) continue;

      const nearKeyRun = keyRunDates.some((rd) => daysBetweenIso(placement!.date, rd) <= 1);
      const nearFinger = fingerDates.some((fd) => daysBetweenIso(placement!.date, fd) < 2);
      const capLowerEccentric =
        (isLegTrack || track.trackId === 'climbing_strength' || track.trackId === 'handstands') &&
        nearKeyRun;
      const suppressFingerboard =
        track.sport === 'fieldwork' &&
        track.trackId !== 'fingerboard' &&
        (nearFinger || !config.sportDirectives.cruxlab.included);

      const directive: SlotDirective = {
        id: `slot-${track.trackId}-${placement.date}-${placedCount}`,
        trackId: track.trackId,
        sport: track.sport,
        rank: track.rank,
        date: placement.date,
        slot: placement.slot,
        startTime: placement.startTime,
        durationMin: placement.durationMin,
        priorityTier: tier,
        ...(track.fieldworkPlanId ? { fieldworkPlanId: track.fieldworkPlanId } : {}),
        ...(track.fieldworkClimbFocus ? { fieldworkClimbFocus: track.fieldworkClimbFocus } : {}),
        ...(capLowerEccentric ? { capLowerEccentric: true } : {}),
        ...(suppressFingerboard ? { suppressFingerboard: true } : {}),
        rationale: `Rank #${track.rank} ${track.trackId.replace(/_/g, ' ')} slot on ${placement.date} (${placement.slot})${capLowerEccentric ? ' [lower eccentric capped near key run]' : ''}.`,
      };

      directives.push(directive);
      placedCount += 1;

      if (isFingerTrack) fingerDates.push(placement.date);
      if (track.trackId === 'running' && (i === 0 || i === track.targetSessionsPerWeek - 1)) {
        keyRunDates.push(placement.date);
      }

      pseudoScheduled.push({
        id: directive.id,
        sport: track.sport,
        trackId: track.trackId,
        date: placement.date,
        slot: placement.slot,
        startTime: placement.startTime,
        durationMin: placement.durationMin,
        title: track.trackId,
        category: track.trackId,
        intensity: 'moderate',
        rpe: 5,
        systemLoad: {
          aerobic_cardio: 20,
          muscular_eccentric: capLowerEccentric ? 10 : 25,
          tendon_pulley: isFingerTrack ? 30 : 5,
          cns_metabolic: 20,
          totalTss: 40,
        },
        rationale: directive.rationale,
        priorityTier: tier,
        deepLink: '',
        syncStatus: 'staged',
      });
    }

    // Rebalance placed slot durations for this track to match track.maxHoursPerWeek * 60
    const trackDirectives = directives.filter((d) => d.trackId === track.trackId);
    if (trackDirectives.length > 0 && track.maxHoursPerWeek > 0) {
      const targetTotalMin = Math.round(track.maxHoursPerWeek * 60);
      let currentTotalMin = trackDirectives.reduce((sum, d) => sum + d.durationMin, 0);
      let diff = targetTotalMin - currentTotalMin;
      let guard = 0;
      while (Math.abs(diff) >= 5 && guard < 24) {
        guard += 1;
        let changed = false;
        for (const d of trackDirectives) {
          if (Math.abs(diff) < 5) break;
          const cap = d.slot === 'lunch' ? LUNCH_MAX_MINUTES : 150;
          const floor = 25;
          if (diff > 0 && d.durationMin < cap) {
            const add = Math.min(diff, cap - d.durationMin);
            d.durationMin += add;
            diff -= add;
            changed = true;
          } else if (diff < 0 && d.durationMin > floor) {
            const sub = Math.min(-diff, d.durationMin - floor);
            d.durationMin -= sub;
            diff += sub;
            changed = true;
          }
        }
        if (!changed) break;
      }
    }

    notes.push(`Rank #${track.rank} ${track.trackId}: ${placedCount}/${track.targetSessionsPerWeek} slot(s)`);
  }

  const finalDirectives = enforceCalendarConstraintsOnDirectives(
    directives,
    config,
    busyBlocks,
    constraints,
  );
  return { directives: finalDirectives, notes };
}

export async function runDirectorRoundTable(
  config: OrchestrationConfig,
  currentSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[] = [],
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  options?: {
    previousProposedSessions?: SztabSession[];
    revisionFeedback?: string;
    directorMemories?: DirectorMemoryItem[];
    biegatakSchedule?: { restDays?: string[]; standingRules?: string[]; runsPerWeek?: number } | null;
  },
): Promise<OrchestrationProposal> {
  const now = () => new Date().toISOString();
  const trace: NegotiationTurn[] = [];

  const directorMemories = rankAndSelectMemories(options?.directorMemories ?? []);
  const keyMemoryHints = directorMemories
    .filter((m) => m.pinned || m.category === 'injury' || m.source === 'athlete')
    .slice(0, 6)
    .map((m) => `[${m.source}/${m.category}] ${m.fact}`);

  const biegatakCtx = await loadBiegatakMemoryAndProfile(fetchImpl).catch(() => null);
  const resolvedBiegatakSchedule =
    options?.biegatakSchedule ??
    (biegatakCtx?.profile?.schedule
      ? {
          restDays: biegatakCtx.profile.schedule.restDays,
          standingRules: biegatakCtx.profile.schedule.standingRules,
          runsPerWeek: biegatakCtx.profile.schedule.runsPerWeek,
        }
      : null);

  const revisionFeedback = options?.revisionFeedback?.trim() || '';
  const constraints = parseCalendarConstraints({
    config,
    revisionFeedback,
    directorMemories,
    previousProposedSessions: options?.previousProposedSessions,
    biegatakSchedule: resolvedBiegatakSchedule,
  });

  const effectiveRunningCap =
    constraints.sportCountOverrides.biegatak ??
    Math.min(
      config.sportDirectives.biegatak.maxSessionsPerWeek,
      biegatakCtx?.profile?.schedule?.runsPerWeek ?? 99,
    );

  const combinedPrompt = [
    config.directorPrompt?.trim(),
    revisionFeedback ? `Revision feedback: ${revisionFeedback}` : '',
    keyMemoryHints.length > 0 ? `Director Memory Bank: ${keyMemoryHints.join('; ')}` : '',
  ]
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join('\n');
  const effectiveMaxPerDay =
    constraints.maxSessionsPerDayOverride ?? resolveMaxSessionsPerDay(config);
  const effectiveConfig: OrchestrationConfig = {
    ...config,
    sportDirectives: {
      ...config.sportDirectives,
      biegatak: {
        ...config.sportDirectives.biegatak,
        maxSessionsPerWeek: effectiveRunningCap,
      },
    },
    ...(Array.isArray(config.orderedTracks)
      ? {
          orderedTracks: config.orderedTracks.map((t) =>
            t.trackId === 'running'
              ? { ...t, targetSessionsPerWeek: Math.min(t.targetSessionsPerWeek, effectiveRunningCap) }
              : t,
          ),
        }
      : {}),
    maxSessionsPerDay: effectiveMaxPerDay,
    doubleDayAllowed: effectiveMaxPerDay >= 2,
    ...(combinedPrompt ? { directorPrompt: combinedPrompt } : {}),
  };

  const briefNote = effectiveConfig.directorPrompt?.trim()
    ? ` Athlete brief: "${effectiveConfig.directorPrompt.trim()}".`
    : '';
  trace.push({
    id: 'turn-0-director',
    round: 1,
    speaker: 'director',
    speakerLabel: 'Head-Coach Director',
    stance: 'propose',
    message: `Opening Round-Table for week ${effectiveConfig.weekStartIso}. Targets: BiegaTak=${effectiveConfig.sportDirectives.biegatak.maxSessionsPerWeek}x/${effectiveConfig.sportDirectives.biegatak.maxHoursPerWeek}h (${effectiveConfig.sportDirectives.biegatak.priorityTier}), Fieldwork=${effectiveConfig.sportDirectives.fieldwork.maxSessionsPerWeek}x/${effectiveConfig.sportDirectives.fieldwork.maxHoursPerWeek}h (${effectiveConfig.fieldworkSubFocus}), CruxLab=${effectiveConfig.sportDirectives.cruxlab.maxSessionsPerWeek}x/${effectiveConfig.sportDirectives.cruxlab.maxHoursPerWeek}h (${effectiveConfig.sportDirectives.cruxlab.priorityTier}).${briefNote}`,
    timestamp: now(),
  });

  if (revisionFeedback) {
    trace.push({
      id: 'turn-0-revision-feedback',
      round: 1,
      speaker: 'director',
      speakerLabel: 'Athlete Feedback -> Director',
      stance: 'challenge',
      message: `Revising proposed plan per athlete feedback: "${revisionFeedback}"`,
      timestamp: now(),
    });
  }

  // Pass 1: AI Director Pass-1 Calendar Planner (when keyed) + Hard Constraint Validator
  const hasProviderKey =
    effectiveConfig.aiProvider === 'deepseek'
      ? Boolean(apiKeys?.deepseek?.trim())
      : effectiveConfig.aiProvider === 'gemini'
        ? Boolean(apiKeys?.gemini?.trim())
        : false;

  let pass1Directives: SlotDirective[];
  let pass1Notes: string[] = [];
  let pass1AiUsed = false;
  let pass1AiModel: string | undefined;
  let pass1AiLatencyMs: number | undefined;
  let pass1AiSummary: string | undefined;
  let pass1AiFallbackReason: string | undefined =
    (effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') && !hasProviderKey
      ? `No ${effectiveConfig.aiProvider === 'deepseek' ? 'DeepSeek' : 'Gemini'} API key configured.`
      : undefined;
  let aiNewMemories: Array<{ category?: string; fact?: string }> = [];

  if ((effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') && hasProviderKey) {
    const pass1Ai = await callDirectorPass1Ai(
      effectiveConfig,
      busyBlocks,
      directorMemories,
      constraints,
      apiKeys,
      fetchImpl,
      {
        previousProposedSessions: options?.previousProposedSessions,
        revisionFeedback: revisionFeedback || undefined,
        biegatakProfile: biegatakCtx?.profile,
      },
    );
    pass1AiLatencyMs = pass1Ai.latencyMs;
    pass1AiModel = pass1Ai.modelUsed;
    if (pass1Ai.ok && pass1Ai.slotDirectives?.length) {
      pass1Directives = enforceCalendarConstraintsOnDirectives(
        pass1Ai.slotDirectives,
        effectiveConfig,
        busyBlocks,
        constraints,
      );
      pass1AiUsed = true;
      pass1AiSummary = pass1Ai.summary;
      if (Array.isArray(pass1Ai.newMemories)) aiNewMemories = pass1Ai.newMemories;
      pass1Notes = [`AI Pass-1 (${pass1Ai.modelUsed}) allocated ${pass1Directives.length} slots`];
    } else {
      pass1AiFallbackReason = pass1Ai.error;
      const det = allocateSlotDirectives(effectiveConfig, busyBlocks, constraints);
      pass1Directives = det.directives;
      pass1Notes = det.notes;
    }
  } else {
    const det = allocateSlotDirectives(effectiveConfig, busyBlocks, constraints);
    pass1Directives = det.directives;
    pass1Notes = det.notes;
  }

  const runningDirectives = pass1Directives.filter((d) => d.sport === 'biegatak');
  const fieldworkDirectives = pass1Directives.filter((d) => d.sport === 'fieldwork');
  const cruxlabDirectives = pass1Directives.filter((d) => d.sport === 'cruxlab');
  const peerFingerDates = fieldworkDirectives
    .filter((d) => d.trackId === 'fingerboard')
    .map((d) => d.date);

  trace.push({
    id: 'turn-1-pass1-slots',
    round: 1,
    speaker: 'director',
    speakerLabel: pass1AiUsed ? `Head-Coach Director (Pass 1 · ${pass1AiModel})` : 'Head-Coach Director (Pass 1)',
    stance: 'propose',
    message: `Allocated ${pass1Directives.length} priority-ordered slot directives (${pass1Notes.join(' · ')}) with 48h finger & 36-48h leg budgets.${constraints.appliedRules.length > 0 ? ` Applied ${constraints.appliedRules.length} rule(s).` : ''}`,
    timestamp: now(),
  });

  // Pass 2: Specialist Delegation (never overwrite specialist paces or exercises!)
  const biegatakRes = await proposeBiegatakSessions(
    effectiveConfig,
    [],
    busyBlocks,
    apiKeys,
    fetchImpl,
    runningDirectives,
    directorMemories,
    constraints.weeklyKmCapOverride,
  );
  trace.push({
    id: 'turn-1-biegatak',
    round: 1,
    speaker: 'biegatak',
    speakerLabel: 'BiegaTak Run Coach',
    stance: 'propose',
    message: biegatakRes.note,
    affectedSessionIds: biegatakRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  const cruxlabRes = await proposeCruxlabSessions(
    effectiveConfig,
    biegatakRes.sessions,
    busyBlocks,
    apiKeys,
    fetchImpl,
    cruxlabDirectives,
    peerFingerDates,
    directorMemories,
  );
  trace.push({
    id: 'turn-1-cruxlab',
    round: 1,
    speaker: 'cruxlab',
    speakerLabel: 'CruxLab Climb Coach',
    stance: 'propose',
    message: cruxlabRes.note,
    affectedSessionIds: cruxlabRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  const fieldworkRes = await proposeFieldworkSessions(
    effectiveConfig,
    [...biegatakRes.sessions, ...cruxlabRes.sessions],
    busyBlocks,
    apiKeys,
    fetchImpl,
    fieldworkDirectives,
    directorMemories,
  );
  trace.push({
    id: 'turn-1-fieldwork',
    round: 1,
    speaker: 'fieldwork',
    speakerLabel: 'Fieldwork Strength Coach',
    stance: 'propose',
    message: fieldworkRes.note,
    affectedSessionIds: fieldworkRes.sessions.map((s) => s.id),
    timestamp: now(),
  });

  let combined: SztabSession[] = enforcePlanConstraints(
    [...biegatakRes.sessions, ...cruxlabRes.sessions, ...fieldworkRes.sessions],
    effectiveConfig,
    busyBlocks,
    constraints,
  );

  // Enforce BiegaTak weeklyKmCap & maxLongRunKm after enforcePlanConstraints so
  // rebalanceSportTargetVolume can never push running km above the athlete's cap
  if (biegatakCtx?.profile || constraints.weeklyKmCapOverride !== undefined) {
    const btOnly = combined.filter((s) => s.sport === 'biegatak');
    const others = combined.filter((s) => s.sport !== 'biegatak');
    const cappedBt = enforceBiegatakWeeklyVolumeCap(
      btOnly,
      biegatakCtx?.profile ?? {
        physiology: { lthr: 170, easyHrCapPctLthr: 86, thresholdPaceMps: 3.15 },
      },
      constraints.weeklyKmCapOverride,
    );
    combined = [...cappedBt.sessions, ...others];
  }

  // Pass 3: Verify combined system loads and causal edges without mutating domain paces or exercises
  let edges = analyzeCausalEdges(combined);
  const critical = edges.filter((e) => e.severity === 'critical');

  if (critical.length > 0) {
    for (const edge of critical) {
      const source = combined.find((s) => s.id === edge.sourceSessionId);
      const target = combined.find((s) => s.id === edge.targetSessionId);
      if (!target) continue;

      // Never move a lockedByInstruction session off its pinned date
      const movable = !target.lockedByInstruction
        ? target
        : source && !source.lockedByInstruction
          ? source
          : null;

      if (!movable) {
        trace.push({
          id: `turn-2-modulate-locked-${edge.id}`,
          round: 2,
          speaker: 'director',
          speakerLabel: 'Head-Coach Director',
          stance: 'challenge',
          message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Both sessions are pinned by instruction — lowering intensity/load on "${target.title}" to protect recovery.`,
          affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
          timestamp: now(),
        });
        combined = combined.map((s) =>
          s.id === target.id
            ? modulateSessionLoad(s, 0.72, `Cleared ${edge.ruleId} while honoring pinned dates`)
            : s,
        );
        continue;
      }

      const others = combined.filter((s) => s.id !== movable.id);
      const currentDayIdx = effectiveConfig.availability.findIndex((a) => a.date === movable.date);
      const avoidDates = new Set<string>([
        movable.date,
        ...constraints.blockedDates,
        ...(constraints.blockedSportDates.get(movable.sport) ?? []),
      ]);
      const placement = findBestPlacement(effectiveConfig, others, busyBlocks, {
        preferredDayOffsets: [
          (currentDayIdx + 1) % 7,
          (currentDayIdx + 2) % 7,
          (currentDayIdx + 6) % 7,
        ],
        preferredSlots: [movable.slot],
        desiredDurationMin: movable.durationMin,
        avoidDates,
        avoidSameSportOnDay: movable.sport,
      });

      if (placement) {
        trace.push({
          id: `turn-2-challenge-${edge.id}`,
          round: 2,
          speaker: 'director',
          speakerLabel: 'Head-Coach Director',
          stance: 'challenge',
          message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Moving "${movable.title}" to ${placement.date} (${placement.slot.toUpperCase()} ${placement.startTime}).`,
          affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
          timestamp: now(),
        });

        combined = combined.map((s) =>
          s.id === movable.id
            ? {
                ...s,
                date: placement.date,
                slot: placement.slot,
                startTime: placement.startTime,
                durationMin: placement.durationMin,
                rationale: `${s.rationale} [Director moved to ${placement.date} to clear ${edge.ruleId}]`,
              }
            : s,
        );
      } else {
        trace.push({
          id: `turn-2-modulate-${edge.id}`,
          round: 2,
          speaker: 'director',
          speakerLabel: 'Head-Coach Director',
          stance: 'challenge',
          message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Keeping target duration on "${movable.title}" and lowering intensity/load to protect recovery.`,
          affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
          timestamp: now(),
        });
        combined = combined.map((s) =>
          s.id === movable.id
            ? modulateSessionLoad(s, 0.72, `Cleared ${edge.ruleId} without cutting volume`)
            : s,
        );
      }
    }
    edges = analyzeCausalEdges(combined);
  }

  const busyConflicts = findBusyConflicts(combined, busyBlocks);
  if (busyConflicts.length > 0) {
    for (const { session, busyBlock } of busyConflicts) {
      const avail = config.availability.find((a) => a.date === session.date);
      const openSlots = getOpenSlotsForDay(avail);
      const nextSlot: TimeSlot =
        openSlots.find((sl) => sl !== session.slot) ??
        (session.slot === 'lunch' ? 'evening' : 'lunch');
      const nextStart = defaultStartTimeForSlot(nextSlot);
      trace.push({
        id: `turn-2-gcal-${session.id}`,
        round: 2,
        speaker: 'director',
        speakerLabel: 'Head-Coach Director',
        stance: 'challenge',
        message: `"${session.title}" overlaps Google Calendar "${busyBlock.summary}" (${busyBlock.startTime}-${busyBlock.endTime}). Shifting to ${nextSlot.toUpperCase()} (${nextStart}).`,
        affectedSessionIds: [session.id],
        timestamp: now(),
      });
      combined = combined.map((s) =>
        s.id === session.id
          ? {
              ...s,
              slot: nextSlot,
              startTime: nextStart,
              durationMin:
                nextSlot === 'lunch' ? Math.min(s.durationMin, LUNCH_MAX_MINUTES) : s.durationMin,
            }
          : s,
      );
    }
    edges = analyzeCausalEdges(combined);
  }

  // Pass 3 Summary & Extracted Memory Candidates (never overwrite specialist paces/exercises)
  const aiUsed =
    (effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') &&
    hasProviderKey &&
    (pass1AiUsed || biegatakRes.harnessUsed === 'biegatak-coach-harness');
  const aiModelUsed = aiUsed ? pass1AiModel ?? effectiveConfig.aiModel : undefined;
  const aiLatencyMs = pass1AiLatencyMs;
  const aiFallbackReason = !aiUsed ? pass1AiFallbackReason : undefined;
  const aiSummary = pass1AiSummary;
  const extractedMemories: DirectorMemoryItem[] = extractDeterministicMemories(
    [config.directorPrompt, revisionFeedback].filter(Boolean).join('. '),
    directorMemories,
  );
  for (const rawMem of aiNewMemories.slice(0, 3)) {
    const fact = typeof rawMem?.fact === 'string' ? rawMem.fact.trim() : '';
    if (!fact) continue;
    if (
      directorMemories.some((m) => m.fact.trim().toLowerCase() === fact.toLowerCase()) ||
      extractedMemories.some((m) => m.fact.trim().toLowerCase() === fact.toLowerCase())
    ) {
      continue;
    }
    extractedMemories.push({
      id: `mem-ai-${Date.now().toString(36)}-${extractedMemories.length}`,
      source: 'director',
      category: (rawMem.category as DirectorMemoryCategory) || 'preference',
      fact,
      pinned: true,
      createdAt: now(),
      updatedAt: now(),
    });
  }

  // Final Sign-Off
  const remainingCritical = edges.filter((e) => e.severity === 'critical').length;
  const totalHours =
    Math.round((combined.reduce((sum, s) => sum + s.durationMin, 0) / 60) * 10) / 10;

  const activeSportNames = (['biegatak', 'fieldwork', 'cruxlab'] as SportId[])
    .filter((sp) => combined.some((s) => s.sport === sp))
    .map((sp) => (sp === 'biegatak' ? 'BiegaTak' : sp === 'fieldwork' ? 'Fieldwork' : 'CruxLab'));

  const baseSummary = `Orchestrated ${combined.length} sessions (${totalHours}h total) across ${
    activeSportNames.join(' + ') || '0 sports'
  } with ${remainingCritical} critical interference(s).`;

  const summary = aiSummary || baseSummary;

  trace.push({
    id: 'turn-3-approve',
    round: 3,
    speaker: 'director',
    speakerLabel: aiUsed ? `Head-Coach Director (${aiModelUsed})` : 'Head-Coach Director',
    stance: 'approve',
    message: summary,
    timestamp: now(),
  });

  return {
    proposedSessions: combined,
    negotiationTrace: trace,
    diff: computePlanDiff(currentSessions, combined),
    edges,
    summary,
    generatedAt: now(),
    modeUsed: biegatakRes.usedLiveApi ? 'live_biegatak' : config.aiProvider,
    aiUsed,
    aiModelUsed,
    aiLatencyMs,
    aiFallbackReason,
    ...(extractedMemories.length > 0 ? { extractedMemories } : {}),
    ...(constraints.appliedRules.length > 0 ? { appliedMemoriesAndRules: constraints.appliedRules } : {}),
  };
}
