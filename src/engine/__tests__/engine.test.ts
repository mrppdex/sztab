import { describe, expect, it } from 'vitest';
import {
  exportToCsv,
  exportToIcs,
  exportToIntervalsIcu,
  exportToJson,
  exportToMarkdown,
} from '../exporters.ts';
import {
  getIrishBankHoliday,
  getIrishBankHolidays,
  isAnytimeDayIso,
} from '../irishHolidays.ts';
import { analyzeCausalEdges, validateSessionMove } from '../interference.ts';
import { computeLoadForecast } from '../loadForecast.ts';
import { rebalanceForLifeEvent } from '../rebalancer.ts';
import { generateComplianceAuditReport } from '../reporting.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../whatIf.ts';
import {
  enforcePlanConstraints,
  findBestPlacement,
  resolveMaxSessionsPerDay,
} from '../slotScheduler.ts';
import { createDefaultAvailability, createDemoSnapshotState } from '../../integrations/cloudSync.ts';
import type { SztabSession } from '../../types/sztab.ts';

function makeSession(overrides: Partial<SztabSession>): SztabSession {
  return {
    id: 'test-1',
    sport: 'biegatak',
    date: '2026-12-07',
    slot: 'lunch',
    startTime: '12:30',
    durationMin: 60,
    title: 'Test Session',
    category: 'easy_run',
    intensity: 'moderate',
    rpe: 5,
    systemLoad: {
      aerobic_cardio: 40,
      muscular_eccentric: 20,
      tendon_pulley: 10,
      cns_metabolic: 20,
      totalTss: 50,
    },
    rationale: 'Test rationale',
    priorityTier: 'primary_peak',
    deepLink: '../biegatak/dist/index.html',
    syncStatus: 'staged',
    ...overrides,
  };
}

describe('interference engine', () => {
  it('flags <48h high-tendon CruxLab sessions as critical PULLEY_48H', () => {
    const s1 = makeSession({
      id: 'c1',
      sport: 'cruxlab',
      date: '2026-12-07',
      startTime: '18:30',
      category: 'max_hang',
      intensity: 'high',
      systemLoad: { aerobic_cardio: 10, muscular_eccentric: 15, tendon_pulley: 50, cns_metabolic: 35, totalTss: 65 },
    });
    const s2 = makeSession({
      id: 'c2',
      sport: 'cruxlab',
      date: '2026-12-08',
      startTime: '18:30',
      category: 'bouldering',
      intensity: 'high',
      systemLoad: { aerobic_cardio: 10, muscular_eccentric: 15, tendon_pulley: 45, cns_metabolic: 35, totalTss: 60 },
    });
    const edges = analyzeCausalEdges([s1, s2]);
    expect(edges.some((e) => e.ruleId === 'PULLEY_48H' && e.severity === 'critical')).toBe(true);
  });

  it('flags heavy lower-body strength <36h before key run as critical ECCENTRIC_RUN_36H', () => {
    const fw = makeSession({
      id: 'fw1',
      sport: 'fieldwork',
      date: '2026-12-07',
      startTime: '18:00',
      category: 'strength_lower',
      systemLoad: { aerobic_cardio: 10, muscular_eccentric: 42, tendon_pulley: 10, cns_metabolic: 28, totalTss: 55 },
    });
    const run = makeSession({
      id: 'r1',
      sport: 'biegatak',
      date: '2026-12-08',
      startTime: '07:00',
      category: 'threshold',
      intensity: 'high',
    });
    const edges = analyzeCausalEdges([fw, run]);
    expect(edges.some((e) => e.ruleId === 'ECCENTRIC_RUN_36H' && e.severity === 'critical')).toBe(true);
  });

  it('validates drag-and-drop move and detects new conflicts', () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const res = validateSessionMove(
      demo.sessions,
      demo.sessions[0].id,
      '2026-12-09',
      'lunch',
      demo.busyBlocks,
      '09:30',
    );
    expect(res.busyConflicts.length).toBeGreaterThan(0);
    expect(res.isSafe).toBe(false);
  });
});

