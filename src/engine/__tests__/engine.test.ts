import { describe, expect, it } from 'vitest';
import {
  exportToCsv,
  exportToIcs,
  exportToIntervalsIcu,
  exportToJson,
  exportToMarkdown,
} from '../exporters.ts';
import { analyzeCausalEdges, validateSessionMove } from '../interference.ts';
import { computeLoadForecast } from '../loadForecast.ts';
import { rebalanceForLifeEvent } from '../rebalancer.ts';
import { generateComplianceAuditReport } from '../reporting.ts';
import { compareWhatIfScenario, DEFAULT_WHAT_IF_SCENARIOS } from '../whatIf.ts';
import { createDemoSnapshotState } from '../../integrations/cloudSync.ts';
import type { SztabSession } from '../../types/sztab.ts';

function makeSession(overrides: Partial<SztabSession>): SztabSession {
  return {
    id: 'test-1',
    sport: 'biegatak',
    date: '2026-12-07',
    slot: 'am',
    startTime: '07:00',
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
      'am',
      demo.busyBlocks,
      '09:30',
    );
    expect(res.busyConflicts.length).toBeGreaterThan(0);
    expect(res.isSafe).toBe(false);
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
});
