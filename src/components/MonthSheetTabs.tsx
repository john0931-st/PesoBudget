/**
 * @file MonthSheetTabs.tsx
 * @description Excel / Google Sheets style bottom tabs for switching between budget months in PesoBudget.
 *
 * Features:
 * - Per-tab 3-dots popup menu:
 *   1. Edit Name (Rename Sheet)
 *   2. Duplicate Sheet
 *   3. Arrange Tabs (opens reorder popup)
 *   4. Delete Sheet (with safe multi-sheet validation)
 * - Compact Arrange Sheets icon button in the dock when 2+ sheets exist.
 * - Convenient Arrange Sheet Tabs popup supporting drag-and-drop, mobile-friendly Up/Down arrows,
 *   and one-click Chronological Sort.
 * - Horizontal scrolling controls and quick "+ Add Sheet" button.
 */

import React, { useState, useRef, useEffect, useMemo } from 'react';
import { MonthData } from '../types/budget';
import { extractMonthKey } from '../utils/monthGrouping';
import {
  Plus,
  ChevronLeft,
  ChevronRight,
  Layers,
  MoreVertical,
  Edit2,
  Copy,
  Trash2,
  X,
  Check,
  AlertTriangle,
  BarChart3,
  History,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  GripVertical,
  CalendarClock,
} from 'lucide-react';

interface MonthSheetTabsProps {
  months: Record<string, MonthData>;
  activeMonthId: string;
  onSelectMonth: (monthId: string) => void;
  onAddNewMonth: () => void;
  onRenameMonth: (monthId: string, newName: string) => void;
  onDuplicateMonth: (monthId: string) => void;
  onDeleteMonth: (monthId: string) => void;
  onReorderMonths?: (orderedIds: string[]) => void;
  onOpenSummarySheet?: () => void;
  isSummaryActive?: boolean;
  onOpenChangeLog?: () => void;
  isChangeLogActive?: boolean;
  isTableActive?: boolean;
}

