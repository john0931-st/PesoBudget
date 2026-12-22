/**
 * @file ReleaseHistoryModal.tsx
 * @description Displays the complete PesoBudget release history separated by version
 * and release date, starting from the earliest recorded version by default.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Calendar,
  Check,
  History,
  Search,
  Tag,
  X,
} from 'lucide-react';
import releaseNotesFallback from '../data/releaseNotes.json';
import type { ReleaseNoteEntry } from './UpdateChangesModal';

interface ReleaseHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type SortDirection = 'oldest' | 'newest';

function parseVersionParts(version: string): number[] {
  return String(version || '0')
    .replace(/^v/i, '')
    .split('.')
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function getReleaseTimestamp(entry: ReleaseNoteEntry): number {
  if (entry.buildTime) {
    const parsed = Date.parse(entry.buildTime);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (entry.date) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
      ? `${entry.date}T00:00:00Z`
      : entry.date;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function formatReleaseDate(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').trim());
  if (!match) return dateStr;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month, day));
  if (Number.isNaN(utcDate.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utcDate);
}

function collectAllReleases(): ReleaseNoteEntry[] {
  const sources: ReleaseNoteEntry[][] = [];

  try {
    if (
      typeof window !== 'undefined' &&
      Array.isArray(window.__PESOBUDGET_LIVE_RELEASES__) &&
      window.__PESOBUDGET_LIVE_RELEASES__.length > 0
    ) {
      sources.push(window.__PESOBUDGET_LIVE_RELEASES__ as ReleaseNoteEntry[]);
    }
  } catch {
    // ignore window access errors
  }

  try {
    if (
      typeof __PESOBUDGET_RELEASE_HISTORY__ !== 'undefined' &&
      Array.isArray(__PESOBUDGET_RELEASE_HISTORY__) &&
      __PESOBUDGET_RELEASE_HISTORY__.length > 0
    ) {
      sources.push(__PESOBUDGET_RELEASE_HISTORY__ as ReleaseNoteEntry[]);
    }
  } catch {
    // ignore build-time global errors
  }

  if (Array.isArray(releaseNotesFallback) && releaseNotesFallback.length > 0) {
    sources.push(releaseNotesFallback as ReleaseNoteEntry[]);
  }

  const seenBuildIds = new Set<string>();
  const seenVersionDates = new Set<string>();
  const seenVersions = new Set<string>();
  const deduped: ReleaseNoteEntry[] = [];

  for (const list of sources) {
    for (const item of list) {
      if (!item || !item.version) continue;
      const normVersion = String(item.version).replace(/^v/i, '').trim();
      const normDate = String(item.date || '').trim();
      const buildId = item.buildId?.trim();

      if (buildId) {
        if (seenBuildIds.has(buildId)) continue;
      } else {
        // Skip fallback entries when the same version is already represented with richer metadata
        if (seenVersions.has(normVersion)) continue;
        if (seenVersionDates.has(`${normVersion}|${normDate}`)) continue;
      }

      if (buildId) seenBuildIds.add(buildId);
      seenVersionDates.add(`${normVersion}|${normDate}`);
      seenVersions.add(normVersion);

      deduped.push({
        ...item,
        version: normVersion,
        date: normDate,
        title: String(item.title || `Version ${normVersion}`).trim(),
        changes: Array.isArray(item.changes)
          ? item.changes.filter((c) => typeof c === 'string' && c.trim().length > 0)
          : [],
      });
    }
  }

  // Canonical chronological order: oldest (beginning) -> newest (latest)
  deduped.sort((a, b) => {
    const versionDiff = compareVersions(a.version, b.version);
    const timeDiff = getReleaseTimestamp(a) - getReleaseTimestamp(b);
    if (timeDiff !== 0) return timeDiff;
    return versionDiff;
  });

  return deduped;
}

export const ReleaseHistoryModal: React.FC<ReleaseHistoryModalProps> = ({
  isOpen,
  onClose,
}) => {
  const [sortOrder, setSortOrder] = useState<SortDirection>('oldest');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setSortOrder('oldest');
    setSearchQuery('');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  const chronologicalReleases = useMemo(
    () => (isOpen ? collectAllReleases() : []),
    [isOpen]
  );

  const earliestKey = useMemo(() => {
    const first = chronologicalReleases[0];
    return first ? first.buildId || `${first.version}|${first.date}` : '';
  }, [chronologicalReleases]);

  const latestKey = useMemo(() => {
    const last = chronologicalReleases[chronologicalReleases.length - 1];
    return last ? last.buildId || `${last.version}|${last.date}` : '';
  }, [chronologicalReleases]);

  const filteredAndOrderedReleases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = q
      ? chronologicalReleases.filter((entry) => {
          const haystack = [
            `v${entry.version}`,
            entry.date,
            formatReleaseDate(entry.date),
            entry.timeLabel || '',
            entry.title,
            ...entry.changes,
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        })
      : chronologicalReleases;

    return sortOrder === 'oldest' ? base : [...base].reverse();
  }, [chronologicalReleases, searchQuery, sortOrder]);

  if (!isOpen) return null;

  const firstRelease = chronologicalReleases[0];
  const lastRelease = chronologicalReleases[chronologicalReleases.length - 1];

  return (
    <div
      className="pb-modal-backdrop z-[70] flex items-center justify-center bg-slate-950/70 dark:bg-slate-950/85 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="release-history-modal-title"
    >
      <div
        className="pb-modal-card bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 w-full max-w-2xl lg:max-w-3xl max-h-[88dvh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-100 dark:bg-sky-950/70 border border-sky-200 dark:border-sky-800 text-sky-700 dark:text-sky-400 flex items-center justify-center shrink-0">
              <History className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="release-history-modal-title"
                className="text-base lg:text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight leading-snug"
              >
                All Release Changes
              </h2>
              <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {chronologicalReleases.length > 0 && firstRelease && lastRelease ? (
                  <>
                    <span className="font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                      {chronologicalReleases.length}{' '}
                      {chronologicalReleases.length === 1 ? 'release' : 'releases'}
                    </span>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      v{firstRelease.version} ({formatReleaseDate(firstRelease.date)})
                    </span>
                    <span className="mx-1" aria-hidden="true">→</span>
                    <span className="font-mono tabular-nums">
                      v{lastRelease.version} ({formatReleaseDate(lastRelease.date)})
                    </span>
                  </>
                ) : (
                  'Version-by-version changelog with release dates'
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            title="Close release history"
            aria-label="Close release history"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search & Order Toolbar */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center gap-2.5 shrink-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search version, date, or change..."
              aria-label="Search release history"
              className="w-full pl-8 pr-8 py-1.5 text-xs lg:text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              setSortOrder((prev) => (prev === 'oldest' ? 'newest' : 'oldest'))
            }
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
            title="Toggle chronological order"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
            <span>
              {sortOrder === 'oldest' ? 'Oldest First' : 'Newest First'}
            </span>
          </button>
        </div>

        {/* Scrollable Version Timeline */}
        <div className="p-5 overflow-y-auto overscroll-contain flex-1 min-h-0">
          {filteredAndOrderedReleases.length === 0 ? (
            <div className="py-10 text-center space-y-2.5">
              <p className="text-xs lg:text-sm text-slate-500 dark:text-slate-400">
                {searchQuery.trim()
                  ? `No release notes matched "${searchQuery.trim()}".`
                  : 'No release history entries are available yet.'}
              </p>
              {searchQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition-colors"
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <div className="relative space-y-4">
              {filteredAndOrderedReleases.map((entry, idx) => {
                const entryKey = entry.buildId || `${entry.version}|${entry.date}`;
                const isLatest = entryKey === latestKey;
                const isEarliest = entryKey === earliestKey;
                const showConnector = idx < filteredAndOrderedReleases.length - 1;

                return (
                  <article
                    key={entryKey}
                    className="relative pl-6"
                  >
                    {/* Vertical timeline connector */}
                    {showConnector && (
                      <span
                        aria-hidden="true"
                        className="absolute left-[7px] top-5 -bottom-4 w-px bg-slate-200 dark:bg-slate-700"
                      />
                    )}
                    {/* Timeline dot */}
                    <span
                      aria-hidden="true"
                      className={`absolute left-0 top-3.5 w-[15px] h-[15px] rounded-full border-2 flex items-center justify-center ${
                        isLatest
                          ? 'bg-emerald-500 border-emerald-200 dark:border-emerald-900'
                          : isEarliest
                            ? 'bg-sky-500 border-sky-200 dark:border-sky-900'
                            : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                      }`}
                    />

                    <div
                      className={`rounded-xl border p-4 space-y-3 transition-colors ${
                        isLatest
                          ? 'border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/40 dark:bg-emerald-950/20'
                          : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/60 dark:bg-slate-800/40'
                      }`}
                    >
                      {/* Version & Date Release Header */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80 dark:border-slate-700/70">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md font-mono text-xs font-extrabold tabular-nums border ${
                              isLatest
                                ? 'bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                                : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-300 dark:border-slate-600'
                            }`}
                          >
                            <Tag className="w-3 h-3 shrink-0" />
                            <span>v{entry.version}</span>
                          </span>

                          {isLatest && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-emerald-600 text-white">
                              Latest
                            </span>
                          )}
                          {isEarliest && !isLatest && (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-sky-600 text-white">
                              Initial
                            </span>
                          )}
                        </div>

                        <div className="inline-flex items-center gap-1.5 text-[11px] lg:text-xs text-slate-600 dark:text-slate-300 font-medium tabular-nums">
                          <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{formatReleaseDate(entry.date)}</span>
                          {entry.timeLabel && (
                            <>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="text-slate-500 dark:text-slate-400">
                                {entry.timeLabel}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Title */}
                      <h3 className="text-sm lg:text-[15px] font-bold text-slate-900 dark:text-slate-100 leading-snug">
                        {entry.title}
                      </h3>

                      {/* Changes List */}
                      {entry.changes.length > 0 && (
                        <ul className="space-y-1.5">
                          {entry.changes.map((changeText, cIdx) => (
                            <li
                              key={cIdx}
                              className="flex items-start gap-2 text-xs lg:text-[13px] text-slate-700 dark:text-slate-200 leading-relaxed"
                            >
                              <span className="w-4 h-4 rounded bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                                <Check className="w-2.5 h-2.5" />
                              </span>
                              <span>{changeText}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            Showing {filteredAndOrderedReleases.length} of {chronologicalReleases.length}{' '}
            {chronologicalReleases.length === 1 ? 'version' : 'versions'}
            {' · '}
            {sortOrder === 'oldest' ? 'Beginning to Latest' : 'Latest to Beginning'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs lg:text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
