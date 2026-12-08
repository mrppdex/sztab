import { analyzeCausalEdges, findBusyConflicts } from '../engine/interference.ts';
import {
  defaultStartTimeForSlot,
  enforcePlanConstraints,
  findBestPlacement,
  getOpenSlotsForDay,
  LUNCH_MAX_MINUTES,
  modulateSessionLoad,
  normalizeStartTimeForSlot,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  DirectorMemoryCategory,
  DirectorMemoryItem,
  NegotiationTurn,
  OrchestrationConfig,
  OrchestrationProposal,
  PlanDiffItem,
  SportId,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';
import {
  buildDefaultBiegatakSteps,
  computeRunSpecifics,
  proposeBiegatakSessions,
  validateBiegatakWorkoutSteps,
} from './biegatakAdapter.ts';
import { proposeCruxlabSessions } from './cruxlabAdapter.ts';
import {
  filterToFieldworkLibrary,
  loadFieldworkExerciseLibrary,
  proposeFieldworkSessions,
  type FieldworkExerciseLibrary,
} from './fieldworkAdapter.ts';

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

const SPEAKER_LABELS: Record<'director' | SportId, string> = {
  director: 'Head-Coach Director (AI)',
  biegatak: 'BiegaTak Run Coach',
  fieldwork: 'Fieldwork Strength Coach',
  cruxlab: 'CruxLab Climb Coach',
};

const SPORT_DEEP_LINKS: Record<SportId, string> = {
  biegatak: '/biegatak/dist/index.html',
  fieldwork: '/strength/index.html',
  cruxlab: '/cruxlab/dist/index.html',
};

function sanitizeAiSessions(
  rawSessions: NonNullable<AiOrchestrationPayload['sessions']>,
  config: OrchestrationConfig,
  busyBlocks: CalendarBusyBlock[],
  draftSessions: SztabSession[],
  fieldworkLibrary: FieldworkExerciseLibrary,
): SztabSession[] {
  const validSports: SportId[] = ['biegatak', 'fieldwork', 'cruxlab'];
  const validSlots: TimeSlot[] = ['lunch', 'evening', 'anytime'];
  const validIntensities: SztabSession['intensity'][] = ['low', 'moderate', 'high', 'max'];

  const built: SztabSession[] = [];
  rawSessions.forEach((raw, idx) => {
    const sport = validSports.includes(raw.sport as SportId) ? (raw.sport as SportId) : null;
    if (!sport) return;
    const dir = config.sportDirectives[sport];
    if (!dir || !dir.included || dir.priorityTier === 'excluded') return;

    const draftMatch =
      (raw.id ? draftSessions.find((d) => d.id === raw.id) : undefined) ??
      draftSessions.find((d) => d.sport === sport && d.category === raw.category) ??
      draftSessions.filter((d) => d.sport === sport)[
        built.filter((b) => b.sport === sport).length
      ];

    const date =
      typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
        ? raw.date
        : config.availability[idx % config.availability.length]?.date ?? config.weekStartIso;
    const slot: TimeSlot = validSlots.includes(raw.slot as TimeSlot)
      ? (raw.slot as TimeSlot)
      : 'evening';
    const durationMin = Math.max(20, Math.min(180, Math.round(Number(raw.durationMin) || 50)));
    const startTime = normalizeStartTimeForSlot(slot, raw.startTime);
    const intensity: SztabSession['intensity'] = validIntensities.includes(
      raw.intensity as SztabSession['intensity'],
    )
      ? (raw.intensity as SztabSession['intensity'])
      : 'moderate';
    const rpe = Math.max(1, Math.min(10, Math.round(Number(raw.rpe) || 6)));
    const sl = raw.systemLoad ?? {};
    const totalTss = Math.max(15, Math.min(200, Math.round(Number(sl.totalTss) || durationMin * 0.9)));
    const title = String(raw.title || `${sport} session`).trim().slice(0, 90);

    let exercises: string[] | undefined = Array.isArray(raw.exercises)
      ? raw.exercises.map((e) => String(e)).filter(Boolean).slice(0, 8)
      : draftMatch?.exercises;
    let exerciseIds: string[] | undefined = draftMatch?.exerciseIds;

    if (sport === 'fieldwork') {
      const validated = filterToFieldworkLibrary(
        exercises,
        fieldworkLibrary,
        draftMatch?.exercises,
      );
      exercises = validated.exercises;
      exerciseIds = validated.exerciseIds;
    }

    const category = String(raw.category || draftMatch?.category || 'general').trim().slice(0, 40);
    const intervalsSteps =
      sport === 'biegatak'
        ? validateBiegatakWorkoutSteps(
            draftMatch?.intervalsSteps && draftMatch.intervalsSteps.length > 0
              ? draftMatch.intervalsSteps
              : buildDefaultBiegatakSteps(category, durationMin),
            title,
          ).steps
        : draftMatch?.intervalsSteps;

    const runSpecs =
      sport === 'biegatak'
        ? computeRunSpecifics(category, durationMin, intervalsSteps ?? [])
        : null;

    built.push({
      id:
        typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : `sz-ai-${sport}-${date}-${idx}`,
      sport,
      date,
      slot,
      startTime,
      durationMin,
      title,
      subtitle: draftMatch?.subtitle ?? `${SPEAKER_LABELS[sport]} · AI Orchestrated`,
      category,
      fieldworkPlanId: draftMatch?.fieldworkPlanId,
      harnessUsed: draftMatch?.harnessUsed ?? 'director-ai',
      orchestratedBy: 'sztab',
      intensity,
      rpe,
      systemLoad: {
        aerobic_cardio: Math.max(0, Math.round(Number(sl.aerobic_cardio) || (sport === 'biegatak' ? totalTss * 0.8 : 15))),
        muscular_eccentric: Math.max(0, Math.round(Number(sl.muscular_eccentric) || (sport === 'fieldwork' ? 30 : 20))),
        tendon_pulley: Math.max(0, Math.round(Number(sl.tendon_pulley) || (sport === 'cruxlab' ? 32 : 8))),
        cns_metabolic: Math.max(0, Math.round(Number(sl.cns_metabolic) || Math.round(totalTss * 0.45))),
        totalTss,
      },
      rationale: String(raw.rationale || 'Orchestrated by SZTAB AI Director.').trim(),
      priorityTier: dir.priorityTier,
      deepLink: SPORT_DEEP_LINKS[sport],
      ...(runSpecs
        ? {
            distanceKm: runSpecs.distanceKm,
            targetPace: runSpecs.targetPace,
            targetHrZone: runSpecs.targetHrZone,
          }
        : {}),
      intervalsSteps,
      exercises,
      exerciseIds,
      syncStatus: 'staged',
    });
  });

  return enforcePlanConstraints(built, config, busyBlocks);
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

const VALID_MEMORY_CATEGORIES = new Set<DirectorMemoryCategory>([
  'injury',
  'preference',
  'physiology',
  'schedule',
  'equipment',
  'goal',
  'coach_note',
]);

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

function buildOrchestrationPrompt(
  config: OrchestrationConfig,
  draftSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[],
  fieldworkLibrary: FieldworkExerciseLibrary,
  revisionContext?: {
    previousProposedSessions?: SztabSession[];
    revisionFeedback?: string;
    directorMemories?: DirectorMemoryItem[];
  },
): { system: string; user: string } {
  const revisionInstruction = revisionContext?.revisionFeedback?.trim()
    ? `\n8. REVISION MODE: The athlete reviewed the previously proposed plan (\`currentProposedPlan\`) and provided \`athleteRevisionFeedback\`. Revise \`currentProposedPlan\` to directly honor their feedback while preserving all safety, slot, Irish-holiday, and Fieldwork-library constraints. Explicitly explain what changed in \`negotiation\` and \`summary\`.`
    : '';
  const system = `You are the Head-Coach Director of SZTAB, orchestrating a 3-sport weekly training plan across BiegaTak (running), Fieldwork (strength), and CruxLab (climbing).
You MUST strictly obey EVERY rule below:
1. VOLUME IS A TARGET DIRECTION, NOT AN UPPER CAP TO TRIM: For every included sport, schedule EXACTLY maxSessionsPerWeek sessions totaling approximately maxHoursPerWeek hours. Your role as Head-Coach Director is to ARRANGE the schedule across available windows and ADJUST LOAD/INTENSITY (e.g., Zone 2 easy vs threshold, ARC/technique vs max-hang, upper/mobility vs heavy eccentric lower) to avoid physiological interference — NEVER cut the athlete's target sessions or hours.
2. Excluded sports MUST have 0 sessions.
3. Time slots & Irish Bank Holidays:
   - On standard Monday–Friday workdays, ONLY use "lunch" (45–60 min max, start 12:30) or "evening" (after 6pm, start >= 18:00) — and only if that slot is open on that day.
   - On weekends (Sat/Sun) AND Irish Bank Holidays (marked anytime=true), use "anytime" (flexible start time, no 60m cap).
   - Respect doubleDayAllowed=${config.doubleDayAllowed}.
4. Cross-sport physiological guardrails:
   - >=48h between high-tendon CruxLab sessions.
   - Avoid heavy eccentric lower-body Fieldwork within 36h before a high-intensity or long BiegaTak run.
   - Avoid stacking two high-intensity sessions <16h apart.
   - Avoid Google Calendar busy blocks.
5. ATHLETE PROPOSALS & DIRECTIVES: If \`athleteProposals\` is provided in the input JSON, treat the athlete's written proposals, constraints, and workout ideas as HIGH-PRIORITY instructions (while honoring safety guardrails and slot/Irish-holiday rules), and explicitly address them in the negotiation turns and summary.
6. DOMAIN HARNESS & FIELDWORK LIBRARY FIDELITY: BiegaTak and Fieldwork sessions in \`baselineDraftSessions\` were generated by each sport's own Coach Harness & memory. Preserve BiegaTak's memory-grounded paces/HR zones, and for Fieldwork sessions ONLY use exercises from \`fieldworkExerciseLibrary\` — NEVER invent exercises outside Fieldwork's library.
7. DIRECTOR MEMORY BANK: Honor all durable facts in \`directorMemoryBank\` (from the athlete, BiegaTak, Fieldwork, CruxLab, and prior Director rounds — especially \`pinned: true\` and \`injury\`/\`preference\` facts). If the athlete shares a new durable preference, injury constraint, schedule rule, or goal in \`athleteProposals\` / \`athleteRevisionFeedback\` that is NOT already in \`directorMemoryBank\`, optionally include up to 3 items in \`"newMemories": [{ "category": "injury|preference|physiology|schedule|equipment|goal|coach_note", "fact": "concise durable fact" }]\`.${revisionInstruction}
Keep each rationale to 1 concise sentence and include 3–5 concise negotiation turns.
Return ONLY valid JSON matching this exact schema (top-level key MUST be "sessions"):
{
  "summary": "2 concise sentences summarizing the orchestrated week and load adjustments",
  "newMemories": [{ "category": "preference", "fact": "optional durable fact to save" }],
  "negotiation": [
    { "round": 1, "speaker": "director|biegatak|fieldwork|cruxlab", "stance": "propose|challenge|concede|approve", "message": "concise specific coaching turn" }
  ],
  "sessions": [
    {
      "id": "sz-...",
      "sport": "biegatak|fieldwork|cruxlab",
      "date": "YYYY-MM-DD",
      "slot": "lunch|evening|anytime",
      "startTime": "HH:mm",
      "durationMin": 50,
      "title": "Specific workout title",
      "category": "threshold|intervals|easy_run|long_run|strength_lower|strength_upper|climbing_antagonist|mobility|max_hang|bouldering|endurance_arc",
      "intensity": "low|moderate|high|max",
      "rpe": 6,
      "rationale": "1 concise sentence",
      "exercises": ["optional list for fieldwork"],
      "systemLoad": { "aerobic_cardio": 50, "muscular_eccentric": 25, "tendon_pulley": 10, "cns_metabolic": 30, "totalTss": 60 }
    }
  ]
}`;

  const user = JSON.stringify(
    {
      weekStartIso: config.weekStartIso,
      doubleDayAllowed: config.doubleDayAllowed,
      fieldworkSubFocus: config.fieldworkSubFocus,
      athleteProposals: config.directorPrompt?.trim() || undefined,
      athleteRevisionFeedback: revisionContext?.revisionFeedback?.trim() || undefined,
      directorMemoryBank:
        revisionContext?.directorMemories && revisionContext.directorMemories.length > 0
          ? rankAndSelectMemories(revisionContext.directorMemories).map((m) => ({
              source: m.source,
              category: m.category,
              fact: m.fact,
              pinned: Boolean(m.pinned),
            }))
          : undefined,
      sportDirectives: config.sportDirectives,
      availability: config.availability,
      targetEvents: config.targetEvents,
      busyBlocks,
      fieldworkExerciseLibrary: fieldworkLibrary.catalog.map((e) => e.name),
      currentProposedPlan:
        revisionContext?.previousProposedSessions?.length
          ? revisionContext.previousProposedSessions.map((s) => ({
              id: s.id,
              sport: s.sport,
              date: s.date,
              slot: s.slot,
              startTime: s.startTime,
              durationMin: s.durationMin,
              title: s.title,
              category: s.category,
              intensity: s.intensity,
              exercises: s.exercises,
              totalTss: s.systemLoad.totalTss,
            }))
          : undefined,
      baselineDraftSessions: draftSessions.map((s) => ({
        id: s.id,
        sport: s.sport,
        date: s.date,
        slot: s.slot,
        startTime: s.startTime,
        durationMin: s.durationMin,
        title: s.title,
        category: s.category,
        intensity: s.intensity,
        exercises: s.exercises,
        harnessUsed: s.harnessUsed,
        totalTss: s.systemLoad.totalTss,
      })),
    },
    null,
    2,
  );

  return { system, user };
}

interface AiCallResult {
  ok: boolean;
  payload?: AiOrchestrationPayload;
  modelUsed?: string;
  latencyMs: number;
  error?: string;
}

async function callAiDirector(
  config: OrchestrationConfig,
  draftSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[],
  fieldworkLibrary: FieldworkExerciseLibrary,
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  revisionContext?: {
    previousProposedSessions?: SztabSession[];
    revisionFeedback?: string;
    directorMemories?: DirectorMemoryItem[];
  },
): Promise<AiCallResult> {
  const t0 = Date.now();
  const { system, user } = buildOrchestrationPrompt(
    config,
    draftSessions,
    busyBlocks,
    fieldworkLibrary,
    revisionContext,
  );

  if (config.aiProvider === 'deepseek') {
    const key = apiKeys?.deepseek?.trim();
    if (!key) {
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        error: 'No DeepSeek API key configured (sign in to Cloud Sync or add key in Vault).',
      };
    }
    const model = config.aiModel?.trim() || 'deepseek-chat';
    try {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        max_tokens: 393216,
      };
      // deepseek-chat supports json_object response_format; deepseek-reasoner does not always allow temperature/response_format
      if (!model.includes('reasoner')) {
        body.response_format = { type: 'json_object' };
        body.temperature = 0.3;
      }
      const res = await fetchImpl('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          modelUsed: model,
          latencyMs: Date.now() - t0,
          error: `DeepSeek API returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
        };
      }
      const json = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string;
          message?: { content?: string; reasoning_content?: string };
        }>;
      };
      const choice = json.choices?.[0];
      const rawText = choice?.message?.content ?? '';
      const parsed = extractJsonObject(rawText);
      if (!parsed || !Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
        const finishNote =
          choice?.finish_reason === 'length'
            ? 'truncated at max_tokens'
            : choice?.finish_reason
              ? `finish_reason=${choice.finish_reason}`
              : 'no sessions array';
        const preview = rawText.replace(/\s+/g, ' ').trim().slice(0, 120);
        return {
          ok: false,
          modelUsed: model,
          latencyMs: Date.now() - t0,
          error: `DeepSeek response did not contain a valid JSON sessions array (${finishNote}${preview ? `; preview: "${preview}"` : ''}).`,
        };
      }
      return {
        ok: true,
        payload: parsed,
        modelUsed: model,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      return {
        ok: false,
        modelUsed: model,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? `DeepSeek request failed: ${err.message}` : 'DeepSeek request failed',
      };
    }
  }

  if (config.aiProvider === 'gemini') {
    const key = apiKeys?.gemini?.trim();
    if (!key) {
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        error: 'No Gemini API key configured (sign in to Cloud Sync or add key in Vault).',
      };
    }
    const model = config.aiModel?.trim() || 'gemini-2.5-flash';
    try {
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
              temperature: 0.3,
              maxOutputTokens: 8192,
            },
          }),
          signal: AbortSignal.timeout(90_000),
        },
      );
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return {
          ok: false,
          modelUsed: model,
          latencyMs: Date.now() - t0,
          error: `Gemini API returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
        };
      }
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      const parsed = extractJsonObject(rawText);
      if (!parsed || !Array.isArray(parsed.sessions) || parsed.sessions.length === 0) {
        return {
          ok: false,
          modelUsed: model,
          latencyMs: Date.now() - t0,
          error: 'Gemini response did not contain a valid JSON sessions array.',
        };
      }
      return {
        ok: true,
        payload: parsed,
        modelUsed: model,
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      return {
        ok: false,
        modelUsed: model,
        latencyMs: Date.now() - t0,
        error: err instanceof Error ? `Gemini request failed: ${err.message}` : 'Gemini request failed',
      };
    }
  }

  return {
    ok: false,
    latencyMs: Date.now() - t0,
  };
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

  // Round 1: Domain Proposals (each domain runs its own coach harness, memories & library)
  const biegatakRes = await proposeBiegatakSessions(
    effectiveConfig,
    [],
    busyBlocks,
    apiKeys,
    fetchImpl,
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

  const cruxlabRes = await proposeCruxlabSessions(effectiveConfig, biegatakRes.sessions, busyBlocks);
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

  const fieldworkLibrary = await loadFieldworkExerciseLibrary();
  const fieldworkRes = await proposeFieldworkSessions(
    effectiveConfig,
    [...biegatakRes.sessions, ...cruxlabRes.sessions],
    busyBlocks,
    apiKeys,
    fetchImpl,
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

  // Round 2: Cross-Sport Causal & Calendar Conflict Resolution (strictly inside the 7-day microcycle)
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

  // Round 2.5 / 3: Real AI Orchestration when DeepSeek or Gemini is selected
  let aiUsed = false;
  let aiModelUsed: string | undefined;
  let aiLatencyMs: number | undefined;
  let aiFallbackReason: string | undefined;
  let aiSummary: string | undefined;
  const extractedMemories: DirectorMemoryItem[] = extractDeterministicMemories(
    [config.directorPrompt, revisionFeedback].filter(Boolean).join('. '),
    directorMemories,
  );

  if (effectiveConfig.aiProvider === 'deepseek' || effectiveConfig.aiProvider === 'gemini') {
    const aiRes = await callAiDirector(
      effectiveConfig,
      combined,
      busyBlocks,
      fieldworkLibrary,
      apiKeys,
      fetchImpl,
      revisionFeedback || directorMemories.length > 0
        ? {
            previousProposedSessions: options?.previousProposedSessions,
            revisionFeedback: revisionFeedback || undefined,
            directorMemories,
          }
        : undefined,
    );
    aiLatencyMs = aiRes.latencyMs;
    aiModelUsed = aiRes.modelUsed;

    if (aiRes.ok && aiRes.payload?.sessions) {
      const sanitized = sanitizeAiSessions(
        aiRes.payload.sessions,
        effectiveConfig,
        busyBlocks,
        combined,
        fieldworkLibrary,
      );
      if (sanitized.length > 0) {
        combined = sanitized;
        edges = analyzeCausalEdges(combined);
        aiUsed = true;
        aiSummary = aiRes.payload.summary?.trim();

        if (Array.isArray(aiRes.payload.newMemories)) {
          const existingSet = new Set(
            [...directorMemories, ...extractedMemories].map((m) => m.fact.trim().toLowerCase()),
          );
          for (const rawMem of aiRes.payload.newMemories.slice(0, 3)) {
            const fact = typeof rawMem?.fact === 'string' ? rawMem.fact.trim() : '';
            if (!fact || existingSet.has(fact.toLowerCase())) continue;
            existingSet.add(fact.toLowerCase());
            const cat: DirectorMemoryCategory = VALID_MEMORY_CATEGORIES.has(
              rawMem?.category as DirectorMemoryCategory,
            )
              ? (rawMem.category as DirectorMemoryCategory)
              : 'preference';
            extractedMemories.push({
              id: `mem-ai-${Date.now().toString(36)}-${extractedMemories.length}`,
              source: 'director',
              category: cat,
              fact,
              pinned: false,
              createdAt: now(),
              updatedAt: now(),
            });
          }
        }

        if (Array.isArray(aiRes.payload.negotiation) && aiRes.payload.negotiation.length > 0) {
          const validStances: NegotiationTurn['stance'][] = [
            'propose',
            'challenge',
            'concede',
            'approve',
            'veto',
          ];
          const validSpeakers: Array<'director' | SportId> = [
            'director',
            'biegatak',
            'fieldwork',
            'cruxlab',
          ];
          aiRes.payload.negotiation.forEach((turn, idx) => {
            const spk = validSpeakers.includes(turn.speaker as 'director' | SportId)
              ? (turn.speaker as 'director' | SportId)
              : 'director';
            const stance = validStances.includes(turn.stance as NegotiationTurn['stance'])
              ? (turn.stance as NegotiationTurn['stance'])
              : 'propose';
            if (turn.message && String(turn.message).trim()) {
              trace.push({
                id: `turn-ai-${idx}`,
                round: Number(turn.round) || 2,
                speaker: spk,
                speakerLabel: SPEAKER_LABELS[spk],
                stance,
                message: String(turn.message).trim(),
                timestamp: now(),
              });
            }
          });
        }
      } else {
        aiFallbackReason = 'AI returned 0 valid sessions after constraint checks; kept deterministic plan.';
      }
    } else {
      aiFallbackReason = aiRes.error || 'AI provider unavailable; used deterministic local staff.';
    }

    if (!aiUsed && aiFallbackReason) {
      trace.push({
        id: 'turn-2-ai-fallback',
        round: 2,
        speaker: 'director',
        speakerLabel: 'Head-Coach Director',
        stance: 'concede',
        message: `AI orchestration fallback (${config.aiProvider}): ${aiFallbackReason} Using deterministic constraint-checked staff plan.`,
        timestamp: now(),
      });
    }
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
  };
}
