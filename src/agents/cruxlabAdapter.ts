import { addDaysIso } from '../engine/loadForecast.ts';
import {
  allocateSportDurations,
  findBestPlacement,
  scaleDurationAndLoad,
} from '../engine/slotScheduler.ts';
import type {
  CalendarBusyBlock,
  OrchestrationConfig,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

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
}

export async function proposeCruxlabSessions(
  config: OrchestrationConfig,
  existingSessions: SztabSession[] = [],
  busyBlocks: CalendarBusyBlock[] = [],
): Promise<{ sessions: SztabSession[]; note: string }> {
  const dir = config.sportDirectives.cruxlab;
  if (
    !dir.included ||
    dir.priorityTier === 'excluded' ||
    dir.maxSessionsPerWeek <= 0 ||
    dir.maxHoursPerWeek <= 0
  ) {
    return {
      sessions: [],
      note: 'CruxLab excluded by directive — 0 climbing/hangboard sessions scheduled.',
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
      });
    }
  }

  const targetDurations = allocateSportDurations(
    selectedTemplates.map((t) => t.durationMin),
    dir.maxHoursPerWeek,
    35,
    120,
  );

  const maxMinutes = Math.round(dir.maxHoursPerWeek * 60);
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];
  const allScheduled = [...existingSessions];
  const highTendonDates: string[] = [];

  for (let idx = 0; idx < selectedTemplates.length; idx++) {
    const tpl = selectedTemplates[idx];
    const remainingBudget = maxMinutes - usedMinutes;
    if (remainingBudget < 25) break;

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

    const desiredDuration = Math.min(targetDurations[idx] ?? tpl.durationMin, remainingBudget);
    const placement = findBestPlacement(config, allScheduled, busyBlocks, {
      preferredDayOffsets: [tpl.dayOffset],
      preferredSlots: tpl.preferredSlots,
      desiredDurationMin: desiredDuration,
      avoidDates,
      avoidSameSportOnDay: 'cruxlab',
    });
    if (!placement) continue;

    const finalDuration = Math.min(placement.durationMin, remainingBudget);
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
      deepLink: '../cruxlab/dist/index.html',
      syncStatus: 'staged',
    };

    const scaled = scaleDurationAndLoad(baseSession, finalDuration);
    sessions.push(scaled);
    allScheduled.push(scaled);
    usedMinutes += scaled.durationMin;
    if (isHighTendon) {
      highTendonDates.push(placement.date);
    }
  }

  return {
    sessions,
    note: `CruxLab proposed ${sessions.length}/${dir.maxSessionsPerWeek} session(s) (${Math.round((usedMinutes / 60) * 10) / 10}h / ${dir.maxHoursPerWeek}h cap) respecting >=48h pulley recovery.`,
  };
}
