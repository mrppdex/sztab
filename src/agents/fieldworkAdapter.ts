import { addDaysIso } from '../engine/loadForecast.ts';
import {
  allocateSportDurations,
  findBestPlacement,
  rebalanceSportTargetVolume,
  scaleDurationAndLoad,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  DirectorMemoryItem,
  FieldworkSubFocus,
  OrchestrationConfig,
  SlotDirective,
  SztabSession,
  TimeSlot,
  TrainingTrackId,
} from '../types/sztab.ts';

export interface FieldworkLibraryEntry {
  id: string;
  name: string;
  category?: string;
  pattern?: string;
}

export interface FieldworkExerciseLibrary {
  catalog: FieldworkLibraryEntry[];
  byId: Map<string, FieldworkLibraryEntry>;
  byNameLower: Map<string, FieldworkLibraryEntry>;
  fromLiveEngine: boolean;
}

const FALLBACK_FIELDWORK_CATALOG: FieldworkLibraryEntry[] = [
  { id: 'bulgarian-split-squat', name: 'Bulgarian split squat', pattern: 'squat' },
  { id: 'single-leg-deadlift', name: 'Single-leg deadlift', pattern: 'hinge' },
  { id: 'nordic-hamstring', name: 'Nordic hamstring eccentric', pattern: 'hinge' },
  { id: 'bent-knee-calf-raise', name: 'Bent-knee calf raise', pattern: 'hinge' },
  { id: 'copenhagen-plank', name: 'Copenhagen adductor plank', pattern: 'core' },
  { id: 'single-leg-bridge', name: 'Single-leg bridge', pattern: 'hinge' },
  { id: 'calf-raise', name: 'Calf raise', pattern: 'hinge' },
  { id: 'side-lying-hip-abduction', name: 'Side-lying hip abduction', pattern: 'core' },
  { id: 'pogo-hop', name: 'Low pogo hops', pattern: 'conditioning' },
  { id: 'reverse-lunge', name: 'Reverse lunge', pattern: 'squat' },
  { id: 'lateral-lunge', name: 'Lateral lunge', pattern: 'squat' },
  { id: 'bodyweight-squat', name: 'Bodyweight squat', pattern: 'squat' },
  { id: 'good-morning', name: 'Bodyweight good morning', pattern: 'hinge' },
  { id: 'hamstring-walkout', name: 'Hamstring walkout', pattern: 'hinge' },
  { id: 'push-up', name: 'Push-up', pattern: 'push' },
  { id: 'pike-push-up', name: 'Pike push-up', pattern: 'push' },
  { id: 'scapular-push-up', name: 'Scapular push-up', pattern: 'push' },
  { id: 'scapular-pull-up', name: 'Scapular pull-up', pattern: 'pull' },
  { id: 'prone-w-pull', name: 'Prone W pull', pattern: 'pull' },
  { id: 'prone-t-raise', name: 'Prone T raise', pattern: 'pull' },
  { id: 'band-row', name: 'Seated band row', pattern: 'pull' },
  { id: 'lock-off-pull-up', name: '90° lock-off pull-up', pattern: 'pull' },
  { id: 'tuck-hollow-hold', name: 'Tuck hollow hold', pattern: 'core' },
  { id: 'hanging-knee-to-bar', name: 'Hanging knee-to-bar raise', pattern: 'core' },
  { id: 'forearm-plank', name: 'Forearm plank', pattern: 'core' },
  { id: 'side-plank', name: 'Side plank', pattern: 'core' },
  { id: 'dead-bug', name: 'Dead bug', pattern: 'core' },
  { id: 'bird-dog', name: 'Bird dog', pattern: 'core' },
  { id: 'open-book', name: 'Open book', pattern: 'mobility' },
  { id: 'ankle-rock', name: 'Ankle rocks', pattern: 'mobility' },
  { id: 'wrist-rock', name: 'Wrist rocks', pattern: 'mobility' },
  { id: 'hip-flexor-stretch', name: 'Half-kneeling hip flexor stretch', pattern: 'mobility' },
  { id: 'supine-hamstring-stretch', name: 'Supine hamstring stretch', pattern: 'mobility' },
  { id: 'forearm-release', name: 'Forearm release', pattern: 'mobility' },
  { id: 'arm-circles', name: 'Arm circles', pattern: 'mobility' },
  { id: 'childs-pose', name: 'Child’s pose', pattern: 'mobility' },
];

let cachedLibrary: FieldworkExerciseLibrary | null = null;

async function tryImportModule(urls: string[]): Promise<any | null> {
  for (const url of urls) {
    try {
      return await import(/* @vite-ignore */ url);
    } catch {
      // Try next path
    }
  }
  return null;
}

function getNodeInfo(): { isNode: boolean; cwd: string | null } {
  const proc = (
    globalThis as {
      process?: { versions?: { node?: string }; cwd?: () => string };
    }
  ).process;
  const isNode = Boolean(proc?.versions?.node);
  const cwd = typeof proc?.cwd === 'function' ? proc.cwd() : null;
  return { isNode, cwd };
}

function buildNodeSiblingUrl(segments: string[]): string | null {
  try {
    return new URL(segments.join('/'), import.meta.url).href;
  } catch {
    return null;
  }
}

async function loadFieldworkOrchestrator(): Promise<{
  proposeFieldworkMicrocycle: (
    directive?: Record<string, unknown>,
    fieldworkState?: Record<string, unknown>,
    peerContext?: Record<string, unknown>,
  ) => Promise<any>;
} | null> {
  const isBrowser = typeof window !== 'undefined';
  const { isNode, cwd } = !isBrowser ? getNodeInfo() : { isNode: false, cwd: null };
  const fromMeta = isNode
    ? buildNodeSiblingUrl(['..', '..', '..', 'strength', 'coach', 'orchestrator.mjs'])
    : null;
  const urls = isBrowser
    ? ['/strength/coach/orchestrator.mjs', '../strength/coach/orchestrator.mjs']
    : isNode
      ? [
          ...(fromMeta ? [fromMeta] : []),
          ...(cwd
            ? [
                `file://${cwd}/../strength/coach/orchestrator.mjs`,
                `file://${cwd}/strength/coach/orchestrator.mjs`,
              ]
            : []),
        ]
      : [];
  const mod = await tryImportModule(urls);
  return typeof mod?.proposeFieldworkMicrocycle === 'function' ? mod : null;
}

