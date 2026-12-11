import { analyzeCausalEdges, findBusyConflicts } from '../engine/interference.ts';
import {
  defaultStartTimeForSlot,
  enforcePlanConstraints,
  findBestPlacement,
  getOpenSlotsForDay,
  LUNCH_MAX_MINUTES,
  modulateSessionLoad,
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
import { proposeBiegatakSessions } from './biegatakAdapter.ts';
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
    const m = sentence.match(/^(?:please\s+)?(?:remember(?:\s+that)?|don'?t\s+forget(?:\s+that)?|always|never)\b[:,]?\s*(.+)$/i);
    if (!m) continue;
    const fact = (/^(always|never)\b/i.test(sentence) ? sentence : m[1]).trim();
    if (fact.length < 6 || existingFacts.has(fact.toLowerCase())) continue;
    existingFacts.add(fact.toLowerCase());
    const cat: DirectorMemoryCategory = /pain|injur|tendon|achilles|knee|pulley|sore|hamstring/i.test(fact)
      ? 'injury'
      : /mon|tue|wed|thu|fri|sat|sun|lunch|evening|morning|holiday|travel/i.test(fact)
        ? 'schedule'
        : /goal|race|marathon|comp/i.test(fact)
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
    if (out.length >= 3) break;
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
export function allocateSlotDirectives(
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[] = [],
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
      const avoidDates = new Set<string>();
      for (const sd of directives) {
        if (sd.trackId === track.trackId) avoidDates.add(sd.date);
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

  return { directives, notes };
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
  },
): Promise<OrchestrationProposal> {
  const now = () => new Date().toISOString();
  const trace: NegotiationTurn[] = [];

  const directorMemories = options?.directorMemories ?? [];
  const keyMemoryHints = rankAndSelectMemories(directorMemories)
    .filter((m) => m.pinned || m.category === 'injury' || m.source === 'athlete')
    .slice(0, 6)
    .map((m) => `[${m.source}/${m.category}] ${m.fact}`);

  const revisionFeedback = options?.revisionFeedback?.trim() || '';
  const combinedPrompt = [
    config.directorPrompt?.trim(),
    revisionFeedback ? `Revision feedback: ${revisionFeedback}` : '',
    keyMemoryHints.length > 0 ? `Director Memory Bank: ${keyMemoryHints.join('; ')}` : '',
  ]
    .filter(Boolean)
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join('\n');
  const effectiveConfig: OrchestrationConfig = combinedPrompt
    ? { ...config, directorPrompt: combinedPrompt }
    : config;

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

  // Pass 1: SZTAB Coordinator Calendar & Load Allocation (Slot Directives ONLY)
  const pass1 = allocateSlotDirectives(effectiveConfig, busyBlocks);
  const runningDirectives = pass1.directives.filter((d) => d.sport === 'biegatak');
  const fieldworkDirectives = pass1.directives.filter((d) => d.sport === 'fieldwork');
  const cruxlabDirectives = pass1.directives.filter((d) => d.sport === 'cruxlab');
  const peerFingerDates = fieldworkDirectives
    .filter((d) => d.trackId === 'fingerboard')
    .map((d) => d.date);

  trace.push({
    id: 'turn-1-pass1-slots',
    round: 1,
    speaker: 'director',
    speakerLabel: 'Head-Coach Director (Pass 1)',
    stance: 'propose',
    message: `Allocated ${pass1.directives.length} priority-ordered slot directives (${pass1.notes.join(' · ')}) with 48h finger & 36-48h leg budgets.`,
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
  );

  // Pass 3: Verify combined system loads and causal edges without mutating domain paces or exercises
  let edges = analyzeCausalEdges(combined);
  const critical = edges.filter((e) => e.severity === 'critical');

  if (critical.length > 0) {
    for (const edge of critical) {
      const target = combined.find((s) => s.id === edge.targetSessionId);
      if (!target) continue;

      const others = combined.filter((s) => s.id !== target.id);
      const currentDayIdx = effectiveConfig.availability.findIndex((a) => a.date === target.date);
      const avoidDates = new Set<string>([target.date]);
      const placement = findBestPlacement(effectiveConfig, others, busyBlocks, {
        preferredDayOffsets: [
          (currentDayIdx + 1) % 7,
          (currentDayIdx + 2) % 7,
          (currentDayIdx + 6) % 7,
        ],
        preferredSlots: [target.slot],
        desiredDurationMin: target.durationMin,
        avoidDates,
        avoidSameSportOnDay: target.sport,
      });

      if (placement) {
        trace.push({
          id: `turn-2-challenge-${edge.id}`,
          round: 2,
          speaker: 'director',
          speakerLabel: 'Head-Coach Director',
          stance: 'challenge',
          message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Moving "${target.title}" to ${placement.date} (${placement.slot.toUpperCase()} ${placement.startTime}).`,
          affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
          timestamp: now(),
        });

        combined = combined.map((s) =>
          s.id === target.id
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
        // Cannot move cleanly -> modulate load/intensity instead of cutting volume
        trace.push({
          id: `turn-2-modulate-${edge.id}`,
          round: 2,
          speaker: 'director',
          speakerLabel: 'Head-Coach Director',
          stance: 'challenge',
          message: `Interference detected: ${edge.title} (${edge.hoursApart}h). Keeping target duration on "${target.title}" and lowering intensity/load to protect recovery.`,
          affectedSessionIds: [edge.sourceSessionId, edge.targetSessionId],
          timestamp: now(),
        });
        combined = combined.map((s) =>
          s.id === target.id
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
  const hasProviderKey =
    effectiveConfig.aiProvider === 'deepseek'
      ? Boolean(apiKeys?.deepseek?.trim())
      : effectiveConfig.aiProvider === 'gemini'
        ? Boolean(apiKeys?.gemini?.trim())
        : false;
  const aiUsed =
    (effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') &&
    hasProviderKey &&
    biegatakRes.harnessUsed === 'biegatak-coach-harness';
  const aiModelUsed = aiUsed ? effectiveConfig.aiModel : undefined;
  const aiLatencyMs: number | undefined = undefined;
  const aiFallbackReason: string | undefined =
    (effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') && !hasProviderKey
      ? `No ${effectiveConfig.aiProvider === 'deepseek' ? 'DeepSeek' : 'Gemini'} API key configured.`
      : undefined;
  const aiSummary: string | undefined = undefined;
  const extractedMemories: DirectorMemoryItem[] = extractDeterministicMemories(
    [config.directorPrompt, revisionFeedback].filter(Boolean).join('. '),
    directorMemories,
  );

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
  };
}
