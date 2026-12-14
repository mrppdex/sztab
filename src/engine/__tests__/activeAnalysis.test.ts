import { describe, expect, it } from 'vitest';
import { buildMcpContextBrief, runActiveAnalysis } from '../activeAnalysis.ts';
import { askReadOnlyAnalyst, buildLocalAnalystReply } from '../aiAnalyst.ts';
import { getSportMeta } from '../../components/sportMeta.ts';
import { createDemoSnapshot } from '../../integrations/readOnlyLoader.ts';

describe('activeAnalysis engine', () => {
  it('computes adherence, readiness, insight cards, and MCP context brief', () => {
    const demo = createDemoSnapshot('2026-12-07');
    const analysis = runActiveAnalysis(demo, '2026-12-13');

    expect(analysis.adherence7d.plannedCount).toBe(demo.sessions.length);
    expect(analysis.adherence7d.unplannedCount).toBeGreaterThanOrEqual(1);
    expect(analysis.readiness.status).toBe('optimal');
    expect(analysis.mcpContextBrief).toContain('SZTAB Read-Only Context Brief');
    expect(analysis.mcpContextBrief).toContain('Week 2026-12-07');

    const brief = buildMcpContextBrief(demo, analysis);
    expect(brief).toContain('Adherence (7d / 14d)');
  });

  it('flags fatigued readiness when finger stiffness is high', () => {
    const demo = createDemoSnapshot('2026-12-07');
    demo.readinessLogs = [
      {
        id: 'stiff-1',
        sourceApp: 'cruxlab',
        date: '2026-12-08',
        fingerStiffness: 4.5,
        skinCondition: 2,
      },
    ];
    const analysis = runActiveAnalysis(demo, '2026-12-10');
    expect(analysis.readiness.status).toBe('fatigued');
    expect(analysis.insights.some((i) => i.category === 'readiness')).toBe(true);
  });

  it('filters legacy non-sport peer note origins safely without crashing badgeClass lookup', () => {
    const demo = createDemoSnapshot('2026-12-07');
    demo.intel.peerNotes = [
      {
        id: 'legacy-sztab-note',
        fromApp: 'sztab',
        toApp: 'biegatak',
        category: 'goal_alignment',
        priority: 'high',
        message: 'Legacy orchestrator note from prior plan.',
        createdAt: '2026-12-08T10:00:00Z',
      },
    ];
    const analysis = runActiveAnalysis(demo, '2026-12-10');
    const noteInsight = analysis.insights.find((i) => i.id === 'insight-note-legacy-sztab-note');
    expect(noteInsight).toBeDefined();
    expect(noteInsight?.relatedSports).toEqual(['biegatak']);
    expect(getSportMeta('sztab').badgeClass).toContain('border');
  });
});

describe('aiAnalyst read-only deterministic fallback', () => {
  it('answers briefing and pulley questions deterministically without network', async () => {
    const demo = createDemoSnapshot('2026-12-07');
    const analysis = runActiveAnalysis(demo, '2026-12-10');

    const localBriefing = buildLocalAnalystReply('executive briefing', demo, analysis);
    expect(localBriefing).toContain('Weekly Executive Briefing');

    const reply = await askReadOnlyAnalyst({
      question: 'How is my pulley spacing?',
      snapshot: demo,
      analysis,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      apiKey: '',
    });
    expect(reply.providerUsed).toBe('local');
    expect(reply.content).toContain('pulley');
  });
});
