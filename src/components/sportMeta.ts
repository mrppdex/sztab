import type {
  FieldworkSubFocus,
  PhysiologicalSystem,
  PriorityTier,
  SportDirective,
  SportId,
} from '../types/sztab';

export interface SportTheme {
  id: SportId;
  name: string;
  shortName: string;
  discipline: string;
  accentVar: string;
  softVar: string;
  borderVar: string;
  badgeClass: string;
  dotClass: string;
  ringClass: string;
  hexLight: string;
  hexDark: string;
  defaultDeepLink: string;
}

export const SPORT_META: Record<SportId, SportTheme> = {
  biegatak: {
    id: 'biegatak',
    name: 'BiegaTak',
    shortName: 'Run',
    discipline: 'Running & Endurance',
    accentVar: 'var(--sport-biegatak)',
    softVar: 'var(--sport-biegatak-soft)',
    borderVar: 'var(--sport-biegatak-border)',
    badgeClass:
      'text-amber-700 dark:text-amber-300 bg-amber-500/12 border-amber-500/35',
    dotClass: 'bg-amber-500',
    ringClass: 'ring-amber-500/40',
    hexLight: '#d97706',
    hexDark: '#f59e0b',
    defaultDeepLink: '/biegatak/dist/index.html',
  },
  fieldwork: {
    id: 'fieldwork',
    name: 'Fieldwork',
    shortName: 'Strength',
    discipline: 'Strength & Conditioning',
    accentVar: 'var(--sport-fieldwork)',
    softVar: 'var(--sport-fieldwork-soft)',
    borderVar: 'var(--sport-fieldwork-border)',
    badgeClass:
      'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border-emerald-500/35',
    dotClass: 'bg-emerald-500',
    ringClass: 'ring-emerald-500/40',
    hexLight: '#059669',
    hexDark: '#10b981',
    defaultDeepLink: '/strength/index.html',
  },
  cruxlab: {
    id: 'cruxlab',
    name: 'CruxLab',
    shortName: 'Climb',
    discipline: 'Climbing & Tendon',
    accentVar: 'var(--sport-cruxlab)',
    softVar: 'var(--sport-cruxlab-soft)',
    borderVar: 'var(--sport-cruxlab-border)',
    badgeClass:
      'text-violet-700 dark:text-violet-300 bg-violet-500/12 border-violet-500/35',
    dotClass: 'bg-violet-500',
    ringClass: 'ring-violet-500/40',
    hexLight: '#7c3aed',
    hexDark: '#a78bfa',
    defaultDeepLink: '/cruxlab/dist/index.html',
  },
};

export function resolveSportDeepLink(sport: SportId, rawDeepLink?: string): string {
  const fallback = SPORT_META[sport].defaultDeepLink;
  const trimmed = typeof rawDeepLink === 'string' ? rawDeepLink.trim() : '';
  if (!trimmed) return fallback;
  if (
    trimmed.startsWith('../') ||
    trimmed.includes('/sztab/') ||
    trimmed.startsWith('/climbing') ||
    (!trimmed.startsWith('/') && !trimmed.startsWith('http://') && !trimmed.startsWith('https://'))
  ) {
    return fallback;
  }
  return trimmed;
}

export const SPORT_IDS: SportId[] = ['biegatak', 'fieldwork', 'cruxlab'];

const FALLBACK_SPORT_THEME: SportTheme = {
  id: 'biegatak',
  name: 'Cross-Program',
  shortName: 'Staff',
  discipline: 'Multi-Sport',
  accentVar: 'var(--accent-command)',
  softVar: 'var(--bg-surface-muted)',
  borderVar: 'var(--border-subtle)',
  badgeClass:
    'text-slate-700 dark:text-slate-300 bg-slate-500/12 border-slate-500/35',
  dotClass: 'bg-slate-500',
  ringClass: 'ring-slate-500/40',
  hexLight: '#64748b',
  hexDark: '#94a3b8',
  defaultDeepLink: '/sztab/dist/index.html',
};

export function isSportId(value: unknown): value is SportId {
  return value === 'biegatak' || value === 'fieldwork' || value === 'cruxlab';
}

export function getSportMeta(sport: string | undefined | null): SportTheme {
  if (isSportId(sport)) {
    return SPORT_META[sport];
  }
  return FALLBACK_SPORT_THEME;
}

export const TIER_LABELS: Record<PriorityTier, { label: string; short: string; desc: string }> = {
  primary_peak: {
    label: 'Primary Peak',
    short: 'A · Peak',
    desc: 'Protected key workouts, highest recovery priority',
  },
  secondary_build: {
    label: 'Secondary Build',
    short: 'B · Build',
    desc: 'Progressive stimulus scheduled around Primary',
  },
  maintenance: {
    label: 'Maintenance',
    short: 'C · Maint',
    desc: 'Minimum effective dose to preserve baseline',
  },
  excluded: {
    label: 'Excluded',
    short: 'Off',
    desc: 'Paused for this block — zero sessions scheduled',
  },
};

