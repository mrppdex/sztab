import { describe, expect, it } from 'vitest';
import { proposeCruxlabSessions } from '../cruxlabAdapter.ts';
import { runDirectorRoundTable } from '../directorHarness.ts';
import { proposeFieldworkSessions, resolveEffectiveFieldworkSubFocus } from '../fieldworkAdapter.ts';
import { analyzeCausalEdges } from '../../engine/interference.ts';
import { createDemoSnapshotState } from '../../integrations/cloudSync.ts';

describe('domain adapters & director round-table', () => {
  it('suppresses climbing antagonist and Beastmaker when CruxLab is excluded', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      fieldworkSubFocus: 'climbing_antagonist' as const,
      sportDirectives: {
        ...demo.config.sportDirectives,
        cruxlab: {
          ...demo.config.sportDirectives.cruxlab,
          included: false,
          priorityTier: 'excluded' as const,
        },
      },
    };

    expect(resolveEffectiveFieldworkSubFocus(cfg)).toBe('running_support');
    const fw = await proposeFieldworkSessions(cfg, []);
    expect(fw.effectiveSubFocus).toBe('running_support');
    expect(fw.note).toContain('Beastmaker fingerboard suppressed');
  });

  it('enforces >=48h pulley spacing in CruxLab primary_peak proposals', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const cfg = {
      ...demo.config,
      sportDirectives: {
        ...demo.config.sportDirectives,
        cruxlab: {
          ...demo.config.sportDirectives.cruxlab,
          included: true,
          priorityTier: 'primary_peak' as const,
          maxSessionsPerWeek: 3,
        },
      },
    };
    const res = await proposeCruxlabSessions(cfg);
    const edges = analyzeCausalEdges(res.sessions);
    expect(edges.filter((e) => e.ruleId === 'PULLEY_48H')).toHaveLength(0);
  });

  it('runs 3-round Director Round-Table deterministically offline', async () => {
    const demo = createDemoSnapshotState('2026-12-07');
    const proposal = await runDirectorRoundTable(
      demo.config,
      demo.sessions,
      demo.busyBlocks,
    );
    expect(proposal.proposedSessions.length).toBeGreaterThan(0);
    expect(proposal.negotiationTrace.some((t) => t.round === 1)).toBe(true);
    expect(proposal.negotiationTrace.some((t) => t.round === 3 && t.stance === 'approve')).toBe(true);
    expect(proposal.edges.filter((e) => e.severity === 'critical')).toHaveLength(0);
  });
});