export const MonthSheetTabs: React.FC<MonthSheetTabsProps> = ({
  months,
  activeMonthId,
  onSelectMonth,
  onAddNewMonth,
  onRenameMonth,
  onDuplicateMonth,
  onDeleteMonth,
  onReorderMonths,
  onOpenSummarySheet,
  isSummaryActive,
  onOpenChangeLog,
  isChangeLogActive,
  isTableActive = true,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const monthTabRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const summaryTabRef = useRef<HTMLDivElement>(null);
  const changeLogTabRef = useRef<HTMLDivElement>(null);

  // Active popup target month ID
  const [menuTargetMonthId, setMenuTargetMonthId] = useState<string | null>(null);

  // Popup sub-state: 'menu' | 'editing_name' | 'confirm_delete'
  const [popupMode, setPopupMode] = useState<'menu' | 'editing_name' | 'confirm_delete'>('menu');
  const [renameInput, setRenameInput] = useState('');

  // Arrange Sheet Tabs popup state
  const [isArrangeOpen, setIsArrangeOpen] = useState(false);
  const [draftOrderIds, setDraftOrderIds] = useState<string[]>([]);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const monthList = useMemo(() => {
    return Object.values(months)
      .map((m, idx) => ({ m, idx }))
      .sort((a, b) => {
        const orderA = typeof a.m.sortOrder === 'number' ? a.m.sortOrder : a.idx;
        const orderB = typeof b.m.sortOrder === 'number' ? b.m.sortOrder : b.idx;
        if (orderA !== orderB) return orderA - orderB;
        return a.idx - b.idx;
      })
      .map((item) => item.m);
  }, [months]);

  const targetMonth = menuTargetMonthId ? months[menuTargetMonthId] : null;

  // Close popup when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (popupRef.current && !popupRef.current.contains(event.target as Node)) {
        setMenuTargetMonthId(null);
        setPopupMode('menu');
      }
    };
    if (menuTargetMonthId) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [menuTargetMonthId]);

  // Close popups on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuTargetMonthId(null);
        setPopupMode('menu');
        setIsArrangeOpen(false);
        setDraggedId(null);
        setDragOverId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      scrollRef.current.scrollBy({
        left: direction === 'left' ? -150 : 150,
        behavior: 'smooth',
      });
    }
  };

  // Ensure whichever tab is currently active stays inside the visible tab bar.
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const targetEl = isSummaryActive
      ? summaryTabRef.current
      : isChangeLogActive
        ? changeLogTabRef.current
        : isTableActive && activeMonthId
          ? monthTabRefs.current[activeMonthId] || null
          : null;

    if (!targetEl) return;

    const cRect = container.getBoundingClientRect();
    const eRect = targetEl.getBoundingClientRect();
    const padding = 8;

    if (eRect.left < cRect.left + padding) {
      container.scrollTo({
        left: Math.max(0, container.scrollLeft + (eRect.left - cRect.left) - padding),
        behavior: 'smooth',
      });
    } else if (eRect.right > cRect.right - padding) {
      container.scrollTo({
        left: container.scrollLeft + (eRect.right - cRect.right) + padding,
        behavior: 'smooth',
      });
    }
  }, [activeMonthId, isSummaryActive, isChangeLogActive, isTableActive]);

  /**
   * Opens the action popup for a sheet
   */
  const handleOpenSheetMenu = (monthId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    onSelectMonth(monthId);

    if (menuTargetMonthId === monthId) {
      setMenuTargetMonthId(null);
      setPopupMode('menu');
    } else {
      setMenuTargetMonthId(monthId);
      setPopupMode('menu');
      setRenameInput(months[monthId]?.name || '');
    }
  };

  const handleOpenArrangeModal = () => {
    setMenuTargetMonthId(null);
    setPopupMode('menu');
    setDraftOrderIds(monthList.map((m) => m.id));
    setDraggedId(null);
    setDragOverId(null);
    setIsArrangeOpen(true);
  };

  const handleMoveDraftItem = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= draftOrderIds.length || fromIndex === toIndex) return;
    setDraftOrderIds((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handleSortChronologically = () => {
    setDraftOrderIds((prev) => {
      return [...prev].sort((idA, idB) => {
        const mA = months[idA];
        const mB = months[idB];
        if (!mA || !mB) return 0;
        const kA = extractMonthKey(mA);
        const kB = extractMonthKey(mB);
        if (kA.year !== kB.year) return kA.year - kB.year;
        if (kA.monthIndex !== kB.monthIndex) return kA.monthIndex - kB.monthIndex;
        // Keep 15th/mid-month before 30th/end-of-month
        const nameA = (mA.name || '').toLowerCase();
        const nameB = (mB.name || '').toLowerCase();
        const isFirstA = /15|mid|cutoff\s*1|first/i.test(nameA);
        const isFirstB = /15|mid|cutoff\s*1|first/i.test(nameB);
        if (isFirstA !== isFirstB) return isFirstA ? -1 : 1;
        return nameA.localeCompare(nameB);
      });
    });
  };

  const handleSaveOrder = () => {
    if (onReorderMonths && draftOrderIds.length > 1) {
      onReorderMonths(draftOrderIds);
    }
    setIsArrangeOpen(false);
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleDropOnItem = (targetId: string) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }
    const fromIndex = draftOrderIds.indexOf(draggedId);
    const toIndex = draftOrderIds.indexOf(targetId);
    if (fromIndex !== -1 && toIndex !== -1) {
      handleMoveDraftItem(fromIndex, toIndex);
    }
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleStartRename = () => {
    if (targetMonth) {
      setRenameInput(targetMonth.name);
      setPopupMode('editing_name');
    }
  };

  const handleSaveRename = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (menuTargetMonthId && renameInput.trim()) {
      onRenameMonth(menuTargetMonthId, renameInput.trim());
      setMenuTargetMonthId(null);
      setPopupMode('menu');
    }
  };

  const handleDuplicate = () => {
    if (menuTargetMonthId) {
      onDuplicateMonth(menuTargetMonthId);
      setMenuTargetMonthId(null);
      setPopupMode('menu');
    }
  };

  const handleConfirmDelete = () => {
    if (menuTargetMonthId) {
      onDeleteMonth(menuTargetMonthId);
      setMenuTargetMonthId(null);
      setPopupMode('menu');
    }
  };

  const canReorder = Boolean(onReorderMonths) && monthList.length > 1;
  const orderChanged = useMemo(() => {
    const originalIds = monthList.map((m) => m.id);
    return (
      originalIds.length === draftOrderIds.length &&
      originalIds.some((id, idx) => id !== draftOrderIds[idx])
    );
  }, [monthList, draftOrderIds]);

  return (
    <div className="relative w-full mx-auto">
      {/* Interactive Sheet Action Popup Anchor */}
      {menuTargetMonthId && targetMonth && (
        <div
          ref={popupRef}
          className="absolute bottom-14 z-40 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-3.5 w-68 lg:w-76 text-xs lg:text-sm font-sans animate-in fade-in zoom-in-95 duration-150"
          style={{ left: '50%', transform: 'translateX(-50%)' }}
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5 min-w-0">
              <Layers className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-bold text-slate-900 dark:text-slate-100 truncate">{targetMonth.name}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setMenuTargetMonthId(null);
                setPopupMode('menu');
              }}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Close sheet menu"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* MODE 1: DEFAULT MENU OPTIONS */}
          {popupMode === 'menu' && (
            <div className="space-y-1">
              {/* Option 1: Edit Name */}
              <button
                type="button"
                onClick={handleStartRename}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 font-medium transition-colors cursor-pointer text-left"
              >
                <Edit2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>Edit Name (Rename Sheet)</span>
              </button>

              {/* Option 2: Duplicate Sheet */}
              <button
                type="button"
                onClick={handleDuplicate}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 font-medium transition-colors cursor-pointer text-left"
              >
                <Copy className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Duplicate Sheet</span>
              </button>

              {/* Option 3: Arrange Tabs */}
              {onReorderMonths && (
                <button
                  type="button"
                  onClick={handleOpenArrangeModal}
                  disabled={monthList.length <= 1}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl font-medium transition-colors text-left ${
                    monthList.length <= 1
                      ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                      : 'text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer'
                  }`}
                  title={monthList.length <= 1 ? 'Add another sheet to arrange tabs' : 'Arrange tab order'}
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Arrange Tabs</span>
                  {monthList.length <= 1 && (
                    <span className="text-[10px] lg:text-xs text-slate-400 dark:text-slate-500 ml-auto">(Need 2+)</span>
                  )}
                </button>
              )}

              {/* Option 4: Delete Sheet */}
              <button
                type="button"
                onClick={() => setPopupMode('confirm_delete')}
                disabled={monthList.length <= 1}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl font-medium transition-colors text-left ${
                  monthList.length <= 1
                    ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                    : 'text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer'
                }`}
                title={monthList.length <= 1 ? 'Cannot delete the only sheet' : 'Delete sheet'}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Sheet</span>
                {monthList.length <= 1 && (
                  <span className="text-[10px] lg:text-xs text-slate-400 dark:text-slate-500 ml-auto">(Only 1)</span>
                )}
              </button>
            </div>
          )}

          {/* MODE 2: EDIT NAME / RENAME INLINE */}
          {popupMode === 'editing_name' && (
            <form onSubmit={handleSaveRename} className="space-y-2.5 pt-1">
              <div>
                <label className="block text-[11px] lg:text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  New Sheet Name:
                </label>
                <input
                  type="text"
                  autoFocus
                  value={renameInput}
                  onChange={(e) => setRenameInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:border-slate-900 dark:focus:border-emerald-500 rounded-lg text-xs lg:text-sm font-semibold focus:outline-none"
                  placeholder="e.g. November 2026"
                />
              </div>

              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setPopupMode('menu')}
                  className="px-2.5 py-1 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 text-[11px] lg:text-xs rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!renameInput.trim()}
                  className="inline-flex items-center gap-1 px-3 py-1 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white rounded-lg text-[11px] lg:text-xs font-semibold cursor-pointer shadow-xs"
                >
                  <Check className="w-3 h-3" />
                  <span>Save</span>
                </button>
              </div>
            </form>
          )}

          {/* MODE 3: CONFIRM DELETE */}
          {popupMode === 'confirm_delete' && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-start gap-2 text-rose-700 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 p-2 rounded-lg border border-rose-200 dark:border-rose-800">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="text-[11px] lg:text-xs leading-tight">
                  Are you sure you want to delete <strong>{targetMonth.name}</strong>? This action cannot be undone.
                </span>
              </div>

              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setPopupMode('menu')}
                  className="px-2.5 py-1 text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 text-[11px] lg:text-xs rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  className="inline-flex items-center gap-1 px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] lg:text-xs font-semibold cursor-pointer shadow-xs"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Arrange Sheet Tabs Popup Modal */}
      {isArrangeOpen && (
        <div
          className="pb-modal-backdrop z-[95] flex items-center justify-center bg-slate-950/65 backdrop-blur-xs p-3 sm:p-4 animate-in fade-in duration-150"
          onClick={() => {
            setIsArrangeOpen(false);
            setDraggedId(null);
            setDragOverId(null);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Arrange Sheet Tabs"
            className="pb-modal-card w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh] animate-in zoom-in-95 duration-150 font-sans"
          >
            {/* Modal Header */}
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <ArrowUpDown className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 leading-tight truncate">
                    Arrange Sheet Tabs
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Drag items or use the arrows to reorder tabs
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsArrangeOpen(false);
                  setDraggedId(null);
                  setDragOverId(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                aria-label="Close arrange tabs popup"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Utility Action Row */}
            <div className="px-4 py-2 bg-slate-50/80 dark:bg-slate-950/50 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {draftOrderIds.length} sheet{draftOrderIds.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={handleSortChronologically}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                title="Sort tabs chronologically by month and cutoff"
              >
                <CalendarClock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Sort by Date</span>
              </button>
            </div>

            {/* Reorderable List */}
            <div className="flex-1 overflow-y-auto p-3 space-y-1.5 min-h-0">
              {draftOrderIds.map((id, idx) => {
                const sheet = months[id];
                if (!sheet) return null;
                const isFirst = idx === 0;
                const isLast = idx === draftOrderIds.length - 1;
                const isActiveSheet = id === activeMonthId;
                const isDragged = draggedId === id;
                const isOver = dragOverId === id && draggedId !== id;

                return (
                  <div
                    key={id}
                    draggable
                    onDragStart={() => setDraggedId(id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverId !== id) setDragOverId(id);
                    }}
                    onDragLeave={() => {
                      if (dragOverId === id) setDragOverId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOnItem(id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                    }}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border transition-all select-none ${
                      isDragged
                        ? 'opacity-50 scale-[0.98] bg-slate-100 dark:bg-slate-800 border-amber-400 dark:border-amber-500'
                        : isOver
                          ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-500 dark:border-amber-400 ring-1 ring-amber-400/50'
                          : isActiveSheet
                            ? 'bg-orange-50/70 dark:bg-orange-950/25 border-orange-300 dark:border-orange-700/70'
                            : 'bg-slate-50/80 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                    }`}
                  >
                    {/* Drag Handle */}
                    <span
                      className="text-slate-400 dark:text-slate-500 cursor-grab active:cursor-grabbing shrink-0"
                      title="Drag to reorder"
                    >
                      <GripVertical className="w-4 h-4" />
                    </span>

                    {/* Position Badge */}
                    <span className="w-5 h-5 rounded-md bg-slate-200/90 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10.5px] font-mono font-bold inline-flex items-center justify-center shrink-0">
                      {idx + 1}
                    </span>

                    {/* Sheet Name */}
                    <span className="flex-1 min-w-0 truncate text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {sheet.name}
                    </span>

                    {isActiveSheet && (
                      <span className="text-[10px] font-bold uppercase tracking-wide text-orange-700 dark:text-orange-300 bg-orange-100 dark:bg-orange-900/40 px-1.5 py-0.5 rounded shrink-0">
                        Active
                      </span>
                    )}

                    {/* Mobile-Friendly Up / Down Controls */}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleMoveDraftItem(idx, idx - 1)}
                        disabled={isFirst}
                        className={`w-7 h-7 rounded-lg inline-flex items-center justify-center border transition-colors ${
                          isFirst
                            ? 'text-slate-300 dark:text-slate-600 border-slate-200/60 dark:border-slate-800 cursor-not-allowed'
                            : 'text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer'
                        }`}
                        title="Move up"
                        aria-label={`Move ${sheet.name} up`}
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleMoveDraftItem(idx, idx + 1)}
                        disabled={isLast}
                        className={`w-7 h-7 rounded-lg inline-flex items-center justify-center border transition-colors ${
                          isLast
                            ? 'text-slate-300 dark:text-slate-600 border-slate-200/60 dark:border-slate-800 cursor-not-allowed'
                            : 'text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer'
                        }`}
                        title="Move down"
                        aria-label={`Move ${sheet.name} down`}
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Modal Footer */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/70 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsArrangeOpen(false);
                  setDraggedId(null);
                  setDragOverId(null);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveOrder}
                disabled={!orderChanged}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-bold shadow-xs transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Save Order</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Modern Sheet Dock Container */}
      <div
        data-coach-target="coach-sheet-bottom-tabs"
        className="w-full mt-0 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border border-slate-200/90 dark:border-slate-800 rounded-2xl shadow-xs p-1 select-none text-xs sm:text-[13px] lg:text-sm font-sans transition-colors"
      >
        <div className="flex items-center gap-1.5">
          {/* Scroll controls (left) */}
          <button
            type="button"
            onClick={() => scroll('left')}
            className="w-7 h-7 lg:w-8 lg:h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="Scroll left"
            aria-label="Scroll tabs left"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          {/* Sheet Pills List */}
          <div
            ref={scrollRef}
            className="flex-1 flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-scroll-contain-x scroll-smooth py-0.5 px-0.5"
            style={{ scrollbarWidth: 'none' }}
          >
            {monthList.map((m) => {
              const isActive = Boolean(isTableActive) && m.id === activeMonthId;
              const isMenuOpen = menuTargetMonthId === m.id;

              return (
                <div
                  key={m.id}
                  ref={(el) => {
                    if (el) {
                      monthTabRefs.current[m.id] = el;
                    } else {
                      delete monthTabRefs.current[m.id];
                    }
                  }}
                  onClick={() => {
                    onSelectMonth(m.id);
                    if (menuTargetMonthId && menuTargetMonthId !== m.id) {
                      setMenuTargetMonthId(null);
                      setPopupMode('menu');
                    }
                  }}
                  className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs sm:text-[13px] lg:text-sm transition-all shrink-0 cursor-pointer border ${
                    isActive
                      ? 'bg-orange-500/12 dark:bg-orange-500/20 text-orange-800 dark:text-orange-300 hover:bg-orange-500/18 dark:hover:bg-orange-500/25 font-bold border-orange-500/80 dark:border-orange-400/80 shadow-2xs'
                      : 'bg-slate-100/90 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white font-medium border-slate-200/80 dark:border-slate-700'
                  } ${isMenuOpen ? 'ring-2 ring-orange-400 dark:ring-orange-300' : ''}`}
                  title={`Switch to ${m.name}`}
                >
                  {isActive ? (
                    <span className="w-3.5 h-3.5 inline-flex items-center justify-center shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-600 dark:bg-orange-400 inline-block animate-pulse" />
                    </span>
                  ) : (
                    <Layers className="w-3.5 h-3.5 text-slate-400 dark:text-slate-400 group-hover:text-slate-600 dark:group-hover:text-slate-200 shrink-0" />
                  )}
                  <span className="whitespace-nowrap font-semibold tracking-tight">{m.name}</span>

                  {/* 3-dots action button sized cleanly so tab height matches Summary & Change Log */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenSheetMenu(m.id, e);
                    }}
                    className={`p-0.5 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer -mr-1 ${
                      isActive
                        ? 'text-orange-700 dark:text-orange-300 hover:text-orange-900 dark:hover:text-orange-100 hover:bg-orange-500/20 dark:hover:bg-orange-500/30'
                        : 'text-slate-400 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-300/60 dark:hover:bg-slate-600/60'
                    }`}
                    title="Sheet options: Rename, Duplicate, Arrange Tabs, Delete"
                  >
                    <MoreVertical className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}

            {/* Dedicated Summary Sheet Tab */}
            <div
              ref={summaryTabRef}
              onClick={() => {
                if (onOpenSummarySheet) onOpenSummarySheet();
              }}
              className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs sm:text-[13px] lg:text-sm transition-all shrink-0 cursor-pointer border ${
                isSummaryActive
                  ? 'bg-emerald-700 dark:bg-emerald-600 text-white font-bold border-emerald-700 dark:border-emerald-500 shadow-xs'
                  : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 font-semibold border-emerald-200/80 dark:border-emerald-800'
              }`}
              title="Open Summary Sheet & Graphs"
            >
              <BarChart3 className="w-3.5 h-3.5 shrink-0" />
              <span className="whitespace-nowrap">Summary & Graphs</span>
            </div>

            {/* Dedicated Change Log Sheet Tab */}
            <div
              ref={changeLogTabRef}
              onClick={() => {
                if (onOpenChangeLog) onOpenChangeLog();
              }}
              className={`group flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs sm:text-[13px] lg:text-sm transition-all shrink-0 cursor-pointer border ${
                isChangeLogActive
                  ? 'bg-blue-700 dark:bg-blue-600 text-white font-bold border-blue-700 dark:border-blue-500 shadow-xs'
                  : 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 font-semibold border-blue-200/80 dark:border-blue-800'
              }`}
              title="Open Audit Change Log Sheet"
            >
              <History className="w-3.5 h-3.5 shrink-0" />
              <span className="whitespace-nowrap">Change Log</span>
            </div>

            {/* Plus Button to Add New Sheet */}
            <button
              type="button"
              onClick={onAddNewMonth}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white border border-dashed border-slate-300 dark:border-slate-600 font-semibold text-xs sm:text-[13px] lg:text-sm transition-colors cursor-pointer shrink-0"
              title="Add new sheet"
            >
              <Plus className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
              <span className="hidden sm:inline">Add Sheet</span>
            </button>
          </div>

          {/* Quick Arrange Tabs Icon Button */}
          {canReorder && (
            <button
              type="button"
              onClick={handleOpenArrangeModal}
              className="w-7 h-7 lg:w-8 lg:h-8 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-950/50 text-slate-500 dark:text-slate-400 hover:text-amber-700 dark:hover:text-amber-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              title="Arrange sheet tabs"
              aria-label="Arrange sheet tabs"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Scroll controls (right) */}
          <button
            type="button"
            onClick={() => scroll('right')}
            className="w-7 h-7 lg:w-8 lg:h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 flex items-center justify-center transition-colors cursor-pointer shrink-0"
            title="Scroll right"
            aria-label="Scroll tabs right"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