async function loadFieldworkEngine(): Promise<{
  getExerciseCatalog: () => FieldworkLibraryEntry[];
} | null> {
  const isBrowser = typeof window !== 'undefined';
  const { isNode, cwd } = !isBrowser ? getNodeInfo() : { isNode: false, cwd: null };
  const fromMeta = isNode
    ? buildNodeSiblingUrl(['..', '..', '..', 'strength', 'engine.mjs'])
    : null;
  const urls = isBrowser
    ? ['/strength/engine.mjs', '../strength/engine.mjs']
    : isNode
      ? [
          ...(fromMeta ? [fromMeta] : []),
          ...(cwd
            ? [
                `file://${cwd}/../strength/engine.mjs`,
                `file://${cwd}/strength/engine.mjs`,
              ]
            : []),
        ]
      : [];
  const mod = await tryImportModule(urls);
  return typeof mod?.getExerciseCatalog === 'function' ? mod : null;
}

function buildLibraryIndex(
  catalog: FieldworkLibraryEntry[],
  fromLiveEngine: boolean,
): FieldworkExerciseLibrary {
  const byId = new Map<string, FieldworkLibraryEntry>();
  const byNameLower = new Map<string, FieldworkLibraryEntry>();
  for (const entry of catalog) {
    if (!entry?.id || !entry?.name) continue;
    byId.set(entry.id.toLowerCase(), entry);
    byNameLower.set(entry.name.trim().toLowerCase(), entry);
  }
  return { catalog, byId, byNameLower, fromLiveEngine };
}

export async function loadFieldworkExerciseLibrary(): Promise<FieldworkExerciseLibrary> {
  if (cachedLibrary?.fromLiveEngine) return cachedLibrary;
  const engine = await loadFieldworkEngine();
  if (engine) {
    try {
      const liveCatalog = engine.getExerciseCatalog();
      if (Array.isArray(liveCatalog) && liveCatalog.length > 0) {
        cachedLibrary = buildLibraryIndex(liveCatalog, true);
        return cachedLibrary;
      }
    } catch {
      // Fall back to static catalog
    }
  }
  if (!cachedLibrary) {
    cachedLibrary = buildLibraryIndex(FALLBACK_FIELDWORK_CATALOG, false);
  }
  return cachedLibrary;
}

function extractExerciseBaseAndDose(raw: string): { base: string; dose: string } {
  const trimmed = String(raw || '').trim();
  // Match "Name — 3x6" or "Name – 3x10" or "Name: 3x10"
  const dashMatch = trimmed.match(/^(.+?)\s+[—–:]\s+(.+)$/);
  if (dashMatch) {
    return { base: dashMatch[1].trim(), dose: dashMatch[2].trim() };
  }
  // Match "Name (3x6)"
  const parenMatch = trimmed.match(/^(.+?)\s+\(([^)]+)\)$/);
  if (parenMatch) {
    return { base: parenMatch[1].trim(), dose: parenMatch[2].trim() };
  }
  // Match "Name 3x6" or "Name 4x30s"
  const repMatch = trimmed.match(/^(.+?)\s+(\d+\s*x\s*\d+.*)$/i);
  if (repMatch) {
    return { base: repMatch[1].trim(), dose: repMatch[2].trim() };
  }
  return { base: trimmed, dose: '' };
}

export function filterToFieldworkLibrary(
  rawExercises: string[] | undefined,
  library: FieldworkExerciseLibrary,
  fallbackExercises: string[] = ['Bulgarian split squat 3x6', 'Single-leg deadlift 3x8', 'Copenhagen adductor plank 3x25s'],
): { exercises: string[]; exerciseIds: string[]; droppedCount: number } {
  const matched: string[] = [];
  const exerciseIds: string[] = [];
  let droppedCount = 0;

  for (const raw of rawExercises ?? []) {
    const { base, dose } = extractExerciseBaseAndDose(raw);
    if (!base) continue;
    const key = base.toLowerCase();
    const hit = library.byId.get(key) ?? library.byNameLower.get(key);
    if (!hit) {
      droppedCount += 1;
      continue;
    }
    if (!exerciseIds.includes(hit.id)) {
      exerciseIds.push(hit.id);
    }
    matched.push(dose ? `${hit.name} (${dose})` : hit.name);
  }

  if (matched.length > 0) {
    return { exercises: matched, exerciseIds, droppedCount };
  }

  // Validate fallbackExercises through the same library
  const fbMatched: string[] = [];
  const fbIds: string[] = [];
  for (const fb of fallbackExercises) {
    const { base, dose } = extractExerciseBaseAndDose(fb);
    const key = base.toLowerCase();
    const hit = library.byId.get(key) ?? library.byNameLower.get(key);
    if (hit) {
      if (!fbIds.includes(hit.id)) fbIds.push(hit.id);
      fbMatched.push(dose ? `${hit.name} (${dose})` : hit.name);
    }
  }
  return {
    exercises: fbMatched.length > 0 ? fbMatched : [library.catalog[0]?.name || 'Bodyweight squat'],
    exerciseIds: fbIds.length > 0 ? fbIds : [library.catalog[0]?.id || 'bodyweight-squat'],
    droppedCount,
  };
}

