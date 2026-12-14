import { useMemo, useState } from 'react';
import { Brain, Flag, MessageSquare, Search, ShieldCheck } from 'lucide-react';
import type { CoachIntelSnapshot, SportId } from '../types/sztab';
import { SPORT_IDS, getSportMeta } from './sportMeta';

interface CoachIntelFeedProps {
  intel: CoachIntelSnapshot;
}

export function CoachIntelFeed({ intel }: CoachIntelFeedProps) {
  const [appFilter, setAppFilter] = useState<SportId | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const query = search.trim().toLowerCase();

  const categories = useMemo(() => {
    const set = new Set<string>();
    intel.peerNotes.forEach((n) => set.add(n.category));
    intel.memories.forEach((m) => set.add(m.category));
    return Array.from(set).sort();
  }, [intel]);

  const filteredNotes = useMemo(
    () =>
      intel.peerNotes.filter((n) => {
        if (appFilter !== 'all' && n.fromApp !== appFilter && n.toApp !== appFilter) {
          return false;
        }
        if (categoryFilter !== 'all' && n.category !== categoryFilter) {
          return false;
        }
        if (query && !`${n.message} ${n.category} ${n.fromApp} ${n.toApp}`.toLowerCase().includes(query)) {
          return false;
        }
        return true;
      }),
    [intel.peerNotes, appFilter, categoryFilter, query],
  );

  const filteredMemories = useMemo(
    () =>
      intel.memories.filter((m) => {
        if (appFilter !== 'all' && m.sourceApp !== appFilter) return false;
        if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
        if (query && !`${m.fact} ${m.category} ${m.sourceApp}`.toLowerCase().includes(query)) {
          return false;
        }
        return true;
      }),
    [intel.memories, appFilter, categoryFilter, query],
  );

  const filteredRules = useMemo(
    () =>
      intel.standingRules.filter((r) => {
        if (appFilter !== 'all' && r.sourceApp !== appFilter) return false;
        if (query && !r.rule.toLowerCase().includes(query)) return false;
        return true;
      }),
    [intel.standingRules, appFilter, query],
  );

  const filteredGoals = useMemo(
    () =>
      intel.goals.filter((g) => {
        if (appFilter !== 'all' && g.sourceApp !== appFilter) return false;
        if (query && !`${g.title} ${g.details ?? ''}`.toLowerCase().includes(query)) return false;
        return true;
      }),
    [intel.goals, appFilter, query],
  );

  return (
    <div className="space-y-6">
      {/* Filter Bar */}
      <section className="sztab-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAppFilter('all')}
            className={`rounded-lg px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
              appFilter === 'all'
                ? 'bg-[var(--accent-command)] text-[var(--text-inverse)] border-transparent'
                : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            All Apps
          </button>
          {SPORT_IDS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => setAppFilter(sp)}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
                appFilter === sp
                  ? getSportMeta(sp).badgeClass
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              {getSportMeta(sp).name}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
          >
            <option value="all">All Categories</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-2 text-[var(--text-muted)]" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search notes, rules, memories..."
              className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface-elevated)] pl-8 pr-3 py-1 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>
      </section>

      {/* Cross-Program Coach Notes */}
      <section className="sztab-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              Cross-Program Coach Notes (Read-Only)
            </h2>
          </div>
          <span className="text-xs text-[var(--text-muted)]">{filteredNotes.length} note(s)</span>
        </div>

        {filteredNotes.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">No matching peer coach notes.</p>
        ) : (
          <div className="space-y-2.5">
            {filteredNotes.map((note) => (
              <div
                key={note.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3.5 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded border px-1.5 py-0.5 font-semibold ${getSportMeta(note.fromApp).badgeClass}`}>
                      {note.fromApp}
                    </span>
                    <span className="text-[var(--text-muted)]">→</span>
                    <span className="rounded border border-[var(--border-subtle)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                      {note.toApp}
                    </span>
                    <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      {note.category}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono-num uppercase font-bold text-[var(--text-muted)]">
                      {note.priority}
                    </span>
                    {note.acknowledgedAt && (
                      <span className="text-emerald-600 dark:text-emerald-400">Acknowledged</span>
                    )}
                  </div>
                </div>
                <p className="text-xs text-[var(--text-primary)]">{note.message}</p>
                {note.context && Object.keys(note.context).length > 0 && (
                  <pre className="rounded-lg bg-[var(--bg-surface-muted)] p-2 text-[10px] font-mono text-[var(--text-secondary)] overflow-x-auto">
                    {JSON.stringify(note.context, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Goals & Standing Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="sztab-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Flag className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">Active Goals</h2>
          </div>
          {filteredGoals.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">No active goals found.</p>
          ) : (
            <div className="space-y-2">
              {filteredGoals.map((g, i) => (
                <div
                  key={`${g.sourceApp}-${i}`}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${getSportMeta(g.sourceApp).badgeClass}`}>
                      {getSportMeta(g.sourceApp).name}
                    </span>
                    {g.targetDate && (
                      <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                        Target {g.targetDate}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs font-semibold text-[var(--text-primary)]">{g.title}</div>
                  {g.details && <div className="text-[11px] text-[var(--text-secondary)]">{g.details}</div>}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="sztab-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">Standing Rules</h2>
          </div>
          {filteredRules.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">No standing rules found.</p>
          ) : (
            <div className="space-y-2">
              {filteredRules.map((r) => (
                <div
                  key={r.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 flex items-start gap-2.5"
                >
                  <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${getSportMeta(r.sourceApp).badgeClass}`}>
                    {getSportMeta(r.sourceApp).shortName}
                  </span>
                  <span className="text-xs text-[var(--text-primary)]">{r.rule}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Coach & Athlete Memories */}
      <section className="sztab-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-[var(--accent-command)]" aria-hidden="true" />
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              Coach &amp; Athlete Memories
            </h2>
          </div>
          <span className="text-xs text-[var(--text-muted)]">{filteredMemories.length} item(s)</span>
        </div>

        {filteredMemories.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">No matching memories.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {filteredMemories.map((m) => (
              <div
                key={m.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-elevated)] p-3 space-y-1"
              >
                <div className="flex items-center justify-between text-[10px]">
                  <span className={`rounded border px-1.5 py-0.5 font-semibold ${getSportMeta(m.sourceApp).badgeClass}`}>
                    {getSportMeta(m.sourceApp).name}
                  </span>
                  <span className="rounded bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                    {m.category}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-primary)]">{m.fact}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
