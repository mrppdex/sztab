import type {
  DailyLoadPoint,
  SystemLoadBreakdown,
  SztabSession,
} from '../types/sztab.ts';

export function emptySystemLoad(): SystemLoadBreakdown {
  return {
    aerobic_cardio: 0,
    muscular_eccentric: 0,
    tendon_pulley: 0,
    cns_metabolic: 0,
    totalTss: 0,
  };
}

export function summarizeSystemTotals(
  sessions: SztabSession[],
): SystemLoadBreakdown {
  return sessions.reduce<SystemLoadBreakdown>((acc, s) => {
    acc.aerobic_cardio += s.systemLoad.aerobic_cardio;
    acc.muscular_eccentric += s.systemLoad.muscular_eccentric;
    acc.tendon_pulley += s.systemLoad.tendon_pulley;
    acc.cns_metabolic += s.systemLoad.cns_metabolic;
    acc.totalTss += s.systemLoad.totalTss;
    return acc;
  }, emptySystemLoad());
}

export function addDaysIso(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function computeLoadForecast(
  historicalLoad: DailyLoadPoint[],
  plannedSessions: SztabSession[],
  weekStartIso: string,
): DailyLoadPoint[] {
  const sortedHistory = [...historicalLoad].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const lastHist = sortedHistory[sortedHistory.length - 1];
  let ctl = lastHist?.ctl ?? 42;
  let atl = lastHist?.atl ?? 40;

  const forecast: DailyLoadPoint[] = sortedHistory.map((pt) => ({ ...pt }));

  for (let i = 0; i < 7; i++) {
    const date = addDaysIso(weekStartIso, i);
    const daySessions = plannedSessions.filter((s) => s.date === date);
    const systems = summarizeSystemTotals(daySessions);
    const actualTss = daySessions.reduce(
      (sum, s) => sum + (s.completed ? (s.actualTss ?? s.systemLoad.totalTss) : 0),
      0,
    );
    const plannedTss = systems.totalTss;
    const effectiveTss = actualTss > 0 ? actualTss : plannedTss;

    ctl = ctl + (effectiveTss - ctl) / 42;
    atl = atl + (effectiveTss - atl) / 7;
    const tsb = ctl - atl;
    const acwr = atl / Math.max(ctl, 15);

    forecast.push({
      date,
      isActual: actualTss > 0,
      actualTss: Math.round(actualTss),
      plannedTss: Math.round(plannedTss),
      ctl: Math.round(ctl * 10) / 10,
      atl: Math.round(atl * 10) / 10,
      tsb: Math.round(tsb * 10) / 10,
      acwr: Math.round(acwr * 100) / 100,
      systems,
    });
  }

  return forecast;
}
