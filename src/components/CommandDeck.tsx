import { useState } from 'react';
import {
  Bot,
  Brain,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Dumbbell,
  ExternalLink,
  Footprints,
  KeyRound,
  Link2,
  Link2Off,
  MessageSquareText,
  Mountain,
  Play,
  Plus,
  Sparkles,
  Target,
  Trash2,
} from 'lucide-react';
import { createDefaultOrderedTracks } from '../agents/directorHarness';
import { isWeekendIso } from '../engine/irishHolidays';
import { resolveMaxSessionsPerDay } from '../engine/slotScheduler';
import type {
  AiProviderMode,
  DayAvailability,
  FieldworkSubFocus,
  OrchestrationConfig,
  PriorityTier,
  SportDirective,
  SportId,
  SztabPersistedState,
  TargetEvent,
  TrainingTrackConfig,
  TrainingTrackId,
} from '../types/sztab';
import {
  FIELDWORK_SUBFOCUS_META,
  formatDayLabel,
  SPORT_IDS,
  SPORT_META,
  suggestFieldworkSubFocus,
  TIER_LABELS,
} from './sportMeta';

interface CommandDeckProps {
  config: OrchestrationConfig;
  localApiKeys?: SztabPersistedState['localApiKeys'];
  cloudSignedIn?: boolean;
  cloudSecretsLoaded?: string[];
  gcalConnected?: boolean;
  isNegotiating: boolean;
  memoryCount?: number;
  pinnedMemoryCount?: number;
  onOpenMemoryBank?: () => void;
  onUpdateSportDirective: (sport: SportId, patch: Partial<SportDirective>) => void;
  onMoveTrackOrder?: (trackId: TrainingTrackId, direction: 'up' | 'down') => void;
  onToggleTrackEnabled?: (trackId: TrainingTrackId) => void;
  onUpdateTrackConfig?: (trackId: TrainingTrackId, patch: Partial<TrainingTrackConfig>) => void;
  onSetFieldworkSubFocus: (focus: FieldworkSubFocus) => void;
  onSetDoubleDayAllowed: (allowed: boolean) => void;
  onSetMaxSessionsPerDay?: (max: 1 | 2 | 3) => void;
  onUpdateAvailability: (date: string, patch: Partial<DayAvailability>) => void;
  onAddTargetEvent: (event: Omit<TargetEvent, 'id'>) => void;
  onRemoveTargetEvent: (id: string) => void;
  onUpdateConfig: (patch: Partial<OrchestrationConfig>) => void;
  onSetDirectorPrompt: (text: string) => void;
  onUpdateApiKeys: (patch: NonNullable<SztabPersistedState['localApiKeys']>) => void;
  onRefreshCloudSecrets?: () => Promise<string[]>;
  onSaveCloudSecrets?: () => Promise<{ ok: boolean; savedKeys: string[]; error?: string }>;
  onConnectGCal?: () => void;
  onDisconnectGCal?: () => void;
  onRunRoundTable: () => void;
}

const SPORT_ICONS: Record<SportId, typeof Footprints> = {
  biegatak: Footprints,
  fieldwork: Dumbbell,
  cruxlab: Mountain,
};

const PROVIDER_PRESETS: Record<AiProviderMode, { label: string; defaultModel: string; desc: string }> = {
  local: {
    label: 'Deterministic Local Staff',
    defaultModel: 'sztab-local-v1',
    desc: 'Zero-latency offline rules engine across all 3 domain coaches',
  },
  live_biegatak: {
    label: 'Live BiegaTak + Local Hybrid',
    defaultModel: 'biegatak-coach-api',
    desc: 'Calls /biegatak-api/api/coach/orchestrate when online, local fallback',
  },
  deepseek: {
    label: 'AI Director · DeepSeek',
    defaultModel: 'deepseek-chat',
    desc: 'Full multi-sport AI orchestration using your DeepSeek API key (auto-loaded from Cloud Vault)',
  },
  gemini: {
    label: 'AI Director · Gemini',
    defaultModel: 'gemini-2.5-flash',
    desc: 'Full multi-sport AI orchestration using your Gemini API key (auto-loaded from Cloud Vault)',
  },
};

