import { addDaysIso } from '../engine/loadForecast.ts';
import type { OrchestrationConfig, SztabSession } from '../types/sztab.ts';

export async function proposeCruxlabSessions(
  config: OrchestrationConfig,
): Promise<{ sessions: SztabSession[]; note: string }> {
  const dir = config.sportDirectives.cruxlab;
  if (!dir.included || dir.priorityTier === 'excluded' || dir.maxSessionsPerWeek <= 0) {
    return {
      sessions: [],
      note: 'CruxLab excluded by directive — 0 climbing/hangboard sessions scheduled.',
    };
  }

  // Enforce >=48h spacing between high-tendon sessions (Mon/Thu or Tue/Fri or Wed/Sat)
  const templates: Array<{
    dayOffset: number;
    slot: 'am' | 'pm' | 'evening';
    startTime: string;
    title: string;
    category: string;
    durationMin: number;
    intensity: SztabSession['intensity'];
    rpe: number;
    tss: number;
    tendon: number;
    cns: number;
    rationale: string;
  }> =
    dir.priorityTier === 'primary_peak'
      ? [
          {
            dayOffset: 0, // Mon
            slot: 'evening',
            startTime: '18:30',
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
            slot: 'evening',
            startTime: '18:30',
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
            slot: 'pm',
            startTime: '14:00',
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
        ]
      : dir.priorityTier === 'secondary_build'
        ? [
            {
              dayOffset: 0, // Mon
              slot: 'evening',
              startTime: '18:30',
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
              slot: 'evening',
              startTime: '18:30',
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
          ]
        : [
            {
              dayOffset: 2, // Wed
              slot: 'evening',
              startTime: '18:30',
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
          ];

  const maxMinutes = dir.maxHoursPerWeek * 60;
  let usedMinutes = 0;
  const sessions: SztabSession[] = [];

  for (const tpl of templates) {
    if (sessions.length >= dir.maxSessionsPerWeek) break;
    if (usedMinutes + tpl.durationMin > maxMinutes && sessions.length > 0) continue;
    const date = addDaysIso(config.weekStartIso, tpl.dayOffset);
    usedMinutes += tpl.durationMin;
    sessions.push({
      id: `sz-climb-${date}-${tpl.category}`,
      sport: 'cruxlab',
      date,
      slot: tpl.slot,
      startTime: tpl.startTime,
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
      deepLink: '../climbing_app/dist/index.html',
      syncStatus: 'staged',
    });
  }

  return {
    sessions,
    note: `CruxLab proposed ${sessions.length} session(s) respecting >=48h pulley recovery.`,
  };
}
