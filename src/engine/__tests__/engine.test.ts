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
import { analyzeCausalEdges } from '../interference.ts';
import { computeLoadForecast } from '../loadForecast.ts';
import { generateComplianceAuditReport } from '../reporting.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../whatIf.ts';
import {
  createDefaultAvailability,
  createDemoSnapshot,
} from '../../integrations/readOnlyLoader.ts';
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
    deepLink: '/biegatak/dist/index.html',
    syncStatus: 'synced',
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
});

describe('Irish Bank Holidays & availability windows', () => {
  it('computes statutory Irish bank holidays including St. Brigid Day and Easter Monday', () => {
    const hols2026 = getIrishBankHolidays(2026);
    const dates = new Set(hols2026.map((h) => h.date));
    expect(dates.has('2026-01-01')).toBe(true);
    expect(dates.has('2026-02-02')).toBe(true);
    expect(dates.has('2026-03-17')).toBe(true);
    expect(dates.has('2026-04-06')).toBe(true);
    expect(dates.has('2026-12-25')).toBe(true);
    expect(getIrishBankHoliday('2030-02-01')?.name).toBe("St. Brigid's Day");
  });

  it('treats Irish bank holidays on Mon-Fri as Anytime', () => {
    const avail = createDefaultAvailability('2026-03-16');
    const mon = avail.find((d) => d.date === '2026-03-16')!;
    const tue = avail.find((d) => d.date === '2026-03-17')!;
    expect(mon.lunch).toBe(true);
    expect(tue.isIrishBankHoliday).toBe(true);
    expect(tue.anytime).toBe(true);
    expect(tue.lunch).toBe(false);
    expect(isAnytimeDayIso('2026-03-17')).toBe(true);
  });
});

describe('load forecast, whatIf, reporting & exporters', () => {
  it('computes 21-day CTL/ATL/TSB forecast and compliance audit report', () => {
    const demo = createDemoSnapshot('2026-12-07');
    const forecast = computeLoadForecast(
      demo.historicalLoad,
      demo.sessions,
      demo.config.weekStartIso,
    );
    expect(forecast).toHaveLength(21);
    const report = generateComplianceAuditReport(demo.sessions, demo.config, forecast);
    expect(report.totalPlannedTss).toBeGreaterThan(200);
    expect(['green', 'amber', 'red']).toContain(report.redsRiskFlag);
  });

  it('exports all 5 read-only formats', () => {
    const demo = createDemoSnapshot('2026-12-07');
    const forecast = computeLoadForecast(demo.historicalLoad, demo.sessions, demo.config.weekStartIso);
    const report = generateComplianceAuditReport(demo.sessions, demo.config, forecast);

    expect(exportToMarkdown(demo.sessions, report)).toContain('# SZTAB Multi-Sport Microcycle Dossier');
    expect(exportToIcs(demo.sessions)).toContain('BEGIN:VCALENDAR');
    expect(exportToCsv(demo.sessions)).toContain('totalTss');
    expect(exportToJson(demo.sessions, demo.config, report)).toContain('"sessions"');
    const icu = exportToIntervalsIcu(demo.sessions);
    expect(icu.workouts.length).toBeGreaterThan(0);
  });

  it('compares read-only What-If scenarios cleanly', () => {
    const demo = createDemoSnapshot('2026-12-07');
    const { comparison } = compareWhatIfScenario(
      demo.sessions,
      demo.config,
      demo.historicalLoad,
      DEFAULT_WHAT_IF_SCENARIOS[0],
      (cfg) => demo.sessions.filter((s) => cfg.sportDirectives[s.sport].included),
    );
    expect(comparison.scenarioTss).toBeLessThan(comparison.baselineTss);
  });
});