export const FIELDWORK_SUBFOCUS_META: Record<
  FieldworkSubFocus,
  { label: string; summary: string; tags: string[] }
> = {
  general_strength: {
    label: 'General Strength',
    summary: 'Balanced compound lifts, posterior chain & core stability',
    tags: ['Squat', 'Hinge', 'Press', 'Pull'],
  },
  running_support: {
    label: 'Running Support',
    summary: 'Single-leg stiffness, soleus/Achilles capacity, hip stability',
    tags: ['Calf/Soleus', 'Split Squat', 'Nordic', 'Core'],
  },
  climbing_antagonist: {
    label: 'Climbing Antagonist',
    summary: 'Scapular upward rotation, pushing balance, wrist/elbow prehab',
    tags: ['Overhead Press', 'Face Pulls', 'Dips', 'Wrist Ext'],
  },
  hybrid_power: {
    label: 'Hybrid Power',
    summary: 'Explosive triple-extension, plyometrics & upper-body pulling',
    tags: ['Trap Bar Jump', 'Weighted Pull', 'Med Ball', 'RDL'],
  },
  mobility_prehab: {
    label: 'Mobility & Prehab',
    summary: 'Low-CNS joint range, tendon blood flow & tissue resilience',
    tags: ['CARs', 'Isometrics', 'Thoracic', 'Ankle'],
  },
};

export const SYSTEM_META: Record<
  PhysiologicalSystem,
  { label: string; short: string; color: string; desc: string }
> = {
  aerobic_cardio: {
    label: 'Aerobic / Cardio',
    short: 'Aerobic',
    color: '#f59e0b',
    desc: 'Central oxygen delivery, VO2max & capillary density',
  },
  muscular_eccentric: {
    label: 'Muscular / Eccentric',
    short: 'Muscular',
    color: '#10b981',
    desc: 'Myofibrillar damage, DOMS & lower/upper-body force',
  },
  tendon_pulley: {
    label: 'Tendon / Pulley',
    short: 'Tendon',
    color: '#a78bfa',
    desc: 'Finger A2/A4 pulleys, Achilles & patellar collagen load',
  },
  cns_metabolic: {
    label: 'CNS / Metabolic',
    short: 'CNS',
    color: '#38bdf8',
    desc: 'Neural drive, glycogen depletion & systemic fatigue',
  },
};

export const SYSTEM_KEYS: PhysiologicalSystem[] = [
  'aerobic_cardio',
  'muscular_eccentric',
  'tendon_pulley',
  'cns_metabolic',
];

export function suggestFieldworkSubFocus(
  directives: Record<SportId, SportDirective>,
): { recommended: FieldworkSubFocus; reason: string } {
  const runOn = directives.biegatak.included && directives.biegatak.priorityTier !== 'excluded';
  const climbOn = directives.cruxlab.included && directives.cruxlab.priorityTier !== 'excluded';

  if (runOn && !climbOn) {
    return {
      recommended: 'running_support',
      reason: 'CruxLab is excluded — aligning Fieldwork to Running Support (soleus, hip & single-leg durability).',
    };
  }
  if (climbOn && !runOn) {
    return {
      recommended: 'climbing_antagonist',
      reason: 'BiegaTak is excluded — aligning Fieldwork to Climbing Antagonist & shoulder/elbow prehab.',
    };
  }
  if (!runOn && !climbOn) {
    return {
      recommended: 'general_strength',
      reason: 'Fieldwork is sole active sport — full General Strength hypertrophy & force focus.',
    };
  }
  if (directives.biegatak.priorityTier === 'primary_peak') {
    return {
      recommended: 'running_support',
      reason: 'BiegaTak is Primary Peak — biasing Fieldwork toward low-DOMS Running Support.',
    };
  }
  if (directives.cruxlab.priorityTier === 'primary_peak') {
    return {
      recommended: 'climbing_antagonist',
      reason: 'CruxLab is Primary Peak — biasing Fieldwork toward Climbing Antagonist balance.',
    };
  }
  return {
    recommended: 'hybrid_power',
    reason: 'All 3 sports active — Hybrid Power balances running economy & climbing pulling power.',
  };
}

export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

export function formatDayLabel(isoDate: string): { weekday: string; shortDate: string } {
  const d = new Date(`${isoDate}T12:00:00`);
  if (Number.isNaN(d.getTime())) return { weekday: isoDate, shortDate: '' };
  return {
    weekday: d.toLocaleDateString('en-US', { weekday: 'short' }),
    shortDate: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
  };
}