function readLocalJson(key: string): any {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function loadFieldworkStateAndMemory(
  fetchImpl: typeof fetch = fetch,
): Promise<{
  fieldworkState: Record<string, unknown>;
  peerContext: Record<string, unknown>;
  memoryCount: number;
}> {
  let adaptive = readLocalJson('fieldwork.adaptive.v2');
  const checkIn = readLocalJson('fieldwork.checkin') ?? readLocalJson('fieldwork.checkIn');
  const setup = readLocalJson('fieldwork.setup');
  let coachHistory = readLocalJson('fieldwork.coachHistory');
  const gearMode = readLocalJson('fieldwork.gearMode');
  const equipmentIds = readLocalJson('fieldwork.equipmentIds');

  let peerContext: Record<string, unknown> = {};

  if (typeof window !== 'undefined' && typeof fetchImpl === 'function') {
    if (!adaptive) {
      try {
        const res = await fetchImpl('/api/sync/state/fieldwork', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as { state?: Record<string, any> } | null;
          if (data?.state) {
            adaptive = data.state.adaptive ?? adaptive;
            if (!coachHistory && Array.isArray(data.state.coachHistory)) {
              coachHistory = data.state.coachHistory;
            }
          }
        }
      } catch {
        // Offline / unauthenticated fallback
      }
    }

    try {
      const ctxRes = await fetchImpl('/api/coach/context?app=fieldwork&days=14', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
      });
      if (ctxRes.ok) {
        const ctxJson = await ctxRes.json().catch(() => null);
        if (ctxJson && typeof ctxJson === 'object') {
          peerContext = ctxJson as Record<string, unknown>;
        }
      }
    } catch {
      // Ignore context fetch errors
    }
  }

  const rawEquip = Array.isArray(adaptive?.profile?.equipment)
    ? adaptive.profile.equipment
    : Array.isArray(setup?.sessionEquipment)
      ? setup.sessionEquipment
      : Array.isArray(equipmentIds)
        ? equipmentIds
        : [];
  const resolvedEquipmentIds = Array.from(
    new Set(rawEquip.map((e: unknown) => String(e || '').trim()).filter(Boolean)),
  );

  const historyList = Array.isArray(coachHistory) ? coachHistory : [];
  const loggedSessions = Array.isArray(adaptive?.sessions) ? adaptive.sessions : [];
  const coachMemories = Array.isArray(adaptive?.coachMemories) ? adaptive.coachMemories : [];
  const memoryCount = coachMemories.length + historyList.length + loggedSessions.length;

  // Ignore checkIn.soreness if checkIn date/timestamp is >72h old
  let sanitizedCheckIn = checkIn;
  if (checkIn && typeof checkIn === 'object' && checkIn.soreness) {
    const rawTs = checkIn.updatedAt ?? checkIn.timestamp ?? checkIn.date;
    const parsedTs =
      typeof rawTs === 'number'
        ? rawTs
        : typeof rawTs === 'string' && rawTs.trim()
          ? Date.parse(rawTs)
          : NaN;
    if (Number.isFinite(parsedTs) && Date.now() - parsedTs > 72 * 60 * 60 * 1000) {
      const { soreness: _ignored, ...rest } = checkIn;
      sanitizedCheckIn = rest;
    }
  }

  return {
    fieldworkState: {
      ...(adaptive ? { adaptive } : {}),
      ...(sanitizedCheckIn ? { checkIn: sanitizedCheckIn } : {}),
      ...(setup ? { setup } : {}),
      ...(gearMode ? { gearMode } : {}),
      ...(resolvedEquipmentIds.length > 0 ? { equipmentIds: resolvedEquipmentIds } : {}),
      coachMemories,
      coachHistory: historyList,
    },
    peerContext,
    memoryCount,
  };
}

export function recommendFallbackEquipment(opts: {
  availableEquipment: string[];
  planId: string;
  climbFocus?: 'full' | 'fingers';
  intensity: SztabSession['intensity'];
  capLowerEccentric?: boolean;
  suppressFingerboard?: boolean;
}): {
  gearMode: 'bodyweight' | 'equipment';
  equipmentIds: string[];
  equipmentLabel: string;
  equipmentRationale: string;
} {
  const owned = new Set(opts.availableEquipment.map((e) => e.toLowerCase()));
  if (owned.size === 0 || opts.planId === 'hands' || opts.capLowerEccentric || opts.intensity === 'low') {
    if (opts.capLowerEccentric && owned.has('band') && opts.planId !== 'hands') {
      return {
        gearMode: 'equipment',
        equipmentIds: ['band'],
        equipmentLabel: 'band',
        equipmentRationale: 'Light band prehab recommended while lower eccentric is capped.',
      };
    }
    return {
      gearMode: 'bodyweight',
      equipmentIds: [],
      equipmentLabel: 'Bodyweight only',
      equipmentRationale:
        owned.size === 0
          ? 'Bodyweight only (no owned equipment configured).'
          : 'Bodyweight only for low-stress mobility/recovery.',
    };
  }

  if (opts.planId === 'climb' && opts.climbFocus === 'fingers' && !opts.suppressFingerboard) {
    const fingerGear = ['bm2000', 'bm1000', 'pinch', 'plates', 'pulley', 'band'].filter((g) =>
      owned.has(g),
    );
    if (fingerGear.length > 0) {
      return {
        gearMode: 'equipment',
        equipmentIds: fingerGear,
        equipmentLabel: fingerGear.join(', '),
        equipmentRationale: 'Fingerboard & loading gear selected for tendon protocol.',
      };
    }
  }

  if (opts.planId === 'climb') {
    const climbGear = ['rings', 'pullup_bar', 'band', 'dumbbells', 'kettlebell'].filter((g) =>
      owned.has(g),
    );
    if (climbGear.length > 0) {
      return {
        gearMode: 'equipment',
        equipmentIds: climbGear,
        equipmentLabel: climbGear.join(', '),
        equipmentRationale: 'Owned climbing strength & antagonist gear selected.',
      };
    }
  }

  if (opts.planId === 'run') {
    const runGear = ['kettlebell', 'dumbbells', 'band', 'box'].filter((g) => owned.has(g));
    if (runGear.length > 0) {
      return {
        gearMode: 'equipment',
        equipmentIds: runGear,
        equipmentLabel: runGear.join(', '),
        equipmentRationale: 'Owned lower/trunk resistance gear selected for runner strength.',
      };
    }
  }

  return {
    gearMode: 'bodyweight',
    equipmentIds: [],
    equipmentLabel: 'Bodyweight only',
    equipmentRationale: 'Bodyweight conditioning prescribed.',
  };
}

