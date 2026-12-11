import type {
  CalendarBusyBlock,
  CausalEdge,
  LifeHappenedEvent,
  OrchestrationConfig,
  PlanDiffItem,
  PriorityTier,
  SztabSession,
  TimeSlot,
} from '../types/sztab.ts';
import { analyzeCausalEdges, findBusyConflicts } from './interference.ts';
import { addDaysIso } from './loadForecast.ts';
import {
  defaultStartTimeForSlot,
  getOpenSlotsForDay,
  LUNCH_MAX_MINUTES,
  resolveMaxSessionsPerDay,
} from './slotScheduler.ts';

const TIER_RANK: Record<PriorityTier, number> = {
  primary_peak: 3,
  secondary_build: 2,
  maintenance: 1,
  excluded: 0,
};

function scaleSession(session: SztabSession, factor: number, note: string): SztabSession {
  return {
    ...session,
    durationMin: Math.max(20, Math.round(session.durationMin * factor)),
    intensity: factor < 0.7 ? 'low' : session.intensity === 'max' ? 'high' : session.intensity,
    rpe: Math.max(3, Math.round(session.rpe * factor)),
    systemLoad: {
      aerobic_cardio: Math.round(session.systemLoad.aerobic_cardio * factor),
      muscular_eccentric: Math.round(session.systemLoad.muscular_eccentric * factor),
      tendon_pulley: Math.round(session.systemLoad.tendon_pulley * factor),
      cns_metabolic: Math.round(session.systemLoad.cns_metabolic * factor),
      totalTss: Math.round(session.systemLoad.totalTss * factor),
    },
    rationale: `${session.rationale} [Re-balanced: ${note}]`,
    syncStatus: 'modified',
  };
}

