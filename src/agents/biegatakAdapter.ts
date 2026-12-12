import {
  allocateSportDurations,
  findBestPlacement,
  rebalanceSportTargetVolume,
  scaleDurationAndLoad,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  DirectorMemoryItem,
  IntervalsWorkoutStep,
  OrchestrationConfig,
  SlotDirective,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

export interface BiegatakCoachMemoryItem {
  category: string;
  fact: string;
}

export interface BiegatakCoachProfile {
  athleteName?: string;
  vdot?: number;
  calibrationNeeded?: boolean;
  abilities?: {
    recentRaceDistanceKm?: number;
    recentRaceTimeSec?: number;
    recentRaceDate?: string;
    weeklyKmCap?: number;
    maxLongRunKm?: number;
    maxLongRunMin?: number;
  };
  goals?: Array<{
    title?: string;
    targetDate?: string;
    priority?: 'A' | 'B' | 'C';
  }>;
  schedule?: {
    restDays?: string[];
    standingRules?: string[];
    runsPerWeek?: number;
  };
  physiology: {
    lthr: number;
    easyHrCapPctLthr: number;
    easyHrCapBpm?: number;
    thresholdPaceMps: number;
  };
}

export interface BiegatakLoadedContext {
  profile: BiegatakCoachProfile;
  memories: BiegatakCoachMemoryItem[];
  recentMessages: Array<{ role: string; content: string }>;
  crossAppContext: Record<string, unknown> | null;
  runtimeConfig: Record<string, any> | null;
}

/**
 * Conservative ~5:55-6:15/km easy baseline used ONLY when no real BiegaTak
 * CoachProfile exists yet. Never overwrites a real profile with VDOT 49 / 4:15/km.
 */
const CONSERVATIVE_BASELINE_PROFILE: BiegatakCoachProfile = {
  athleteName: 'Athlete',
  vdot: 36,
  calibrationNeeded: true,
  physiology: {
    lthr: 170,
    easyHrCapPctLthr: 86,
    easyHrCapBpm: 146,
    thresholdPaceMps: 3.15, // ~5:17/km threshold -> ~6:14/km easy
  },
};

function readLocalJson(key: string): any {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function formatPaceFromMps(mps: number): string {
  if (!Number.isFinite(mps) || mps <= 0) return '6:00/km';
  const secPerKm = Math.max(180, Math.min(480, Math.round(1000 / mps)));
  const min = Math.floor(secPerKm / 60);
  const sec = secPerKm % 60;
  return `${min}:${String(sec).padStart(2, '0')}/km`;
}

export async function loadBiegatakMemoryAndProfile(
  fetchImpl: typeof fetch = fetch,
): Promise<BiegatakLoadedContext> {
  let coachStore = readLocalJson('biegatak.snapshotCoachStore.v1');
  let runtimeConfig = readLocalJson('biegatak.runtimeConfig.v1');
  let crossAppContext = readLocalJson('biegatak.crossAppCache.v1');

  if (typeof window !== 'undefined' && typeof fetchImpl === 'function') {
    if (!coachStore) {
      try {
        const res = await fetchImpl('/api/sync/state/biegatak', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as { state?: Record<string, any> } | null;
          if (data?.state) {
            coachStore = data.state.coachStore ?? coachStore;
            runtimeConfig = data.state.runtimeConfig ?? runtimeConfig;
          }
        }
      } catch {
        // Offline / unauthenticated fallback
      }
    }

    try {
      const ctxRes = await fetchImpl('/api/coach/context?app=biegatak&days=14', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      });
      if (ctxRes.ok) {
        const ctxJson = await ctxRes.json().catch(() => null);
        if (ctxJson && typeof ctxJson === 'object') {
          crossAppContext = ctxJson as Record<string, unknown>;
        }
      }
    } catch {
      // Ignore context fetch errors
    }
  }

  const rawProfile = coachStore?.profile;
  const hasRealThreshold =
    Number.isFinite(Number(rawProfile?.physiology?.thresholdPaceMps)) &&
    Number(rawProfile?.physiology?.thresholdPaceMps) > 1.5;
  const hasRealVdot =
    Number.isFinite(Number(rawProfile?.vdot)) && Number(rawProfile?.vdot) > 15;
  const calibrationNeeded = !hasRealThreshold && !hasRealVdot;

  const profile: BiegatakCoachProfile = {
    athleteName: rawProfile?.athleteName || CONSERVATIVE_BASELINE_PROFILE.athleteName,
    vdot: hasRealVdot ? Number(rawProfile.vdot) : CONSERVATIVE_BASELINE_PROFILE.vdot,
    calibrationNeeded,
    ...(rawProfile?.abilities && typeof rawProfile.abilities === 'object'
      ? { abilities: rawProfile.abilities }
      : {}),
    ...(Array.isArray(coachStore?.goals) ? { goals: coachStore.goals } : {}),
    ...(rawProfile?.schedule && typeof rawProfile.schedule === 'object'
      ? { schedule: rawProfile.schedule }
      : {}),
    physiology: {
      lthr: Number(rawProfile?.physiology?.lthr || CONSERVATIVE_BASELINE_PROFILE.physiology.lthr),
      easyHrCapPctLthr: Number(
        rawProfile?.physiology?.easyHrCapPctLthr || CONSERVATIVE_BASELINE_PROFILE.physiology.easyHrCapPctLthr,
      ),
      easyHrCapBpm: Number(
        rawProfile?.physiology?.easyHrCapBpm || CONSERVATIVE_BASELINE_PROFILE.physiology.easyHrCapBpm,
      ),
      thresholdPaceMps: hasRealThreshold
        ? Number(rawProfile.physiology.thresholdPaceMps)
        : CONSERVATIVE_BASELINE_PROFILE.physiology.thresholdPaceMps,
    },
  };

  const rawMems = Array.isArray(coachStore?.memories) ? coachStore.memories : [];
  const seenFacts = new Set<string>();
  const memories: BiegatakCoachMemoryItem[] = [];
  for (const m of rawMems) {
    if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
    const key = m.fact.trim().toLowerCase().replace(/\s+/g, ' ');
    if (seenFacts.has(key)) continue;
    seenFacts.add(key);
    memories.push({
      category: String(m.category || 'finding'),
      fact: m.fact.trim(),
    });
  }

  const recentMessages: Array<{ role: string; content: string }> = [];
  if (coachStore?.messagesByThread && typeof coachStore.messagesByThread === 'object') {
    const threads = Array.isArray(coachStore.threads) ? coachStore.threads : [];
    const latestThreadId = threads[0]?.id ?? Object.keys(coachStore.messagesByThread)[0];
    const msgs = latestThreadId ? coachStore.messagesByThread[latestThreadId] : null;
    if (Array.isArray(msgs)) {
      for (const m of msgs.slice(-6)) {
        if (m && typeof m.content === 'string') {
          recentMessages.push({
            role: String(m.role || 'user'),
            content: m.content.slice(0, 280),
          });
        }
      }
    }
  }

  return {
    profile,
    memories,
    recentMessages,
    crossAppContext,
    runtimeConfig,
  };
}

function formatSecPerKm(secPerKm: number): string {
  const clamped = Math.max(180, Math.min(540, Math.round(secPerKm)));
  const min = Math.floor(clamped / 60);
  const sec = clamped % 60;
  return `${min}:${String(sec).padStart(2, '0')}/km`;
}

/**
 * Enforces BiegaTak's Hard Pace Ceiling from the athlete's real `thresholdPaceMps`:
 * - VO2 / reps (`intervals`, `vo2max`): >= thresholdSecKm * 0.88
 * - Threshold / tempo: >= thresholdSecKm * 0.98
 * - Easy / long / recovery / warmup / cooldown: >= thresholdSecKm * 1.18
 */
export function enforceRunningPaceCeiling(
  steps: IntervalsWorkoutStep[],
  category: string,
  profile: BiegatakCoachProfile = CONSERVATIVE_BASELINE_PROFILE,
): { steps: IntervalsWorkoutStep[]; warnings: string[] } {
  const warnings: string[] = [];
  const thrMps = Math.max(1.8, profile.physiology.thresholdPaceMps || 3.15);
  const thrSecKm = 1000 / thrMps;
  const cat = category.toLowerCase();

  const nextSteps = steps.map((st) => {
    if (!st.targetPace) return st;
    const paceMin = parsePaceMinPerKm(st.targetPace);
    if (paceMin === null) return st;
    const paceSecKm = paceMin * 60;

    const isEasyStep =
      st.type === 'warmup' ||
      st.type === 'cooldown' ||
      st.type === 'rest' ||
      cat === 'easy_run' ||
      cat === 'long_run' ||
      cat === 'recovery';

    const minAllowedSecKm = isEasyStep
      ? thrSecKm * 1.18
      : cat === 'intervals' || cat === 'vo2max'
        ? thrSecKm * 0.88
        : cat === 'threshold' || cat === 'tempo'
          ? thrSecKm * 0.98
          : thrSecKm * 1.18;

    if (paceSecKm < minAllowedSecKm - 1) {
      const clampedPace = formatSecPerKm(minAllowedSecKm);
      warnings.push(
        `Pace ceiling clamped ${st.targetPace} -> ${clampedPace} (threshold ${formatSecPerKm(thrSecKm)}).`,
      );
      return { ...st, targetPace: clampedPace };
    }
    return st;
  });

  return { steps: nextSteps, warnings };
}

/**
 * Enforces BiegaTak's Intervals.icu & Garmin workout step guardrails:
 * - No raw bpm targets (converts to % LTHR)
 * - Only one target type per step (pace OR % LTHR, never both simultaneously)
 * - Easy / warmup / cooldown / long-run steps capped at <= easyHrCapPctLthr% LTHR
 * - Hard Pace Ceiling from `profile.physiology.thresholdPaceMps`
 */
export function validateBiegatakWorkoutSteps(
  steps: IntervalsWorkoutStep[],
  title: string,
  profile: BiegatakCoachProfile = CONSERVATIVE_BASELINE_PROFILE,
  category = '',
): { steps: IntervalsWorkoutStep[]; warnings: string[] } {
  const warnings: string[] = [];
  const easyCap = Math.min(92, Math.max(75, profile.physiology.easyHrCapPctLthr || 90));
  const isEasySession = /easy|recovery|shakeout|long|base|aerobic|flush/i.test(title);

  const sanitized = steps.map((st) => {
    const next: IntervalsWorkoutStep = {
      type: st.type || 'work',
      durationSec: Math.max(60, Math.round(Number(st.durationSec) || 600)),
      description: String(st.description || 'Run segment').trim(),
      ...(st.targetPace ? { targetPace: String(st.targetPace).trim() } : {}),
      ...(st.targetHrZone ? { targetHrZone: String(st.targetHrZone).trim() } : {}),
    };

    // Strip raw bpm from targetHrZone or description
    if (next.targetHrZone && /\bbpm\b/i.test(next.targetHrZone)) {
      warnings.push(`Converted raw bpm target "${next.targetHrZone}" to % LTHR for Intervals.icu export.`);
      next.targetHrZone = `76-${easyCap}% LTHR`;
    }

    // Cap easy / warmup / cooldown HR zone
    const isEasyStep =
      next.type === 'warmup' ||
      next.type === 'cooldown' ||
      next.type === 'rest' ||
      isEasySession;
    if (next.targetHrZone) {
      const m = next.targetHrZone.match(/(\d+)\s*-\s*(\d+)\s*%\s*lthr/i);
      if (m && isEasyStep && Number(m[2]) > easyCap) {
        warnings.push(`Clamped easy HR target ${m[2]}% to <=${easyCap}% LTHR.`);
        next.targetHrZone = `${Math.min(Number(m[1]), easyCap - 8)}-${easyCap}% LTHR`;
      }
    }

    // Never emit both pace and HR on the same step
    if (next.targetPace && next.targetHrZone) {
      if (next.type === 'work' && !isEasySession) {
        delete next.targetHrZone;
      } else {
        delete next.targetPace;
      }
    }

    return next;
  });

  const inferredCat =
    category ||
    (isEasySession
      ? 'easy_run'
      : /interval|vo2|rep/i.test(title)
        ? 'intervals'
        : /tempo|threshold|cruise/i.test(title)
          ? 'threshold'
          : 'easy_run');
  const ceiling = enforceRunningPaceCeiling(sanitized, inferredCat, profile);
  return {
    steps: ceiling.steps,
    warnings: [...warnings, ...ceiling.warnings],
  };
}

export function buildDefaultBiegatakSteps(
  category: string,
  durationMin: number,
  profile: BiegatakCoachProfile = CONSERVATIVE_BASELINE_PROFILE,
): IntervalsWorkoutStep[] {
  return buildSteps(category, durationMin, profile);
}

function parsePaceMinPerKm(paceStr?: string): number | null {
  if (!paceStr) return null;
  const m = paceStr.match(/(\d+):(\d{2})/);
  if (!m) return null;
  const min = Number(m[1]);
  const sec = Number(m[2]);
  if (!Number.isFinite(min) || !Number.isFinite(sec)) return null;
  const val = min + sec / 60;
  return val >= 2.5 && val <= 10 ? val : null;
}

export function computeRunSpecifics(
  category: string,
  durationMin: number,
  steps: IntervalsWorkoutStep[] = [],
  thresholdPaceMps = CONSERVATIVE_BASELINE_PROFILE.physiology.thresholdPaceMps,
): { distanceKm: number; targetPace: string; targetHrZone: string } {
  const workStep = steps.find((s) => s.type === 'work') ?? steps[0];
  const anyPaceStep = steps.find((s) => Boolean(s.targetPace));
  const anyHrStep = steps.find((s) => Boolean(s.targetHrZone));

  const thrMinPerKm = 1000 / Math.max(2.0, thresholdPaceMps) / 60;
  const defaultPaceMin =
    category === 'intervals' || category === 'vo2max'
      ? thrMinPerKm * 0.91
      : category === 'threshold' || category === 'tempo'
        ? thrMinPerKm
        : category === 'long_run'
          ? thrMinPerKm * 1.18
          : category === 'recovery'
            ? thrMinPerKm * 1.32
            : thrMinPerKm * 1.24;

  const workPaceMin = parsePaceMinPerKm(workStep?.targetPace || anyPaceStep?.targetPace) ?? defaultPaceMin;
  const easyPaceMin = thrMinPerKm * 1.24;

  let distanceKm = 0;
  if (steps.length > 0) {
    let totalStepSec = 0;
    for (const st of steps) {
      totalStepSec += st.durationSec;
      const stepPaceMin =
        parsePaceMinPerKm(st.targetPace) ??
        (st.type === 'work' ? workPaceMin : easyPaceMin);
      distanceKm += (st.durationSec / 60) / stepPaceMin;
    }
    if (totalStepSec > 0 && Math.abs(totalStepSec / 60 - durationMin) > 5) {
      distanceKm = distanceKm * (durationMin / (totalStepSec / 60));
    }
  } else {
    distanceKm = durationMin / defaultPaceMin;
  }

  const fmtPace = (minPerKm: number) => {
    const totalSec = Math.round(minPerKm * 60);
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, '0')}/km`;
  };

  const targetPace = workStep?.targetPace || anyPaceStep?.targetPace || fmtPace(defaultPaceMin);
  const targetHrZone =
    workStep?.targetHrZone ||
    anyHrStep?.targetHrZone ||
    (category === 'intervals' || category === 'vo2max'
      ? '95-102% LTHR'
      : category === 'threshold' || category === 'tempo'
        ? '94-100% LTHR'
        : '72-88% LTHR');

  return {
    distanceKm: Math.max(1, Number(distanceKm.toFixed(1))),
    targetPace,
    targetHrZone,
  };
}

function buildSteps(
  category: string,
  durationMin: number,
  profile: BiegatakCoachProfile = CONSERVATIVE_BASELINE_PROFILE,
): IntervalsWorkoutStep[] {
  const easyCap = profile.physiology.easyHrCapPctLthr || 86;
  const thrPace = formatPaceFromMps(profile.physiology.thresholdPaceMps);
  const vo2Pace = formatPaceFromMps(profile.physiology.thresholdPaceMps * 1.1);

  if (category === 'threshold') {
    const workSec = Math.max(600, Math.min(1800, (durationMin - 25) * 60));
    return [
      { type: 'warmup', durationSec: 900, targetHrZone: `72-${easyCap - 4}% LTHR`, description: 'Easy aerobic warmup + 3 strides' },
      { type: 'work', durationSec: workSec, targetPace: thrPace, description: `${Math.round(workSec / 60)}m Lactate Threshold Cruise` },
      { type: 'cooldown', durationSec: 600, targetHrZone: `68-${easyCap - 6}% LTHR`, description: 'Easy cooldown jog' },
    ];
  }
  if (category === 'intervals') {
    return [
      { type: 'warmup', durationSec: 900, targetHrZone: `72-${easyCap - 4}% LTHR`, description: 'Warmup + drills' },
      { type: 'work', durationSec: 180, targetPace: vo2Pace, description: `5x3m VO2max @ ${vo2Pace}` },
      { type: 'rest', durationSec: 120, targetHrZone: '65-75% LTHR', description: '2m easy jog recovery' },
      { type: 'cooldown', durationSec: 600, targetHrZone: `68-${easyCap - 6}% LTHR`, description: 'Cooldown' },
    ];
  }
  if (category === 'long_run') {
    return [
      { type: 'warmup', durationSec: 600, targetHrZone: `70-${easyCap - 6}% LTHR`, description: 'Relaxed opening 10m' },
      { type: 'work', durationSec: Math.max(1800, durationMin * 60 - 900), targetHrZone: `76-${easyCap}% LTHR`, description: 'Steady aerobic long run' },
      { type: 'cooldown', durationSec: 300, targetHrZone: `68-${easyCap - 8}% LTHR`, description: 'Easy finish' },
    ];
  }
  return [
    { type: 'work', durationSec: durationMin * 60, targetHrZone: `72-${easyCap}% LTHR`, description: 'Conversational aerobic run' },
  ];
}

function extractBiegatakAgentJson(raw: string): { sessions?: any[]; note?: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : cleaned;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    try {
      return JSON.parse(candidate.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
    } catch {
      return null;
    }
  }
}

export function resolveDeepSeekMaxTokens(model: string): number {
  const normalized = String(model || '').trim().toLowerCase();
  if (normalized.includes('flash') || normalized.includes('v4')) {
    return 393216;
  }
  if (normalized.includes('reasoner')) {
    return 65536;
  }
  return 8192;
}

async function runBiegatakCoachAgent(
  config: OrchestrationConfig,
  ctx: BiegatakLoadedContext,
  busyBlocks: CalendarBusyBlock[],
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  slotDirectives?: SlotDirective[],
): Promise<{ sessions: SztabSession[]; note: string; harnessUsed: string } | null> {
  const dir = config.sportDirectives.biegatak;
  const provider = config.aiProvider;
  const key = provider === 'deepseek' ? apiKeys?.deepseek?.trim() : provider === 'gemini' ? apiKeys?.gemini?.trim() : '';
  if (!key) return null;

  const thrPace = formatPaceFromMps(ctx.profile.physiology.thresholdPaceMps);
  const easyCap = ctx.profile.physiology.easyHrCapPctLthr;
  const hasAssignedSlots = Array.isArray(slotDirectives) && slotDirectives.length > 0;
  const profileMaxRuns =
    typeof ctx.profile.schedule?.runsPerWeek === 'number' && ctx.profile.schedule.runsPerWeek > 0
      ? ctx.profile.schedule.runsPerWeek
      : 7;
  const effectiveMaxRuns = Math.min(dir.maxSessionsPerWeek, profileMaxRuns);
  const targetCount = hasAssignedSlots
    ? Math.min(slotDirectives!.length, effectiveMaxRuns)
    : effectiveMaxRuns;
  const weeklyKmCap = ctx.profile.abilities?.weeklyKmCap;
  const maxLongRunKm = ctx.profile.abilities?.maxLongRunKm;
  const capNotes = [
    typeof weeklyKmCap === 'number' && weeklyKmCap > 0 ? `Weekly km cap <= ${weeklyKmCap} km` : '',
    typeof maxLongRunKm === 'number' && maxLongRunKm > 0 ? `Max single/long run <= ${maxLongRunKm} km` : '',
    profileMaxRuns < 7 ? `Max runs/week <= ${profileMaxRuns}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  const slotInstruction = hasAssignedSlots
    ? `1. Prescribe EXACTLY ${targetCount} running sessions matching SZTAB's assigned date/slot/durationMin in assignedSlots (do NOT move dates or change durations).`
    : `1. Schedule EXACTLY ${targetCount} running sessions totaling ~${dir.maxHoursPerWeek} hours across open availability windows (Mon-Fri lunch <=60m or evening >=18:00; Sat/Sun & IE Bank Holidays anytime).`;
  const system = `You are the BiegaTak Scientific Running Coach Agent, running on your own physiological harness and athlete memories.
Rules:
${slotInstruction}
2. Ground every workout in the athlete's BiegaTak profile (threshold pace ~${thrPace}, easy HR cap <=${easyCap}% LTHR) and BiegaTak coach memories. NEVER prescribe paces faster than the athlete's verified current threshold (${thrPace}).${capNotes ? `\n3. Volume & Frequency Caps: ${capNotes}.` : ''}
4. For Intervals.icu compatibility, NEVER use raw "bpm" in targetHrZone (always "% LTHR") and NEVER put both targetPace and targetHrZone on the same step.
5. Respect athleteProposals if provided.
Return ONLY JSON:
{
  "note": "1-sentence summary citing memories/physiology applied",
  "sessions": [
    {
      "date": "YYYY-MM-DD",
      "slot": "lunch|evening|anytime",
      "durationMin": 50,
      "title": "Workout title",
      "category": "threshold|intervals|easy_run|long_run|recovery",
      "intensity": "low|moderate|high",
      "rpe": 6,
      "rationale": "1 concise sentence",
      "intervalsSteps": [
        { "type": "warmup|work|rest|cooldown", "durationSec": 600, "targetPace": "optional e.g. ${thrPace}", "targetHrZone": "optional e.g. 76-90% LTHR", "description": "step" }
      ]
    }
  ]
}`;

  const user = JSON.stringify({
    weekStartIso: config.weekStartIso,
    priorityTier: dir.priorityTier,
    targetSessions: targetCount,
    targetHours: dir.maxHoursPerWeek,
    ...(hasAssignedSlots
      ? {
          assignedSlots: slotDirectives!.map((s) => ({
            date: s.date,
            slot: s.slot,
            startTime: s.startTime,
            durationMin: s.durationMin,
            rationale: s.rationale,
          })),
        }
      : {}),
    athleteProposals: config.directorPrompt?.trim() || undefined,
    biegatakProfile: ctx.profile,
    biegatakMemories: ctx.memories,
    recentCoachThread: ctx.recentMessages,
    crossAppContext: ctx.crossAppContext,
    availability: config.availability,
    targetEvents: config.targetEvents.filter((e) => e.sport === 'biegatak'),
  });

  try {
    let rawText = '';
    if (provider === 'deepseek') {
      const model = config.aiModel?.includes('deepseek') ? config.aiModel : 'deepseek-chat';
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
        body.temperature = 0.25;
      }
      const res = await fetchImpl('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      rawText = json.choices?.[0]?.message?.content ?? '';
    } else if (provider === 'gemini') {
      const model = config.aiModel?.includes('gemini') ? config.aiModel : 'gemini-2.5-flash';
      const res = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.25,
              maxOutputTokens: 8192,
            },
          }),
          signal: AbortSignal.timeout(90_000),
        },
      );
      if (!res.ok) return null;
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    }

    const parsed = extractBiegatakAgentJson(rawText);
    if (!parsed || !Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
      return null;
    }

    let sessions: SztabSession[] = [];
    const allScheduled: SztabSession[] = [];
    const loopCount = hasAssignedSlots
      ? slotDirectives!.length
      : Math.min(dir.maxSessionsPerWeek, parsed.sessions.length);

    const usedIndices = new Set<number>();
    for (let idx = 0; idx < loopCount; idx++) {
      const assigned = hasAssignedSlots ? slotDirectives![idx] : undefined;
      let raw: any = {};
      if (assigned) {
        let matchIdx = parsed.sessions.findIndex(
          (s: any, i: number) =>
            !usedIndices.has(i) &&
            s?.date === assigned.date &&
            (!assigned.trackId || !s?.trackId || s.trackId === assigned.trackId) &&
            (!assigned.slot || !s?.slot || s.slot === assigned.slot),
        );
        if (matchIdx === -1) {
          matchIdx = parsed.sessions.findIndex(
            (s: any, i: number) =>
              !usedIndices.has(i) &&
              s?.date === assigned.date &&
              (!assigned.trackId || !s?.trackId || s.trackId === assigned.trackId),
          );
        }
        if (matchIdx === -1) {
          matchIdx = parsed.sessions.findIndex(
            (s: any, i: number) => !usedIndices.has(i) && s?.date === assigned.date,
          );
        }
        if (matchIdx === -1 && idx < parsed.sessions.length && !usedIndices.has(idx)) {
          matchIdx = idx;
        }
        if (matchIdx === -1) {
          matchIdx = parsed.sessions.findIndex((_: any, i: number) => !usedIndices.has(i));
        }
        if (matchIdx !== -1) {
          usedIndices.add(matchIdx);
          raw = parsed.sessions[matchIdx] ?? {};
        }
      } else {
        raw = parsed.sessions[idx] ?? {};
      }
      const preferredIdx = config.availability.findIndex((a) => a.date === (assigned?.date ?? raw.date));
      const desiredDur = assigned
        ? assigned.durationMin
        : Math.max(25, Math.min(150, Math.round(Number(raw.durationMin) || 50)));
      const placement = assigned
        ? {
            date: assigned.date,
            slot: assigned.slot,
            startTime: assigned.startTime,
            durationMin: assigned.durationMin,
          }
        : findBestPlacement(config, allScheduled, busyBlocks, {
            preferredDayOffsets: preferredIdx >= 0 ? [preferredIdx] : [1, 3, 6, 4, 0],
            preferredSlots: raw.slot ? [raw.slot as TimeSlot] : ['lunch', 'anytime', 'evening'],
            desiredDurationMin: desiredDur,
            avoidSameSportOnDay: 'biegatak',
          });
      if (!placement) continue;

      const cat = assigned?.sessionCategoryHint
        ? assigned.sessionCategoryHint
        : String(raw.category || 'easy_run');
      const intensity: SztabSession['intensity'] = assigned?.intensityHint
        ? assigned.intensityHint
        : raw.intensity === 'high' || raw.intensity === 'moderate' || raw.intensity === 'low'
          ? raw.intensity
          : 'moderate';
      const rawSteps: IntervalsWorkoutStep[] = Array.isArray(raw.intervalsSteps) && raw.intervalsSteps.length > 0
        ? raw.intervalsSteps
        : buildSteps(cat, placement.durationMin, ctx.profile);
      const { steps } = validateBiegatakWorkoutSteps(rawSteps, String(raw.title || cat), ctx.profile, cat);
      const tss = Math.max(25, Math.round(placement.durationMin * (intensity === 'high' ? 1.45 : intensity === 'moderate' ? 1.1 : 0.85)));
      const specs = computeRunSpecifics(cat, placement.durationMin, steps, ctx.profile.physiology.thresholdPaceMps);

      const baseSession: SztabSession = {
        id: `sz-run-${placement.date}-${cat}-${idx}`,
        sport: 'biegatak',
        trackId: 'running',
        date: placement.date,
        slot: placement.slot,
        startTime: placement.startTime,
        durationMin: placement.durationMin,
        title: String(raw.title || 'BiegaTak Run').trim(),
        subtitle: ctx.profile.calibrationNeeded
          ? `BiegaTak Coach Harness · Calibration needed (conservative ~6:00/km easy baseline)`
          : `BiegaTak Coach Harness · ${ctx.memories.length} memories`,
        category: cat,
        harnessUsed: 'biegatak-coach-harness',
        orchestratedBy: 'sztab',
        intensity,
        rpe: Math.max(3, Math.min(9, Math.round(Number(raw.rpe) || 6))),
        systemLoad: {
          aerobic_cardio: Math.round(tss * 0.85),
          muscular_eccentric: Math.round(tss * 0.4),
          tendon_pulley: 8,
          cns_metabolic: Math.round(tss * 0.45),
          totalTss: tss,
        },
        rationale: String(raw.rationale || assigned?.rationale || 'BiegaTak Coach Agent session.').trim(),
        priorityTier: assigned?.priorityTier ?? dir.priorityTier,
        ...(assigned?.lockedByInstruction ? { lockedByInstruction: true } : {}),
        deepLink: '/biegatak/dist/index.html',
        distanceKm: specs.distanceKm,
        targetPace: specs.targetPace,
        targetHrZone: specs.targetHrZone,
        intervalsSteps: steps,
        syncStatus: 'staged',
      };
      const scaled = hasAssignedSlots ? baseSession : scaleDurationAndLoad(baseSession, placement.durationMin);
      const scaledSpecs = computeRunSpecifics(cat, scaled.durationMin, steps, ctx.profile.physiology.thresholdPaceMps);
      scaled.distanceKm = scaledSpecs.distanceKm;
      sessions.push(scaled);
      allScheduled.push(scaled);
    }

    if (sessions.length === 0) return null;
    if (!hasAssignedSlots) {
      sessions = rebalanceSportTargetVolume(sessions, 'biegatak', dir.maxHoursPerWeek).map((s) => {
        const sp = computeRunSpecifics(
          s.category,
          s.durationMin,
          s.intervalsSteps ?? [],
          ctx.profile.physiology.thresholdPaceMps,
        );
        return {
          ...s,
          distanceKm: sp.distanceKm,
          targetPace: sp.targetPace,
          targetHrZone: sp.targetHrZone,
          orchestratedBy: 'sztab',
        };
      });
    }
    const usedMin = sessions.reduce((sum, s) => sum + s.durationMin, 0);
    return {
      sessions,
      harnessUsed: 'biegatak-coach-harness',
      note:
        parsed.note?.trim() ||
        `BiegaTak Coach Harness (${ctx.memories.length} memories, threshold ${thrPace}) scheduled ${sessions.length}/${dir.maxSessionsPerWeek} run(s) (${Math.round((usedMin / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h target).`,
    };
  } catch {
    return null;
  }
}