describe('Irish Bank Holidays & availability windows', () => {
  it('computes all statutory Irish bank holidays including St. Brigid Day and Easter Monday', () => {
    const hols2026 = getIrishBankHolidays(2026);
    const dates = new Set(hols2026.map((h) => h.date));
    expect(dates.has('2026-01-01')).toBe(true); // New Year's Day
    expect(dates.has('2026-02-02')).toBe(true); // St. Brigid's Day (1st Mon Feb)
    expect(dates.has('2026-03-17')).toBe(true); // St. Patrick's Day
    expect(dates.has('2026-04-06')).toBe(true); // Easter Monday 2026
    expect(dates.has('2026-05-04')).toBe(true); // May Bank Holiday
    expect(dates.has('2026-06-01')).toBe(true); // June Bank Holiday
    expect(dates.has('2026-08-03')).toBe(true); // August Bank Holiday
    expect(dates.has('2026-10-26')).toBe(true); // October Bank Holiday
    expect(dates.has('2026-12-25')).toBe(true); // Christmas Day
    expect(dates.has('2026-12-26')).toBe(true); // St. Stephen's Day (Sat)
    expect(dates.has('2026-12-28')).toBe(true); // St. Stephen's Day (Observed Mon)

    // 2030: Feb 1 is a Friday -> St. Brigid's Day falls on Friday Feb 1
    expect(getIrishBankHoliday('2030-02-01')?.name).toBe("St. Brigid's Day");
  });

  it('treats Irish bank holidays on Mon-Fri as Anytime (same as weekend)', () => {
    // Week of 2026-03-16: Tue 2026-03-17 is St. Patrick's Day
    const avail = createDefaultAvailability('2026-03-16');
    const mon = avail.find((d) => d.date === '2026-03-16')!;
    const tue = avail.find((d) => d.date === '2026-03-17')!;
    const sat = avail.find((d) => d.date === '2026-03-21')!;

    expect(mon.lunch).toBe(true);
    expect(mon.evening).toBe(true);
    expect(mon.anytime).toBe(false);

    expect(tue.isIrishBankHoliday).toBe(true);
    expect(tue.holidayName).toBe("St. Patrick's Day");
    expect(tue.anytime).toBe(true);
    expect(tue.lunch).toBe(false);
    expect(tue.evening).toBe(false);
    expect(isAnytimeDayIso('2026-03-17')).toBe(true);

    expect(sat.anytime).toBe(true);
    expect(sat.lunch).toBe(false);
  });
});