export function resolveEffectiveFieldworkSubFocus(
  config: OrchestrationConfig,
): FieldworkSubFocus {
  const climbingExcluded =
    !config.sportDirectives.cruxlab.included ||
    config.sportDirectives.cruxlab.priorityTier === 'excluded';
  const runningExcluded =
    !config.sportDirectives.biegatak.included ||
    config.sportDirectives.biegatak.priorityTier === 'excluded';

  if (climbingExcluded && config.fieldworkSubFocus === 'climbing_antagonist') {
    return runningExcluded ? 'general_strength' : 'running_support';
  }
  if (runningExcluded && config.fieldworkSubFocus === 'running_support') {
    return climbingExcluded ? 'general_strength' : 'climbing_antagonist';
  }
  return config.fieldworkSubFocus;
}

interface StrengthTemplate {
  dayOffset: number;
  preferredSlots: TimeSlot[];
  title: string;
  category: string;
  fieldworkPlanId: string;
  durationMin: number;
  intensity: SztabSession['intensity'];
  rpe: number;
  tss: number;
  ecc: number;
  tendon: number;
  cns: number;
  exercises: string[];
  rationale: string;
}

function mapPlanIdToCategory(planId: string, capLowerEccentric: boolean): string {
  if (capLowerEccentric) return 'strength_upper';
  if (planId === 'run') return 'strength_lower';
  if (planId === 'climb') return 'climbing_antagonist';
  if (planId === 'hands') return 'mobility';
  return 'strength_upper';
}

