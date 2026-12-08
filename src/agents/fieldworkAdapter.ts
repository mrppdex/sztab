import { addDaysIso } from '../engine/loadForecast.ts';
import type {
  FieldworkSubFocus,
  OrchestrationConfig,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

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

export async function proposeFieldworkSessions(
  config: OrchestrationConfig,
  peerSessions: SztabSession[],
): Promise<{ sessions: SztabSession[]; note: string; effectiveSubFocus: FieldworkSubFocus }> {
  const dir = config.sportDirectives.fieldwork;
  const effectiveSubFocus = resolveEffectiveFieldworkSubFocus(config);

  if (!dir.included || dir.priorityTier === 'excluded' || dir.maxSessionsPerWeek <= 0) {
    return {
      sessions: [],
      note: 'Fieldwork excluded by directive — 0 strength sessions scheduled.',
      effectiveSubFocus,
    };
  }

  const climbingExcluded =
    !config.sportDirectives.cruxlab.included ||
    config.sportDirectives.cruxlab.priorityTier === 'excluded';
  const runningPrimary =
    config.sportDirectives.biegatak.included &&
    config.sportDirectives.biegatak.priorityTier === 'primary_peak';

  const keyRunDates = new Set(
    peerSessions
      .filter(
        (s) =>
          s.sport === 'biegatak' &&
          (['threshold', 'intervals', 'long_run'].includes(s.category) ||
            s.intensity === 'high'),
      )
      .map((s) => s.date),
  );

  // Choose strength days that avoid placing heavy eccentric lower-body 24-36h before key runs
  const candidates: Array<{
    dayOffset: number;
    slot: TimeSlot;
    startTime: string;
    title: string;
    category: string;
    durationMin: number;
    intensity: SztabSession['intensity'];
    rpe: number;
    tss: number;
    ecc: number;
    tendon: number;
    cns: number;
    exercises: string[];
    rationale: string;
  }> = [];

  if (effectiveSubFocus === 'running_support') {
    candidates.push(
      {
        dayOffset: 1, // Tue PM (after Tue AM threshold run -> safe!)
        slot: 'pm',
        startTime: '17:30',
        title: 'Runner Power & Single-Leg Stability',
        category: 'strength_lower',
        durationMin: 45,
        intensity: 'moderate',
        rpe: 6,
        tss: 48,
        ecc: 32,
        tendon: 10,
        cns: 24,
        exercises: ['Trap Bar Deadlift 3x5', 'Bulgarian Split Squat 3x6', 'Soleus Calf Raise 3x12', 'Copenhagen Plank 3x25s'],
        rationale: 'Stacked on Tuesday PM after AM quality run so legs get full 48h+ before Thursday/Sunday.',
      },
      {
        dayOffset: 4, // Fri
        slot: 'pm',
        startTime: '17:00',
        title: 'Upper Body + Core + Hip Mobility',
        category: 'strength_upper',
        durationMin: 40,
        intensity: 'low',
        rpe: 5,
        tss: 36,
        ecc: 14,
        tendon: 8,
        cns: 16,
        exercises: ['Pull-ups 4x6', 'Overhead Press 3x8', 'Pallof Press 3x12', '90/90 Hip Switches'],
        rationale: 'Upper-body and trunk stability while preserving leg freshness for weekend long run.',
      },
    );
  } else if (effectiveSubFocus === 'climbing_antagonist' && !climbingExcluded) {
    candidates.push(
      {
        dayOffset: 2, // Wed
        slot: 'pm',
        startTime: '17:30',
        title: 'Climbing Antagonist & Scapular Health',
        category: 'climbing_antagonist',
        durationMin: 45,
        intensity: 'moderate',
        rpe: 6,
        tss: 44,
        ecc: 18,
        tendon: 12,
        cns: 20,
        exercises: ['Dumbbell Bench Press 4x8', 'External Rotation Face Pulls 3x15', 'Wrist Extensor Curls 3x15', 'Hollow Body Hold'],
        rationale: 'Pushing & rotator cuff antagonist balance; zero fingerboard overlap.',
      },
      {
        dayOffset: 5, // Sat
        slot: 'am',
        startTime: '09:00',
        title: 'Posterior Chain & Core Tension',
        category: 'strength_lower',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 50,
        ecc: 34,
        tendon: 10,
        cns: 24,
        exercises: ['Romanian Deadlift 3x6', 'Weighted Pistol Progression 3x5', 'Hanging Leg Raises 3x10'],
        rationale: 'General lower-body posterior chain and core tension.',
      },
    );
  } else {
    candidates.push(
      {
        dayOffset: 2,
        slot: 'pm',
        startTime: '17:30',
        title: runningPrimary ? 'Upper Push/Pull & Core (Leg-Sparing)' : 'Full-Body Compound Strength',
        category: runningPrimary ? 'strength_upper' : 'strength_lower',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 52,
        ecc: runningPrimary ? 18 : 38,
        tendon: 10,
        cns: 26,
        exercises: runningPrimary
          ? ['Weighted Pull-Ups 4x5', 'Incline DB Press 4x8', 'Ab Wheel Rollout 3x10', 'Hip Mobility Flow']
          : ['Back Squat 4x5', 'Weighted Pull-Ups 4x5', 'RDL 3x8', 'Farmer Carry 3x40m'],
        rationale: runningPrimary
          ? 'Upper-dominant strength to protect key running days from eccentric leg fatigue.'
          : 'Balanced compound strength session; Beastmaker fingerboard suppressed.',
      },
      {
        dayOffset: 5,
        slot: 'pm',
        startTime: '16:30',
        title: 'Mobility, Core & Prehab Circuit',
        category: 'mobility',
        durationMin: 35,
        intensity: 'low',
        rpe: 4,
        tss: 28,
        ecc: 10,
        tendon: 6,
        cns: 10,
        exercises: ['Thoracic Rotations', 'Copenhagen Adductor', 'Tibialis Raises', 'Dead Bugs'],
        rationale: 'Low-CNS prehab and tissue resilience.',
      },
    );
  }

  const maxMinutes = dir.maxHoursPerWeek * 60;
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];

  for (const tpl of candidates) {
    if (sessions.length >= dir.maxSessionsPerWeek) break;
    if (usedMinutes + tpl.durationMin > maxMinutes && sessions.length > 0) continue;

    let dayOffset = tpl.dayOffset;
    let date = addDaysIso(config.weekStartIso, dayOffset);
    // Avoid placing heavy eccentric lower strength the day immediately before a key run
    if (tpl.ecc >= 30 && keyRunDates.has(addDaysIso(date, 1))) {
      dayOffset = (dayOffset + 1) % 7;
      date = addDaysIso(config.weekStartIso, dayOffset);
    }

    usedMinutes += tpl.durationMin;
    sessions.push({
      id: `sz-fw-${date}-${tpl.category}`,
      sport: 'fieldwork',
      date,
      slot: tpl.slot,
      startTime: tpl.startTime,
      durationMin: tpl.durationMin,
      title: tpl.title,
      subtitle: `Fieldwork · ${effectiveSubFocus.replace(/_/g, ' ')}`,
      category: tpl.category,
      intensity: tpl.intensity,
      rpe: tpl.rpe,
      systemLoad: {
        aerobic_cardio: 12,
        muscular_eccentric: tpl.ecc,
        tendon_pulley: tpl.tendon,
        cns_metabolic: tpl.cns,
        totalTss: tpl.tss,
      },
      rationale: tpl.rationale,
      priorityTier: dir.priorityTier,
      deepLink: '../strength/',
      exercises: tpl.exercises,
      syncStatus: 'staged',
    });
  }

  const suppressionNote = climbingExcluded
    ? ' (Beastmaker fingerboard suppressed because climbing is excluded)'
    : '';

  return {
    sessions,
    effectiveSubFocus,
    note: `Fieldwork proposed ${sessions.length} session(s) under ${effectiveSubFocus}${suppressionNote}.`,
  };
}
