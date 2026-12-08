import { addDaysIso } from '../engine/loadForecast.ts';
import {
  allocateSportDurations,
  findBestPlacement,
  scaleDurationAndLoad,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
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

interface StrengthTemplate {
  dayOffset: number;
  preferredSlots: TimeSlot[];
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
}

export async function proposeFieldworkSessions(
  config: OrchestrationConfig,
  peerSessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[] = [],
): Promise<{ sessions: SztabSession[]; note: string; effectiveSubFocus: FieldworkSubFocus }> {
  const dir = config.sportDirectives.fieldwork;
  const effectiveSubFocus = resolveEffectiveFieldworkSubFocus(config);

  if (
    !dir.included ||
    dir.priorityTier === 'excluded' ||
    dir.maxSessionsPerWeek <= 0 ||
    dir.maxHoursPerWeek <= 0
  ) {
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

  // Build rich candidate pool per sub-focus so 1..5+ sessions can be cleanly scheduled
  const candidates: StrengthTemplate[] = [];

  if (effectiveSubFocus === 'running_support') {
    candidates.push(
      {
        dayOffset: 1, // Tue evening (after Tue lunch quality run -> safe!)
        preferredSlots: ['evening', 'anytime', 'lunch'],
        title: 'Runner Power & Single-Leg Stability',
        category: 'strength_lower',
        durationMin: 50,
        intensity: 'moderate',
        rpe: 6,
        tss: 48,
        ecc: 32,
        tendon: 10,
        cns: 24,
        exercises: ['Trap Bar Deadlift 3x5', 'Bulgarian Split Squat 3x6', 'Soleus Calf Raise 3x12', 'Copenhagen Plank 3x25s'],
        rationale: 'Stacked on Tuesday evening after lunch quality run so legs get full 48h+ before Thursday/Sunday.',
      },
      {
        dayOffset: 4, // Fri
        preferredSlots: ['evening', 'lunch', 'anytime'],
        title: 'Upper Body + Core + Hip Mobility',
        category: 'strength_upper',
        durationMin: 45,
        intensity: 'low',
        rpe: 5,
        tss: 36,
        ecc: 14,
        tendon: 8,
        cns: 16,
        exercises: ['Pull-ups 4x6', 'Overhead Press 3x8', 'Pallof Press 3x12', '90/90 Hip Switches'],
        rationale: 'Upper-body and trunk stability while preserving leg freshness for weekend long run.',
      },
      {
        dayOffset: 2, // Wed
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Achilles, Soleus & Hip Durability',
        category: 'mobility',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 30,
        ecc: 16,
        tendon: 10,
        cns: 12,
        exercises: ['Seated Soleus Isometric 4x30s', 'Single-Leg Glute Bridge 3x12', 'Tibialis Raises 3x15', 'Dead Bugs 3x12'],
        rationale: 'Low-CNS tendon resilience and running economy support.',
      },
    );
  } else if (effectiveSubFocus === 'climbing_antagonist' && !climbingExcluded) {
    candidates.push(
      {
        dayOffset: 2, // Wed
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Climbing Antagonist & Scapular Health',
        category: 'climbing_antagonist',
        durationMin: 50,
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
        preferredSlots: ['anytime', 'evening'],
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
      {
        dayOffset: 4, // Fri
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Shoulder Stability & Trunk Isometric',
        category: 'climbing_antagonist',
        durationMin: 45,
        intensity: 'low',
        rpe: 5,
        tss: 32,
        ecc: 12,
        tendon: 8,
        cns: 14,
        exercises: ['Ring Push-Ups 3x10', 'Serratus Wall Slides 3x12', 'Side Plank Hip Abduction 3x10'],
        rationale: 'Additional antagonist & prehab volume.',
      },
    );
  } else {
    candidates.push(
      {
        dayOffset: 2,
        preferredSlots: ['evening', 'lunch', 'anytime'],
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
        preferredSlots: ['anytime', 'evening'],
        title: 'Mobility, Core & Prehab Circuit',
        category: 'mobility',
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 30,
        ecc: 10,
        tendon: 6,
        cns: 10,
        exercises: ['Thoracic Rotations', 'Copenhagen Adductor', 'Tibialis Raises', 'Dead Bugs'],
        rationale: 'Low-CNS prehab and tissue resilience.',
      },
      {
        dayOffset: 0,
        preferredSlots: ['lunch', 'evening', 'anytime'],
        title: 'Upper Hypertrophy & Posterior Chain',
        category: 'strength_upper',
        durationMin: 45,
        intensity: 'moderate',
        rpe: 6,
        tss: 40,
        ecc: 16,
        tendon: 8,
        cns: 18,
        exercises: ['DB Row 4x8', 'Overhead Press 4x6', 'Face Pulls 3x15', 'Hanging Knee Raises 3x12'],
        rationale: 'Balanced upper-body strength work.',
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
        durationMin: 45,
        intensity: 'low',
        rpe: 4,
        tss: 28,
        ecc: 10,
        tendon: 6,
        cns: 10,
        exercises: ['Copenhagen Plank', 'Thoracic Mobility', 'Band Pull-Aparts', 'Dead Bugs'],
        rationale: 'Low-fatigue strength/prehab session to fulfill weekly session target.',
      });
    }
  }

  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    30,
    90,
  );

  const maxMinutes = Math.round(dir.maxHoursPerWeek * 60);
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];
  const allScheduled = [...peerSessions];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const remainingBudget = maxMinutes - usedMinutes;
    if (remainingBudget < 25) break;

    // Avoid placing heavy eccentric lower strength the day immediately before a key run
    const avoidDates = new Set<string>();
    if (tpl.ecc >= 30) {
      for (const runDate of keyRunDates) {
        avoidDates.add(addDaysIso(runDate, -1));
      }
    }

    const desiredDuration = Math.min(targetDurations[idx] ?? tpl.durationMin, remainingBudget);
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidDates,
      avoidSameSportOnDay: 'fieldwork',
    });
    if (!placement) continue;

    const finalDuration = Math.min(placement.durationMin, remainingBudget);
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
    };

    const scaled = scaleDurationAndLoad(baseSession, finalDuration);
    sessions.push(scaled);
    allScheduled.push(scaled);
    usedMinutes += scaled.durationMin;
  }

  const suppressionNote = climbingExcluded
    ? ' (Beastmaker fingerboard suppressed because climbing is excluded)'
    : '';

  return {
    sessions,
    effectiveSubFocus,
    note: `Fieldwork proposed ${sessions.length}/${dir.maxSessionsPerWeek} session(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h cap) under ${effectiveSubFocus}${suppressionNote}.`,
  };
}
