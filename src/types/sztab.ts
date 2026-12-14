export type SportId = 'biegatak' | 'fieldwork' | 'cruxlab';

export type DashboardTab = 'overview' | 'calendar' | 'telemetry' | 'intel' | 'reports';

export type TrainingTrackId =
  | 'running'
  | 'fingerboard'
  | 'wall_climbing'
  | 'climbing_strength'
  | 'runner_strength'
  | 'calisthenics'
  | 'handstands'
  | 'mobility';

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

export type SessionOrigin = 'coach' | 'sync' | 'athlete' | 'prior_plan';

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
  orchestratedBy?: string;
  intervalsSteps?: IntervalsWorkoutStep[];
  exercises?: string[];
  exerciseIds?: string[];
  fieldworkPlanId?: string;
  fieldworkClimbFocus?: 'full' | 'fingers';
  fieldworkGearMode?: 'bodyweight' | 'equipment';
  fieldworkEquipmentIds?: string[];
  fieldworkEquipmentLabel?: string;
  fieldworkEquipmentRationale?: string;
  fieldworkBlocks?: unknown[];
  trackId?: TrainingTrackId;
  syncStatus: 'draft' | 'staged' | 'synced' | 'modified';
  completed?: boolean;
  actualTss?: number;
}

export interface CompletedWorkoutLog {
  id: string;
  sourceApp: SportId;
  externalEventId?: string;
  occurredAt: string;
  localDate: string; // YYYY-MM-DD
  durationMin: number;
  modality: string;
  rpe?: number;
  loadScore: number;
  lowerBodyLoad?: number;
  upperBodyLoad?: number;
  fingerLoad?: number;
  cardioLoad?: number;
  distanceKm?: number;
  elevationGainM?: number;
  soreness?: Record<string, number>;
  summary?: string;
  plannedDate?: string;
  completionSource?: string;
  matchedSessionId?: string;
}

export interface UnifiedSession extends SztabSession {
  origin: SessionOrigin;
  orchestratedBy?: string;
  ownership?: 'coach' | 'athlete' | 'sync' | string;
  completed: boolean;
  actualSession?: CompletedWorkoutLog;
  sourceApp: SportId;
  weekIndex?: number;
  status?: 'planned' | 'completed' | 'cancelled' | 'rest';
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
  lunch: boolean;
  evening: boolean;
  anytime: boolean;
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

export type AiProviderMode = 'local' | 'deepseek' | 'gemini';

export interface OrchestrationConfig {
  weekStartIso: string; // Monday YYYY-MM-DD
  sportDirectives: Record<SportId, SportDirective>;
  fieldworkSubFocus: FieldworkSubFocus;
  doubleDayAllowed: boolean;
  maxSessionsPerDay?: 1 | 2 | 3;
  availability: DayAvailability[];
  targetEvents: TargetEvent[];
  aiProvider: AiProviderMode;
  aiModel: string;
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

export interface CalendarBusyBlock {
  id: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  summary: string;
  source: 'manual';
}

export interface WhatIfScenario {
  id: string;
  label: string;
  description: string;
  configPatch: {
    sportDirectives?: Partial<Record<SportId, Partial<SportDirective>>>;
    fieldworkSubFocus?: FieldworkSubFocus;
    doubleDayAllowed?: boolean;
    maxSessionsPerDay?: 1 | 2 | 3;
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

export interface CloudSyncStatus {
  signedIn: boolean;
  userEmail?: string;
  mode: 'cloud' | 'demo_snapshot';
  lastSyncedAt?: string;
  error?: string;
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

export interface ReadinessCheckIn {
  id: string;
  sourceApp: SportId;
  date: string;
  fingerStiffness?: number;
  skinCondition?: number;
  energy?: number;
  soreness?: number;
  sleepQuality?: number;
  overallReadiness?: number;
  notes?: string;
}

export interface CoachPeerNote {
  id: string;
  fromApp: SportId | string;
  toApp: SportId | string;
  category: string;
  priority: 'high' | 'medium' | 'low';
  message: string;
  context?: Record<string, unknown>;
  createdAt: string;
  expiresAt?: string | null;
  acknowledgedAt?: string | null;
  acknowledgedByApp?: string | null;
}

export interface AppMemoryEntry {
  id: string;
  sourceApp: SportId;
  category: string;
  fact: string;
  pinned?: boolean;
  createdAt: string;
}

export interface AppGoalSummary {
  sourceApp: SportId;
  title: string;
  targetDate?: string;
  details?: string;
}

export interface StandingRuleSummary {
  id: string;
  sourceApp: SportId;
  rule: string;
  active?: boolean;
}

export interface CoachIntelSnapshot {
  peerNotes: CoachPeerNote[];
  standingRules: StandingRuleSummary[];
  goals: AppGoalSummary[];
  memories: AppMemoryEntry[];
  athleteName?: string;
  lastUpdatedAt?: string;
}

export type InsightSeverity = 'critical' | 'warning' | 'info' | 'positive';
export type InsightCategory = 'risk' | 'watch' | 'synergy' | 'adherence' | 'readiness';

export interface ActiveInsightCard {
  id: string;
  category: InsightCategory;
  severity: InsightSeverity;
  title: string;
  detail: string;
  recommendation?: string;
  relatedSports: SportId[];
}

export interface AdherenceWindowMetrics {
  days: 7 | 14;
  plannedCount: number;
  completedCount: number;
  missedCount: number;
  unplannedCount: number;
  completionRatePct: number;
  plannedMinutes: number;
  actualMinutes: number;
  volumeDriftPct: number;
  plannedTss: number;
  actualTss: number;
  rpeDrift: number | null;
}

export interface ReadinessSummary {
  latestDate?: string;
  status: 'optimal' | 'caution' | 'fatigued' | 'unknown';
  fingerStiffnessAvg?: number;
  skinConditionAvg?: number;
  sorenessAvg?: number;
  energyAvg?: number;
  notes: string[];
}

export interface ActiveAnalysisReport {
  generatedAt: string;
  weekStartIso: string;
  adherence7d: AdherenceWindowMetrics;
  adherence14d: AdherenceWindowMetrics;
  insights: ActiveInsightCard[];
  readiness: ReadinessSummary;
  complianceReport: ComplianceAuditReport;
  edges: CausalEdge[];
  forecast: DailyLoadPoint[];
  systemTotals: SystemLoadBreakdown;
  mcpContextBrief: string;
}

export interface AnalystMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  providerUsed?: 'local' | 'gemini' | 'deepseek';
  modelUsed?: string;
}

export interface SztabDashboardPrefs {
  aiProvider: AiProviderMode;
  aiModel: string;
  localGeminiKey?: string;
  localDeepseekKey?: string;
}

export interface ReadOnlyLiveSnapshot {
  weekStartIso: string;
  config: OrchestrationConfig;
  sessions: UnifiedSession[];
  completedLogs: CompletedWorkoutLog[];
  readinessLogs: ReadinessCheckIn[];
  historicalLoad: DailyLoadPoint[];
  intel: CoachIntelSnapshot;
  biegatakOverview?: Record<string, unknown> | null;
  intervalsEvents: IntervalsPlannedEvent[];
  hydratedSecrets: { deepseek?: string; gemini?: string };
  cloudStatus: CloudSyncStatus;
  syncMeta?: Partial<Record<SportId, { updatedAt?: string; revision?: number; source?: string }>>;
}
