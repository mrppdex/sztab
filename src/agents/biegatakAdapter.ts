import {
  allocateSportDurations,
  findBestPlacement,
  scaleDurationAndLoad,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  IntervalsWorkoutStep,
  OrchestrationConfig,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

function buildSteps(category: string, durationMin: number): IntervalsWorkoutStep[] {
  if (category === 'threshold') {
    const workSec = Math.max(600, Math.min(1800, (durationMin - 25) * 60));
    return [
      { type: 'warmup', durationSec: 900, targetPace: '5:25/km', targetHrZone: 'Z2', description: 'Easy aerobic warmup + 3 strides' },
      { type: 'work', durationSec: workSec, targetPace: '4:15/km', targetHrZone: 'Z4', description: `${Math.round(workSec / 60)}m Lactate Threshold Cruise` },
      { type: 'cooldown', durationSec: 600, targetPace: '5:35/km', targetHrZone: 'Z1-Z2', description: 'Easy cooldown jog' },
    ];
  }
  if (category === 'intervals') {
    return [
      { type: 'warmup', durationSec: 900, targetPace: '5:25/km', targetHrZone: 'Z2', description: 'Warmup + drills' },
      { type: 'work', durationSec: 180, targetPace: '3:50/km', targetHrZone: 'Z5', description: '5x3m VO2max @ 3:50/km' },
      { type: 'rest', durationSec: 120, targetPace: '6:00/km', targetHrZone: 'Z1', description: '2m easy jog recovery' },
      { type: 'cooldown', durationSec: 600, targetPace: '5:35/km', targetHrZone: 'Z1-Z2', description: 'Cooldown' },
    ];
  }
  if (category === 'long_run') {
    return [
      { type: 'warmup', durationSec: 600, targetPace: '5:30/km', targetHrZone: 'Z2', description: 'Relaxed opening 10m' },
      { type: 'work', durationSec: Math.max(1800, durationMin * 60 - 900), targetPace: '5:05/km', targetHrZone: 'Z2-Z3', description: 'Steady aerobic long run' },
      { type: 'cooldown', durationSec: 300, targetPace: '5:40/km', targetHrZone: 'Z1', description: 'Easy finish' },
    ];
  }
  return [
    { type: 'work', durationSec: durationMin * 60, targetPace: '5:25/km', targetHrZone: 'Z2', description: 'Conversational aerobic run' },
  ];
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

export async function proposeBiegatakSessions(
  config: OrchestrationConfig,
  existingSessions: SztabSession[] = [],
  busyBlocks: CalendarBusyBlock[] = [],
): Promise<{ sessions: SztabSession[]; note: string; usedLiveApi: boolean }> {
  const dir = config.sportDirectives.biegatak;
  if (
    !dir.included ||
    dir.priorityTier === 'excluded' ||
    dir.maxSessionsPerWeek <= 0 ||
    dir.maxHoursPerWeek <= 0
  ) {
    return {
      sessions: [],
      note: 'BiegaTak excluded by directive — 0 running sessions scheduled.',
      usedLiveApi: false,
    };
  }

  // Optional live BiegaTak backend call when explicitly selected
  if (config.aiProvider === 'live_biegatak' && typeof fetch === 'function') {
    try {
      const res = await fetch('/biegatak-api/api/coach/orchestrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weekStartIso: config.weekStartIso,
          priorityTier: dir.priorityTier,
          maxSessions: dir.maxSessionsPerWeek,
          maxHours: dir.maxHoursPerWeek,
          availability: config.availability,
          targetEvents: config.targetEvents.filter((e) => e.sport === 'biegatak'),
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = (await res.json()) as { sessions?: SztabSession[]; note?: string };
        if (Array.isArray(data.sessions) && data.sessions.length > 0) {
          return {
            sessions: data.sessions,
            note: data.note ?? 'Proposed via live BiegaTak /api/coach/orchestrate.',
            usedLiveApi: true,
          };
        }
      }
    } catch {
      // Fallback cleanly to deterministic local VDOT/readiness planner
    }
  }

  const baseTemplates: RunTemplate[] =
    dir.priorityTier === 'primary_peak'
      ? [
          {
            dayOffset: 1, // Tue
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
            dayOffset: 3, // Thu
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
            dayOffset: 6, // Sun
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
            dayOffset: 4, // Fri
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
            dayOffset: 0, // Mon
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
            dayOffset: 2, // Wed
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
            dayOffset: 5, // Sat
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

  // Expand pool if user asked for even more sessions than baseTemplates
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

  // Fit durations proportionally to user's maxHoursPerWeek
  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    30,
    130,
  );

  const maxMinutes = Math.round(dir.maxHoursPerWeek * 60);
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];
  const allScheduled = [...existingSessions];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const remainingBudget = maxMinutes - usedMinutes;
    if (remainingBudget < 25) break;

    const desiredDuration = Math.min(targetDurations[idx] ?? tpl.durationMin, remainingBudget);
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidSameSportOnDay: 'biegatak',
    });
    if (!placement) continue;

    const finalDuration = Math.min(placement.durationMin, remainingBudget);
    const baseSession: SztabSession = {
      id: `sz-run-${placement.date}-${tpl.category}-${idx}`,
      sport: 'biegatak',
      date: placement.date,
      slot: placement.slot,
      startTime: placement.startTime,
      durationMin: tpl.durationMin,
      title: tpl.title,
      subtitle: 'BiegaTak · VDOT Guardrailed',
      category: tpl.category,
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
      deepLink: '../biegatak/dist/index.html',
      intervalsSteps: buildSteps(tpl.category, finalDuration),
      syncStatus: 'staged',
    };

    const scaled = scaleDurationAndLoad(baseSession, finalDuration);
    scaled.intervalsSteps = buildSteps(tpl.category, scaled.durationMin);

    sessions.push(scaled);
    allScheduled.push(scaled);
    usedMinutes += scaled.durationMin;
  }

  return {
    sessions,
    note: `BiegaTak proposed ${sessions.length}/${dir.maxSessionsPerWeek} run(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h cap) under ${dir.priorityTier} tier.`,
    usedLiveApi: false,
  };
}