export function rebalanceForLifeEvent(
  sessions: SztabSession[],
  config: OrchestrationConfig,
  event: LifeHappenedEvent,
  busyBlocks: CalendarBusyBlock[] = [],
): {
  sessions: SztabSession[];
  diff: PlanDiffItem[];
  edges: CausalEdge[];
  explanation: string;
} {
  const beforeMap = new Map(sessions.map((s) => [s.id, s]));
  let updated = sessions.map((s) => ({ ...s }));
  let explanation = '';

  if (event.type === 'missed_session' && event.affectedSessionId) {
    const missed = updated.find((s) => s.id === event.affectedSessionId);
    if (missed) {
      const tier = config.sportDirectives[missed.sport]?.priorityTier ?? missed.priorityTier;
      if (tier === 'primary_peak') {
        // Try shifting 1 or 2 days forward into an open slot
        const candidateDates = [1, 2].map((d) => addDaysIso(missed.date, d));
        const movedDate = candidateDates.find((d) => {
          const avail = config.availability.find((a) => a.date === d);
          const openSlots = getOpenSlotsForDay(avail);
          const countOnDay = updated.filter((s) => s.date === d).length;
          return avail && openSlots.length > 0 && countOnDay < resolveMaxSessionsPerDay(config);
        });
        if (movedDate) {
          const avail = config.availability.find((a) => a.date === movedDate)!;
          const openSlots = getOpenSlotsForDay(avail);
          const slot: TimeSlot =
            missed.durationMin > LUNCH_MAX_MINUTES && openSlots.includes('anytime')
              ? 'anytime'
              : missed.durationMin > LUNCH_MAX_MINUTES && openSlots.includes('evening')
                ? 'evening'
                : openSlots[0] ?? 'evening';
          const daySessions = updated.filter((s) => s.date === movedDate);
          updated = updated.map((s) =>
            s.id === missed.id
              ? {
                  ...s,
                  date: movedDate,
                  slot,
                  startTime: defaultStartTimeForSlot(slot, daySessions),
                  durationMin: slot === 'lunch' ? Math.min(s.durationMin, LUNCH_MAX_MINUTES) : s.durationMin,
                  rationale: `${s.rationale} [Re-balanced: Rescheduled missed primary session to ${movedDate}]`,
                  syncStatus: 'modified',
                }
              : s,
          );
          explanation = `Rescheduled missed primary-peak session "${missed.title}" to ${movedDate} (${slot.toUpperCase()}).`;
        } else {
          updated = updated.filter((s) => s.id !== missed.id);
          explanation = `Dropped missed "${missed.title}" to avoid cramming recovery before remaining key sessions.`;
        }
      } else {
        updated = updated.filter((s) => s.id !== missed.id);
        explanation = `Dropped missed ${tier} session "${missed.title}" — never cram lower-priority volume after a miss.`;
      }
    }
  } else if (event.type === 'high_fatigue' || event.type === 'illness_recovery') {
    const factor =
      event.type === 'illness_recovery'
        ? 0.5
        : event.severity === 'severe'
          ? 0.55
          : event.severity === 'moderate'
            ? 0.7
            : 0.85;
    updated = updated
      .filter((s) => {
        if (s.date < event.date) return true;
        const rank = TIER_RANK[config.sportDirectives[s.sport]?.priorityTier ?? s.priorityTier];
        if (event.type === 'illness_recovery' && rank <= 1) return false;
        return true;
      })
      .map((s) =>
        s.date >= event.date
          ? scaleSession(
              s,
              factor,
              event.type === 'illness_recovery'
                ? 'Illness recovery deload'
                : `Fatigue ${event.severity} trim`,
            )
          : s,
      );
    explanation = `Applied ${Math.round((1 - factor) * 100)}% load reduction from ${event.date} onward and pruned maintenance sessions to protect recovery.`;
  } else if (event.type === 'travel_crunch') {
    // Keep primary_peak sessions, convert secondary/maintenance on/after event.date to compact 30m or drop
    updated = updated
      .filter((s) => {
        if (s.date < event.date) return true;
        const rank = TIER_RANK[config.sportDirectives[s.sport]?.priorityTier ?? s.priorityTier];
        return rank >= 2;
      })
      .map((s) =>
        s.date >= event.date && s.durationMin > 45
          ? scaleSession(s, 0.65, 'Travel time-crunch compression')
          : s,
      );
    explanation = `Compressed sessions from ${event.date} for travel crunch while preserving primary and secondary priorities.`;
  } else if (event.type === 'gcal_conflict') {
    const conflicts = findBusyConflicts(updated, busyBlocks);
    for (const { session } of conflicts) {
      const avail = config.availability.find((a) => a.date === session.date);
      const openSlots = getOpenSlotsForDay(avail);
      const altSlot: TimeSlot =
        openSlots.find((sl) => sl !== session.slot) ??
        (session.slot === 'lunch' ? 'evening' : 'lunch');
      const altStart = defaultStartTimeForSlot(altSlot);
      updated = updated.map((s) =>
        s.id === session.id
          ? {
              ...s,
              slot: altSlot,
              startTime: altStart,
              durationMin: altSlot === 'lunch' ? Math.min(s.durationMin, LUNCH_MAX_MINUTES) : s.durationMin,
              rationale: `${s.rationale} [Re-balanced: Moved to ${altSlot.toUpperCase()} to clear Google Calendar conflict]`,
              syncStatus: 'modified',
            }
          : s,
      );
    }
    explanation =
      conflicts.length > 0
        ? `Resolved ${conflicts.length} Google Calendar busy-block conflict(s) by shifting to open Lunch/Evening/Anytime slots.`
        : 'No Google Calendar conflicts detected.';
  }

  const afterMap = new Map(updated.map((s) => [s.id, s]));
  const diff: PlanDiffItem[] = [];

  for (const [id, before] of beforeMap) {
    const after = afterMap.get(id);
    if (!after) {
      diff.push({ sessionId: id, action: 'removed', before, reason: explanation });
    } else if (
      before.date !== after.date ||
      before.slot !== after.slot ||
      before.startTime !== after.startTime
    ) {
      diff.push({ sessionId: id, action: 'moved', before, after, reason: explanation });
    } else if (
      before.durationMin !== after.durationMin ||
      before.systemLoad.totalTss !== after.systemLoad.totalTss
    ) {
      diff.push({ sessionId: id, action: 'modified', before, after, reason: explanation });
    }
  }

  return {
    sessions: updated,
    diff,
    edges: analyzeCausalEdges(updated),
    explanation: explanation || 'No adjustments needed.',
  };
}
