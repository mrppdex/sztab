import { addDaysIso } from '../engine/loadForecast.ts';
import {
  allocateSportDurations,
  findBestPlacement,
  rebalanceSportTargetVolume,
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
  exercises: string[];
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