interface RunTemplate {
  dayOffset: number;
  preferredSlots: TimeSlot[];
  title: string;
  category: string;
  durationMin: number;
  intensity: SztabSession['intensity'];
  rpe: number;
  tss: number;
  aero: number;
  ecc: number;
  cns: number;
  rationale: string;
}

export function enforceBiegatakWeeklyVolumeCap(
  sessions: SztabSession[],
  profile: BiegatakCoachProfile,
  weeklyKmCapOverride?: number,
): { sessions: SztabSession[]; totalKm: number; cappedKm?: number } {
  const thrMps = profile.physiology?.thresholdPaceMps || CONSERVATIVE_BASELINE_PROFILE.physiology.thresholdPaceMps;
  const maxLongRunKm =
    typeof profile.abilities?.maxLongRunKm === 'number' && profile.abilities.maxLongRunKm > 0
      ? profile.abilities.maxLongRunKm
      : undefined;
  const weeklyKmCap =
    typeof weeklyKmCapOverride === 'number' && weeklyKmCapOverride > 0
      ? weeklyKmCapOverride
      : typeof profile.abilities?.weeklyKmCap === 'number' && profile.abilities.weeklyKmCap > 0
        ? profile.abilities.weeklyKmCap
        : undefined;

  const scaleRunToDuration = (s: SztabSession, targetDur: number): SztabSession => {
    const clampedDur = Math.max(20, Math.round(targetDur));
    if (clampedDur === s.durationMin && s.distanceKm) return s;
    const factor = s.durationMin > 0 ? clampedDur / s.durationMin : 1;
    const nextSteps: IntervalsWorkoutStep[] = (s.intervalsSteps ?? []).map((st) => ({
      ...st,
      durationSec: Math.max(60, Math.round(st.durationSec * factor)),
    }));
    const specs = computeRunSpecifics(s.category, clampedDur, nextSteps, thrMps);
    const scaled = scaleDurationAndLoad(s, clampedDur);
    return {
      ...scaled,
      durationMin: clampedDur,
      intervalsSteps: nextSteps,
      distanceKm: specs.distanceKm,
      targetPace: specs.targetPace,
      targetHrZone: specs.targetHrZone,
    };
  };

  let working = sessions.map((s) => {
    if (s.sport !== 'biegatak') return s;
    const sp = computeRunSpecifics(s.category, s.durationMin, s.intervalsSteps ?? [], thrMps);
    return {
      ...s,
      distanceKm: s.distanceKm ?? sp.distanceKm,
      targetPace: s.targetPace ?? sp.targetPace,
      targetHrZone: s.targetHrZone ?? sp.targetHrZone,
    };
  });

  // 1. Enforce maxLongRunKm per session
  if (maxLongRunKm !== undefined) {
    working = working.map((s) => {
      if (s.sport !== 'biegatak') return s;
      const dist = s.distanceKm ?? 0;
      if (dist <= maxLongRunKm) return s;
      const ratio = maxLongRunKm / dist;
      return scaleRunToDuration(s, Math.floor(s.durationMin * ratio));
    });
  }

  const sumKm = (list: SztabSession[]) =>
    Math.round(
      list.filter((s) => s.sport === 'biegatak').reduce((sum, s) => sum + (s.distanceKm ?? 0), 0) * 10,
    ) / 10;

  // 2. Enforce weeklyKmCap across all biegatak sessions
  if (weeklyKmCap !== undefined) {
    let total = sumKm(working);
    let guard = 0;
    while (total > weeklyKmCap + 0.05 && guard < 24) {
      guard += 1;
      const ratio = Math.max(0.4, (weeklyKmCap - 0.1) / Math.max(0.1, total));
      let changed = false;
      // Scale all runs proportionally first; if some hit 20m floor, trim non-quality runs further
      working = working.map((s) => {
        if (s.sport !== 'biegatak' || s.durationMin <= 20) return s;
        const nextDur = Math.max(20, Math.floor(s.durationMin * ratio));
        if (nextDur < s.durationMin) {
          changed = true;
          return scaleRunToDuration(s, nextDur);
        }
        return s;
      });
      if (!changed) {
        // Trim easiest/longest non-quality run by 5m if proportional floor didn't budge
        const idx = working.findIndex(
          (s) => s.sport === 'biegatak' && s.durationMin > 20 && s.intensity === 'low',
        );
        const fallbackIdx =
          idx >= 0
            ? idx
            : working.findIndex((s) => s.sport === 'biegatak' && s.durationMin > 20);
        if (fallbackIdx === -1) break;
        working[fallbackIdx] = scaleRunToDuration(working[fallbackIdx], working[fallbackIdx].durationMin - 5);
      }
      total = sumKm(working);
    }
  }

  const finalKm = sumKm(working);
  return {
    sessions: working,
    totalKm: finalKm,
    ...(weeklyKmCap !== undefined && finalKm <= weeklyKmCap ? { cappedKm: weeklyKmCap } : {}),
  };
}