describe('load forecast, rebalancer, whatIf, reporting & exporters', () => {
  it('computes 14-day CTL/ATL/TSB forecast and compliance audit report', () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const forecast = computeLoadForecast(
      demo.historicalLoad,
      demo.sessions,
      demo.config.weekStartIso,
    );
    expect(forecast).toHaveLength(14);
    const report = generateComplianceAuditReport(demo.sessions, demo.config, forecast);
    expect(report.totalPlannedTss).toBeGreaterThan(200);
    expect(['green', 'amber', 'red']).toContain(report.redsRiskFlag);
  });

  it('rebalances for high fatigue and exports all 5 formats', () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const reb = rebalanceForLifeEvent(demo.sessions, demo.config, {
      type: 'high_fatigue',
      date: '2026-12-09',
      severity: 'moderate',
    });
    expect(reb.diff.length).toBeGreaterThan(0);

    const forecast = computeLoadForecast(demo.historicalLoad, reb.sessions, demo.config.weekStartIso);
    const report = generateComplianceAuditReport(reb.sessions, demo.config, forecast);

    expect(exportToMarkdown(reb.sessions, report)).toContain('# SZTAB Multi-Sport Microcycle Dossier');
    expect(exportToIcs(reb.sessions)).toContain('BEGIN:VCALENDAR');
    expect(exportToCsv(reb.sessions)).toContain('totalTss');
    expect(exportToJson(reb.sessions, demo.config, report)).toContain('"sessions"');
    const icu = exportToIntervalsIcu(reb.sessions);
    expect(icu.workouts.length).toBeGreaterThan(0);
  });

  it('compares What-If scenarios cleanly', () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const { comparison } = compareWhatIfScenario(
      demo.sessions,
      demo.config,
      demo.historicalLoad,
      DEFAULT_WHAT_IF_SCENARIOS[0],
      (cfg) => demo.sessions.filter((s) => cfg.sportDirectives[s.sport].included),
    );
    expect(comparison.scenarioTss).toBeLessThan(comparison.baselineTss);
  });

  it('supports triple days (weekday lunch + 2x evening and weekend 3x anytime) and caps at 2 or 1', () => {
    const demo = createDemoSnapshotState('2026-12-07'); // Mon Dec 7 .. Sun Dec 13
    const tripleCfg = {
      ...demo.config,
      maxSessionsPerDay: 3 as const,
      doubleDayAllowed: true,
      availability: demo.config.availability.map((a) => ({ ...a, maxHours: 4.5 })),
    };
    expect(resolveMaxSessionsPerDay(tripleCfg)).toBe(3);

    // Weekday triple: lunch + 2x evening staggered (only Monday open)
    const monOnlyCfg = {
      ...tripleCfg,
      availability: tripleCfg.availability.map((a) =>
        a.date === '2026-12-07' ? a : { ...a, maxHours: 0 },
      ),
    };
    const monSessions: SztabSession[] = [];
    for (const [idx, sport] of (['biegatak', 'fieldwork', 'cruxlab'] as const).entries()) {
      const p = findBestPlacement(monOnlyCfg, monSessions, [], {
        preferredDayOffsets: [0],
        preferredSlots: idx === 0 ? ['lunch'] : ['evening'],
        desiredDurationMin: 45,
      });
      expect(p).not.toBeNull();
      expect(p!.date).toBe('2026-12-07');
      monSessions.push(
        makeSession({
          id: `mon-${idx}`,
          sport,
          date: p!.date,
          slot: p!.slot,
          startTime: p!.startTime,
          durationMin: p!.durationMin,
        }),
      );
    }
    expect(monSessions.map((s) => `${s.slot}@${s.startTime}`)).toEqual([
      'lunch@12:30',
      'evening@18:00',
      'evening@19:30',
    ]);

    // Weekend triple: 3x anytime staggered 09:00 / 13:30 / 17:30 (only Saturday open)
    const satOnlyCfg = {
      ...tripleCfg,
      availability: tripleCfg.availability.map((a) =>
        a.date === '2026-12-12' ? a : { ...a, maxHours: 0 },
      ),
    };
    const satSessions: SztabSession[] = [];
    for (const [idx, sport] of (['biegatak', 'fieldwork', 'cruxlab'] as const).entries()) {
      const p = findBestPlacement(satOnlyCfg, satSessions, [], {
        preferredDayOffsets: [5],
        preferredSlots: ['anytime'],
        desiredDurationMin: 50,
      });
      expect(p).not.toBeNull();
      expect(p!.date).toBe('2026-12-12');
      satSessions.push(
        makeSession({
          id: `sat-${idx}`,
          sport,
          date: p!.date,
          slot: p!.slot,
          startTime: p!.startTime,
          durationMin: p!.durationMin,
        }),
      );
    }
    expect(satSessions.map((s) => s.startTime)).toEqual(['09:00', '13:30', '17:30']);

    // enforcePlanConstraints keeps 3 on a day for maxSessionsPerDay=3, caps at 2 for 2, and 1 for 1
    const kept3 = enforcePlanConstraints(satSessions, tripleCfg, []);
    expect(kept3.filter((s) => s.date === '2026-12-12')).toHaveLength(3);

    const doubleCfg = { ...tripleCfg, maxSessionsPerDay: 2 as const, doubleDayAllowed: true };
    const kept2 = enforcePlanConstraints(satSessions, doubleCfg, []);
    expect(kept2.filter((s) => s.date === '2026-12-12')).toHaveLength(2);

    const singleCfg = { ...tripleCfg, maxSessionsPerDay: 1 as const, doubleDayAllowed: false };
    const kept1 = enforcePlanConstraints(satSessions, singleCfg, []);
    expect(kept1.filter((s) => s.date === '2026-12-12')).toHaveLength(1);

    // enforcePlanConstraints caps biegatak to dir.maxSessionsPerWeek even if orderedTracks has higher target
    const cappedRunCfg = {
      ...tripleCfg,
      sportDirectives: {
        ...tripleCfg.sportDirectives,
        biegatak: { ...tripleCfg.sportDirectives.biegatak, maxSessionsPerWeek: 2 },
      },
      orderedTracks: [
        { trackId: 'running' as const, sport: 'biegatak' as const, enabled: true, rank: 1, targetSessionsPerWeek: 6, maxHoursPerWeek: 5 },
      ],
    };
    const manyRuns = [0, 1, 2, 3].map((i) =>
      makeSession({ id: `run-${i}`, sport: 'biegatak', date: `2026-12-0${7 + i}`, slot: 'lunch' }),
    );
    expect(enforcePlanConstraints(manyRuns, cappedRunCfg, [])).toHaveLength(2);
  });
});
