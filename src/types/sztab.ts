export type SportId = 'biegatak' | 'fieldwork' | 'cruxlab';

export type PriorityTier =
  | 'primary_peak'
  | 'secondary_build'
  | 'maintenance'
  | 'excluded';

export type FieldworkSubFocus =
  | 'general_strength'
  | 'running_support'
  | 'climbing_antagonist'
  | 'hybrid_power'
  | 'mobility_prehab';

export type TimeSlot = 'lunch' | 'evening' | 'anytime';

export type PhysiologicalSystem =
  | 'aerobic_cardio'
  | 'muscular_eccentric'
  | 'tendon_pulley'
  | 'cns_metabolic';

export interface SystemLoadBreakdown {
  aerobic_cardio: number;
  muscular_eccentric: number;
  tendon_pulley: number;
  cns_metabolic: number;
  totalTss: number;
}

export interface IntervalsWorkoutStep {
  type: 'warmup' | 'work' | 'rest' | 'cooldown';
  durationSec: number;
  targetPace?: string;
  targetHrZone?: string;
  description: string;
}

export interface SztabSession {
  id: string;
  sport: SportId;
  date: string; // YYYY-MM-DD
  slot: TimeSlot;
  startTime: string; // HH:mm
  durationMin: number;
  title: string;
  subtitle?: string;
  category: string;
  intensity: 'low' | 'moderate' | 'high' | 'max';
  rpe: number; // 1-10
  systemLoad: SystemLoadBreakdown;
  rationale: string;
  priorityTier: PriorityTier;
  deepLink: string;
  distanceKm?: number;
  targetPace?: string;
  targetHrZone?: string;
  orchestratedBy?: 'sztab';
  intervalsSteps?: IntervalsWorkoutStep[];
  exercises?: string[];
  exerciseIds?: string[];
  fieldworkPlanId?: string;
  harnessUsed?: string;
  gcalEventId?: string;
  syncStatus: 'draft' | 'staged' | 'synced' | 'modified';
  completed?: boolean;
  actualTss?: number;
}

export interface SportDirective {
  sport: SportId;
  included: boolean;
  priorityTier: PriorityTier;
  maxSessionsPerWeek: number;
  maxHoursPerWeek: number;
  notes?: string;
}

export interface DayAvailability {
  date: string; // YYYY-MM-DD
  lunch: boolean; // Mon-Fri 45-60m window (12:00-13:30)
  evening: boolean; // Mon-Fri after 18:00
  anytime: boolean; // Sat/Sun & Irish Bank Holidays (flexible all day)
  isIrishBankHoliday?: boolean;
  holidayName?: string;
  maxHours: number;
}

export interface TargetEvent {
  id: string;
  sport: SportId;
  name: string;
  date: string; // YYYY-MM-DD
  priority: 'A' | 'B' | 'C';
}

export type AiProviderMode = 'local' | 'deepseek' | 'gemini' | 'live_biegatak';

export interface OrchestrationConfig {
  weekStartIso: string; // Monday YYYY-MM-DD
  sportDirectives: Record<SportId, SportDirective>;
  fieldworkSubFocus: FieldworkSubFocus;
  doubleDayAllowed: boolean;
  availability: DayAvailability[];
  targetEvents: TargetEvent[];
  aiProvider: AiProviderMode;
  aiModel: string;
  directorPrompt?: string;
  gcalSyncEnabled: boolean;
  gcalCalendarId?: string;
}

export interface CausalEdge {
  id: string;
  sourceSessionId: string;
  targetSessionId: string;
  kind: 'interference' | 'synergy';
  severity: 'critical' | 'warning' | 'info' | 'positive';
  system: PhysiologicalSystem;
  hoursApart: number;
  ruleId: string;
  title: string;
  explanation: string;
  recommendation?: string;
}

export interface DailyLoadPoint {
  date: string;
  isActual: boolean;
  actualTss: number;
  plannedTss: number;
  ctl: number;
  atl: number;
  tsb: number;
  acwr: number;
  systems: SystemLoadBreakdown;
}

export interface NegotiationTurn {
  id: string;
  round: number;
  speaker: 'director' | SportId;
  speakerLabel: string;
  stance: 'propose' | 'challenge' | 'concede' | 'approve' | 'veto';
  message: string;
  affectedSessionIds?: string[];
  timestamp: string;
}

export interface PlanDiffItem {
  sessionId: string;
  action: 'added' | 'removed' | 'moved' | 'modified' | 'unchanged';
  before?: Partial<SztabSession>;
  after?: Partial<SztabSession>;
  reason: string;
}

