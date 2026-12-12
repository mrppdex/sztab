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
  OrchestrationConfig,
  SlotDirective,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

export interface CruxlabLoadedContext {
  state: Record<string, any> | null;
  memories: Array<{ category: string; fact: string }>;
  peerContext: Record<string, unknown> | null;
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

function daysBetweenIso(a: string, b: string): number {
  const da = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const db = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(da) || Number.isNaN(db)) return 99;
  return Math.round(Math.abs(da - db) / (24 * 60 * 60 * 1000));
}

function isWithin48hOfFingerboard(dateIso: string, peerFingerDates: string[]): boolean {
  return peerFingerDates.some((fd) => daysBetweenIso(dateIso, fd) < 2);
}

const NO_INJURY_REGEX =
  /^(?:no\s+(?:current\s+)?(?:pain|injur(?:y|ies))|none|n\/a|nil|healthy|pain[- ]?free|\-+)\.?$/i;

export async function loadCruxlabStateAndMemory(
  fetchImpl: typeof fetch = fetch,
): Promise<CruxlabLoadedContext> {
  let store = readLocalJson('cruxlab_climbing_store_v1');
  let peerContext: Record<string, unknown> | null = null;

  if (typeof window !== 'undefined' && typeof fetchImpl === 'function') {
    if (!store) {
      try {
        const res = await fetchImpl('/api/sync/state/cruxlab', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const data = (await res.json().catch(() => null)) as { state?: Record<string, any> } | null;
          if (data?.state) {
            store = data.state;
          }
        }
      } catch {
        // Offline / unauthenticated fallback
      }
    }

    try {
      const ctxRes = await fetchImpl('/api/coach/context?app=cruxlab&days=14', {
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

  // Treat demo Maya Chen store as unconfigured
  if (store?.athlete?.id === 'athlete-maya-chen') {
    return { state: null, memories: [], peerContext };
  }

  // Normalize no-injury strings for real athletes
  if (store?.athlete && typeof store.athlete.injuryNotes === 'string') {
    const trimmedNotes = store.athlete.injuryNotes.trim();
    if (!trimmedNotes || NO_INJURY_REGEX.test(trimmedNotes)) {
      store = {
        ...store,
        athlete: {
          ...store.athlete,
          injuryNotes: '',
        },
      };
    }
  }

  const rawMems = Array.isArray(store?.coachMemories) ? store.coachMemories : [];
  const seen = new Set<string>();
  const memories: Array<{ category: string; fact: string }> = [];
  for (const m of rawMems) {
    if (!m || typeof m.fact !== 'string' || !m.fact.trim()) continue;
    const key = m.fact.trim().toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    memories.push({ category: String(m.category || 'coach_note'), fact: m.fact.trim() });
  }

  return { state: store, memories, peerContext };
}

async function loadCruxlabOrchestrator(): Promise<{
  proposeCruxlabMicrocycle: (
    directive: Record<string, unknown>,
    state: Record<string, unknown>,
    peerContext?: Record<string, unknown>,
  ) => Promise<any>;
} | null> {
  if (typeof window !== 'undefined') return null;
  const proc = (
    globalThis as {
      process?: { versions?: { node?: string }; cwd?: () => string };
    }
  ).process;
  if (!proc?.versions?.node) return null;
  try {
    const cwd = typeof proc.cwd === 'function' ? proc.cwd() : null;
    const relPath = ['..', '..', '..', 'cruxlab', 'src', 'coach', 'orchestrator.ts'].join('/');
    const fromMeta = (() => {
      try {
        return new URL(relPath, import.meta.url).href;
      } catch {
        return null;
      }
    })();
    const urls = [
      ...(fromMeta ? [fromMeta] : []),
      ...(cwd
        ? [
            `file://${cwd}/../cruxlab/src/coach/orchestrator.ts`,
            `file://${cwd}/cruxlab/src/coach/orchestrator.ts`,
          ]
        : []),
    ];
    for (const url of urls) {
      try {
        const mod = await import(/* @vite-ignore */ url);
        if (typeof mod?.proposeCruxlabMicrocycle === 'function') return mod;
      } catch {
        // Try next path
      }
    }
  } catch {
    // Ignore
  }
  return null;
}

interface ClimbTemplate {
  dayOffset: number;
  preferredSlots: TimeSlot[];
  title: string;
  category: string;
  durationMin: number;
  intensity: SztabSession['intensity'];
  rpe: number;
  tss: number;
  tendon: number;
  cns: number;
  rationale: string;
  exercises: string[];
}

export async function proposeCruxlabSessions(
  config: OrchestrationConfig,
  existingSessions: SztabSession[] = [],
  busyBlocks: CalendarBusyBlock[] = [],
  apiKeys?: { deepseek?: string; gemini?: string },
  fetchImpl: typeof fetch = fetch,
  slotDirectives?: SlotDirective[],
  peerFingerDates: string[] = [],
  directorMemories: DirectorMemoryItem[] = [],
): Promise<{ sessions: SztabSession[]; note: string; harnessUsed?: string }> {
  const dir = config.sportDirectives.cruxlab;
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
      note: 'CruxLab excluded by directive — 0 climbing/hangboard sessions scheduled.',
      harnessUsed: 'none',
    };
  }

  const loaded = await loadCruxlabStateAndMemory(fetchImpl);
  if (directorMemories.length > 0) {
    const seen = new Set(loaded.memories.map((m) => m.fact.trim().toLowerCase()));
    const extraMems: Array<{ id?: string; category: string; fact: string }> = [];
    for (const dm of directorMemories) {
      const f = dm.fact?.trim();
      if (!f || seen.has(f.toLowerCase())) continue;
      seen.add(f.toLowerCase());
      loaded.memories.push({ category: dm.category, fact: f });
      extraMems.push({ id: dm.id, category: dm.category, fact: f });
    }
    if (loaded.state && extraMems.length > 0) {
      loaded.state = {
        ...loaded.state,
        coachMemories: [
          ...(Array.isArray(loaded.state.coachMemories) ? loaded.state.coachMemories : []),
          ...extraMems,
        ],
      };
    }
  }
  const derivedFingerDates =
    peerFingerDates.length > 0
      ? peerFingerDates
      : existingSessions
          .filter((s) => s.trackId === 'fingerboard' || (s.sport === 'fieldwork' && s.fieldworkClimbFocus === 'fingers'))
          .map((s) => s.date);

  // 1. Try CruxLab's real specialist orchestrator when available & athlete state exists
  const cruxOrchestrator = await loadCruxlabOrchestrator();
  if (cruxOrchestrator && loaded.state?.athlete) {
    try {
      const slotAssignments = hasSlotDirectives
        ? slotDirectives!.map((sd) => ({
            date: sd.date,
            slot: sd.slot,
            durationMin: sd.durationMin,
            priorityTier: sd.priorityTier,
            rationale: sd.rationale,
          }))
        : undefined;
      const cruxRes = await cruxOrchestrator.proposeCruxlabMicrocycle(
        {
          weekStartDate: config.weekStartIso,
          priorityTier: dir.priorityTier,
          maxSessionsPerWeek: hasSlotDirectives ? slotDirectives!.length : dir.maxSessionsPerWeek,
          maxHoursPerWeek: dir.maxHoursPerWeek,
          ...(slotAssignments ? { slotAssignments } : {}),
          ...(derivedFingerDates.length > 0 ? { peerFingerDates: derivedFingerDates } : {}),
          prompt: config.directorPrompt,
          coachSettings: {
            provider: config.aiProvider === 'gemini' ? 'gemini' : 'deepseek',
            deepseekApiKey: apiKeys?.deepseek || '',
            geminiApiKey: apiKeys?.gemini || '',
            model: config.aiModel,
          },
          fetchImpl,
        },
        loaded.state,
        {
          crossAppContext: loaded.peerContext,
          peerSessions: existingSessions.map((s) => ({
            date: s.date,
            sport: s.sport,
            durationMin: s.durationMin,
            rpe: s.rpe,
            fingerLoad: s.systemLoad.tendon_pulley,
            lowerBodyLoad: s.systemLoad.muscular_eccentric,
            summary: s.title,
          })),
        },
      );

      if (Array.isArray(cruxRes?.sessions) && cruxRes.sessions.length > 0) {
        const sessions: SztabSession[] = [];
        const usedIndices = new Set<number>();
        for (let idx = 0; idx < cruxRes.sessions.length; idx++) {
          const cs = cruxRes.sessions[idx];
          let assigned: SlotDirective | undefined;
          if (hasSlotDirectives) {
            const csDate = cs.orchestratedMeta?.sessionDate;
            let matchIdx = csDate
              ? slotDirectives!.findIndex((sd, i) => !usedIndices.has(i) && sd.date === csDate)
              : -1;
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
          const date = assigned?.date ?? cs.orchestratedMeta?.sessionDate ?? addDaysIso(config.weekStartIso, cs.dayOfWeek ?? idx);
          const nearFinger = isWithin48hOfFingerboard(date, derivedFingerDates);
          const dur = assigned?.durationMin ?? Math.max(30, Number(cs.targetDurationMin) || 60);
          const intensity: SztabSession['intensity'] = nearFinger
            ? 'low'
            : (cs.targetRpe ?? 5) >= 7
              ? 'high'
              : (cs.targetRpe ?? 5) >= 5
                ? 'moderate'
                : 'low';
          const tendon = nearFinger ? 20 : Math.min(55, Math.max(18, Math.round(Number(cs.estimatedFingerLoad) || 28)));
          const exercises: string[] = Array.isArray(cs.blocks)
            ? cs.blocks.flatMap((b: any) =>
                Array.isArray(b.drills) ? b.drills.map((d: any) => String(d.name || d)) : [String(b.title || b.name || '')],
              ).filter(Boolean)
            : [];

          sessions.push({
            id: `sz-climb-${date}-${cs.category || 'climb'}-${idx}`,
            sport: 'cruxlab',
            trackId: 'wall_climbing',
            date,
            slot: assigned?.slot ?? 'evening',
            startTime: assigned?.startTime ?? '18:30',
            durationMin: dur,
            title: nearFinger ? `Technical & Open-Hand ARC (48h Finger Guard)` : String(cs.title || 'CruxLab Climbing'),
            subtitle: `CruxLab Specialist · ${loaded.memories.length} memories`,
            category: nearFinger ? 'endurance_arc' : String(cs.category || 'bouldering'),
            harnessUsed: 'cruxlab-specialist-orchestrator',
            orchestratedBy: 'sztab',
            intensity,
            rpe: nearFinger ? 4 : Math.max(3, Math.min(9, Math.round(Number(cs.targetRpe) || 6))),
            systemLoad: {
              aerobic_cardio: Math.round(dur * 0.25),
              muscular_eccentric: Math.round(dur * 0.28),
              tendon_pulley: tendon,
              cns_metabolic: nearFinger ? 14 : Math.round(dur * 0.45),
              totalTss: Math.max(30, Math.round(dur * (intensity === 'high' ? 0.95 : intensity === 'moderate' ? 0.78 : 0.62))),
            },
            rationale: nearFinger
              ? `Shifted to open-hand/technical ARC due to Fieldwork fingerboard within 48h.`
              : String(cs.safetyNotes?.[0] || assigned?.rationale || 'CruxLab calibrated climbing session.'),
            priorityTier: assigned?.priorityTier ?? dir.priorityTier,
            ...(assigned?.lockedByInstruction ? { lockedByInstruction: true } : {}),
            deepLink: '/cruxlab/dist/index.html',
            ...(exercises.length > 0 ? { exercises } : {}),
            syncStatus: 'staged',
          });
        }
        return {
          sessions,
          harnessUsed: 'cruxlab-specialist-orchestrator',
          note: `CruxLab Specialist (${loaded.memories.length} memories) prescribed ${sessions.length} climbing session(s) with 48h pulley coordination.`,
        };
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 2. If SlotDirectives were assigned by Pass 1, prescribe calibrated sessions onto those exact slots
  if (hasSlotDirectives && slotDirectives!.length > 0) {
    const sessions: SztabSession[] = slotDirectives!.map((sd, idx) => {
      const nearFinger = isWithin48hOfFingerboard(sd.date, derivedFingerDates);
      const isHighTier =
        !nearFinger &&
        (sd.intensityHint === 'high' ||
          (!sd.intensityHint &&
            (sd.priorityTier === 'primary_peak' || (sd.priorityTier === 'secondary_build' && idx === 0))));
      const category = nearFinger
        ? 'endurance_arc'
        : sd.sessionCategoryHint
          ? sd.sessionCategoryHint
          : isHighTier
            ? 'bouldering'
            : 'endurance_arc';
      const title = nearFinger
        ? 'Technical Slab & Open-Hand ARC (48h Finger Guard)'
        : category === 'bouldering'
          ? 'Project Bouldering & Power Endurance'
          : 'Aerobic ARC & Movement Flow';
      const intensity: SztabSession['intensity'] = nearFinger
        ? 'low'
        : sd.intensityHint ?? (isHighTier ? 'high' : 'low');
      const tendon = nearFinger ? 20 : isHighTier ? 44 : 24;
      const tss = Math.max(30, Math.round(sd.durationMin * (intensity === 'high' ? 0.92 : 0.68)));
      const exercises = nearFinger
        ? [
            'Shoulder & Wrist CARs Warmup (10m)',
            'Open-Hand / Jug Aerobic ARC Traversing (2x15m)',
            'Silent Feet & Hip-Turn Technique Drills (15m)',
          ]
        : isHighTier
          ? [
              'Traverse & Hip-Openers Warmup (15m)',
              'Project Bouldering Attempts (30m · V-grade limit)',
              'Forearm Flush & Antagonist Push-ups (10m)',
            ]
          : [
              'Progressive Traverse Warmup (12m)',
              'Sub-Max Technical Boulders 6–8 Problems (30m)',
              'Down-Climb & Footwork Precision Cooldown (10m)',
            ];

      return {
        id: `sz-climb-${sd.date}-${category}-${idx}`,
        sport: 'cruxlab',
        trackId: 'wall_climbing',
        date: sd.date,
        slot: sd.slot,
        startTime: sd.startTime,
        durationMin: sd.durationMin,
        title,
        subtitle: `CruxLab · ${loaded.memories.length} memories${nearFinger ? ' · 48h Finger Guard' : ''}`,
        category,
        harnessUsed: 'cruxlab-calibrated-fallback',
        orchestratedBy: 'sztab',
        intensity,
        rpe: nearFinger ? 4 : isHighTier ? 7 : 5,
        systemLoad: {
          aerobic_cardio: Math.round(sd.durationMin * 0.25),
          muscular_eccentric: Math.round(sd.durationMin * 0.28),
          tendon_pulley: tendon,
          cns_metabolic: nearFinger ? 14 : isHighTier ? 34 : 16,
          totalTss: tss,
        },
        rationale: nearFinger
          ? `Shifted to open-hand/technical ARC because a Fieldwork fingerboard session is within 48h.`
          : sd.rationale,
        priorityTier: sd.priorityTier,
        ...(sd.lockedByInstruction ? { lockedByInstruction: true } : {}),
        deepLink: '/cruxlab/dist/index.html',
        exercises,
        syncStatus: 'staged',
      };
    });

    return {
      sessions,
      harnessUsed: 'cruxlab-calibrated-fallback',
      note: `CruxLab (${loaded.memories.length} memories) prescribed ${sessions.length} assigned climbing slot(s) with 48h pulley guardrails.`,
    };
  }

  // Enforce >=48h spacing between high-tendon sessions (Mon/Thu or Tue/Fri or Wed/Sat)
  const baseTemplates: ClimbTemplate[] =
    dir.priorityTier === 'primary_peak'
      ? [
          {
            dayOffset: 0, // Mon
            preferredSlots: ['evening', 'anytime', 'lunch'],
            title: 'Max Hang + Limit Bouldering',
            category: 'max_hang',
            durationMin: 75,
            intensity: 'high',
            rpe: 8,
            tss: 68,
            tendon: 52,
            cns: 38,
            rationale: 'Primary peak finger recruitment on fresh tendons (48h+ clearance).',
            exercises: [
              'Progressive Edge Recruitment Warmup (15m · 20mm open-hand)',
              'Max Hang 20mm Edge (5x10s @ +max load, 3m rest)',
              'Limit Bouldering 4–6 Problems (35m · 3–4m rest)',
              'Scapular Band Pull-Aparts & Wrist Extensors (2x15)',
            ],
          },
          {
            dayOffset: 3, // Thu (72h after Mon)
            preferredSlots: ['evening', 'anytime', 'lunch'],
            title: 'Project Bouldering & Power Endurance',
            category: 'bouldering',
            durationMin: 80,
            intensity: 'high',
            rpe: 7,
            tss: 72,
            tendon: 46,
            cns: 36,
            rationale: '72h after Monday max-hang, satisfying CruxLab 48h pulley guardrail.',
            exercises: [
              'Traverse & Hip-Openers Warmup (15m)',
              'Project Bouldering Attempts (30m · V-grade limit)',
              '4x4 Power Endurance Circuit (20m · 4m rest between sets)',
              'Forearm Flush & Antagonist Push-ups (10m)',
            ],
          },
          {
            dayOffset: 5, // Sat (48h after Thu, moderate tendon)
            preferredSlots: ['anytime', 'evening'],
            title: 'Aerobic ARC & Footwork Flow',
            category: 'endurance_arc',
            durationMin: 60,
            intensity: 'low',
            rpe: 4,
            tss: 42,
            tendon: 22,
            cns: 14,
            rationale: 'Low-intensity capillary & technique volume with minimal pulley strain.',
            exercises: [
              'Silent Feet & Flagging Warmup (10m)',
              'Continuous Aerobic ARC Traversing (2x18m @ RPE 4)',
              'Precision Hover-Hands & Twist-Lock Drills (10m)',
            ],
          },
          {
            dayOffset: 2, // Wed
            preferredSlots: ['evening', 'lunch', 'anytime'],
            title: 'Slab Technique & Movement Drills',
            category: 'endurance_arc',
            durationMin: 55,
            intensity: 'low',
            rpe: 4,
            tss: 36,
            tendon: 18,
            cns: 12,
            rationale: 'Low-crimp footwork & balance session respecting pulley recovery.',
            exercises: [
              'Ankle & Hip Mobility Flow (10m)',
              'No-Hands / Light-Touch Slab Balance Drills (20m)',
              'Straight-Arm Efficiency Volume (15m)',
            ],
          },
        ]
      : dir.priorityTier === 'secondary_build'
        ? [
            {
              dayOffset: 0, // Mon
              preferredSlots: ['evening', 'anytime', 'lunch'],
              title: 'Sub-Max Hangboard + Technical Bouldering',
              category: 'bouldering',
              durationMin: 65,
              intensity: 'moderate',
              rpe: 6,
              tss: 56,
              tendon: 38,
              cns: 28,
              rationale: 'Secondary build climbing spaced 72h from next tendon session.',
              exercises: [
                'Open-Hand Hangboard Warmup (3x10s @ bodyweight)',
                'Technical Bouldering Flash Attempts (30m)',
                'Lock-off & Tension Core Drills (15m)',
              ],
            },
            {
              dayOffset: 3, // Thu
              preferredSlots: ['evening', 'anytime', 'lunch'],
              title: 'Volume Climbing & Technique',
              category: 'endurance_arc',
              durationMin: 60,
              intensity: 'moderate',
              rpe: 5,
              tss: 48,
              tendon: 26,
              cns: 20,
              rationale: 'Controlled climbing volume respecting 48h pulley spacing.',
              exercises: [
                'Progressive Traverse Warmup (12m)',
                'Pyramid Volume Bouldering 8–12 Problems (35m)',
                'Antagonist Ring Push-ups & Band Pulls (10m)',
              ],
            },
            {
              dayOffset: 5, // Sat
              preferredSlots: ['anytime', 'evening'],
              title: 'Aerobic ARC & Open-Hand Mileage',
              category: 'endurance_arc',
              durationMin: 60,
              intensity: 'low',
              rpe: 4,
              tss: 40,
              tendon: 20,
              cns: 14,
              rationale: 'Low-strain weekend/holiday endurance climbing.',
              exercises: [
                'Easy Jug/Sloper Warmup (10m)',
                'Aerobic ARC Continuous Climbing (2x15m @ open-hand)',
                'Down-Climb & Footwork Precision Cooldown (10m)',
              ],
            },
          ]
        : [
            {
              dayOffset: 2, // Wed
              preferredSlots: ['evening', 'anytime', 'lunch'],
              title: 'Movement & Aerobic Climbing Maintenance',
              category: 'endurance_arc',
              durationMin: 55,
              intensity: 'low',
              rpe: 4,
              tss: 38,
              tendon: 20,
              cns: 14,
              rationale: 'Preserves climbing movement skill without taxing running/strength recovery.',
              exercises: [
                'Shoulder & Wrist CARs Warmup (10m)',
                'Aerobic ARC Open-Hand Flow (2x12m)',
                'Silent Feet & Hip-Turn Drills (15m)',
              ],
            },
            {
              dayOffset: 5, // Sat
              preferredSlots: ['anytime', 'evening'],
              title: 'Technical Bouldering & Footwork Flow',
              category: 'endurance_arc',
              durationMin: 60,
              intensity: 'low',
              rpe: 4,
              tss: 40,
              tendon: 22,
              cns: 14,
              rationale: 'Second low-strain climbing touchpoint within weekly cap.',
              exercises: [
                'Dynamic Warmup & Traversing (12m)',
                'Sub-Max Technical Boulders 6–8 Problems (30m)',
                'Antagonist Dips & Finger Extensor Stretch (10m)',
              ],
            },
            {
              dayOffset: 0, // Mon
              preferredSlots: ['evening', 'lunch', 'anytime'],
              title: 'Easy Volume & Core Tension Climb',
              category: 'endurance_arc',
              durationMin: 50,
              intensity: 'low',
              rpe: 4,
              tss: 36,
              tendon: 18,
              cns: 12,
              rationale: 'Gentle skill maintenance on open holds.',
              exercises: [
                'Easy Angle Warmup (10m)',
                'Open-Grip Volume Climbing (25m)',
                'Hanging Knee Raises & Scapular Shrugs (3x10)',
              ],
            },
          ];

  const selectedTemplates: ClimbTemplate[] = [];
  for (let i = 0; i < dir.maxSessionsPerWeek; i++) {
    if (i < baseTemplates.length) {
      selectedTemplates.push(baseTemplates[i]);
    } else {
      selectedTemplates.push({
        dayOffset: (i * 2) % 7,
        preferredSlots: ['evening', 'anytime', 'lunch'],
        title: `Aerobic ARC & Technique #${i + 1}`,
        category: 'endurance_arc',
        durationMin: 55,
        intensity: 'low',
        rpe: 4,
        tss: 36,
        tendon: 18,
        cns: 12,
        rationale: 'Low-tendon technique volume to fulfill weekly climbing target.',
        exercises: [
          'Joint & Tendon Warmup (10m)',
          'Continuous Technique & Footwork Flow (25m)',
          'Antagonist Prehab & Mobility Cooldown (10m)',
        ],
      });
    }
  }

  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    35,
    150,
  );

  let sessions: SztabSession[] = [];
  const allScheduled = [...existingSessions];
  const highTendonDates: string[] = [];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const isHighTendon =
      tpl.tendon >= 35 || tpl.intensity === 'high' || tpl.category === 'max_hang';

    // Protect >=48h spacing between high-tendon sessions
    const avoidDates = new Set<string>();
    if (isHighTendon) {
      for (const htDate of highTendonDates) {
        avoidDates.add(htDate);
        avoidDates.add(addDaysIso(htDate, 1));
        avoidDates.add(addDaysIso(htDate, -1));
      }
    }

    const desiredDuration = targetDurations[idx] ?? tpl.durationMin;
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidDates,
      avoidSameSportOnDay: 'cruxlab',
    });
    if (!placement) continue;

    const baseSession: SztabSession = {
      id: `sz-climb-${placement.date}-${tpl.category}-${idx}`,
      sport: 'cruxlab',
      date: placement.date,
      slot: placement.slot,
      startTime: placement.startTime,
      durationMin: tpl.durationMin,
      title: tpl.title,
      subtitle: 'CruxLab · 48h Pulley Guardrail',
      category: tpl.category,
      intensity: tpl.intensity,
      rpe: tpl.rpe,
      systemLoad: {
        aerobic_cardio: 16,
        muscular_eccentric: 18,
        tendon_pulley: tpl.tendon,
        cns_metabolic: tpl.cns,
        totalTss: tpl.tss,
      },
      rationale: tpl.rationale,
      priorityTier: dir.priorityTier,
      deepLink: '/cruxlab/dist/index.html',
      orchestratedBy: 'sztab',
      exercises: tpl.exercises,
      syncStatus: 'staged',
    };

    const scaled = scaleDurationAndLoad(baseSession, placement.durationMin);
    sessions.push(scaled);
    allScheduled.push(scaled);
    if (isHighTendon) {
      highTendonDates.push(placement.date);
    }
  }

  sessions = rebalanceSportTargetVolume(sessions, 'cruxlab', dir.maxHoursPerWeek);
  const usedMinutes = sessions.reduce((sum, s) => sum + s.durationMin, 0);

  return {
    sessions,
    note: `CruxLab scheduled ${sessions.length}/${dir.maxSessionsPerWeek} session(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h target) respecting >=48h pulley recovery.`,
  };
}
