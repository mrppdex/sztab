import type {
  CalendarBusyBlock,
  CausalEdge,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';

const SLOT_DEFAULT_TIME: Record<TimeSlot, string> = {
  lunch: '12:30',
  evening: '18:30',
  anytime: '09:00',
};

export function parseSessionTimestamp(session: SztabSession): number {
  const time = session.startTime || SLOT_DEFAULT_TIME[session.slot] || '08:00';
  return Date.parse(`${session.date}T${time}:00`);
}

function isHighTendonSession(s: SztabSession): boolean {
  return (
    s.sport === 'cruxlab' &&
    (s.systemLoad.tendon_pulley >= 35 ||
      ['hangboard', 'max_hang', 'limit_bouldering'].includes(s.category) ||
      s.intensity === 'high' ||
      s.intensity === 'max')
  );
}

function isHeavyEccentricLower(s: SztabSession): boolean {
  return (
    s.sport === 'fieldwork' &&
    (s.systemLoad.muscular_eccentric >= 35 ||
      s.category === 'strength_lower' ||
      s.category === 'hybrid_power')
  );
}

function isKeyRun(s: SztabSession): boolean {
  return (
    s.sport === 'biegatak' &&
    (['threshold', 'intervals', 'long_run', 'vo2max', 'race_pace'].includes(
      s.category,
    ) ||
      s.intensity === 'high' ||
      s.intensity === 'max')
  );
}

export function analyzeCausalEdges(sessions: SztabSession[]): CausalEdge[] {
  const sorted = [...sessions].sort(
    (a, b) => parseSessionTimestamp(a) - parseSessionTimestamp(b),
  );
  const edges: CausalEdge[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const tA = parseSessionTimestamp(a);

    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      const tB = parseSessionTimestamp(b);
      const hoursApart = Math.round(((tB - tA) / 3_600_000) * 10) / 10;
      if (hoursApart > 72) break;

      // 1. CruxLab 48h pulley / max-hang spacing
      if (isHighTendonSession(a) && isHighTendonSession(b) && hoursApart < 48) {
        edges.push({
          id: `edge-${a.id}-${b.id}-pulley48`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'interference',
          severity: 'critical',
          system: 'tendon_pulley',
          hoursApart,
          ruleId: 'PULLEY_48H',
          title: 'Pulley & Tendon Recovery Violation (<48h)',
          explanation: `${a.title} and ${b.title} are only ${hoursApart}h apart. Finger flexor tendons need >=48h between high-strain sessions to prevent A2/A4 pulley overload.`,
          recommendation:
            'Separate high-tendon climbing sessions by at least 48h or downgrade one to aerobic ARC / mobility.',
        });
      }

      // 2. Heavy lower-body eccentric -> Key run (<36h critical, 36-48h warning)
      if (isHeavyEccentricLower(a) && isKeyRun(b) && hoursApart < 48) {
        const critical = hoursApart < 36;
        edges.push({
          id: `edge-${a.id}-${b.id}-eccentric-run`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'interference',
          severity: critical ? 'critical' : 'warning',
          system: 'muscular_eccentric',
          hoursApart,
          ruleId: critical ? 'ECCENTRIC_RUN_36H' : 'ECCENTRIC_RUN_48H',
          title: critical
            ? 'Eccentric Fatigue Before Key Run (<36h)'
            : 'Residual Lower-Body Soreness Window (36-48h)',
          explanation: `${a.title} induces high eccentric load ${hoursApart}h before ${b.title}, impairing running economy and stride mechanics.`,
          recommendation:
            'Move lower-body strength after the key run or at least 48h prior.',
        });
      }

      // 3. Key run -> Heavy lower-body (<24h warning)
      if (isKeyRun(a) && isHeavyEccentricLower(b) && hoursApart < 24) {
        edges.push({
          id: `edge-${a.id}-${b.id}-run-lower`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'interference',
          severity: 'warning',
          system: 'muscular_eccentric',
          hoursApart,
          ruleId: 'KEY_RUN_TO_LOWER_24H',
          title: 'Heavy Lower Strength <24h After Key Run',
          explanation: `${b.title} starts ${hoursApart}h after ${a.title}. Glycogen depletion and neuromuscular fatigue limit force output.`,
          recommendation:
            'Give 24h+ between key running quality and heavy lower-body strength, or shift Fieldwork to upper/antagonist.',
        });
      }

      // 4. CNS double-day stacking
      if (
        (a.intensity === 'high' || a.intensity === 'max') &&
        (b.intensity === 'high' || b.intensity === 'max') &&
        hoursApart < 16
      ) {
        edges.push({
          id: `edge-${a.id}-${b.id}-cns`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'interference',
          severity: 'warning',
          system: 'cns_metabolic',
          hoursApart,
          ruleId: 'CNS_DOUBLE_DAY',
          title: 'High-CNS Double Session (<16h)',
          explanation: `Stacking two high-CNS sessions (${a.title} + ${b.title}) within ${hoursApart}h elevates cortisol and compromises quality on the second session.`,
          recommendation:
            'Pair a high-intensity primary session with low-intensity recovery or mobility instead.',
        });
      }

      // 5. Same-day overlap / insufficient refueling window (<4h)
      if (a.date === b.date && hoursApart < 4) {
        edges.push({
          id: `edge-${a.id}-${b.id}-gap`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'interference',
          severity: 'warning',
          system: 'cns_metabolic',
          hoursApart,
          ruleId: 'DOUBLE_DAY_GAP',
          title: 'Compressed Same-Day Window (<4h)',
          explanation: `${a.title} and ${b.title} are separated by ${hoursApart}h, leaving minimal time for refueling.`,
          recommendation: 'Separate same-day sessions (e.g. Lunch + Evening) by at least 5 hours.',
        });
      }

      // 6. Synergy: Mobility / Antagonist / Recovery within 4-24h of intense work
      if (
        hoursApart >= 4 &&
        hoursApart <= 28 &&
        ((a.intensity === 'high' &&
          ['mobility', 'recovery', 'climbing_antagonist'].includes(b.category)) ||
          (b.intensity === 'high' &&
            ['mobility', 'recovery', 'climbing_antagonist'].includes(a.category)))
      ) {
        edges.push({
          id: `edge-${a.id}-${b.id}-synergy-mob`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'synergy',
          severity: 'positive',
          system: 'tendon_pulley',
          hoursApart,
          ruleId: 'SYNERGY_PREHAB',
          title: 'Active Recovery & Antagonist Synergy',
          explanation: `${a.title} and ${b.title} complement each other, promoting blood flow and joint balance without competing for CNS recovery.`,
        });
      }

      // 7. Synergy: Key run followed by Upper/Core strength 12-36h later
      if (
        isKeyRun(a) &&
        b.sport === 'fieldwork' &&
        b.category === 'strength_upper' &&
        hoursApart >= 12 &&
        hoursApart <= 36
      ) {
        edges.push({
          id: `edge-${a.id}-${b.id}-synergy-upper`,
          sourceSessionId: a.id,
          targetSessionId: b.id,
          kind: 'synergy',
          severity: 'positive',
          system: 'muscular_eccentric',
          hoursApart,
          ruleId: 'SYNERGY_UPPER_POST_RUN',
          title: 'Compartmentalized Upper/Lower Synergy',
          explanation: `${b.title} trains upper body while legs recover from ${a.title}, maximizing weekly stimulus without local muscular interference.`,
        });
      }
    }
  }

  return edges;
}