export function CommandDeck({
  config,
  localApiKeys,
  cloudSignedIn = false,
  cloudSecretsLoaded = [],
  gcalConnected = false,
  isNegotiating,
  memoryCount = 0,
  pinnedMemoryCount = 0,
  onOpenMemoryBank,
  onUpdateSportDirective,
  onMoveTrackOrder,
  onToggleTrackEnabled,
  onUpdateTrackConfig,
  onSetFieldworkSubFocus,
  onSetDoubleDayAllowed,
  onSetMaxSessionsPerDay,
  onUpdateAvailability,
  onAddTargetEvent,
  onRemoveTargetEvent,
  onUpdateConfig,
  onSetDirectorPrompt,
  onUpdateApiKeys,
  onRefreshCloudSecrets,
  onSaveCloudSecrets,
  onConnectGCal,
  onDisconnectGCal,
  onRunRoundTable,
}: CommandDeckProps) {
  const [showKeys, setShowKeys] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [newEventName, setNewEventName] = useState('');
  const [newEventSport, setNewEventSport] = useState<SportId>('biegatak');
  const [newEventDate, setNewEventDate] = useState(config.weekStartIso);
  const [newEventPriority, setNewEventPriority] = useState<'A' | 'B' | 'C'>('A');

  const subFocusSuggestion = suggestFieldworkSubFocus(config.sportDirectives);
  const isSubFocusAligned = config.fieldworkSubFocus === subFocusSuggestion.recommended;

  const totalMaxHours = SPORT_IDS.reduce((sum, id) => {
    const dir = config.sportDirectives[id];
    return dir.included && dir.priorityTier !== 'excluded' ? sum + dir.maxHoursPerWeek : sum;
  }, 0);

  const handleSportToggle = (sport: SportId, checked: boolean) => {
    const current = config.sportDirectives[sport];
    const nextTier: PriorityTier = checked
      ? current.priorityTier === 'excluded'
        ? 'secondary_build'
        : current.priorityTier
      : 'excluded';
    onUpdateSportDirective(sport, { included: checked, priorityTier: nextTier });

    // Auto-reflect excluded sports in Fieldwork sub-focus
    const simulated = {
      ...config.sportDirectives,
      [sport]: { ...current, included: checked, priorityTier: nextTier },
    };
    const nextSuggestion = suggestFieldworkSubFocus(simulated);
    onSetFieldworkSubFocus(nextSuggestion.recommended);
  };

  const handleAddEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEventName.trim()) return;
    onAddTargetEvent({
      sport: newEventSport,
      name: newEventName.trim(),
      date: newEventDate,
      priority: newEventPriority,
    });
    setNewEventName('');
  };

  return (
    <div className="space-y-6">
      {/* Top Hero Action Bar */}
      <section className="sztab-card p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-command)]" aria-hidden="true" />
            <span>Microcycle Command &amp; Priorities</span>
            <span className="font-mono-num text-[var(--text-secondary)]">
              Week of {config.weekStartIso}
            </span>
          </div>
          <h2 className="mt-1 text-xl font-bold tracking-tight text-[var(--text-primary)]">
            Set Sport Tiers, Target Volume &amp; Availability — Then Convene the Staff
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Target weekly volume:{' '}
            <span className="font-mono-num font-semibold text-[var(--text-primary)]">
              {totalMaxHours.toFixed(1)}h
            </span>{' '}
            across{' '}
            <span className="font-mono-num font-semibold text-[var(--text-primary)]">
              {SPORT_IDS.filter((id) => config.sportDirectives[id].included).length}
            </span>{' '}
            active disciplines.{' '}
            <span className="text-xs text-[var(--text-muted)]">
              SZTAB arranges your target volume across open windows and tunes intensity/load rather than cutting sessions or hours.
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={onRunRoundTable}
          disabled={isNegotiating}
          className="inline-flex items-center justify-center gap-2.5 rounded-xl bg-slate-900 dark:bg-sky-400 px-5 py-3 text-sm font-semibold text-white dark:text-slate-950 shadow-sm hover:opacity-92 disabled:opacity-60 transition-opacity cursor-pointer shrink-0"
        >
          <Play className="h-4 w-4 fill-current" aria-hidden="true" />
          <span>{isNegotiating ? 'Convening Coaches…' : 'Run Agent Round-Table'}</span>
        </button>
      </section>

      {/* Athlete Proposals / Free-Text Brief for AI Director */}
      <section className="sztab-card p-4 space-y-2" aria-labelledby="director-prompt-heading">
        <div className="flex items-center justify-between gap-2">
          <label
            id="director-prompt-heading"
            htmlFor="sztab-director-prompt"
            className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            <MessageSquareText className="h-3.5 w-3.5 text-[var(--accent-command)]" aria-hidden="true" />
            <span>Your Proposals &amp; Brief for the AI Director</span>
          </label>
          <div className="flex items-center gap-2">
            {onOpenMemoryBank && (
              <button
                type="button"
                onClick={onOpenMemoryBank}
                className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/35 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 cursor-pointer"
              >
                <Brain className="h-3 w-3" aria-hidden="true" />
                <span>
                  Memory Bank · {memoryCount}
                  {pinnedMemoryCount > 0 ? ` (${pinnedMemoryCount} pinned)` : ''}
                </span>
              </button>
            )}
            {config.directorPrompt && (
              <button
                type="button"
                onClick={() => onSetDirectorPrompt('')}
                className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <textarea
          id="sztab-director-prompt"
          rows={2}
          value={config.directorPrompt ?? ''}
          onChange={(e) => onSetDirectorPrompt(e.target.value)}
          placeholder="Write your proposals, constraints, or workout ideas (e.g., 'Keep Wednesday off for travel, put long run Saturday morning, focus climbing on endurance ARC')…"
          className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-sky-500/40"
        />
      </section>

      {/* Sport Directives Grid */}
      <section aria-labelledby="sport-directives-heading">
        <div className="flex items-center justify-between mb-3">
          <h3
            id="sport-directives-heading"
            className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
          >
            1. Discipline Priority &amp; Target Volume
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {SPORT_IDS.map((sport) => {
            const meta = SPORT_META[sport];
            const dir = config.sportDirectives[sport];
            const Icon = SPORT_ICONS[sport];
            const active = dir.included && dir.priorityTier !== 'excluded';

            return (
              <article
                key={sport}
                className={`sztab-card p-4 transition-all ${
                  active ? '' : 'opacity-70 bg-[var(--bg-surface-muted)]'
                }`}
                style={{
                  borderTopWidth: '3px',
                  borderTopColor: active ? meta.accentVar : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border"
                      style={{
                        backgroundColor: meta.softVar,
                        borderColor: meta.borderVar,
                        color: meta.accentVar,
                      }}
                    >
                      <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                    </span>
                    <div>
                      <h4 className="font-display font-bold text-base text-[var(--text-primary)]">
                        {meta.name}
                      </h4>
                      <p className="text-xs text-[var(--text-muted)]">{meta.discipline}</p>
                    </div>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] cursor-pointer select-none">
                    <span>{active ? 'Active' : 'Paused'}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`Include ${meta.name}`}
                      checked={active}
                      onChange={(e) => handleSportToggle(sport, e.target.checked)}
                      className="h-4 w-7 accent-current"
                    />
                  </label>
                </div>

                {/* Role Tier */}
                <div className="mt-4">
                  <label
                    htmlFor={`tier-${sport}`}
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Role Tier
                  </label>
                  <select
                    id={`tier-${sport}`}
                    disabled={!active}
                    value={dir.priorityTier}
                    onChange={(e) =>
                      onUpdateSportDirective(sport, {
                        priorityTier: e.target.value as PriorityTier,
                        included: e.target.value !== 'excluded',
                      })
                    }
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-sm text-[var(--text-primary)] disabled:opacity-50"
                  >
                    {(['primary_peak', 'secondary_build', 'maintenance'] as PriorityTier[]).map(
                      (tier) => (
                        <option key={tier} value={tier}>
                          {TIER_LABELS[tier].label} — {TIER_LABELS[tier].short}
                        </option>
                      ),
                    )}
                    {!active && <option value="excluded">Excluded</option>}
                  </select>
                </div>

                {/* Session & Hour Caps */}
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`sessions-${sport}`}
                      className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Target Sessions / wk
                    </label>
                    <input
                      id={`sessions-${sport}`}
                      type="number"
                      min={0}
                      max={14}
                      disabled={!active}
                      value={dir.maxSessionsPerWeek}
                      onChange={(e) =>
                        onUpdateSportDirective(sport, {
                          maxSessionsPerWeek: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 font-mono-num text-sm text-[var(--text-primary)] disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`hours-${sport}`}
                      className="block text-xs font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Target Hours / wk
                    </label>
                    <input
                      id={`hours-${sport}`}
                      type="number"
                      min={0}
                      max={30}
                      step={0.5}
                      disabled={!active}
                      value={dir.maxHoursPerWeek}
                      onChange={(e) =>
                        onUpdateSportDirective(sport, {
                          maxHoursPerWeek: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 font-mono-num text-sm text-[var(--text-primary)] disabled:opacity-50"
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Training Priorities & Goal Queue */}
      <section className="sztab-card p-5" aria-labelledby="goal-queue-heading">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
          <div>
            <h3
              id="goal-queue-heading"
              className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              Training Priorities &amp; Goal Queue
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              SZTAB Pass 1 allocates calendar slots in rank order, enforcing the 48h finger/pulley budget and 36–48h eccentric-leg budget.
            </p>
          </div>
        </div>

        <div className="space-y-2">
          {(config.orderedTracks && config.orderedTracks.length > 0
            ? [...config.orderedTracks].sort((a, b) => a.rank - b.rank)
            : createDefaultOrderedTracks(config)
          ).map((track, idx, arr) => {
            const meta = SPORT_META[track.sport];
            const label = track.trackId.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
            return (
              <div
                key={track.trackId}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors ${
                  track.enabled
                    ? 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] opacity-60'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-[200px]">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono-num text-xs font-bold text-[var(--text-primary)]">
                    #{track.rank}
                  </span>
                  <input
                    type="checkbox"
                    aria-label={`Toggle ${label}`}
                    checked={track.enabled}
                    onChange={() => onToggleTrackEnabled?.(track.trackId)}
                    className="h-4 w-4 accent-current cursor-pointer"
                  />
                  <div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">{label}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {meta.name}
                      {track.fieldworkPlanId ? ` · plan:${track.fieldworkPlanId}` : ''}
                      {track.fieldworkClimbFocus ? `:${track.fieldworkClimbFocus}` : ''}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <span>Sessions/wk</span>
                    <input
                      type="number"
                      min={0}
                      max={7}
                      disabled={!track.enabled}
                      value={track.targetSessionsPerWeek}
                      onChange={(e) =>
                        onUpdateTrackConfig?.(track.trackId, {
                          targetSessionsPerWeek: Math.max(0, Math.min(7, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-14 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono-num text-xs text-[var(--text-primary)] disabled:opacity-50"
                    />
                  </label>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveTrackOrder?.(track.trackId, 'up')}
                      aria-label={`Move ${label} up`}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === arr.length - 1}
                      onClick={() => onMoveTrackOrder?.(track.trackId, 'down')}
                      aria-label={`Move ${label} down`}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
                    >
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Fieldwork Sub-Focus Alignment */}
      <section className="sztab-card p-5" aria-labelledby="subfocus-heading">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3">
          <div>
            <h3
              id="subfocus-heading"
              className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
            >
              2. Fieldwork Strength Sub-Focus Alignment
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              {subFocusSuggestion.reason}
            </p>
          </div>
          {!isSubFocusAligned && (
            <button
              type="button"
              onClick={() => onSetFieldworkSubFocus(subFocusSuggestion.recommended)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Align to {FIELDWORK_SUBFOCUS_META[subFocusSuggestion.recommended].label}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {(Object.keys(FIELDWORK_SUBFOCUS_META) as FieldworkSubFocus[]).map((key) => {
            const info = FIELDWORK_SUBFOCUS_META[key];
            const selected = config.fieldworkSubFocus === key;
            const recommended = subFocusSuggestion.recommended === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSetFieldworkSubFocus(key)}
                aria-pressed={selected}
                className={`text-left rounded-xl border p-3 transition-all cursor-pointer ${
                  selected
                    ? 'border-emerald-500 bg-emerald-500/12 ring-1 ring-emerald-500/40'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-[var(--text-primary)]">{info.label}</span>
                  {recommended && (
                    <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300">
                      Auto
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                  {info.summary}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 7-Day Availability & Double-Day Matrix + Target Events */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <section className="sztab-card p-5 xl:col-span-2" aria-labelledby="availability-heading">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h3
                id="availability-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                3. 7-Day Availability &amp; Irish Bank Holiday Schedule
              </h3>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Mon–Fri: Lunch (45–60m) &amp; Evening (after 6pm). Weekends &amp; Irish Bank Holidays: Anytime.
              </p>
            </div>
            <div
              className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5"
              title="1× Single: 1/day · 2× Double: Lunch + Eve / 2× Anytime · 3× Triple: Lunch + 2× Eve / 3× Anytime"
            >
              <span className="text-xs font-medium text-[var(--text-secondary)]">Max / Day</span>
              <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                {([
                  { val: 1 as const, label: '1× Single' },
                  { val: 2 as const, label: '2× Double' },
                  { val: 3 as const, label: '3× Triple' },
                ]).map((opt) => {
                  const activeMax = resolveMaxSessionsPerDay(config);
                  const isActive = activeMax === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => {
                        if (onSetMaxSessionsPerDay) {
                          onSetMaxSessionsPerDay(opt.val);
                        } else {
                          onSetDoubleDayAllowed(opt.val >= 2);
                        }
                      }}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-slate-900 text-white dark:bg-sky-400 dark:text-slate-950'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-semibold">Day</th>
                  <th className="py-2 px-2 font-semibold text-center">Lunch (45–60m)</th>
                  <th className="py-2 px-2 font-semibold text-center">Evening (18:00+)</th>
                  <th className="py-2 px-2 font-semibold text-center">Anytime</th>
                  <th className="py-2 px-2 font-semibold text-center">IE Hol</th>
                  <th className="py-2 pl-2 font-semibold text-right">Max Hrs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {config.availability.map((day) => {
                  const { weekday, shortDate } = formatDayLabel(day.date);
                  const weekend = isWeekendIso(day.date);
                  const isHoliday = Boolean(day.isIrishBankHoliday);
                  return (
                    <tr key={day.date} className="hover:bg-[var(--bg-surface-elevated)]">
                      <td className="py-2 pr-3 font-medium text-[var(--text-primary)] whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{weekday}</span>
                          <span className="font-mono-num text-[var(--text-muted)]">{shortDate}</span>
                          {isHoliday && (
                            <span
                              title={day.holidayName || 'Irish Bank Holiday'}
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                            >
                              IE Hol
                            </span>
                          )}
                          {weekend && !isHoliday && (
                            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300">
                              Wknd
                            </span>
                          )}
                        </div>
                        {isHoliday && day.holidayName && (
                          <div className="text-[10px] text-emerald-700 dark:text-emerald-300">
                            {day.holidayName}
                          </div>
                        )}
                      </td>
                      {(['lunch', 'evening', 'anytime'] as const).map((slot) => (
                        <td key={slot} className="py-2 px-2 text-center">
                          <button
                            type="button"
                            aria-pressed={day[slot]}
                            aria-label={`${weekday} ${slot} available`}
                            onClick={() => onUpdateAvailability(day.date, { [slot]: !day[slot] })}
                            className={`min-w-[3.4rem] rounded-md px-2 py-1 font-mono-num text-[11px] font-semibold border transition-colors cursor-pointer ${
                              day[slot]
                                ? slot === 'anytime'
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : 'border-[var(--border-subtle)] bg-transparent text-[var(--text-muted)]'
                            }`}
                          >
                            {day[slot] ? 'OPEN' : '—'}
                          </button>
                        </td>
                      ))}
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          disabled={weekend}
                          aria-pressed={isHoliday}
                          aria-label={`Toggle ${weekday} as Irish Bank Holiday`}
                          onClick={() => {
                            const nextHol = !isHoliday;
                            onUpdateAvailability(day.date, {
                              isIrishBankHoliday: nextHol,
                              holidayName: nextHol ? day.holidayName || 'Bank Holiday / Day Off' : undefined,
                              anytime: nextHol,
                              lunch: !nextHol,
                              evening: !nextHol,
                              maxHours: nextHol ? Math.max(day.maxHours, 3.0) : Math.min(day.maxHours, 2.0),
                            });
                          }}
                          className={`min-w-[2.6rem] rounded-md px-1.5 py-1 text-[10px] font-semibold border transition-colors ${
                            weekend
                              ? 'border-transparent text-[var(--text-muted)] opacity-40 cursor-not-allowed'
                              : isHoliday
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 cursor-pointer'
                                : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer'
                          }`}
                        >
                          {weekend ? 'Wknd' : isHoliday ? 'YES' : 'No'}
                        </button>
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <input
                          type="number"
                          min={0}
                          max={8}
                          step={0.5}
                          aria-label={`${weekday} max hours`}
                          value={day.maxHours}
                          onChange={(e) =>
                            onUpdateAvailability(day.date, {
                              maxHours: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="w-16 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1 text-right font-mono-num text-xs text-[var(--text-primary)]"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Target Events */}
        <section className="sztab-card p-5 flex flex-col justify-between" aria-labelledby="events-heading">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <Target className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
              <h3
                id="events-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                4. Target Events
              </h3>
            </div>

            <ul className="space-y-2 mb-4">
              {config.targetEvents.map((ev) => {
                const meta = SPORT_META[ev.sport];
                return (
                  <li
                    key={ev.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                        >
                          {ev.priority}
                        </span>
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {ev.name}
                        </span>
                      </div>
                      <p className="mt-0.5 font-mono-num text-[11px] text-[var(--text-muted)]">
                        {ev.date} · {meta.name}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveTargetEvent(ev.id)}
                      aria-label={`Remove ${ev.name}`}
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          <form onSubmit={handleAddEvent} className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <input
              type="text"
              placeholder="Add race, climb trip, or test…"
              value={newEventName}
              onChange={(e) => setNewEventName(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={newEventSport}
                onChange={(e) => setNewEventSport(e.target.value as SportId)}
                aria-label="Event sport"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 text-xs text-[var(--text-primary)]"
              >
                {SPORT_IDS.map((s) => (
                  <option key={s} value={s}>
                    {SPORT_META[s].name}
                  </option>
                ))}
              </select>
              <input
                type="date"
                value={newEventDate}
                onChange={(e) => setNewEventDate(e.target.value)}
                aria-label="Event date"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 font-mono-num text-xs text-[var(--text-primary)]"
              />
              <select
                value={newEventPriority}
                onChange={(e) => setNewEventPriority(e.target.value as 'A' | 'B' | 'C')}
                aria-label="Event priority"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="A">A-Race</option>
                <option value="B">B-Goal</option>
                <option value="C">C-Prep</option>
              </select>
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add Target Event
            </button>
          </form>
        </section>
      </div>

      {/* AI Model & Cloud/GCal Bar */}
      <section className="sztab-card p-5" aria-labelledby="ai-gcal-heading">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
              <h3
                id="ai-gcal-heading"
                className="text-sm font-semibold uppercase tracking-wider text-[var(--text-secondary)]"
              >
                5. AI Director &amp; Calendar Bridge
              </h3>
            </div>

            <select
              aria-label="AI Provider Mode"
              value={config.aiProvider}
              onChange={(e) => {
                const mode = e.target.value as AiProviderMode;
                onUpdateConfig({
                  aiProvider: mode,
                  aiModel: PROVIDER_PRESETS[mode].defaultModel,
                });
              }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              {(Object.keys(PROVIDER_PRESETS) as AiProviderMode[]).map((mode) => (
                <option key={mode} value={mode}>
                  {PROVIDER_PRESETS[mode].label}
                </option>
              ))}
            </select>

            <input
              type="text"
              list="sztab-ai-models"
              aria-label="AI Model Identifier"
              value={config.aiModel}
              onChange={(e) => onUpdateConfig({ aiModel: e.target.value })}
              className="w-44 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 font-mono-num text-xs text-[var(--text-primary)]"
            />
            <datalist id="sztab-ai-models">
              <option value="deepseek-flash" />
              <option value="deepseek-v4-pro" />
              <option value="deepseek-chat" />
              <option value="deepseek-reasoner" />
              <option value="gemini-2.5-flash" />
              <option value="gemini-2.5-pro" />
            </datalist>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {gcalConnected && onDisconnectGCal ? (
              <button
                type="button"
                onClick={onDisconnectGCal}
                className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 cursor-pointer"
              >
                <Link2Off className="h-3.5 w-3.5" aria-hidden="true" />
                <span>GCal Connected · Disconnect</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!localApiKeys?.gcalClientId?.trim()) {
                    setShowKeys(true);
                    setTimeout(() => {
                      document.getElementById('key-gcalClientId')?.focus();
                    }, 50);
                  } else if (onConnectGCal) {
                    onConnectGCal();
                  }
                }}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-500/12 px-3 py-1.5 text-xs font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-500/20 cursor-pointer"
              >
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Connect Google Calendar</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowKeys((v) => !v)}
              aria-expanded={showKeys}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cloud Vault &amp; API Keys</span>
              {cloudSecretsLoaded.length > 0 && (
                <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 font-mono-num text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                  {cloudSecretsLoaded.length} cloud
                </span>
              )}
              {showKeys ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <p className="mt-2 text-xs text-[var(--text-muted)]">
          {PROVIDER_PRESETS[config.aiProvider].desc}
          {cloudSignedIn && cloudSecretsLoaded.length > 0 && (
            <span className="ml-2 inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium">
              <Cloud className="h-3 w-3 inline" aria-hidden="true" />
              Cloud Vault synced ({cloudSecretsLoaded.join(', ')})
            </span>
          )}
        </p>

        {!gcalConnected && !localApiKeys?.gcalClientId?.trim() && (
          <div className="mt-3 rounded-xl border border-blue-500/35 bg-blue-500/6 p-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <Calendar className="h-3.5 w-3.5 text-blue-500" aria-hidden="true" />
                <span>How to Connect Google Calendar (4-Step OAuth Setup)</span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="text-[var(--text-muted)]">Authorized JS Origin:</span>
                <code className="rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-1.5 py-0.5 font-mono-num text-[var(--text-primary)]">
                  {typeof window !== 'undefined' ? window.location.origin : 'https://www.pawelpiela.com'}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    const origin =
                      typeof window !== 'undefined'
                        ? window.location.origin
                        : 'https://www.pawelpiela.com';
                    void navigator.clipboard?.writeText(origin);
                    setCopiedOrigin(true);
                    setTimeout(() => setCopiedOrigin(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {copiedOrigin ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <ol className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <li className="flex items-start gap-1.5">
                <span className="font-mono-num font-bold text-blue-600 dark:text-blue-400">1.</span>
                <span>
                  Enable Google Calendar API:{' '}
                  <a
                    href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-blue-700 dark:text-blue-300 underline break-all"
                  >
                    console.cloud.google.com/apis/library/calendar-json.googleapis.com
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="font-mono-num font-bold text-blue-600 dark:text-blue-400">2.</span>
                <span>
                  Configure OAuth Consent Screen (add your email as Test User):{' '}
                  <a
                    href="https://console.cloud.google.com/apis/credentials/consent"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-blue-700 dark:text-blue-300 underline break-all"
                  >
                    console.cloud.google.com/apis/credentials/consent
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="font-mono-num font-bold text-blue-600 dark:text-blue-400">3.</span>
                <span>
                  Create OAuth 2.0 Web Client ID &amp; paste it in Cloud Vault:{' '}
                  <a
                    href="https://console.cloud.google.com/apis/credentials"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-blue-700 dark:text-blue-300 underline break-all"
                  >
                    console.cloud.google.com/apis/credentials
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </span>
              </li>
              <li className="flex items-start gap-1.5">
                <span className="font-mono-num font-bold text-blue-600 dark:text-blue-400">4.</span>
                <span>
                  Official Google Calendar JS Quickstart guide:{' '}
                  <a
                    href="https://developers.google.com/calendar/api/quickstart/js"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium text-blue-700 dark:text-blue-300 underline break-all"
                  >
                    developers.google.com/calendar/api/quickstart/js
                    <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                  </a>
                </span>
              </li>
            </ol>
          </div>
        )}

        {showKeys && (
          <div className="mt-4 space-y-3 border-t border-[var(--border-subtle)] pt-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {(
                [
                  { key: 'deepseek', label: 'DeepSeek API Key', placeholder: 'sk-...', type: 'password' },
                  { key: 'gemini', label: 'Gemini API Key', placeholder: 'AIza...', type: 'password' },
                  { key: 'intervalsAthleteId', label: 'Intervals.icu Athlete ID', placeholder: 'i12345', type: 'text' },
                  { key: 'intervalsApiKey', label: 'Intervals.icu API Key', placeholder: 'API key', type: 'password' },
                  { key: 'gcalClientId', label: 'Google OAuth Client ID', placeholder: '...apps.googleusercontent.com', type: 'text' },
                ] as const
              ).map((field) => {
                const isFromCloud = cloudSecretsLoaded.includes(field.key);
                return (
                  <div key={field.key}>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <label
                        htmlFor={`key-${field.key}`}
                        className="block text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        {field.label}
                      </label>
                      {isFromCloud && (
                        <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                          Cloud
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <input
                        id={`key-${field.key}`}
                        type={field.type}
                        autoComplete="off"
                        data-1p-ignore="true"
                        data-lpignore="true"
                        placeholder={field.placeholder}
                        value={localApiKeys?.[field.key] ?? ''}
                        onChange={(e) => onUpdateApiKeys({ [field.key]: e.target.value })}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 font-mono-num text-xs text-[var(--text-primary)]"
                      />
                      {Boolean(localApiKeys?.[field.key]) && (
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateApiKeys({ [field.key]: '' });
                            if (cloudSignedIn && onSaveCloudSecrets) {
                              void onSaveCloudSecrets();
                            }
                          }}
                          title={`Clear ${field.label}`}
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-rose-600 cursor-pointer shrink-0"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl border border-blue-500/30 bg-blue-500/6 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="text-[var(--text-secondary)] space-y-0.5">
                <div className="font-semibold text-[var(--text-primary)]">
                  Google Calendar OAuth Setup
                </div>
                <div>
                  Create a Web Client ID with Authorized JS Origin{' '}
                  <code className="font-mono-num">
                    {typeof window !== 'undefined' ? window.location.origin : 'https://www.pawelpiela.com'}
                  </code>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href="https://console.cloud.google.com/apis/credentials"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-500/35 bg-[var(--bg-surface)] px-2.5 py-1 font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-500/10"
                >
                  <span>Get OAuth Client ID</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                <a
                  href="https://console.cloud.google.com/apis/library/calendar-json.googleapis.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span>Enable Calendar API</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
                {onConnectGCal && Boolean(localApiKeys?.gcalClientId?.trim()) && !gcalConnected && (
                  <button
                    type="button"
                    onClick={onConnectGCal}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700 cursor-pointer"
                  >
                    <Link2 className="h-3 w-3" aria-hidden="true" />
                    <span>Connect Now</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <p className="text-[11px] text-[var(--text-muted)]">
                {cloudSignedIn
                  ? 'Signed in to PAWEL-DOS Cloud Vault — secrets are encrypted (AES-256-GCM) and shared across BiegaTak, CruxLab & SZTAB.'
                  : 'Sign in via the top bar to automatically retrieve your DeepSeek & Intervals.icu secrets from the Cloud Vault.'}
              </p>
              <div className="flex items-center gap-2">
                {onRefreshCloudSecrets && (
                  <button
                    type="button"
                    disabled={!cloudSignedIn || vaultBusy}
                    onClick={async () => {
                      setVaultBusy(true);
                      try {
                        await onRefreshCloudSecrets();
                      } finally {
                        setVaultBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-50 cursor-pointer"
                  >
                    <CloudDownload className="h-3.5 w-3.5" aria-hidden="true" />
                    Retrieve from Cloud
                  </button>
                )}
                {onSaveCloudSecrets && (
                  <button
                    type="button"
                    disabled={!cloudSignedIn || vaultBusy}
                    onClick={async () => {
                      setVaultBusy(true);
                      try {
                        await onSaveCloudSecrets();
                      } finally {
                        setVaultBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-sky-400 px-2.5 py-1.5 text-xs font-semibold text-white dark:text-slate-950 disabled:opacity-50 cursor-pointer"
                  >
                    <CloudUpload className="h-3.5 w-3.5" aria-hidden="true" />
                    Save to Cloud Vault
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
