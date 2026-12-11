import { useMemo, useState } from 'react';
import {
  Brain,
  Check,
  Edit3,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DirectorMemoryCategory,
  DirectorMemoryItem,
  DirectorMemorySource,
  PendingMemoryCandidate,
} from '../types/sztab';

interface MemoryBankProps {
  memories: DirectorMemoryItem[];
  pendingCandidates?: PendingMemoryCandidate[];
  syncing: boolean;
  onAddMemory: (input: {
    fact: string;
    category: DirectorMemoryCategory;
    source?: DirectorMemorySource;
    pinned?: boolean;
  }) => void;
  onUpdateMemory: (
    id: string,
    patch: Partial<Pick<DirectorMemoryItem, 'fact' | 'category' | 'pinned'>>,
  ) => void;
  onDeleteMemory: (id: string) => void;
  onConfirmCandidate?: (id: string, editedFact?: string) => void;
  onDismissCandidate?: (id: string) => void;
  onSyncCoachMemories: () => void | Promise<unknown>;
}

const SOURCE_META: Record<
  DirectorMemorySource,
  { label: string; badgeClass: string }
> = {
  athlete: {
    label: 'You',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  director: {
    label: 'AI Director',
    badgeClass: 'border-slate-500/40 bg-slate-500/15 text-slate-700 dark:text-slate-300',
  },
  biegatak: {
    label: 'BiegaTak Coach',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
  fieldwork: {
    label: 'Fieldwork Coach',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  cruxlab: {
    label: 'CruxLab Coach',
    badgeClass: 'border-violet-500/40 bg-violet-500/15 text-violet-700 dark:text-violet-300',
  },
};

const CATEGORY_LABELS: Record<DirectorMemoryCategory, string> = {
  injury: 'Injury / Constraint',
  preference: 'Preference',
  physiology: 'Physiology',
  schedule: 'Schedule',
  equipment: 'Equipment',
  goal: 'Goal',
  coach_note: 'Coach Note',
};

const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS) as DirectorMemoryCategory[];
const ALL_SOURCES: DirectorMemorySource[] = [
  'athlete',
  'director',
  'biegatak',
  'fieldwork',
  'cruxlab',
];

export function MemoryBank({
  memories,
  pendingCandidates = [],
  syncing,
  onAddMemory,
  onUpdateMemory,
  onDeleteMemory,
  onConfirmCandidate,
  onDismissCandidate,
  onSyncCoachMemories,
}: MemoryBankProps) {
  const [newFact, setNewFact] = useState('');
  const [newCategory, setNewCategory] = useState<DirectorMemoryCategory>('preference');
  const [newPinned, setNewPinned] = useState(true);
  const [editingCandId, setEditingCandId] = useState<string | null>(null);
  const [editingCandFact, setEditingCandFact] = useState('');

  const [sourceFilter, setSourceFilter] = useState<'all' | DirectorMemorySource>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | DirectorMemoryCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFact, setEditFact] = useState('');
  const [editCategory, setEditCategory] = useState<DirectorMemoryCategory>('preference');

  const countsBySource = useMemo(() => {
    const counts: Record<DirectorMemorySource, number> = {
      athlete: 0,
      director: 0,
      biegatak: 0,
      fieldwork: 0,
      cruxlab: 0,
    };
    for (const m of memories) {
      counts[m.source] = (counts[m.source] ?? 0) + 1;
    }
    return counts;
  }, [memories]);

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...memories]
      .filter((m) => {
        if (sourceFilter !== 'all' && m.source !== sourceFilter) return false;
        if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
        if (q && !m.fact.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return (Date.parse(b.updatedAt || '') || 0) - (Date.parse(a.updatedAt || '') || 0);
      });
  }, [memories, sourceFilter, categoryFilter, searchQuery]);

  const handleSubmitNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFact.trim()) return;
    onAddMemory({
      fact: newFact.trim(),
      category: newCategory,
      source: 'athlete',
      pinned: newPinned,
    });
    setNewFact('');
  };

  const startEdit = (m: DirectorMemoryItem) => {
    setEditingId(m.id);
    setEditFact(m.fact);
    setEditCategory(m.category);
  };

  const saveEdit = (id: string) => {
    if (!editFact.trim()) return;
    onUpdateMemory(id, { fact: editFact.trim(), category: editCategory });
    setEditingId(null);
  };

  return (
    <div className="space-y-6">
      {/* Header & Cross-Coach Sync */}
      <section className="sztab-card p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <Brain className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <span>Designated AI Director Memory Bank</span>
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2 py-0.5 font-mono-num text-[10px]">
              {memories.length} memories
            </span>
          </div>
          <h2 className="text-xl font-bold text-[var(--text-primary)]">
            Shared Long-Term Memory Across You &amp; All Coaches
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Every Round-Table run reads pinned and active facts here—combining your personal rules with key physiology, injury, and coaching notes from BiegaTak, Fieldwork, and CruxLab.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onSyncCoachMemories()}
          disabled={syncing}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-sky-400 px-4 py-2.5 text-xs font-semibold text-white dark:text-slate-950 hover:opacity-90 disabled:opacity-60 cursor-pointer shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>{syncing ? 'Syncing Coaches…' : 'Sync All Coaches'}</span>
        </button>
      </section>

      {/* Save to Memory? Opt-In Candidates */}
      {pendingCandidates.length > 0 && (
        <section className="sztab-card p-4 border-sky-500/40 bg-sky-500/8 space-y-2.5" aria-label="Pending memory candidates">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-700 dark:text-sky-300">
            Save to Memory? ({pendingCandidates.length} pending confirmation)
          </h3>
          <div className="space-y-2">
            {pendingCandidates.map((cand) => (
              <div
                key={cand.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs"
              >
                {editingCandId === cand.id ? (
                  <div className="flex flex-1 items-center gap-2 min-w-[220px]">
                    <input
                      type="text"
                      value={editingCandFact}
                      onChange={(e) => setEditingCandFact(e.target.value)}
                      className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onConfirmCandidate?.(cand.id, editingCandFact);
                        setEditingCandId(null);
                      }}
                      className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingCandId(null)}
                      className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[var(--text-secondary)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex-1 min-w-[200px]">
                      <span className="mr-1.5 rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                        {CATEGORY_LABELS[cand.category] ?? cand.category}
                      </span>
                      <span className="text-[var(--text-primary)]">{cand.fact}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onConfirmCandidate?.(cand.id)}
                        className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        Memorize
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCandId(cand.id);
                          setEditingCandFact(cand.fact);
                        }}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => onDismissCandidate?.(cand.id)}
                        className="rounded-md border border-rose-500/35 px-2.5 py-1 font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Add Personal / Athlete Memory */}
      <section className="sztab-card p-4 space-y-3" aria-label="Add new memory">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Add Key Fact or Rule for AI Director
        </h3>
        <form onSubmit={handleSubmitNew} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <select
              aria-label="Memory category"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as DirectorMemoryCategory)}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] sm:w-44"
            >
              {ALL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newFact}
              onChange={(e) => setNewFact(e.target.value)}
              placeholder="e.g., Left Achilles prefers <=88% LTHR on easy runs; never schedule heavy squats day before threshold…"
              className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={newPinned}
                onChange={(e) => setNewPinned(e.target.checked)}
                className="h-4 w-4 rounded accent-sky-600"
              />
              <span>Pin as high-priority rule for every Round-Table &amp; domain coach</span>
            </label>
            <button
              type="submit"
              disabled={!newFact.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save to Memory Bank</span>
            </button>
          </div>
        </form>
      </section>

      {/* Filter & Search Bar */}
      <section className="sztab-card p-4 space-y-3" aria-label="Filter memories">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSourceFilter('all')}
              aria-pressed={sourceFilter === 'all'}
              className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                sourceFilter === 'all'
                  ? 'border-[var(--accent-command)] bg-[var(--bg-surface-muted)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              All ({memories.length})
            </button>
            {ALL_SOURCES.map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setSourceFilter(src)}
                aria-pressed={sourceFilter === src}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  sourceFilter === src
                    ? 'border-[var(--accent-command)] bg-[var(--bg-surface-muted)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {SOURCE_META[src].label} ({countsBySource[src]})
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'all' | DirectorMemoryCategory)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
            >
              <option value="all">All Categories</option>
              {ALL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search memories…"
                aria-label="Search memories"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] pl-8 pr-2.5 py-1 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
          </div>
        </div>

        {/* Memory Cards */}
        {filteredMemories.length === 0 ? (
          <div className="py-8 text-center text-xs text-[var(--text-muted)]">
            No memories match this filter yet. Add a personal rule above or click <strong>Sync All Coaches</strong> to import insights from BiegaTak, Fieldwork, and CruxLab.
          </div>
        ) : (
          <div className="space-y-2">
            {filteredMemories.map((m) => {
              const srcMeta = SOURCE_META[m.source] ?? SOURCE_META.director;
              const isEditing = editingId === m.id;
              return (
                <article
                  key={m.id}
                  className={`rounded-xl border p-3.5 transition-colors ${
                    m.pinned
                      ? 'border-amber-500/45 bg-amber-500/5'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)]'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${srcMeta.badgeClass}`}>
                        {srcMeta.label}
                      </span>
                      <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                        {CATEGORY_LABELS[m.category] ?? m.category}
                      </span>
                      {m.pinned && (
                        <span className="rounded-full border border-amber-500/45 bg-amber-500/15 px-2 py-0.5 font-mono-num text-[9px] font-bold uppercase text-amber-700 dark:text-amber-300">
                          Pinned
                        </span>
                      )}
                      <span className="font-mono-num text-[10px] text-[var(--text-muted)]">
                        {m.updatedAt.slice(0, 10)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onUpdateMemory(m.id, { pinned: !m.pinned })}
                        title={m.pinned ? 'Unpin memory' : 'Pin memory'}
                        aria-label={m.pinned ? 'Unpin memory' : 'Pin memory'}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {m.pinned ? (
                          <PinOff className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingId(null) : startEdit(m))}
                        title="Edit memory"
                        aria-label="Edit memory"
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        {isEditing ? (
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(m.id)}
                        title="Delete memory"
                        aria-label="Delete memory"
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/10 hover:text-rose-500 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="mt-2.5 flex flex-col sm:flex-row gap-2">
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as DirectorMemoryCategory)}
                        aria-label="Edit memory category"
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                      >
                        {ALL_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {CATEGORY_LABELS[cat]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={editFact}
                        onChange={(e) => setEditFact(e.target.value)}
                        className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        onClick={() => saveEdit(m.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Save
                      </button>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs leading-relaxed text-[var(--text-primary)]">
                      {m.fact}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