export function findBusyConflicts(
  sessions: SztabSession[],
  busyBlocks: CalendarBusyBlock[],
): Array<{ session: SztabSession; busyBlock: CalendarBusyBlock }> {
  const conflicts: Array<{ session: SztabSession; busyBlock: CalendarBusyBlock }> = [];
  for (const session of sessions) {
    const sStart = toMinutes(session.startTime || SLOT_DEFAULT_TIME[session.slot]);
    const sEnd = sStart + session.durationMin;
    for (const block of busyBlocks) {
      if (block.date !== session.date) continue;
      const bStart = toMinutes(block.startTime);
      const bEnd = toMinutes(block.endTime);
      if (sStart < bEnd && bStart < sEnd) {
        conflicts.push({ session, busyBlock: block });
      }
    }
  }
  return conflicts;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function validateSessionMove(
  sessions: SztabSession[],
  sessionId: string,
  targetDate: string,
  targetSlot: TimeSlot,
  busyBlocks: CalendarBusyBlock[] = [],
  targetStartTime?: string,
): {
  updatedSessions: SztabSession[];
  edges: CausalEdge[];
  criticalEdges: CausalEdge[];
  busyConflicts: Array<{ session: SztabSession; busyBlock: CalendarBusyBlock }>;
  isSafe: boolean;
} {
  const updatedSessions = sessions.map((s) =>
    s.id === sessionId
      ? {
          ...s,
          date: targetDate,
          slot: targetSlot,
          startTime: targetStartTime ?? SLOT_DEFAULT_TIME[targetSlot],
          syncStatus: s.syncStatus === 'synced' ? ('modified' as const) : s.syncStatus,
        }
      : s,
  );
  const edges = analyzeCausalEdges(updatedSessions);
  const criticalEdges = edges.filter((e) => e.severity === 'critical');
  const busyConflicts = findBusyConflicts(updatedSessions, busyBlocks);
  return {
    updatedSessions,
    edges,
    criticalEdges,
    busyConflicts,
    isSafe: criticalEdges.length === 0 && busyConflicts.length === 0,
  };
}