export async function proposeFieldworkSessions(
  config: OrchestrationConfig,
  peerSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[] = [],
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  slotDirectives?: SlotDirective[],
  directorMemories: DirectorMemoryItem[] = [],
): Promise<{
  sessions: SztabSession[];
  note: string;
  effectiveSubFocus: FieldworkSubFocus;
  harnessUsed: string;
}> {
  const dir = config.sportDirectives.fieldwork;
  const effectiveSubFocus = resolveEffectiveFieldworkSubFocus(config);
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
      note: 'Fieldwork excluded by directive — 0 strength sessions scheduled.',
      effectiveSubFocus,
      harnessUsed: 'none',
    };
  }

  const climbingExcluded =
    !config.sportDirectives.cruxlab.included ||
    config.sportDirectives.cruxlab.priorityTier === 'excluded';
  const runningExcluded =
    !config.sportDirectives.biegatak.included ||
    config.sportDirectives.biegatak.priorityTier === 'excluded';
  const runningPrimary =
    !runningExcluded &&
    config.sportDirectives.biegatak.priorityTier === 'primary_peak';

  const library = await loadFieldworkExerciseLibrary();
  const { fieldworkState, peerContext, memoryCount } = await loadFieldworkStateAndMemory(fetchImpl);
  if (directorMemories.length > 0) {
    const existingMems = Array.isArray((fieldworkState as any).coachMemories)
      ? ([...(fieldworkState as any).coachMemories] as any[])
      : [];
    const seen = new Set(existingMems.map((m) => String(m?.fact || '').trim().toLowerCase()));
    for (const dm of directorMemories) {
      const f = dm.fact?.trim();
      if (!f || seen.has(f.toLowerCase())) continue;
      seen.add(f.toLowerCase());
      existingMems.push({ id: dm.id, category: dm.category, fact: f, createdAt: dm.createdAt });
    }
    (fieldworkState as any).coachMemories = existingMems;
  }

  const keyRunDates = peerSessions
    .filter(
      (s) =>
        s.sport === 'biegatak' &&
        (['threshold', 'intervals', 'long_run'].includes(s.category) ||
          s.intensity === 'high'),
    )
    .map((s) => s.date);

  // 1. Try Fieldwork's real Coach Harness + 149-movement library orchestrator
  const fwOrchestrator = await loadFieldworkOrchestrator();
  if (fwOrchestrator) {
    try {
      const availableDays = config.availability
        .filter((a) => a.maxHours > 0 && (a.lunch || a.evening || a.anytime))
        .map((a) => a.date);
      const excludedSports: string[] = [];
      if (climbingExcluded) excludedSports.push('cruxlab');
      if (runningExcluded) excludedSports.push('biegatak');

      const avgMinutes = Math.max(
        25,
        Math.min(
          90,
          Math.round((dir.maxHoursPerWeek * 60) / Math.max(1, dir.maxSessionsPerWeek)),
        ),
      );

      const slotAssignments = hasSlotDirectives
        ? slotDirectives!.map((sd) => ({
            date: sd.date,
            slot: sd.slot,
            minutes: sd.durationMin,
            trackId: sd.trackId,
            planId: sd.fieldworkPlanId ?? (sd.trackId === 'runner_strength' ? 'run' : sd.trackId === 'handstands' ? 'hands' : sd.trackId === 'fingerboard' || sd.trackId === 'climbing_strength' ? 'climb' : 'cali'),
            climbFocus: sd.fieldworkClimbFocus ?? (sd.trackId === 'fingerboard' ? 'fingers' : sd.trackId === 'climbing_strength' ? 'full' : undefined),
            intensity: sd.intensityHint ?? (sd.capLowerEccentric ? 'low' : 'moderate'),
            capLowerEccentric: Boolean(sd.capLowerEccentric),
            suppressFingerboard: Boolean(sd.suppressFingerboard) || (sd.trackId !== 'fingerboard' && climbingExcluded),
            ...(sd.forceBodyweight ? { forceBodyweight: true } : {}),
            ...(sd.lockedByInstruction ? { lockedByInstruction: true } : {}),
            rationale: sd.rationale,
          }))
        : undefined;

      const fwRes = await fwOrchestrator.proposeFieldworkMicrocycle(
        {
          weekStart: config.weekStartIso,
          horizonDays: 7,
          weeklySessions: hasSlotDirectives ? slotDirectives!.length : dir.maxSessionsPerWeek,
          sessionMinutes: avgMinutes,
          availableDays,
          keyRunDates,
          excludedSports,
          sportRoles: {
            biegatak: config.sportDirectives.biegatak.priorityTier,
            fieldwork: config.sportDirectives.fieldwork.priorityTier,
            cruxlab: config.sportDirectives.cruxlab.priorityTier,
          },
          fieldworkSubFocus: effectiveSubFocus,
          ...(slotAssignments ? { slotAssignments } : {}),
          athleteProposals: config.directorPrompt,
          fetchImpl,
          coachSettings: {
            provider: config.aiProvider === 'gemini' ? 'gemini' : 'deepseek',
            apiKey: config.aiProvider === 'deepseek' ? apiKeys?.deepseek || '' : apiKeys?.gemini || '',
            deepseekApiKey: apiKeys?.deepseek || '',
            geminiApiKey: apiKeys?.gemini || '',
            model: config.aiModel || (config.aiProvider === 'gemini' ? 'gemini-2.5-flash' : 'deepseek-chat'),
          },
        },
        fieldworkState,
        {
          ...peerContext,
          plannedPeerSessions: peerSessions.map((s) => ({
            sport: s.sport,
            date: s.date,
            title: s.title,
            category: s.category,
            rpe: s.rpe,
            isKeySession: s.intensity === 'high' || s.category === 'long_run',
            lowerBodyLoad: s.systemLoad.muscular_eccentric,
          })),
        },
      );

      if (Array.isArray(fwRes?.sessions) && fwRes.sessions.length > 0) {
        let sessions: SztabSession[] = [];
        const allScheduled = [...peerSessions];

        const usedIndices = new Set<number>();
        for (let idx = 0; idx < fwRes.sessions.length; idx++) {
          const entry = fwRes.sessions[idx];
          let assigned: SlotDirective | undefined;
          if (hasSlotDirectives) {
            let matchIdx = slotDirectives!.findIndex(
              (sd, i) =>
                !usedIndices.has(i) &&
                sd.date === entry.date &&
                (!entry.trackId || sd.trackId === entry.trackId) &&
                (!entry.planId || !sd.fieldworkPlanId || sd.fieldworkPlanId === entry.planId),
            );
            if (matchIdx === -1) {
              matchIdx = slotDirectives!.findIndex(
                (sd, i) =>
                  !usedIndices.has(i) &&
                  sd.date === entry.date &&
                  (!entry.trackId || sd.trackId === entry.trackId),
              );
            }
            if (matchIdx === -1) {
              matchIdx = slotDirectives!.findIndex(
                (sd, i) => !usedIndices.has(i) && sd.date === entry.date,
              );
            }
            if (matchIdx === -1 && idx < slotDirectives!.length && !usedIndices.has(idx)) {
              matchIdx = idx;
            }
            if (matchIdx === -1) {
              matchIdx = slotDirectives!.findIndex((_, i) => !usedIndices.has(i));
            }
            if (matchIdx !== -1) {
              usedIndices.add(matchIdx);
              assigned = slotDirectives![matchIdx];
            }
          }
          const preferredIdx = config.availability.findIndex((a) => a.date === (assigned?.date ?? entry.date));
          const rawExercises: string[] = (entry.blocks || []).flatMap((b: any) =>
            (b.exercises || []).map((ex: any) => {
              const label = ex.name || ex.id;
              return ex.dose ? `${label} (${ex.dose})` : label;
            }),
          );
          const validatedLib = filterToFieldworkLibrary(rawExercises, library);

          const placement = assigned
            ? {
                date: assigned.date,
                slot: assigned.slot,
                startTime: assigned.startTime,
                durationMin: assigned.durationMin,
              }
            : findBestPlacement(config, allScheduled, busyBlocks, {
                preferredDayOffsets: preferredIdx >= 0 ? [preferredIdx] : [1, 4, 2, 5, 0],
                preferredSlots: ['evening', 'lunch', 'anytime'],
                desiredDurationMin: Math.max(25, Number(entry.minutes) || avgMinutes),
                avoidSameSportOnDay: 'fieldwork',
              });
          if (!placement) continue;

          const resolvedPlanId = String(entry.planId || assigned?.fieldworkPlanId || 'cali');
          const resolvedClimbFocus = (entry.climbFocus || assigned?.fieldworkClimbFocus) as 'full' | 'fingers' | undefined;
          const resolvedTrackId = (entry.trackId || assigned?.trackId) as TrainingTrackId | undefined;
          const category = mapPlanIdToCategory(
            resolvedPlanId,
            Boolean(entry.capLowerEccentric || assigned?.capLowerEccentric),
          );
          const lowerLoad = Number(entry.loadEstimate?.lowerBodyLoad ?? (entry.capLowerEccentric ? 16 : 30));
          const fingerLoad = Number(entry.loadEstimate?.fingerLoad ?? (climbingExcluded || assigned?.suppressFingerboard ? 0 : 8));
          const intensity: SztabSession['intensity'] =
            entry.effortId === 'hard'
              ? 'high'
              : entry.effortId === 'moderate'
                ? 'moderate'
                : 'low';
          const availableEquip = Array.isArray((fieldworkState as any).equipmentIds)
            ? ((fieldworkState as any).equipmentIds as string[])
            : [];
          const fbEquip = assigned?.forceBodyweight
            ? {
                gearMode: 'bodyweight' as const,
                equipmentIds: [],
                equipmentLabel: 'Bodyweight only',
                equipmentRationale: 'Bodyweight only per SZTAB instruction/memory.',
              }
            : recommendFallbackEquipment({
                availableEquipment: availableEquip,
                planId: resolvedPlanId,
                climbFocus: resolvedClimbFocus,
                intensity: assigned?.intensityHint ?? intensity,
                capLowerEccentric: Boolean(entry.capLowerEccentric || assigned?.capLowerEccentric),
                suppressFingerboard: Boolean(climbingExcluded || assigned?.suppressFingerboard),
              });
          const resolvedGearMode: 'bodyweight' | 'equipment' = assigned?.forceBodyweight
            ? 'bodyweight'
            : entry.gearMode === 'bodyweight' || entry.gearMode === 'equipment'
              ? entry.gearMode
              : fbEquip.gearMode;
          const resolvedEquipIds: string[] = assigned?.forceBodyweight
            ? []
            : Array.isArray(entry.equipmentIds)
              ? entry.equipmentIds.map(String)
              : fbEquip.equipmentIds;
          const resolvedEquipLabel = assigned?.forceBodyweight
            ? 'Bodyweight only'
            : String(entry.equipmentLabel || fbEquip.equipmentLabel);
          const resolvedEquipRationale = String(entry.equipmentRationale || fbEquip.equipmentRationale);

          const baseSession: SztabSession = {
            id: `sz-fw-${placement.date}-${category}-${idx}`,
            sport: 'fieldwork',
            ...(resolvedTrackId ? { trackId: resolvedTrackId } : {}),
            date: placement.date,
            slot: placement.slot,
            startTime: placement.startTime,
            durationMin: placement.durationMin,
            title: String(entry.title || `Fieldwork · ${resolvedTrackId ? resolvedTrackId.replace(/_/g, ' ') : effectiveSubFocus}`),
            subtitle: `Fieldwork Coach Harness · ${resolvedClimbFocus ? `${resolvedPlanId}:${resolvedClimbFocus}` : effectiveSubFocus.replace(/_/g, ' ')} · ${resolvedEquipLabel}`,
            category,
            fieldworkPlanId: resolvedPlanId,
            ...(resolvedClimbFocus ? { fieldworkClimbFocus: resolvedClimbFocus } : {}),
            fieldworkGearMode: resolvedGearMode,
            fieldworkEquipmentIds: resolvedEquipIds,
            fieldworkEquipmentLabel: resolvedEquipLabel,
            fieldworkEquipmentRationale: resolvedEquipRationale,
            ...(Array.isArray(entry.blocks) ? { fieldworkBlocks: entry.blocks } : {}),
            harnessUsed: 'fieldwork-coach-harness',
            orchestratedBy: 'sztab',
            intensity,
            rpe: entry.capLowerEccentric ? 5 : 6,
            systemLoad: {
              aerobic_cardio: Math.max(8, Math.round(Number(entry.loadEstimate?.cardioLoad ?? 12))),
              muscular_eccentric: Math.max(10, Math.round(lowerLoad * 0.6)),
              tendon_pulley: resolvedTrackId === 'fingerboard' ? Math.max(24, Math.round(fingerLoad * 0.8)) : climbingExcluded ? 0 : Math.max(4, Math.round(fingerLoad * 0.3)),
              cns_metabolic: entry.capLowerEccentric ? 16 : 24,
              totalTss: Math.max(24, Math.round((Number(entry.minutes) || placement.durationMin) * 0.85)),
            },
            rationale: `${String(entry.rationale || assigned?.rationale || entry.focus || 'Fieldwork Coach Harness session.')} [${resolvedEquipLabel}]`,
            priorityTier: assigned?.priorityTier ?? dir.priorityTier,
            ...(assigned?.lockedByInstruction ? { lockedByInstruction: true } : {}),
            deepLink: '/strength/index.html',
            exercises: validatedLib.exercises,
            exerciseIds: validatedLib.exerciseIds,
            syncStatus: 'staged',
          };

          const scaled = hasSlotDirectives ? baseSession : scaleDurationAndLoad(baseSession, placement.durationMin);
          sessions.push(scaled);
          allScheduled.push(scaled);
        }

        if (sessions.length > 0) {
          if (!hasSlotDirectives) {
            sessions = rebalanceSportTargetVolume(sessions, 'fieldwork', dir.maxHoursPerWeek);
          }
          const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);
          const suppressionNote = climbingExcluded
            ? ' (Beastmaker fingerboard suppressed because climbing is excluded)'
            : '';
          return {
            sessions,
            effectiveSubFocus,
            harnessUsed: 'fieldwork-coach-harness',
            note: `Fieldwork Coach Harness (${library.catalog.length}-exercise library, ${memoryCount} memory items) scheduled ${sessions.length}/${dir.maxSessionsPerWeek} session(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h target) under ${effectiveSubFocus}${suppressionNote}.`,
          };
        }
      }
    } catch {
      // Fall through cleanly to library-validated deterministic fallback
    }
  }

  // 2. Fallback: 100% library-validated deterministic Fieldwork templates
  if (hasSlotDirectives && slotDirectives!.length > 0) {
    const sessions: SztabSession[] = slotDirectives!.map((sd, idx) => {
      const planId =
        sd.fieldworkPlanId ??
        (sd.trackId === 'runner_strength'
          ? 'run'
          : sd.trackId === 'handstands'
            ? 'hands'
            : sd.trackId === 'fingerboard' || sd.trackId === 'climbing_strength'
              ? 'climb'
              : 'cali');
      const climbFocus =
        sd.fieldworkClimbFocus ??
        (sd.trackId === 'fingerboard' ? 'fingers' : sd.trackId === 'climbing_strength' ? 'full' : undefined);
      const rawEx =
        sd.trackId === 'fingerboard'
          ? ['Scapular pull-up (3x8)', '90° lock-off pull-up (3x10s)', 'Forearm release (2x45s)']
          : sd.trackId === 'climbing_strength'
            ? ['Push-up (4x10)', 'Seated band row (4x12)', 'Tuck hollow hold (3x30s)', 'Prone W pull (3x12)']
            : sd.trackId === 'runner_strength'
              ? sd.capLowerEccentric
                ? ['Push-up (3x10)', 'Copenhagen adductor plank (3x25s)', 'Bent-knee calf raise (3x12)', 'Dead bug (3x10)']
                : ['Bulgarian split squat (3x6)', 'Single-leg deadlift (3x8)', 'Bent-knee calf raise (3x12)', 'Copenhagen adductor plank (3x25s)']
              : sd.trackId === 'handstands'
                ? ['Pike push-up (4x6)', 'Wrist rocks (3x12)', 'Tuck hollow hold (3x30s)', 'Scapular push-up (3x12)']
                : sd.trackId === 'mobility'
                  ? ['Open book (2x10)', 'Ankle rocks (3x12)', 'Half-kneeling hip flexor stretch (2x45s)', 'Child’s pose (2x45s)']
                  : ['Push-up (4x10)', 'Seated band row (4x12)', 'Hanging knee-to-bar raise (3x10)', 'Side plank (3x30s)'];
      const validatedLib = filterToFieldworkLibrary(rawEx, library);
      const category = mapPlanIdToCategory(planId, Boolean(sd.capLowerEccentric));
      const title =
        sd.trackId === 'fingerboard'
          ? 'Fingerboard & Tendon Protocol'
          : sd.trackId === 'climbing_strength'
            ? 'Climbing Antagonist & Pull Strength'
            : sd.trackId === 'runner_strength'
              ? sd.capLowerEccentric
                ? 'Runner Core & Tendon (Eccentric Capped)'
                : 'Runner Power & Single-Leg Stability'
              : sd.trackId === 'handstands'
                ? 'Handstand Balance & Shoulder Line'
                : sd.trackId === 'mobility'
                  ? 'Joint Mobility & Prehab Flow'
                  : 'Calisthenics & Core Conditioning';
      const intensity: SztabSession['intensity'] =
        sd.intensityHint ?? (sd.trackId === 'mobility' ? 'low' : sd.capLowerEccentric ? 'low' : 'moderate');
      const tss = Math.max(20, Math.round(sd.durationMin * (intensity === 'low' ? 0.65 : 0.88)));
      const availableEquip = Array.isArray((fieldworkState as any).equipmentIds)
        ? ((fieldworkState as any).equipmentIds as string[])
        : [];
      const fbEquip = sd.forceBodyweight
        ? {
            gearMode: 'bodyweight' as const,
            equipmentIds: [],
            equipmentLabel: 'Bodyweight only',
            equipmentRationale: 'Bodyweight only per SZTAB instruction/memory.',
          }
        : recommendFallbackEquipment({
            availableEquipment: availableEquip,
            planId,
            climbFocus,
            intensity,
            capLowerEccentric: sd.capLowerEccentric,
            suppressFingerboard: sd.suppressFingerboard || climbingExcluded,
          });

      return {
        id: `sz-fw-${sd.date}-${category}-${idx}`,
        sport: 'fieldwork',
        trackId: sd.trackId,
        date: sd.date,
        slot: sd.slot,
        startTime: sd.startTime,
        durationMin: sd.durationMin,
        title,
        subtitle: `Fieldwork · ${planId}${climbFocus ? `:${climbFocus}` : ''} · ${fbEquip.equipmentLabel}`,
        category,
        fieldworkPlanId: planId,
        ...(climbFocus ? { fieldworkClimbFocus: climbFocus } : {}),
        fieldworkGearMode: fbEquip.gearMode,
        fieldworkEquipmentIds: fbEquip.equipmentIds,
        fieldworkEquipmentLabel: fbEquip.equipmentLabel,
        fieldworkEquipmentRationale: fbEquip.equipmentRationale,
        harnessUsed: 'fieldwork-library-fallback',
        orchestratedBy: 'sztab',
        intensity,
        rpe: intensity === 'low' ? 4 : 6,
        systemLoad: {
          aerobic_cardio: 12,
          muscular_eccentric: sd.capLowerEccentric ? 12 : sd.trackId === 'runner_strength' ? 30 : 16,
          tendon_pulley: sd.trackId === 'fingerboard' ? 28 : sd.suppressFingerboard || climbingExcluded ? 0 : 6,
          cns_metabolic: intensity === 'low' ? 12 : 22,
          totalTss: tss,
        },
        rationale: `${sd.rationale} [${fbEquip.equipmentLabel}]`,
        priorityTier: sd.priorityTier,
        ...(sd.lockedByInstruction ? { lockedByInstruction: true } : {}),
        deepLink: '/strength/index.html',
        exercises: validatedLib.exercises,
        exerciseIds: validatedLib.exerciseIds,
        syncStatus: 'staged',
      };
    });

    const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);
    return {
      sessions,
      effectiveSubFocus,
      harnessUsed: 'fieldwork-library-fallback',
      note: `Fieldwork (${library.catalog.length}-exercise library, ${memoryCount} memory items) prescribed ${sessions.length} assigned slot(s) (${Math.round((usedMinutes / 60) * 10) / 10}h).`,
    };
  }

  const keyRunSet = new Set(keyRunDates);
  const candidates: StrengthTemplate[] = [];

  if (effectiveSubFocus === 'running_support') {
    candidates.push(
      {
        dayOffset: 1,
        preferredSlots: ['evening', 'anytime', 'lunch'],
        title: 'Runner Power & Single-Leg Stability',
        category: 'strength_lower',
        fieldworkPlanId: 'run',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 48,
        ecc: 32,
        tendon: 8,
        cns: 24,
        exercises: [
          'Bulgarian split squat (3x6)',
          'Single-leg deadlift (3x8)',
          'Bent-knee calf raise (3x12)',
          'Copenhagen adductor plank (3x25s)',
        ],
        rationale: 'Stacked on Tuesday evening after lunch quality run so legs get 48h+ before Thursday/Sunday.',
      },
      {
        dayOffset: 4,
        preferredSlots: ['evening', 'lunch', 'anytime'],
        title: 'Upper Body + Core + Hip Mobility',
        category: 'strength_upper',
        fieldworkPlanId: 'cali',
        durationMin: 45,
        intensity: 'low',
        rpe: 5,
        tss: 36,
        ecc: 14,
        tendon: 6,
        cns: 16,
        exercises: [
          'Push-up (4x10)',
          'Seated band row (4x12)',
          'Tuck hollow hold (3x30s)',
          'Half-kneeling hip flexor stretch (2x45s)',
        ],
        rationale: 'Upper-body and trunk stability while preserving leg freshness for weekend long run.',
      },
      {
        dayOffset: 2,
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Achilles, Soleus & Hip Durability',
        category: 'mobility',
        fieldworkPlanId: 'run',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 30,
        ecc: 16,
        tendon: 8,
        cns: 12,
        exercises: [
          'Bent-knee calf raise (4x12)',
          'Single-leg bridge (3x12)',
          'Side-lying hip abduction (3x12)',
          'Dead bug (3x12)',
        ],
        rationale: 'Low-CNS tendon resilience and running economy support from Fieldwork library.',
      },
    );
  } else if (effectiveSubFocus === 'climbing_antagonist' && !climbingExcluded) {
    candidates.push(
      {
        dayOffset: 2,
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Climbing Antagonist & Scapular Health',
        category: 'climbing_antagonist',
        fieldworkPlanId: 'cali',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 44,
        ecc: 18,
        tendon: 8,
        cns: 20,
        exercises: [
          'Pike push-up (4x8)',
          'Prone W pull (3x12)',
          'Wrist rocks (3x15)',
          'Tuck hollow hold (3x30s)',
        ],
        rationale: 'Pushing & rotator cuff antagonist balance; zero fingerboard overlap.',
      },
      {
        dayOffset: 5,
        preferredSlots: ['anytime', 'evening'],
        title: 'Posterior Chain & Core Tension',
        category: 'strength_lower',
        fieldworkPlanId: 'run',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 50,
        ecc: 34,
        tendon: 6,
        cns: 24,
        exercises: [
          'Single-leg deadlift (3x8)',
          'Reverse lunge (3x8)',
          'Hanging knee-to-bar raise (3x10)',
        ],
        rationale: 'General lower-body posterior chain and core tension.',
      },
    );
  } else {
    candidates.push(
      {
        dayOffset: 2,
        preferredSlots: ['evening', 'lunch', 'anytime'],
        title: runningPrimary ? 'Upper Push/Pull & Core (Leg-Sparing)' : 'Full-Body Calisthenics Strength',
        category: runningPrimary ? 'strength_upper' : 'strength_lower',
        fieldworkPlanId: 'cali',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 52,
        ecc: runningPrimary ? 16 : 34,
        tendon: climbingExcluded ? 0 : 8,
        cns: 26,
        exercises: runningPrimary
          ? ['Push-up (4x12)', 'Seated band row (4x12)', 'Tuck hollow hold (3x30s)', 'Open book (2x10)']
          : ['Bodyweight squat (4x12)', 'Push-up (4x12)', 'Single-leg deadlift (3x8)', 'Forearm plank (3x45s)'],
        rationale: runningPrimary
          ? 'Upper-dominant strength to protect key running days from eccentric leg fatigue.'
          : 'Balanced compound strength session; Beastmaker fingerboard suppressed.',
      },
      {
        dayOffset: 5,
        preferredSlots: ['anytime', 'evening'],
        title: 'Mobility, Core & Prehab Circuit',
        category: 'mobility',
        fieldworkPlanId: 'hands',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 30,
        ecc: 10,
        tendon: 4,
        cns: 10,
        exercises: ['Ankle rocks (3x12)', 'Copenhagen adductor plank (3x20s)', 'Bird dog (3x10)', 'Dead bug (3x12)'],
        rationale: 'Low-CNS prehab and tissue resilience.',
      },
    );
  }

  const selectedTemplates: StrengthTemplate[] = [];
  for (let i = 0; i < dir.maxSessionsPerWeek; i++) {
    if (i < candidates.length) {
      selectedTemplates.push(candidates[i]);
    } else {
      selectedTemplates.push({
        dayOffset: (i * 2 + 1) % 7,
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: `Core, Mobility & Prehab #${i + 1}`,
        category: 'mobility',
        fieldworkPlanId: 'cali',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 28,
        ecc: 10,
        tendon: 4,
        cns: 10,
        exercises: ['Copenhagen adductor plank (3x20s)', 'Open book (2x10)', 'Prone T raise (3x12)', 'Dead bug (3x12)'],
        rationale: 'Low-fatigue strength/prehab session from Fieldwork library to fulfill weekly volume.',
      });
    }
  }

  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    30,
    120,
  );

  let sessions: SztabSession[] = [];
  const allScheduled = [...peerSessions];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const avoidDates = new Set<string>();
    if (tpl.ecc >= 30) {
      for (const runDate of keyRunSet) {
        avoidDates.add(addDaysIso(runDate, -1));
      }
    }

    const desiredDuration = targetDurations[idx] ?? tpl.durationMin;
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidDates,
      avoidSameSportOnDay: 'fieldwork',
    });
    if (!placement) continue;

    const validatedLib = filterToFieldworkLibrary(tpl.exercises, library);
    const baseSession: SztabSession = {
      id: `sz-fw-${placement.date}-${tpl.category}-${idx}`,
      sport: 'fieldwork',
      date: placement.date,
      slot: placement.slot,
      startTime: placement.startTime,
      durationMin: tpl.durationMin,
      title: tpl.title,
      subtitle: `Fieldwork · ${effectiveSubFocus.replace(/_/g, ' ')}`,
      category: tpl.category,
      fieldworkPlanId: tpl.fieldworkPlanId,
      harnessUsed: 'fieldwork-library-fallback',
      intensity: tpl.intensity,
      rpe: tpl.rpe,
      systemLoad: {
        aerobic_cardio: 12,
        muscular_eccentric: tpl.ecc,
        tendon_pulley: climbingExcluded ? 0 : tpl.tendon,
        cns_metabolic: tpl.cns,
        totalTss: tpl.tss,
      },
      rationale: tpl.rationale,
      priorityTier: dir.priorityTier,
      deepLink: '/strength/index.html',
      orchestratedBy: 'sztab',
      exercises: validatedLib.exercises,
      exerciseIds: validatedLib.exerciseIds,
      syncStatus: 'staged',
    };

    const scaled = scaleDurationAndLoad(baseSession, placement.durationMin);
    sessions.push(scaled);
    allScheduled.push(scaled);
  }

  sessions = rebalanceSportTargetVolume(sessions, 'fieldwork', dir.maxHoursPerWeek);
  const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);

  const suppressionNote = climbingExcluded
    ? ' (Beastmaker fingerboard suppressed because climbing is excluded)'
    : '';

  return {
    sessions,
    effectiveSubFocus,
    harnessUsed: 'fieldwork-library-fallback',
    note: `Fieldwork scheduled ${sessions.length}/${dir.maxSessionsPerWeek} session(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h target) using ${library.catalog.length}-exercise library under ${effectiveSubFocus}${suppressionNote}.`,
  };
}