export interface CalendarBusyBlock {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  summary: string;
  source: 'gcal_primary' | 'gcal_sztab' | 'manual';
}

export interface LifeHappenedEvent {
  type:
    | 'missed_session'
    | 'high_fatigue'
    | 'illness_recovery'
    | 'travel_crunch'
    | 'gcal_conflict';
  date: string;
  affectedSessionId?: string;
  severity: 'mild' | 'moderate' | 'severe';
  notes?: string;
}

export interface WhatIfScenario {
  id: string;
  label: string;
  description: string;
  configPatch: {
    sportDirectives?: Partial<Record<SportId, Partial<SportDirective>>>;
    fieldworkSubFocus?: FieldworkSubFocus;
    doubleDayAllowed?: boolean;
  };
}

export interface WhatIfComparison {
  scenarioId: string;
  label: string;
  baselineHours: number;
  scenarioHours: number;
  baselineTss: number;
  scenarioTss: number;
  endTsbBaseline: number;
  endTsbScenario: number;
  criticalInterferencesBaseline: number;
  criticalInterferencesScenario: number;
  systemDelta: SystemLoadBreakdown;
  summary: string;
}

export interface ComplianceAuditReport {
  weekStartIso: string;
  generatedAt: string;
  totalPlannedHours: number;
  totalPlannedTss: number;
  sportBreakdown: Record<
    SportId,
    { sessions: number; hours: number; tss: number; sharePct: number }
  >;
  systemTotals: SystemLoadBreakdown;
  acwrPeak: number;
  tsbMin: number;
  redsRiskFlag: 'green' | 'amber' | 'red';
  redsNotes: string[];
  criticalInterferences: CausalEdge[];
  synergies: CausalEdge[];
  overallVerdict: string;
}

export interface GCalSyncDiff {
  toCreate: SztabSession[];
  toUpdate: SztabSession[];
  toDeleteIds: string[];
  conflicts: Array<{ session: SztabSession; busyBlock: CalendarBusyBlock }>;
}

export interface CloudSyncStatus {
  signedIn: boolean;
  userEmail?: string;
  mode: 'cloud' | 'demo_snapshot';
  lastSyncedAt?: string;
  error?: string;
}

export type DirectorMemorySource =
  | 'athlete'
  | 'director'
  | 'biegatak'
  | 'fieldwork'
  | 'cruxlab';

export type DirectorMemoryCategory =
  | 'injury'
  | 'preference'
  | 'physiology'
  | 'schedule'
  | 'equipment'
  | 'goal'
  | 'coach_note';

export interface DirectorMemoryItem {
  id: string;
  source: DirectorMemorySource;
  category: DirectorMemoryCategory;
  fact: string;
  pinned?: boolean;
  createdAt: string;
  updatedAt: string;
  externalKey?: string;
}

export interface OrchestrationProposal {
  proposedSessions: SztabSession[];
  negotiationTrace: NegotiationTurn[];
  diff: PlanDiffItem[];
  edges: CausalEdge[];
  summary: string;
  generatedAt: string;
  modeUsed: AiProviderMode;
  aiUsed: boolean;
  aiModelUsed?: string;
  aiLatencyMs?: number;
  aiFallbackReason?: string;
  extractedMemories?: DirectorMemoryItem[];
}

export interface IntervalsPlannedEvent {
  id: string;
  startDateLocal: string;
  date: string; // YYYY-MM-DD
  category: string;
  type?: string | null;
  name: string;
  description?: string | null;
  pairedActivityId?: string | null;
  distanceKm?: number | null;
  durationMin?: number | null;
  target?: string | null;
  compliance?: number | null;
  steps?: Array<{
    label: string;
    durationSec?: number;
    distanceM?: number;
    targetPace?: string;
    targetHrZone?: string;
  }>;
}

export interface SztabPersistedState {
  version: number;
  config: OrchestrationConfig;
  sessions: SztabSession[];
  stagedProposal: OrchestrationProposal | null;
  busyBlocks: CalendarBusyBlock[];
  historicalLoad: DailyLoadPoint[];
  directorMemories?: DirectorMemoryItem[];
  deletedMemoryIds?: Record<string, number>;
  lastApprovedAt?: string;
  updatedAt?: string;
  gcalLastSyncAt?: string;
  localApiKeys?: {
    deepseek?: string;
    gemini?: string;
    gcalClientId?: string;
    intervalsApiKey?: string;
    intervalsAthleteId?: string;
  };
}