export async function proposeBiegatakSessions(
  config: OrchestrationConfig,
  existingSessions: SztabSession[] = [],
  busyBlocks: CalendarBusyBlock[] = [],
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  slotDirectives?: SlotDirective[],
  directorMemories: DirectorMemoryItem[] = [],
  weeklyKmCapOverride?: number,
): Promise<{ sessions: SztabSession[]; note: string; usedLiveApi: boolean; harnessUsed: string }> {
  const dir = config.sportDirectives.biegatak;
  const hasSlotDirectives = Array.isArray(slotDirectives);
  if (
    (hasSlotDirectives && slotDirectives!.length === 0) ||
    (!hasSlotDirectives &&
      (!dir.included ||
        dir.priorityTier === 'excluded' ||
        dir.maxSessionsPerWeek <= 0 ||
        dir.maxHoursPerWeek <= 0))
  ) {
    return {
      sessions: [],
      note: 'BiegaTak excluded by directive — 0 running sessions scheduled.',
      usedLiveApi: false,
      harnessUsed: 'none',
    };
  }

  const loadedCtx = await loadBiegatakMemoryAndProfile(fetchImpl);
  if (directorMemories.length > 0) {
    const seen = new Set(loadedCtx.memories.map((m) => m.fact.trim().toLowerCase()));
    for (const dm of directorMemories) {
      const f = dm.fact?.trim();
      if (!f || seen.has(f.toLowerCase())) continue;
      seen.add(f.toLowerCase());
      loadedCtx.memories.push({ category: dm.category, fact: f });
    }
  }

  const profileMaxRuns =
    typeof loadedCtx.profile.schedule?.runsPerWeek === 'number' && loadedCtx.profile.schedule.runsPerWeek > 0
      ? loadedCtx.profile.schedule.runsPerWeek
      : 7;
  const effectiveMaxRuns = Math.min(dir.maxSessionsPerWeek, profileMaxRuns);
  const finalizeBiegatakResult = (
    rawRes: { sessions: SztabSession[]; note: string; usedLiveApi: boolean; harnessUsed: string },
  ) => {
    const cappedCount = rawRes.sessions.slice(0, effectiveMaxRuns);
    const vol = enforceBiegatakWeeklyVolumeCap(cappedCount, loadedCtx.profile, weeklyKmCapOverride);
    return {
      ...rawRes,
      sessions: vol.sessions,
    };
  };

  // Path A: Optional live BiegaTak backend call when explicitly selected or runtime mode is live
  if (
    (config.aiProvider === 'live_biegatak' || loadedCtx.runtimeConfig?.mode === 'live') &&
    typeof fetchImpl === 'function'
  ) {
    try {
      const baseUrl = String(loadedCtx.runtimeConfig?.backendUrl || '').replace(/\/+$/, '');
      const endpoint = baseUrl ? `${baseUrl}/api/coach/orchestrate` : '/biegatak-api/api/coach/orchestrate';
      const token = String(loadedCtx.runtimeConfig?.backendToken || '').trim();
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          weekStartIso: config.weekStartIso,
          priorityTier: dir.priorityTier,
          maxSessions: dir.maxSessionsPerWeek,
          maxHours: dir.maxHoursPerWeek,
          availability: config.availability,
          athleteProposals: config.directorPrompt,
          targetEvents: config.targetEvents.filter((e) => e.sport === 'biegatak'),
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as { sessions?: SztabSession[]; note?: string };
        if (Array.isArray(data.sessions) && data.sessions.length > 0) {
          return finalizeBiegatakResult({
            sessions: data.sessions.map((s) => ({ ...s, harnessUsed: 'biegatak-live-api' })),
            note: data.note ?? 'Proposed via live BiegaTak /api/coach/orchestrate.',
            usedLiveApi: true,
            harnessUsed: 'biegatak-live-api',
          });
        }
      }
    } catch {
      // Fallback cleanly to BiegaTak Coach Agent or local VDOT/readiness planner
    }
  }

  // Path B: BiegaTak's own BYOK Running Coach Agent grounded in BiegaTak memories & profile
  if (config.aiProvider === 'deepseek' || config.aiProvider === 'gemini') {
    const agentRes = await runBiegatakCoachAgent(
      config,
      loadedCtx,
      busyBlocks,
      apiKeys,
      fetchImpl,
      slotDirectives,
    );
    if (agentRes && agentRes.sessions.length > 0) {
      return finalizeBiegatakResult({
        ...agentRes,
        usedLiveApi: false,
      });
    }
  }

  // Path C: Deterministic BiegaTak science fallback using loaded profile & memories
  if (hasSlotDirectives && slotDirectives!.length > 0) {
    const sortedSlots = [...slotDirectives!].sort((a, b) => a.date.localeCompare(b.date));
    const longestIdx = sortedSlots.reduce(
      (best, cur, idx, arr) => (cur.durationMin > arr[best].durationMin ? idx : best),
      0,
    );
    const sessions: SztabSession[] = sortedSlots.map((sd, idx) => {
      const tier = sd.priorityTier;
      const isLongest = idx === longestIdx && sortedSlots.length >= 2 && sd.durationMin >= 55;
      const cat =
        sd.sessionCategoryHint
          ? sd.sessionCategoryHint
          : sd.intensityHint === 'low'
            ? 'easy_run'
            : isLongest
              ? 'long_run'
              : tier === 'primary_peak' && idx === 0
                ? 'threshold'
                : tier === 'primary_peak' && idx === 1 && sortedSlots.length >= 3
                  ? 'intervals'
                  : tier === 'secondary_build' && idx === 0
                    ? 'threshold'
                    : 'easy_run';
      const title =
        cat === 'threshold'
          ? 'Threshold Cruise Intervals'
          : cat === 'intervals'
            ? 'VO2max 5x3m Intervals'
            : cat === 'long_run'
              ? 'Steady Aerobic Long Run'
              : 'Easy Aerobic Base Run';
      const intensity: SztabSession['intensity'] =
        sd.intensityHint ??
        (cat === 'threshold' || cat === 'intervals' ? 'high' : cat === 'long_run' ? 'moderate' : 'low');
      const rpe = cat === 'intervals' ? 8 : cat === 'threshold' ? 7 : cat === 'long_run' ? 6 : 4;
      const tss = Math.max(
        25,
        Math.round(sd.durationMin * (intensity === 'high' ? 1.4 : intensity === 'moderate' ? 1.08 : 0.82)),
      );

      const { steps } = validateBiegatakWorkoutSteps(
        buildSteps(cat, sd.durationMin, loadedCtx.profile),
        title,
        loadedCtx.profile,
        cat,
      );
      const specs = computeRunSpecifics(
        cat,
        sd.durationMin,
        steps,
        loadedCtx.profile.physiology.thresholdPaceMps,
      );

      return {
        id: `sz-run-${sd.date}-${cat}-${idx}`,
        sport: 'biegatak',
        trackId: 'running',
        date: sd.date,
        slot: sd.slot,
        startTime: sd.startTime,
        durationMin: sd.durationMin,
        title,
        subtitle: loadedCtx.profile.calibrationNeeded
          ? `BiegaTak · Calibration needed (conservative ~6:00/km easy baseline)`
          : `BiegaTak · VDOT ${loadedCtx.profile.vdot ?? 36} · ${loadedCtx.memories.length} memories`,
        category: cat,
        harnessUsed: 'biegatak-snapshot-science',
        orchestratedBy: 'sztab',
        intensity,
        rpe,
        systemLoad: {
          aerobic_cardio: Math.round(tss * 0.86),
          muscular_eccentric: Math.round(tss * (cat === 'long_run' || intensity === 'high' ? 0.38 : 0.32)),
          tendon_pulley: 8,
          cns_metabolic: Math.round(tss * (intensity === 'high' ? 0.48 : 0.24)),
          totalTss: tss,
        },
        rationale: sd.rationale,
        priorityTier: sd.priorityTier,
        ...(sd.lockedByInstruction ? { lockedByInstruction: true } : {}),
        deepLink: '/biegatak/dist/index.html',
        distanceKm: specs.distanceKm,
        targetPace: specs.targetPace,
        targetHrZone: specs.targetHrZone,
        intervalsSteps: steps,
        syncStatus: 'staged',
      };
    });

    const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);
    const calNote = loadedCtx.profile.calibrationNeeded
      ? ' [Calibration needed: conservative ~6:00/km easy baseline]'
      : '';
    return finalizeBiegatakResult({
      sessions,
      note: `BiegaTak (${loadedCtx.memories.length} memories, threshold ${formatPaceFromMps(loadedCtx.profile.physiology.thresholdPaceMps)}) prescribed ${sessions.length} assigned slot(s) (${Math.round((usedMinutes / 60) * 10) / 10}h).${calNote}`,
      usedLiveApi: false,
      harnessUsed: 'biegatak-snapshot-science',
    });
  }
  const baseTemplates: RunTemplate[] =
    dir.priorityTier === 'primary_peak'
      ? [
          {
            dayOffset: 1,
            preferredSlots: ['lunch', 'anytime', 'evening'],
            title: 'Threshold Cruise 20m',
            category: 'threshold',
            durationMin: 55,
            intensity: 'high',
            rpe: 7,
            tss: 78,
            aero: 68,
            ecc: 32,
            cns: 38,
            rationale: 'Primary peak Tuesday lactate threshold stimulus on fresh legs.',
          },
          {
            dayOffset: 3,
            preferredSlots: ['lunch', 'anytime', 'evening'],
            title: 'VO2max 5x3m Intervals',
            category: 'intervals',
            durationMin: 50,
            intensity: 'high',
            rpe: 8,
            tss: 74,
            aero: 64,
            ecc: 30,
            cns: 42,
            rationale: 'Mid-week aerobic power touchpoint spaced 48h from threshold.',
          },
          {
            dayOffset: 6,
            preferredSlots: ['anytime', 'evening'],
            title: 'Progression Long Run',
            category: 'long_run',
            durationMin: 95,
            intensity: 'moderate',
            rpe: 6,
            tss: 108,
            aero: 92,
            ecc: 44,
            cns: 30,
            rationale: 'Weekend/holiday anytime endurance anchor with controlled aerobic finish.',
          },
          {
            dayOffset: 4,
            preferredSlots: ['lunch', 'anytime', 'evening'],
            title: 'Easy Aerobic Flush',
            category: 'easy_run',
            durationMin: 45,
            intensity: 'low',
            rpe: 4,
            tss: 38,
            aero: 34,
            ecc: 14,
            cns: 10,
            rationale: 'Low-impact Zone 2 volume fitting cleanly in lunch window.',
          },
          {
            dayOffset: 0,
            preferredSlots: ['lunch', 'anytime', 'evening'],
            title: 'Shakeout Aerobic Run',
            category: 'easy_run',
            durationMin: 45,
            intensity: 'low',
            rpe: 3,
            tss: 34,
            aero: 30,
            ecc: 12,
            cns: 8,
            rationale: 'Gentle Monday aerobic opener.',
          },
          {
            dayOffset: 2,
            preferredSlots: ['lunch', 'anytime', 'evening'],
            title: 'Mid-Week Zone 2 Base Run',
            category: 'easy_run',
            durationMin: 50,
            intensity: 'low',
            rpe: 4,
            tss: 42,
            aero: 38,
            ecc: 16,
            cns: 10,
            rationale: 'Easy aerobic mileage between quality sessions.',
          },
          {
            dayOffset: 5,
            preferredSlots: ['anytime', 'evening'],
            title: 'Easy Aerobic Strides Run',
            category: 'easy_run',
            durationMin: 50,
            intensity: 'low',
            rpe: 4,
            tss: 44,
            aero: 40,
            ecc: 16,
            cns: 12,
            rationale: 'Light Saturday neuromuscular strides ahead of Sunday long run.',
          },
        ]
      : dir.priorityTier === 'secondary_build'
        ? [
            {
              dayOffset: 1,
              preferredSlots: ['lunch', 'anytime', 'evening'],
              title: 'Tempo 3x8m Run',
              category: 'threshold',
              durationMin: 50,
              intensity: 'high',
              rpe: 7,
              tss: 68,
              aero: 58,
              ecc: 28,
              cns: 32,
              rationale: 'Secondary build quality run placed Tuesday.',
            },
            {
              dayOffset: 6,
              preferredSlots: ['anytime', 'evening'],
              title: 'Steady Long Run',
              category: 'long_run',
              durationMin: 75,
              intensity: 'moderate',
              rpe: 5,
              tss: 82,
              aero: 74,
              ecc: 34,
              cns: 22,
              rationale: 'Weekend/holiday aerobic endurance session.',
            },
            {
              dayOffset: 4,
              preferredSlots: ['lunch', 'anytime', 'evening'],
              title: 'Zone 2 Base Run',
              category: 'easy_run',
              durationMin: 45,
              intensity: 'low',
              rpe: 4,
              tss: 42,
              aero: 38,
              ecc: 16,
              cns: 10,
              rationale: 'Aerobic maintenance without taxing CNS.',
            },
            {
              dayOffset: 2,
              preferredSlots: ['lunch', 'anytime', 'evening'],
              title: 'Easy Aerobic Recovery Run',
              category: 'easy_run',
              durationMin: 45,
              intensity: 'low',
              rpe: 4,
              tss: 36,
              aero: 34,
              ecc: 14,
              cns: 8,
              rationale: 'Additional Zone 2 volume to meet weekly running target.',
            },
            {
              dayOffset: 5,
              preferredSlots: ['anytime', 'evening'],
              title: 'Weekend Easy Trail / Park Run',
              category: 'easy_run',
              durationMin: 50,
              intensity: 'low',
              rpe: 4,
              tss: 42,
              aero: 38,
              ecc: 16,
              cns: 10,
              rationale: 'Flexible weekend aerobic mileage.',
            },
          ]
        : [
            {
              dayOffset: 1,
              preferredSlots: ['lunch', 'anytime', 'evening'],
              title: 'Aerobic Maintenance Run',
              category: 'easy_run',
              durationMin: 45,
              intensity: 'low',
              rpe: 4,
              tss: 38,
              aero: 34,
              ecc: 14,
              cns: 8,
              rationale: 'Minimum effective dose to preserve running economy.',
            },
            {
              dayOffset: 5,
              preferredSlots: ['anytime', 'evening'],
              title: 'Easy Weekend Jog',
              category: 'easy_run',
              durationMin: 50,
              intensity: 'low',
              rpe: 4,
              tss: 42,
              aero: 38,
              ecc: 16,
              cns: 10,
              rationale: 'Low-stress aerobic maintenance.',
            },
            {
              dayOffset: 3,
              preferredSlots: ['lunch', 'anytime', 'evening'],
              title: 'Mid-Week Easy Aerobic Run',
              category: 'easy_run',
              durationMin: 45,
              intensity: 'low',
              rpe: 4,
              tss: 36,
              aero: 32,
              ecc: 14,
              cns: 8,
              rationale: 'Steady aerobic touchpoint within maintenance budget.',
            },
            {
              dayOffset: 6,
              preferredSlots: ['anytime', 'evening'],
              title: 'Sunday Easy Endurance Jog',
              category: 'easy_run',
              durationMin: 55,
              intensity: 'low',
              rpe: 4,
              tss: 46,
              aero: 42,
              ecc: 18,
              cns: 10,
              rationale: 'Conversational weekend mileage.',
            },
          ];

  const selectedTemplates: RunTemplate[] = [];
  for (let i = 0; i < dir.maxSessionsPerWeek; i++) {
    if (i < baseTemplates.length) {
      selectedTemplates.push(baseTemplates[i]);
    } else {
      selectedTemplates.push({
        dayOffset: i % 7,
        preferredSlots: ['lunch', 'anytime', 'evening'],
        title: `Easy Aerobic Volume #${i + 1}`,
        category: 'easy_run',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 36,
        aero: 32,
        ecc: 14,
        cns: 8,
        rationale: 'Additional conversational Zone 2 run to fulfill weekly session target.',
      });
    }
  }

  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    30,
    150,
  );

  let sessions: SztabSession[] = [];
  const allScheduled = [...existingSessions];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const desiredDuration = targetDurations[idx] ?? tpl.durationMin;
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidSameSportOnDay: 'biegatak',
    });
    if (!placement) continue;

    const { steps } = validateBiegatakWorkoutSteps(
      buildSteps(tpl.category, placement.durationMin, loadedCtx.profile),
      tpl.title,
      loadedCtx.profile,
    );

    const baseSession: SztabSession = {
      id: `sz-run-${placement.date}-${tpl.category}-${idx}`,
      sport: 'biegatak',
      date: placement.date,
      slot: placement.slot,
      startTime: placement.startTime,
      durationMin: tpl.durationMin,
      title: tpl.title,
      subtitle: `BiegaTak · VDOT ${loadedCtx.profile.vdot ?? 49} · ${loadedCtx.memories.length} memories`,
      category: tpl.category,
      harnessUsed: 'biegatak-snapshot-science',
      intensity: tpl.intensity,
      rpe: tpl.rpe,
      systemLoad: {
        aerobic_cardio: tpl.aero,
        muscular_eccentric: tpl.ecc,
        tendon_pulley: 8,
        cns_metabolic: tpl.cns,
        totalTss: tpl.tss,
      },
      rationale: tpl.rationale,
      priorityTier: dir.priorityTier,
      deepLink: '/biegatak/dist/index.html',
      orchestratedBy: 'sztab',
      intervalsSteps: steps,
      syncStatus: 'staged',
    };

    const scaled = scaleDurationAndLoad(baseSession, placement.durationMin);
    const scaledSteps = validateBiegatakWorkoutSteps(
      buildSteps(tpl.category, scaled.durationMin, loadedCtx.profile),
      tpl.title,
      loadedCtx.profile,
    ).steps;
    const scaledSpecs = computeRunSpecifics(
      tpl.category,
      scaled.durationMin,
      scaledSteps,
      loadedCtx.profile.physiology.thresholdPaceMps,
    );
    scaled.intervalsSteps = scaledSteps;
    scaled.distanceKm = scaledSpecs.distanceKm;
    scaled.targetPace = scaledSpecs.targetPace;
    scaled.targetHrZone = scaledSpecs.targetHrZone;

    sessions.push(scaled);
    allScheduled.push(scaled);
  }

  sessions = rebalanceSportTargetVolume(sessions, 'biegatak', dir.maxHoursPerWeek).map((s) => {
    const nextSteps = validateBiegatakWorkoutSteps(
      buildSteps(s.category, s.durationMin, loadedCtx.profile),
      s.title,
      loadedCtx.profile,
    ).steps;
    const sp = computeRunSpecifics(
      s.category,
      s.durationMin,
      nextSteps,
      loadedCtx.profile.physiology.thresholdPaceMps,
    );
    return {
      ...s,
      orchestratedBy: 'sztab',
      intervalsSteps: nextSteps,
      distanceKm: sp.distanceKm,
      targetPace: sp.targetPace,
      targetHrZone: sp.targetHrZone,
    };
  });
  const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);

  return finalizeBiegatakResult({
    sessions,
    note: `BiegaTak (${loadedCtx.memories.length} memories, threshold ${formatPaceFromMps(loadedCtx.profile.physiology.thresholdPaceMps)}) scheduled ${sessions.length}/${dir.maxSessionsPerWeek} run(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h target) under ${dir.priorityTier} tier.`,
    usedLiveApi: false,
    harnessUsed: 'biegatak-snapshot-science',
  });
}
