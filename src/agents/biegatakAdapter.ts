import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  IntervalsWorkoutStep,
  OrchestrationConfig,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

function pickOpenSlot(
  config: OrchestrationConfig,
  dayOffset: number,
  preferred: TimeSlot = 'am',
): { date: string; slot: TimeSlot; startTime: string } {
  const date = addDaysIso(config.weekStartIso, dayOffset);
  const avail = config.availability.find((a) => a.date === date);
  const slot: TimeSlot =
    avail && avail[preferred]
      ? preferred
      : avail?.am
        ? 'am'
        : avail?.pm
          ? 'pm'
          : avail?.evening
            ? 'evening'
            : preferred;
  const startTime =
    slot === 'am' ? '06:45' : slot === 'pm' ? '12:30' : '18:00';
  return { date, slot, startTime };
}

function buildSteps(category: string, durationMin: number): IntervalsWorkoutStep[] {
  if (category === 'threshold') {
    return [
      { type: 'warmup', durationSec: 900, targetPace: '5:25/km', targetHrZone: 'Z2', description: 'Easy aerobic warmup + 3 strides' },
      { type: 'work', durationSec: 1200, targetPace: '4:15/km', targetHrZone: 'Z4', description: '20m Lactate Threshold Cruise' },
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

export async function proposeBiegatakSessions(
  config: OrchestrationConfig,
): Promise<{ sessions: SztabSession[]; note: string; usedLiveApi: boolean }> {
  const dir = config.sportDirectives.biegatak;
  if (!dir.included || dir.priorityTier === 'excluded' || dir.maxSessionsPerWeek <= 0) {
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

  const templates: Array<{
    dayOffset: number;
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
  }> =
    dir.priorityTier === 'primary_peak'
      ? [
          {
            dayOffset: 1, // Tue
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
            dayOffset: 4, // Fri
            title: 'Easy Aerobic Flush',
            category: 'easy_run',
            durationMin: 40,
            intensity: 'low',
            rpe: 4,
            tss: 36,
            aero: 34,
            ecc: 14,
            cns: 10,
            rationale: 'Low-impact Zone 2 volume to build weekly mileage safely.',
          },
          {
            dayOffset: 6, // Sun
            title: 'Progression Long Run',
            category: 'long_run',
            durationMin: 95,
            intensity: 'moderate',
            rpe: 6,
            tss: 108,
            aero: 92,
            ecc: 44,
            cns: 30,
            rationale: 'Sunday endurance anchor with controlled aerobic finish.',
          },
          {
            dayOffset: 0, // Mon
            title: 'Shakeout Aerobic Run',
            category: 'easy_run',
            durationMin: 35,
            intensity: 'low',
            rpe: 3,
            tss: 30,
            aero: 28,
            ecc: 10,
            cns: 8,
            rationale: 'Gentle Monday aerobic opener.',
          },
        ]
      : dir.priorityTier === 'secondary_build'
        ? [
            {
              dayOffset: 1,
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
              dayOffset: 4,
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
              dayOffset: 6,
              title: 'Steady Long Run',
              category: 'long_run',
              durationMin: 75,
              intensity: 'moderate',
              rpe: 5,
              tss: 82,
              aero: 74,
              ecc: 34,
              cns: 22,
              rationale: 'Weekend aerobic endurance session.',
            },
          ]
        : [
            {
              dayOffset: 1,
              title: 'Aerobic Maintenance Run',
              category: 'easy_run',
              durationMin: 40,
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
              title: 'Easy Weekend Jog',
              category: 'easy_run',
              durationMin: 45,
              intensity: 'low',
              rpe: 4,
              tss: 42,
              aero: 38,
              ecc: 16,
              cns: 10,
              rationale: 'Low-stress aerobic maintenance.',
            },
          ];

  const maxMinutes = dir.maxHoursPerWeek * 60;
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];

  for (const tpl of templates) {
    if (sessions.length >= dir.maxSessionsPerWeek) break;
    if (usedMinutes + tpl.durationMin > maxMinutes && sessions.length > 0) continue;
    const { date, slot, startTime } = pickOpenSlot(config, tpl.dayOffset, 'am');
    usedMinutes += tpl.durationMin;
    sessions.push({
      id: `sz-run-${date}-${tpl.category}`,
      sport: 'biegatak',
      date,
      slot,
      startTime,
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
      intervalsSteps: buildSteps(tpl.category, tpl.durationMin),
      syncStatus: 'staged',
    });
  }

  return {
    sessions,
    note: `BiegaTak proposed ${sessions.length} run(s) (${Math.round((usedMinutes / 60) * 10) / 10}h) under ${dir.priorityTier} tier.`,
    usedLiveApi: false,
  };
}
