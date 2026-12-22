/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  MonthData,
  RowId,
  CellColumn,
  CustomColumnDef,
  CustomColumnType,
  ActiveTab,
  SalaryBreakdown,
  BudgetRowState,
  UserSecurityProfile,
  TopToastItem,
} from './types/budget';
import {
  loadSavedMonths,
  saveAllMonths,
  getActiveMonthId,
  setActiveMonthId,
  createDefaultMonth,
  createPairedDefaultMonths,
  createPairedBlankMonths,
  createEmptyDefaultMonth,
  isSharedPublicDeployment,
  getDefaultTableTitle,
  ROW_CONFIG,
  INITIAL_ROW_ORDER,
} from './utils/storage';
import {
  recalculateMonthData,
  recalculateWorkbookMonths,
  normalizeMonthsTabOrder,
} from './utils/computation';
import { evaluateFormulaInput } from './utils/formula';
import { exportMonthToExcel } from './utils/excelService';
import { formatCurrency, SUPPORTED_CURRENCIES } from './utils/currency';
import { useCurrency } from './hooks/useCurrency';
import { extractMonthKey } from './utils/monthGrouping';
import {
  getSecurityProfile,
  saveSecurityProfile,
  getCloudBackups,
  createGoogleCloudBackup,
} from './services/securityService';
import {
  fetchSheetsFromFirestore,
  fetchUserAccessProfile,
  isDeveloperAdminEmail,
  isEmailOtpVerifiedLocally,
  isOtpChallengeActive,
} from './services/firebaseSyncService';
import { auth, setGoogleOAuthAccessToken } from './firebase';
import { onAuthStateChanged, type User } from 'firebase/auth';

import { TopNav, SaveSyncActivity } from './components/TopNav';
import { BudgetTable } from './components/BudgetTable';
import { MonthSheetTabs } from './components/MonthSheetTabs';
import { DataVisualization } from './components/DataVisualization';
import { CellNotePopover } from './components/CellNotePopover';
import { SalaryConfigModal } from './components/SalaryConfigModal';
import { NewMonthModal } from './components/NewMonthModal';
import { ImportExportModal } from './components/ImportExportModal';
import { SettingsModal } from './components/SettingsModal';
import { SyncOfflineModal } from './components/SyncOfflineModal';
import { ChangeLogSheet } from './components/ChangeLogSheet';
import { TopToastContainer } from './components/TopToastContainer';
import {
  OnboardingTourModal,
  hasCompletedOnboardingTour,
} from './components/OnboardingTourModal';
import {
  FeatureCoachTutorial,
  CoachScopeKey,
  hasCompletedCoachScope,
  resetAllTabCoachTutorials,
} from './components/FeatureCoachTutorial';
import { AdminModal } from './components/AdminModal';
import { addChangeLog, replaceChangeLogs } from './utils/changeLogService';
import { useAutoBackup } from './hooks/useAutoBackup';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { usePublicLinkMonitor } from './hooks/usePublicLinkMonitor';
import { addOfflineChange, replaceOfflineChanges } from './utils/offlineQueue';
import {
  isFolderAutoSyncArmed,
  writeSnapshotToConnectedFolder,
  type LoadedFolderDatabase,
} from './utils/localFolderDb';
import { downloadBudgetPdf, printBudgetDirectly } from './utils/printService';
import {
  getEffectiveColumnOrderForMonth,
  getEffectiveRowMergeRanges,
  findMergeRangeCoveringColumn,
  isMonthlyKinsenasMerged,
  mergeRowColumns,
  unmergeRowCells,
} from './utils/cellMerge';
import { getStoredTheme, toggleStoredTheme, ThemeMode } from './utils/theme';
import {
  CellClipboardPayload,
  CellCoord,
  CellSelectionRange,
  applyCellClipboardPaste,
} from './utils/cellClipboard';
import { UpdateChangesModal, ReleaseNoteEntry } from './components/UpdateChangesModal';
import { ActionMessageModal, ActionMessageVariant } from './components/ActionMessageModal';
import releaseNotesData from './data/releaseNotes.json';
import { PLATFORM_SHORTCUTS } from './utils/platform';

import {
  Calendar,
  HelpCircle,
  ArrowUpDown,
  FileSpreadsheet,
  ShieldCheck,
  Cloud,
  Settings,
  ChevronDown,
  Plus,
  Layers,
  Check,
  AlertCircle,
  Trash2,
  Globe,
  Sparkles,
} from 'lucide-react';

const SEEN_RELEASE_BUILD_KEY = 'pesobudget_seen_build_id_v1';
const CURRENT_BUILD_ID =
  typeof __PESOBUDGET_BUILD_ID__ !== 'undefined' ? __PESOBUDGET_BUILD_ID__ : 'dev-local';
const RELEASE_NOTES: ReleaseNoteEntry[] =
  typeof __PESOBUDGET_RELEASE_HISTORY__ !== 'undefined' &&
  Array.isArray(__PESOBUDGET_RELEASE_HISTORY__) &&
  __PESOBUDGET_RELEASE_HISTORY__.length > 0
    ? (__PESOBUDGET_RELEASE_HISTORY__ as ReleaseNoteEntry[])
    : Array.isArray(releaseNotesData)
    ? (releaseNotesData as ReleaseNoteEntry[])
    : [];
const LATEST_RELEASE: ReleaseNoteEntry = RELEASE_NOTES[0] || {
  version: '1.0.0',
  date: new Date().toISOString().slice(0, 10),
  title: 'Application Update',
  changes: ['Updated features and improvements.'],
};

// Locked attribution constant: read-only, non-configurable, and non-editable in UI.
const LOCKED_AUTHOR_FOOTER: Readonly<{ text: string }> = (() => {
  const obj = {} as { text: string };
  Object.defineProperty(obj, 'text', {
    value: 'Developed by John Archie Padrigo with Google AI Studio © 2026',
    writable: false,
    enumerable: true,
    configurable: false,
  });
  return Object.freeze(obj);
})();

export default function App() {
  const { currencyCode, currency, setCurrency } = useCurrency();
  const [months, setMonths] = useState<Record<string, MonthData>>(() => loadSavedMonths());
  const [activeMonthId, setActiveMonthIdState] = useState<string>(() => getActiveMonthId());
  const [activeTab, setActiveTab] = useState<ActiveTab>('sheet');
  const [theme, setTheme] = useState<ThemeMode>(() => getStoredTheme());

  const [updateNoticeState, setUpdateNoticeState] = useState<{
    buildId: string;
    release: ReleaseNoteEntry;
    history?: ReleaseNoteEntry[];
    requiresReload: boolean;
  } | null>(() => {
    if (typeof window === 'undefined' || !isSharedPublicDeployment()) return null;
    try {
      const seenBuildId = localStorage.getItem(SEEN_RELEASE_BUILD_KEY);
      if (seenBuildId !== CURRENT_BUILD_ID) {
        return {
          buildId: CURRENT_BUILD_ID,
          release: LATEST_RELEASE,
          history: RELEASE_NOTES,
          requiresReload: false,
        };
      }
    } catch {
      // ignore storage read errors
    }
    return null;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !isSharedPublicDeployment()) return;

    let cancelled = false;
    const checkPublishedVersion = async () => {
      if (!navigator.onLine) return;
      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          buildId?: string;
          buildTime?: string;
          version?: string;
          date?: string;
          timeLabel?: string;
          title?: string;
          changes?: string[];
          history?: ReleaseNoteEntry[];
        };
        if (cancelled || !data?.buildId) return;

        let seenBuildId: string | null = null;
        try {
          seenBuildId = localStorage.getItem(SEEN_RELEASE_BUILD_KEY);
        } catch {
          // ignore
        }

        if (Array.isArray(data.history) && data.history.length > 0) {
          window.__PESOBUDGET_LIVE_RELEASES__ = data.history;
        }

        if (data.buildId !== CURRENT_BUILD_ID && seenBuildId !== data.buildId) {
          const liveHistory =
            Array.isArray(data.history) && data.history.length > 0 ? data.history : RELEASE_NOTES;
          setUpdateNoticeState({
            buildId: data.buildId,
            release: {
              buildId: data.buildId,
              buildTime: data.buildTime,
              version: data.version || LATEST_RELEASE.version,
              date: data.date || LATEST_RELEASE.date,
              timeLabel: data.timeLabel,
              title: data.title || LATEST_RELEASE.title,
              changes:
                Array.isArray(data.changes) && data.changes.length > 0
                  ? data.changes
                  : LATEST_RELEASE.changes,
            },
            history: liveHistory,
            requiresReload: true,
          });
        }
      } catch {
        // ignore transient offline/network failures
      }
    };

    const initialTimer = setTimeout(() => {
      void checkPublishedVersion();
    }, 1500);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkPublishedVersion();
      }
    };
    const onFocus = () => {
      void checkPublishedVersion();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => {
      void checkPublishedVersion();
    }, 5 * 60 * 1000);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, []);

  const handleConfirmUpdateOk = useCallback(async () => {
    if (!updateNoticeState) return;
    const { buildId, requiresReload } = updateNoticeState;
    try {
      localStorage.setItem(SEEN_RELEASE_BUILD_KEY, buildId);
    } catch {
      // ignore storage quota errors
    }
    setUpdateNoticeState(null);

    if (requiresReload) {
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((k) => k.startsWith('pesobudget-app-runtime-'))
              .map((k) => caches.delete(k))
          );
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
        }
      } catch {
        // ignore cache cleanup errors
      }
      window.location.reload();
    }
  }, [updateNoticeState]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => toggleStoredTheme(prev));
  }, []);

  // Currently active cell for Formula Bar
  const [activeCell, setActiveCell] = useState<{
    rowId: RowId;
    rowLabel: string;
    column: CellColumn;
    currentInput: string;
    note?: string;
    isMerged?: boolean;
  } | null>(null);

  // Note popover state
  const [noteTarget, setNoteTarget] = useState<{
    rowId: RowId;
    column: CellColumn;
    title: string;
    initialNote: string;
  } | null>(null);

  // Cross-sheet rich cell clipboard (preserves values, formulas, notes/comments, remarks)
  const [cellClipboard, setCellClipboard] = useState<CellClipboardPayload | null>(null);

  // Modals & Security
  const [isSalaryModalOpen, setIsSalaryModalOpen] = useState(false);
  const [isNewMonthModalOpen, setIsNewMonthModalOpen] = useState(false);
  const [isImportExportModalOpen, setIsImportExportModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);
  const [isFirstSheetPromptOpen, setIsFirstSheetPromptOpen] = useState(false);
  const hasShownFirstSheetPromptRef = useRef(false);
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [isCoachTutorialOpen, setIsCoachTutorialOpen] = useState(false);
  const [coachReplayTick, setCoachReplayTick] = useState(0);
  const [chartsCardIndex, setChartsCardIndex] = useState(0);
  const [securityProfile, setSecurityProfile] = useState<UserSecurityProfile>(() => getSecurityProfile());
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);

  // Top-positioned toast notifications queue
  const [toasts, setToasts] = useState<TopToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing) {
      clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const emitToast = useCallback(
    (toast: Omit<TopToastItem, 'id'>) => {
      const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const durationMs = toast.durationMs ?? 4200;
      setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
      const timer = setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, durationMs);
      toastTimersRef.current.set(id, timer);
    },
    []
  );

  useEffect(() => {
    const timersMap = toastTimersRef.current;
    return () => {
      timersMap.forEach((timer) => clearTimeout(timer));
      timersMap.clear();
    };
  }, []);

  const [connectedDataFolder, setConnectedDataFolder] = useState<string | null>(null);

  // Undo / Redo history stacks & in-app confirmation/notice dialog state
  const monthsRef = useRef<Record<string, MonthData>>(months);
  useEffect(() => {
    monthsRef.current = months;
  }, [months]);
  const [undoStack, setUndoStack] = useState<Record<string, MonthData>[]>([]);
  const [redoStack, setRedoStack] = useState<Record<string, MonthData>[]>([]);
  const [actionModal, setActionModal] = useState<{
    variant: ActionMessageVariant;
    title: string;
    message: string;
    detail?: string;
    confirmLabel?: string;
    onConfirm?: () => void;
  } | null>(null);

  // Listen to Firebase Auth state (strictly gates cloud activation until Gmail OTP verification succeeds)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
      setIsAuthReady(true);
      return;
    }
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setIsAuthReady(true);

      // Pause auto-activation while 6-digit Gmail OTP challenge popup is active in Settings/Sync modal
      if (user && isOtpChallengeActive()) {
        return;
      }

      if (user) {
        const email = user.email || '';
        const verifiedLocally = isEmailOtpVerifiedLocally(email, user.uid);
        let accessProfile: Awaited<ReturnType<typeof fetchUserAccessProfile>> = null;
        let serverProfileChecked = false;
        try {
          accessProfile = await fetchUserAccessProfile(user.uid);
          serverProfileChecked = true;
        } catch {
          serverProfileChecked = false;
        }
        const hasVerifiedSession = serverProfileChecked
          ? Boolean(accessProfile?.otpVerifiedAt)
          : typeof navigator !== 'undefined' && !navigator.onLine && verifiedLocally;

        if (!hasVerifiedSession) {
          // Strict rule: do not auto-sign-in without Gmail code verification
          setSecurityProfile((prev) => {
            const updated: UserSecurityProfile = {
              ...prev,
              isAuthenticated: false,
              email: '',
              name: '',
              picture: '',
              isSessionUnlocked: true,
              isEmailVerified: false,
              backupSyncStatus: 'idle',
              role: undefined,
              accessStatus: undefined,
              otpVerifiedAt: undefined,
              firebaseUid: undefined,
            };
            saveSecurityProfile(updated);
            return updated;
          });
          return;
        }

        const role =
          accessProfile?.role || (isDeveloperAdminEmail(email) ? 'admin' : 'user');
        const accessStatus =
          accessProfile?.status || (role === 'admin' ? 'approved' : 'pending');

        setSecurityProfile((prev) => {
          const updated: UserSecurityProfile = {
            ...prev,
            isAuthenticated: true,
            email,
            name: user.displayName || (email ? email.split('@')[0] : 'Google User'),
            picture: user.photoURL || prev.picture || '',
            isSessionUnlocked: true,
            isEmailVerified: true,
            backupSyncStatus: accessStatus === 'blocked' ? 'idle' : 'synced',
            role,
            accessStatus,
            otpVerifiedAt: accessProfile?.otpVerifiedAt || prev.otpVerifiedAt || new Date().toISOString(),
            firebaseUid: user.uid,
          };
          saveSecurityProfile(updated);
          return updated;
        });

        if (accessStatus === 'blocked') {
          emitToast({
            type: 'error',
            title: 'Account Access Restricted',
            message: 'Cloud sync for this account has been blocked by the app administrator.',
          });
        }
      } else {
        setGoogleOAuthAccessToken(null);
        setSecurityProfile((prev) => {
          const updated: UserSecurityProfile = {
            ...prev,
            isAuthenticated: false,
            email: '',
            name: '',
            picture: '',
            isSessionUnlocked: true,
            isEmailVerified: false,
            backupSyncStatus: 'idle',
            role: undefined,
            accessStatus: undefined,
            otpVerifiedAt: undefined,
            firebaseUid: undefined,
          };
          saveSecurityProfile(updated);
          return updated;
        });
      }
    });
    return () => unsubscribe();
  }, [emitToast]);

  // Real-time network status & offline queue tracking
  const {
    isOnline,
    simulateOffline,
    toggleSimulateOffline,
    offlineChanges,
    hasOfflineChanges,
    offlineCount,
    justReconnected,
    clearReconnectedFlag,
  } = useNetworkStatus();

  const isDeveloperAdmin = Boolean(
    securityProfile.isAuthenticated && isDeveloperAdminEmail(securityProfile.email)
  );

  // Public link health monitor (active only for Developer Admin / Admin Console)
  const { linkStatus, checkPublicLink } = usePublicLinkMonitor({
    isOnline,
    enabled: isDeveloperAdmin,
    onEmitToast: emitToast,
  });

  // Automatic modern popup when transitioning back online with pending offline changes
  const hasAutoOpenedForBatchRef = useRef(false);

  useEffect(() => {
    if (!isOnline) {
      // While offline, reset flag so that the moment internet returns, popup triggers automatically
      hasAutoOpenedForBatchRef.current = false;
    } else if (isOnline && hasOfflineChanges) {
      if (!hasAutoOpenedForBatchRef.current || justReconnected) {
        setIsSyncModalOpen(true);
        hasAutoOpenedForBatchRef.current = true;
        clearReconnectedFlag();
      }
    }
  }, [isOnline, hasOfflineChanges, justReconnected, clearReconnectedFlag]);

  const handleRestoreMonthsFromSync = useCallback((restored: Record<string, MonthData>) => {
    monthsRef.current = restored;
    setMonths(restored);
    saveAllMonths(restored);
    const firstId = Object.keys(restored)[0];
    if (firstId && !restored[activeMonthId]) {
      setActiveMonthIdState(firstId);
      setActiveMonthId(firstId);
      const restoredYear = restored[firstId]?.year || extractMonthKey(restored[firstId]).year;
      if (restoredYear) {
        setSelectedYear(restoredYear);
      }
    }
  }, [activeMonthId]);

  const verifiedFirebaseUid =
    !isOtpChallengeActive() &&
    securityProfile.isAuthenticated &&
    securityProfile.isEmailVerified &&
    firebaseUser?.uid
      ? firebaseUser.uid
      : null;

  // Automated continuous Firebase Cloud sync and auto-restore hook (protects pending offline edits & pre-OTP sign-ins!)
  const { isSyncingFirebase, acknowledgeSyncedSnapshot } = useAutoBackup({
    months,
    securityProfile,
    firebaseUid: verifiedFirebaseUid,
    isAuthReady,
    isOnline,
    hasPendingOfflineChanges: offlineCount > 0,
    onUpdateSecurityProfile: (updated) => {
      setSecurityProfile(updated);
      saveSecurityProfile(updated);
    },
    onRestoreMonths: handleRestoreMonthsFromSync,
    onEmitToast: emitToast,
  });

  // Track brief local storage & local folder auto-save activity for TopNav indicator
  const [isSavingLocal, setIsSavingLocal] = useState(false);
  const [isSavingFolder, setIsSavingFolder] = useState(false);
  const localSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (localSaveTimerRef.current) {
        clearTimeout(localSaveTimerRef.current);
      }
    };
  }, []);

  const triggerLocalSaveIndicator = useCallback(() => {
    setIsSavingLocal(true);
    if (localSaveTimerRef.current) {
      clearTimeout(localSaveTimerRef.current);
    }
    localSaveTimerRef.current = setTimeout(() => {
      setIsSavingLocal(false);
      localSaveTimerRef.current = null;
    }, 900);
  }, []);

  const saveSyncActivity: SaveSyncActivity = isSyncingFirebase
    ? 'syncing-firebase'
    : isSavingLocal || isSavingFolder
    ? 'saving-local'
    : 'idle';

  const hasAnySheets = useMemo(() => Object.keys(months).length > 0, [months]);
  const fallbackEmptyMonth = useMemo<MonthData>(() => {
    return isSharedPublicDeployment()
      ? Object.values(createPairedBlankMonths())[0]
      : createDefaultMonth();
  }, []);

  // Ensure current month exists or fallback (canvas guards rendering with hasDataForSelectedYear)
  const currentMonth: MonthData =
    months[activeMonthId] || Object.values(months)[0] || fallbackEmptyMonth;

  // Deferred bills in the active sheet eligible for carryover when creating a new cutoff sheet
  const deferredStats = useMemo(() => {
    if (!currentMonth) return { count: 0, total: 0 };
    const rowOrder = currentMonth.rowOrder || INITIAL_ROW_ORDER;
    let count = 0;
    let total = 0;
    for (const rowId of rowOrder) {
      const row = currentMonth.rows[rowId];
      if (!row || row.rowType !== 'expense') continue;
      if (row.remarks === 'Next Payroll' || row.remarks === 'Deferred') {
        const rowSum = (row.monthly?.value || 0) + (row.cutoff15th?.value || 0);
        if (rowSum > 0) {
          count += 1;
          total += rowSum;
        }
      }
    }
    return { count, total };
  }, [currentMonth]);

  // Current active calendar year filter (e.g. 2024, 2025, 2026, 2027)
  const currentSheetYear = currentMonth.year || extractMonthKey(currentMonth).year || 2026;
  const [selectedYear, setSelectedYear] = useState<number>(() => currentSheetYear);
  const [noDataPopupYear, setNoDataPopupYear] = useState<number | null>(null);

  const MANAGED_YEARS_STORAGE_KEY = 'pesobudget_managed_years_v1';
  const [managedYears, setManagedYears] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem(MANAGED_YEARS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed
            .map((y) => Number(y))
            .filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100);
          if (valid.length > 0) {
            return Array.from(new Set(valid)).sort((a, b) => a - b);
          }
        }
      }
    } catch {
      // ignore invalid storage
    }
    return Array.from(new Set([2024, 2025, 2026, 2027, new Date().getFullYear()])).sort((a, b) => a - b);
  });

  const saveManagedYears = useCallback((years: number[]) => {
    const uniqueSorted = Array.from(
      new Set(years.filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2100))
    ).sort((a, b) => a - b);
    setManagedYears(uniqueSorted);
    try {
      localStorage.setItem(MANAGED_YEARS_STORAGE_KEY, JSON.stringify(uniqueSorted));
    } catch {
      // ignore storage quota errors
    }
    return uniqueSorted;
  }, []);

  // Collect all unique calendar years available in the app
  const availableYears = useMemo(() => {
    const yearSet = new Set<number>(managedYears);
    Object.values(months).forEach((m) => {
      const yr = m.year || extractMonthKey(m).year;
      if (yr && yr >= 2000 && yr <= 2100) yearSet.add(yr);
    });
    return Array.from(yearSet).sort((a, b) => a - b);
  }, [managedYears, months]);

  // Auto-save organized JSON files to connected PesoBudget/data/ folder on edits
  useEffect(() => {
    if (!connectedDataFolder || !isFolderAutoSyncArmed()) return;
    let isCancelled = false;
    const timer = setTimeout(() => {
      if (isCancelled) return;
      setIsSavingFolder(true);
      void writeSnapshotToConnectedFolder({
        months,
        years: availableYears,
        securityProfile,
        activeMonthId,
      })
        .catch((err) => {
          console.warn('Could not sync to connected data/ folder:', err);
        })
        .finally(() => {
          if (!isCancelled) {
            setIsSavingFolder(false);
          }
        });
    }, 350);
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [connectedDataFolder, months, availableYears, securityProfile, activeMonthId]);

  // Loading screen state for modern year switching (5 seconds as requested)
  const [isLoadingYear, setIsLoadingYear] = useState(false);
  const [loadingYearTarget, setLoadingYearTarget] = useState<number>(() => currentSheetYear);
  const [loadingProgress, setLoadingProgress] = useState(15);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [isYearDropdownOpen, setIsYearDropdownOpen] = useState(false);
  const [newYearInput, setNewYearInput] = useState('');
  const [yearActionError, setYearActionError] = useState<string | null>(null);
  const [confirmDeleteYear, setConfirmDeleteYear] = useState<number | null>(null);
  const yearDropdownRef = useRef<HTMLDivElement>(null);
  const [isCurrencyMenuOpen, setIsCurrencyMenuOpen] = useState(false);
  const currencyDropdownRef = useRef<HTMLDivElement>(null);

  // Close Year dropdown menu on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (yearDropdownRef.current && !yearDropdownRef.current.contains(e.target as Node)) {
        setIsYearDropdownOpen(false);
        setYearActionError(null);
        setConfirmDeleteYear(null);
      }
    };
    if (isYearDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isYearDropdownOpen]);

  // Close Currency dropdown menu on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (currencyDropdownRef.current && !currencyDropdownRef.current.contains(e.target as Node)) {
        setIsCurrencyMenuOpen(false);
      }
    };
    if (isCurrencyMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isCurrencyMenuOpen]);

  // Android / mobile browser Back-button & edge-swipe dismissal for open modals/dropdowns
  const hasOpenOverlay = Boolean(
    actionModal ||
      noDataPopupYear !== null ||
      noteTarget ||
      isCoachTutorialOpen ||
      isTourOpen ||
      isFirstSheetPromptOpen ||
      isAdminModalOpen ||
      isSyncModalOpen ||
      isSettingsModalOpen ||
      isImportExportModalOpen ||
      isNewMonthModalOpen ||
      isSalaryModalOpen ||
      isYearDropdownOpen ||
      isCurrencyMenuOpen
  );
  const closeTopmostOverlayRef = useRef<() => void>(() => {});
  closeTopmostOverlayRef.current = () => {
    if (actionModal) {
      setActionModal(null);
    } else if (noDataPopupYear !== null) {
      setNoDataPopupYear(null);
    } else if (noteTarget) {
      setNoteTarget(null);
    } else if (isCoachTutorialOpen) {
      setIsCoachTutorialOpen(false);
    } else if (isTourOpen) {
      setIsTourOpen(false);
    } else if (isFirstSheetPromptOpen) {
      setIsFirstSheetPromptOpen(false);
    } else if (isAdminModalOpen) {
      setIsAdminModalOpen(false);
    } else if (isSyncModalOpen) {
      setIsSyncModalOpen(false);
    } else if (isSettingsModalOpen) {
      setIsSettingsModalOpen(false);
    } else if (isImportExportModalOpen) {
      setIsImportExportModalOpen(false);
    } else if (isNewMonthModalOpen) {
      setIsNewMonthModalOpen(false);
    } else if (isSalaryModalOpen) {
      setIsSalaryModalOpen(false);
    } else if (isYearDropdownOpen) {
      setIsYearDropdownOpen(false);
      setYearActionError(null);
      setConfirmDeleteYear(null);
    } else if (isCurrencyMenuOpen) {
      setIsCurrencyMenuOpen(false);
    }
  };
  const pushedHistoryOverlayRef = useRef(false);
  const closingFromPopStateRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.pushState) return;
    if (hasOpenOverlay) {
      if (!pushedHistoryOverlayRef.current) {
        try {
          const prevState =
            window.history.state && typeof window.history.state === 'object'
              ? window.history.state
              : {};
          window.history.pushState({ ...prevState, pbOverlay: true }, '');
          pushedHistoryOverlayRef.current = true;
        } catch {
          // ignore restricted history environments
        }
      }
    } else {
      if (pushedHistoryOverlayRef.current && !closingFromPopStateRef.current) {
        pushedHistoryOverlayRef.current = false;
        try {
          if (window.history.state && (window.history.state as { pbOverlay?: boolean }).pbOverlay) {
            window.history.back();
          }
        } catch {
          // ignore
        }
      }
      closingFromPopStateRef.current = false;
    }
  }, [hasOpenOverlay]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      if (!pushedHistoryOverlayRef.current) return;
      pushedHistoryOverlayRef.current = false;
      closingFromPopStateRef.current = true;
      closeTopmostOverlayRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // When user selects a year from dropdown beside Add Sheet:
  // Shows a 5-second modern loading screen and loads the sheets under the selected year
  const handleSelectYear = (newYear: number) => {
    setIsYearDropdownOpen(false);
    setIsLoadingYear(true);
    setLoadingYearTarget(newYear);
    setLoadingProgress(15);
    setLoadingMessage(`Initializing ${newYear} fiscal sheets and cutoffs...`);

    // Progress stage 1: 1.2s
    setTimeout(() => {
      setLoadingProgress(40);
      setLoadingMessage('Refreshing data table & recalculating monthly cutoffs...');
    }, 1200);

    // Progress stage 2: 2.5s
    setTimeout(() => {
      setLoadingProgress(70);
      setLoadingMessage('Syncing formula totals, salary carry-over & balances...');
    }, 2500);

    // Progress stage 3: 3.8s
    setTimeout(() => {
      setLoadingProgress(92);
      setLoadingMessage('Reconciling Pag-IBIG MP2 and Personal Savings stash...');
    }, 3800);

    // Final completion at 5000ms (5 seconds)
    setTimeout(() => {
      setLoadingProgress(100);
      setLoadingMessage('Data table refreshed successfully!');

      setSelectedYear(newYear);
      // Find sheets that belong to this selected year
      const sheetsInYear = Object.values(months).filter(
        (m) => (m.year || extractMonthKey(m).year) === newYear
      );
      if (sheetsInYear.length > 0) {
        handleSelectMonth(sheetsInYear[0].id);
        setNoDataPopupYear(null);
      } else {
        // No data found for this year: trigger error popup "No Data Found."
        setNoDataPopupYear(newYear);
      }
      setIsLoadingYear(false);
    }, 5000);
  };

  // Filter sheets shown in the bottom tabs dock strictly by selectedYear, respecting custom sortOrder
  // If a year is empty, returns empty object {} so no sheets or summary from other years are shown
  const displayedMonthsForTabs = useMemo(() => {
    const matched = Object.entries(months)
      .filter(([_, m]) => (m.year || extractMonthKey(m).year) === selectedYear)
      .map(([id, m], originalIdx) => ({ id, m, originalIdx }))
      .sort((a, b) => {
        const orderA = typeof a.m.sortOrder === 'number' ? a.m.sortOrder : a.originalIdx;
        const orderB = typeof b.m.sortOrder === 'number' ? b.m.sortOrder : b.originalIdx;
        if (orderA !== orderB) return orderA - orderB;
        return a.originalIdx - b.originalIdx;
      });
    return Object.fromEntries(matched.map((item) => [item.id, item.m]));
  }, [months, selectedYear]);

  const hasDataForSelectedYear = useMemo(() => {
    return Object.keys(displayedMonthsForTabs).length > 0;
  }, [displayedMonthsForTabs]);

  const activeCoachScopeKey: CoachScopeKey | null = useMemo(() => {
    if (activeTab === 'sheet') return 'sheet';
    if (activeTab === 'charts') {
      return `charts:${chartsCardIndex}` as CoachScopeKey;
    }
    return 'changelog';
  }, [activeTab, chartsCardIndex]);

  // 1. When no sheets exist yet (e.g. first-time user on public link), ask user to add their first sheet BEFORE tour & tips
  useEffect(() => {
    if (hasAnySheets) {
      hasShownFirstSheetPromptRef.current = false;
      setIsFirstSheetPromptOpen(false);
      return;
    }
    if (!isAuthReady || isSyncingFirebase) return;
    if (updateNoticeState) return;
    if (hasShownFirstSheetPromptRef.current) return;
    if (
      isNewMonthModalOpen ||
      isImportExportModalOpen ||
      isSettingsModalOpen ||
      isSyncModalOpen ||
      isAdminModalOpen ||
      isTourOpen ||
      Boolean(actionModal)
    ) {
      return;
    }
    const timer = setTimeout(() => {
      hasShownFirstSheetPromptRef.current = true;
      setIsFirstSheetPromptOpen(true);
    }, 320);
    return () => clearTimeout(timer);
  }, [
    hasAnySheets,
    isAuthReady,
    isSyncingFirebase,
    updateNoticeState,
    isNewMonthModalOpen,
    isImportExportModalOpen,
    isSettingsModalOpen,
    isSyncModalOpen,
    isAdminModalOpen,
    isTourOpen,
    actionModal,
  ]);

  // 2. Show welcome tour automatically once for first-time users ONLY AFTER at least one sheet exists
  useEffect(() => {
    if (updateNoticeState) return;
    if (!hasAnySheets) return;
    if (
      isFirstSheetPromptOpen ||
      isNewMonthModalOpen ||
      isImportExportModalOpen ||
      isSettingsModalOpen ||
      isSyncModalOpen ||
      isAdminModalOpen ||
      Boolean(actionModal)
    ) {
      return;
    }
    if (!hasCompletedOnboardingTour()) {
      const timer = setTimeout(() => {
        setIsTourOpen(true);
      }, 450);
      return () => clearTimeout(timer);
    }
  }, [
    updateNoticeState,
    hasAnySheets,
    isFirstSheetPromptOpen,
    isNewMonthModalOpen,
    isImportExportModalOpen,
    isSettingsModalOpen,
    isSyncModalOpen,
    isAdminModalOpen,
    actionModal,
  ]);

  // 3. Step-by-step spotlight cell & view coach tutorial for new users (runs after tour completes on an existing sheet)
  useEffect(() => {
    setIsCoachTutorialOpen(false);

    if (!hasDataForSelectedYear || !activeCoachScopeKey) {
      return;
    }

    const anyBlockingModal =
      isTourOpen ||
      isFirstSheetPromptOpen ||
      Boolean(updateNoticeState) ||
      isLoadingYear ||
      noDataPopupYear !== null ||
      isSalaryModalOpen ||
      isNewMonthModalOpen ||
      isImportExportModalOpen ||
      isSettingsModalOpen ||
      isSyncModalOpen ||
      isAdminModalOpen ||
      Boolean(noteTarget) ||
      Boolean(actionModal);

    if (anyBlockingModal) {
      return;
    }

    if (!hasCompletedOnboardingTour()) {
      return;
    }

    if (!hasCompletedCoachScope(activeCoachScopeKey)) {
      const timer = setTimeout(() => {
        setActiveCell(null);
        setIsCoachTutorialOpen(true);
      }, 320);
      return () => clearTimeout(timer);
    }
  }, [
    activeCoachScopeKey,
    hasDataForSelectedYear,
    isTourOpen,
    isFirstSheetPromptOpen,
    updateNoticeState,
    isLoadingYear,
    noDataPopupYear,
    isSalaryModalOpen,
    isNewMonthModalOpen,
    isImportExportModalOpen,
    isSettingsModalOpen,
    isSyncModalOpen,
    isAdminModalOpen,
    noteTarget,
    actionModal,
    coachReplayTick,
  ]);

  // Save changes to localStorage and sync to Google Account when online & logged in
  const persistMonths = useCallback(
    (updated: Record<string, MonthData>, options?: { skipHistory?: boolean }) => {
      if (!options?.skipHistory && monthsRef.current) {
        const snapshot = JSON.parse(JSON.stringify(monthsRef.current)) as Record<string, MonthData>;
        setUndoStack((prev) => [...prev.slice(-29), snapshot]);
        setRedoStack([]);
      }
      const normalized = recalculateWorkbookMonths(updated);
      monthsRef.current = normalized;
      setMonths(normalized);
      saveAllMonths(normalized);
      triggerLocalSaveIndicator();
      if (isOnline && securityProfile.isAuthenticated && securityProfile.email) {
        try {
          const { updatedProfile } = createGoogleCloudBackup(normalized, securityProfile);
          setSecurityProfile(updatedProfile);
          saveSecurityProfile(updatedProfile);
        } catch (e) {
          console.error('Immediate Google sync error:', e);
        }
      }
    },
    [isOnline, securityProfile, triggerLocalSaveIndicator]
  );

  const handleSelectMonth = (monthId: string) => {
    const target = months[monthId];
    if (target) {
      const yr = target.year || extractMonthKey(target).year;
      if (yr && yr !== selectedYear) {
        setSelectedYear(yr);
      }
    }
    setActiveMonthIdState(monthId);
    setActiveMonthId(monthId);
    setActiveCell(null);
    setActiveTab('sheet');
  };

  // Undo & Redo handlers for worksheet mutations
  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previousSnapshot = undoStack[undoStack.length - 1];
    const currentSnapshot = JSON.parse(JSON.stringify(monthsRef.current)) as Record<string, MonthData>;
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-29), currentSnapshot]);
    persistMonths(previousSnapshot, { skipHistory: true });
    if (!previousSnapshot[activeMonthId]) {
      const firstId = Object.keys(previousSnapshot)[0];
      if (firstId) {
        setActiveMonthIdState(firstId);
        setActiveMonthId(firstId);
      }
    }
    setActiveCell(null);
    emitToast({
      type: 'info',
      title: 'Undo Applied',
      message: 'Reverted your last worksheet change.',
      durationMs: 2200,
    });
  }, [undoStack, persistMonths, activeMonthId, emitToast]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const nextSnapshot = redoStack[redoStack.length - 1];
    const currentSnapshot = JSON.parse(JSON.stringify(monthsRef.current)) as Record<string, MonthData>;
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-29), currentSnapshot]);
    persistMonths(nextSnapshot, { skipHistory: true });
    if (!nextSnapshot[activeMonthId]) {
      const firstId = Object.keys(nextSnapshot)[0];
      if (firstId) {
        setActiveMonthIdState(firstId);
        setActiveMonthId(firstId);
      }
    }
    setActiveCell(null);
    emitToast({
      type: 'info',
      title: 'Redo Applied',
      message: 'Restored the undone worksheet change.',
      durationMs: 2200,
    });
  }, [redoStack, persistMonths, activeMonthId, emitToast]);

  // Global Ctrl+Z / Ctrl+Y / Cmd+Shift+Z shortcut for worksheet Undo/Redo
  useEffect(() => {
    if (
      activeTab !== 'sheet' ||
      isSalaryModalOpen ||
      isNewMonthModalOpen ||
      isImportExportModalOpen ||
      isSettingsModalOpen ||
      isSyncModalOpen ||
      isAdminModalOpen ||
      isTourOpen ||
      isCoachTutorialOpen ||
      Boolean(noteTarget) ||
      Boolean(actionModal) ||
      Boolean(updateNoticeState) ||
      noDataPopupYear !== null ||
      isLoadingYear
    ) {
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const keyLower = e.key.toLowerCase();
      if (keyLower === 'z' && !e.shiftKey) {
        if (undoStack.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if (keyLower === 'y' || (keyLower === 'z' && e.shiftKey)) {
        if (redoStack.length > 0) {
          e.preventDefault();
          handleRedo();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab,
    isSalaryModalOpen,
    isNewMonthModalOpen,
    isImportExportModalOpen,
    isSettingsModalOpen,
    isSyncModalOpen,
    isAdminModalOpen,
    isTourOpen,
    isCoachTutorialOpen,
    noteTarget,
    actionModal,
    updateNoticeState,
    noDataPopupYear,
    isLoadingYear,
    undoStack.length,
    redoStack.length,
    handleUndo,
    handleRedo,
  ]);

  useEffect(() => {
    if (activeTab !== 'sheet') {
      setActiveCell(null);
    }
  }, [activeTab]);

  // Update a single cell value or formula
  const handleUpdateCellInput = useCallback(
    (rowId: RowId, column: 'monthly' | 'cutoff15th', rawInput: string) => {
      const evalResult = evaluateFormulaInput(rawInput);
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const colOrder = getEffectiveColumnOrderForMonth(targetMonth);
      const isRowPairMerged = isMonthlyKinsenasMerged(rowId, targetRow, colOrder);

      let updatedMonth: MonthData;

      if (rowId === 'salary') {
        // When user inputs salary inline: sync both cutoffs if merged, or update clicked cutoff only when unmerged
        const updatedBreakdown = isRowPairMerged
          ? {
              monthly: {
                ...targetMonth.salaryBreakdown.monthly,
                baseSalary: evalResult.value,
              },
              cutoff15th: {
                ...targetMonth.salaryBreakdown.cutoff15th,
                baseSalary: evalResult.value,
              },
            }
          : {
              ...targetMonth.salaryBreakdown,
              [column]: {
                ...targetMonth.salaryBreakdown[column],
                baseSalary: evalResult.value,
              },
            };

        updatedMonth = {
          ...targetMonth,
          salaryBreakdown: updatedBreakdown,
        };
      } else if (isRowPairMerged) {
        // Merged row across Monthly and Kinsenas: update both cells together
        const baseMergedCell = targetRow.cutoff15th?.note ? targetRow.cutoff15th : targetRow.monthly;
        const updatedCell = {
          ...baseMergedCell,
          rawInput,
          value: evalResult.value,
          formula: evalResult.isFormula ? rawInput : undefined,
        };

        const updatedRow = {
          ...targetRow,
          monthly: updatedCell,
          cutoff15th: updatedCell,
        };

        updatedMonth = {
          ...targetMonth,
          rows: {
            ...targetMonth.rows,
            [rowId]: updatedRow,
          },
        };
      } else {
        const updatedCell = {
          ...(column === 'monthly' ? targetRow.monthly : targetRow.cutoff15th),
          rawInput,
          value: evalResult.value,
          formula: evalResult.isFormula ? rawInput : undefined,
        };

        const updatedRow = {
          ...targetRow,
          [column]: updatedCell,
        };

        updatedMonth = {
          ...targetMonth,
          rows: {
            ...targetMonth.rows,
            [rowId]: updatedRow,
          },
        };
      }

      // Recalculate auto-computations (QR PH, Metrobank, Total, Salary, Balance, Remarks)
      const recalculated = recalculateMonthData(updatedMonth);

      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };

      persistMonths(updatedMonths);

      // Log cell edit or formula update to change log
      const prevVal = (column === 'monthly' ? targetRow.monthly.rawInput : targetRow.cutoff15th.rawInput) || '';
      if (prevVal !== rawInput) {
        addChangeLog({
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          action: evalResult.isFormula ? 'formula_update' : 'cell_edit',
          actionLabel: evalResult.isFormula ? 'Formula Update' : 'Cell Edit',
          rowLabel: targetRow.label,
          column: column === 'monthly' ? 'Monthly' : '15th Kinsenas',
          oldValue: prevVal,
          newValue: rawInput,
          description: `Updated ${targetRow.label} (${column === 'monthly' ? 'Monthly' : '15th Kinsenas'}) from "${prevVal || '0'}" to "${rawInput}"`,
        });

        // If currently offline, record to offline queue for later sync/upload popup
        if (!isOnline) {
          addOfflineChange({
            action: evalResult.isFormula ? 'formula_update' : 'cell_edit',
            sheetName: targetMonth.name,
            year: targetMonth.year || selectedYear,
            rowLabel: targetRow.label,
            column: column === 'monthly' ? 'Monthly' : '15th Kinsenas',
            oldValue: prevVal || '0',
            newValue: rawInput,
            description: `Updated ${targetRow.label} (${column === 'monthly' ? 'Monthly' : '15th Kinsenas'}) to "${rawInput}"`,
          });
        }
      }

      // Keep active cell in sync (including auto-computed formula text when reset to auto)
      setActiveCell((prev) => {
        if (prev && prev.rowId === rowId && prev.column === column) {
          const isAutoFormulaRow = ['total', 'balance'].includes(rowId);
          const recalcCell = recalculated.rows[rowId]?.[column];
          const syncedInput =
            isAutoFormulaRow && !recalcCell?.rawInput?.startsWith('=') && recalcCell?.formula
              ? recalcCell.formula
              : rawInput;
          return {
            ...prev,
            currentInput: syncedInput,
          };
        }
        return prev;
      });
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Update row label (e.g. rename Loan, GoTyme -> MariBank, or custom bill)
  const handleUpdateRowLabel = useCallback(
    (rowId: RowId, newLabel: string) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: {
            ...targetRow,
            label: newLabel,
          },
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };

      persistMonths(updatedMonths);

      if (targetRow.label !== newLabel) {
        addChangeLog({
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          action: 'label_rename',
          actionLabel: 'Label Rename',
          rowLabel: newLabel,
          oldValue: targetRow.label,
          newValue: newLabel,
          description: `Renamed item "${targetRow.label}" to "${newLabel}"`,
        });

        if (!isOnline) {
          addOfflineChange({
            action: 'label_rename',
            sheetName: targetMonth.name,
            year: targetMonth.year || selectedYear,
            rowLabel: newLabel,
            oldValue: targetRow.label,
            newValue: newLabel,
            description: `Renamed item "${targetRow.label}" to "${newLabel}"`,
          });
        }
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Update Sheet Title (e.g. SALARY MONITORING 2026)
  const handleUpdateSheetTitle = useCallback(
    (newTitle: string) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const updatedMonth: MonthData = {
        ...targetMonth,
        sheetTitle: newTitle,
        updatedAt: new Date().toISOString(),
      };
      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);

      if (!isOnline && targetMonth.sheetTitle !== newTitle) {
        addOfflineChange({
          action: 'sheet_rename',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          oldValue: targetMonth.sheetTitle || '',
          newValue: newTitle,
          description: `Renamed sheet header to "${newTitle}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, isOnline, selectedYear]
  );

  // Dynamically add another loan line item between House (rent) and Water Bill
  const handleAddLoanRow = useCallback(() => {
    const targetMonth = months[activeMonthId] || currentMonth;
    const newLoanId = `loan_${Date.now()}`;
    const newLoanRow: BudgetRowState = {
      id: newLoanId,
      label: 'Loan',
      monthly: { rawInput: '', value: 0 },
      cutoff15th: { rawInput: '', value: 0 },
      remarks: 'OK',
      rowType: 'expense',
      isCustomRow: true,
      isAutoMetrobank: true,
    };

    const currentOrder = targetMonth.rowOrder || INITIAL_ROW_ORDER;
    // Find last loan index or house index to insert right after
    let insertIndex = -1;
    for (let i = 0; i < currentOrder.length; i++) {
      if (currentOrder[i] === 'loan' || currentOrder[i].startsWith('loan_')) {
        insertIndex = i;
      }
    }
    if (insertIndex === -1) {
      insertIndex = currentOrder.indexOf('rent');
    }
    if (insertIndex === -1) {
      insertIndex = 0;
    }

    const newOrder = [...currentOrder];
    newOrder.splice(insertIndex + 1, 0, newLoanId);

    const updatedMonth: MonthData = {
      ...targetMonth,
      rows: {
        ...targetMonth.rows,
        [newLoanId]: newLoanRow,
      },
      rowOrder: newOrder,
    };

    const recalculated = recalculateMonthData(updatedMonth);
    const updatedMonths = {
      ...months,
      [activeMonthId]: recalculated,
    };
    persistMonths(updatedMonths);
  }, [months, activeMonthId, currentMonth, persistMonths]);

  // Dynamically add a custom payment line item (e.g. WiFi, Insurance, etc.)
  const handleAddPaymentRow = useCallback(() => {
    const targetMonth = months[activeMonthId] || currentMonth;
    const newPaymentId = `payment_${Date.now()}`;
    const newPaymentRow: BudgetRowState = {
      id: newPaymentId,
      label: 'New Payment',
      monthly: { rawInput: '', value: 0 },
      cutoff15th: { rawInput: '', value: 0 },
      remarks: 'OK',
      rowType: 'expense',
      isCustomRow: true,
      isAutoMetrobank: true,
    };

    const currentOrder = targetMonth.rowOrder || INITIAL_ROW_ORDER;
    let insertIndex = -1;
    for (let i = 0; i < currentOrder.length; i++) {
      if (currentOrder[i] === 'loan' || currentOrder[i].startsWith('loan_')) {
        insertIndex = i;
      }
    }
    if (insertIndex === -1) insertIndex = currentOrder.indexOf('rent');
    if (insertIndex === -1) insertIndex = 0;

    const newOrder = [...currentOrder];
    newOrder.splice(insertIndex + 1, 0, newPaymentId);

    const updatedMonth: MonthData = {
      ...targetMonth,
      rows: {
        ...targetMonth.rows,
        [newPaymentId]: newPaymentRow,
      },
      rowOrder: newOrder,
    };

    const recalculated = recalculateMonthData(updatedMonth);
    const updatedMonths = {
      ...months,
      [activeMonthId]: recalculated,
    };
    persistMonths(updatedMonths);
  }, [months, activeMonthId, currentMonth, persistMonths]);

  // Dynamically add a custom payment line item with name, optional initial amounts, and optional insert position
  const handleAddNewPaymentItem = useCallback(
    (label: string, monthlyVal: number = 0, kinsenasVal: number = 0, insertIndex?: number) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const newPaymentId = `payment_${Date.now()}`;
      const newPaymentRow: BudgetRowState = {
        id: newPaymentId,
        label: label.trim() || 'New Payment',
        monthly: { rawInput: monthlyVal > 0 ? String(monthlyVal) : '', value: monthlyVal },
        cutoff15th: { rawInput: kinsenasVal > 0 ? String(kinsenasVal) : '', value: kinsenasVal },
        remarks: 'OK',
        rowType: 'expense',
        isCustomRow: true,
        isAutoMetrobank: true,
      };

      const currentOrder = targetMonth.rowOrder || INITIAL_ROW_ORDER;
      let resolvedIndex: number;
      if (typeof insertIndex === 'number' && !Number.isNaN(insertIndex)) {
        resolvedIndex = Math.max(0, Math.min(currentOrder.length, insertIndex));
      } else {
        // Default: Insert directly before Total
        resolvedIndex = currentOrder.indexOf('total');
        if (resolvedIndex === -1) resolvedIndex = currentOrder.length;
      }

      const newOrder = [...currentOrder];
      newOrder.splice(resolvedIndex, 0, newPaymentId);

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [newPaymentId]: newPaymentRow,
        },
        rowOrder: newOrder,
      };

      const recalculated = recalculateMonthData(updatedMonth);
      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };
      persistMonths(updatedMonths);

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'item_add',
        actionLabel: 'Item Added',
        rowLabel: label.trim() || 'New Payment',
        newValue: `Monthly: ${formatCurrency(monthlyVal)}, 15th: ${formatCurrency(kinsenasVal)}`,
        description: `Added new payment line item "${label.trim() || 'New Payment'}"`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'item_add',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: label.trim() || 'New Payment',
          newValue: `Monthly: ${formatCurrency(monthlyVal)}, 15th: ${formatCurrency(kinsenasVal)}`,
          description: `Added new payment line item "${label.trim() || 'New Payment'}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Delete any removable line item under payment (excluding core rows: total, salary, balance, mp2, gotyme)
  const handleDeleteRow = useCallback(
    (rowId: RowId) => {
      const EXCLUDED_IDS = ['total', 'salary', 'balance', 'mp2', 'gotyme'];
      if (EXCLUDED_IDS.includes(rowId)) return;

      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      const itemLabel = targetRow?.label || rowId;

      const newRows = { ...targetMonth.rows };
      delete newRows[rowId];

      const currentOrder = targetMonth.rowOrder || INITIAL_ROW_ORDER;
      const newOrder = currentOrder.filter((id) => id !== rowId);

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: newRows,
        rowOrder: newOrder,
      };

      const recalculated = recalculateMonthData(updatedMonth);
      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };
      persistMonths(updatedMonths);

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'item_remove',
        actionLabel: 'Item Removed',
        rowLabel: itemLabel,
        description: `Removed payment line item "${itemLabel}"`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'item_remove',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: itemLabel,
          description: `Removed payment line item "${itemLabel}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Manually reorder expense/payment rows via drag-and-drop or up/down arrow buttons
  const handleReorderRows = useCallback(
    (fromIndex: number, toIndex: number) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      if (!targetMonth) return;

      const baseOrder =
        targetMonth.rowOrder && targetMonth.rowOrder.length > 0
          ? targetMonth.rowOrder
          : INITIAL_ROW_ORDER;
      const seen = new Set(baseOrder);
      const extraKeys = Object.keys(targetMonth.rows || {}).filter((k) => !seen.has(k));
      const fullOrder = [...baseOrder, ...extraKeys].filter((id) => Boolean(targetMonth.rows?.[id]));

      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= fullOrder.length ||
        toIndex >= fullOrder.length
      ) {
        return;
      }

      const nextOrder = [...fullOrder];
      const [movedRowId] = nextOrder.splice(fromIndex, 1);
      nextOrder.splice(toIndex, 0, movedRowId);

      const movedLabel = targetMonth.rows[movedRowId]?.label || movedRowId;
      const direction = toIndex < fromIndex ? 'up' : 'down';

      const updatedMonth: MonthData = {
        ...targetMonth,
        rowOrder: nextOrder,
      };

      const recalculated = recalculateMonthData(updatedMonth);
      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };
      persistMonths(updatedMonths);

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'row_reorder',
        actionLabel: 'Row Reordered',
        rowLabel: movedLabel,
        oldValue: `Position #${fromIndex + 1}`,
        newValue: `Position #${toIndex + 1}`,
        description: `Moved "${movedLabel}" ${direction} from row #${fromIndex + 1} to #${toIndex + 1}`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'row_reorder',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: movedLabel,
          oldValue: `Position #${fromIndex + 1}`,
          newValue: `Position #${toIndex + 1}`,
          description: `Moved "${movedLabel}" ${direction} from row #${fromIndex + 1} to #${toIndex + 1}`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Update Column Header Title (PAYMENTS, MONTHLY, KINSENAS, REMARKS)
  const handleUpdateColumnHeader = useCallback(
    (col: 'payments' | 'monthly' | 'cutoff15th' | 'remarks', newTitle: string) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const updatedMonth: MonthData = {
        ...targetMonth,
        columnHeaders: {
          ...(targetMonth.columnHeaders || {}),
          [col]: newTitle.trim(),
        },
        updatedAt: new Date().toISOString(),
      };
      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);

      if (!isOnline) {
        addOfflineChange({
          action: 'label_rename',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          column: col,
          newValue: newTitle.trim(),
          description: `Updated column header "${col}" to "${newTitle.trim()}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, isOnline, selectedYear]
  );

  // Update a cell inside a user-added custom column
  const handleUpdateCustomCellInput = useCallback(
    (rowId: RowId, colId: string, rawInput: string, colType: CustomColumnType) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const evalResult = colType === 'currency'
        ? evaluateFormulaInput(rawInput)
        : { value: 0, isValid: true, isFormula: false };

      const prevCell = targetRow.customCells?.[colId] || { value: 0, rawInput: '' };
      const prevVal = prevCell.rawInput || '';

      const updatedRow: BudgetRowState = {
        ...targetRow,
        customCells: {
          ...(targetRow.customCells || {}),
          [colId]: {
            ...prevCell,
            rawInput,
            value: colType === 'currency' ? evalResult.value : 0,
            formula: colType === 'currency' && evalResult.isFormula ? rawInput : undefined,
          },
        },
      };

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: updatedRow,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };

      persistMonths(updatedMonths);

      if (prevVal !== rawInput) {
        const colLabel =
          targetMonth.columnHeaders?.customColumns?.find((c) => c.id === colId)?.label || colId;
        addChangeLog({
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          action: colType === 'currency' && evalResult.isFormula ? 'formula_update' : 'cell_edit',
          actionLabel: colType === 'currency' && evalResult.isFormula ? 'Formula Update' : 'Cell Edit',
          rowLabel: targetRow.label,
          column: colLabel,
          oldValue: prevVal,
          newValue: rawInput,
          description: `Updated ${targetRow.label} (${colLabel}) from "${prevVal || 'empty'}" to "${rawInput}"`,
        });

        if (!isOnline) {
          addOfflineChange({
            action: colType === 'currency' && evalResult.isFormula ? 'formula_update' : 'cell_edit',
            sheetName: targetMonth.name,
            year: targetMonth.year || selectedYear,
            rowLabel: targetRow.label,
            column: colLabel,
            oldValue: prevVal || '0',
            newValue: rawInput,
            description: `Updated ${targetRow.label} (${colLabel}) to "${rawInput}"`,
          });
        }
      }

      setActiveCell((prev) => {
        if (prev && prev.rowId === rowId && prev.column === colId) {
          return {
            ...prev,
            currentInput: rawInput,
          };
        }
        return prev;
      });
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Add a new custom column at a user-selected position
  const handleAddColumn = useCallback(
    (label: string, colType: CustomColumnType, insertIndex: number) => {
      const cleanLabel = label.trim();
      if (!cleanLabel) return;

      const targetMonth = months[activeMonthId] || currentMonth;
      const existingCustom = targetMonth.columnHeaders?.customColumns || [];
      const currentOrder =
        targetMonth.columnHeaders?.columnOrder && targetMonth.columnHeaders.columnOrder.length > 0
          ? [...targetMonth.columnHeaders.columnOrder]
          : ['payments', 'monthly', 'cutoff15th', 'remarks'];

      const newColId = `col_${Date.now()}`;
      const newColDef: CustomColumnDef = {
        id: newColId,
        label: cleanLabel,
        type: colType,
      };

      const clampedIndex = Math.max(0, Math.min(currentOrder.length, insertIndex));
      const nextOrder = [...currentOrder];
      nextOrder.splice(clampedIndex, 0, newColId);

      const updatedMonth: MonthData = {
        ...targetMonth,
        columnHeaders: {
          ...(targetMonth.columnHeaders || {}),
          customColumns: [...existingCustom, newColDef],
          columnOrder: nextOrder,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'item_add',
        actionLabel: 'Column Added',
        column: cleanLabel,
        newValue: cleanLabel,
        description: `Added new column "${cleanLabel}" (${colType})`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'item_add',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          column: cleanLabel,
          newValue: cleanLabel,
          description: `Added new column "${cleanLabel}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Remove a column from the sheet (PAYMENTS column is protected)
  const handleRemoveColumn = useCallback(
    (colId: string) => {
      if (colId === 'payments') return;

      const targetMonth = months[activeMonthId] || currentMonth;
      const existingCustom = targetMonth.columnHeaders?.customColumns || [];
      const currentOrder =
        targetMonth.columnHeaders?.columnOrder && targetMonth.columnHeaders.columnOrder.length > 0
          ? [...targetMonth.columnHeaders.columnOrder]
          : ['payments', 'monthly', 'cutoff15th', 'remarks'];

      const removedCustom = existingCustom.find((c) => c.id === colId);
      const removedLabel =
        removedCustom?.label ||
        (colId === 'monthly'
          ? targetMonth.columnHeaders?.monthly || 'MONTHLY'
          : colId === 'cutoff15th'
          ? targetMonth.columnHeaders?.cutoff15th || 'KINSENAS'
          : colId === 'remarks'
          ? targetMonth.columnHeaders?.remarks || 'REMARKS'
          : colId);

      const nextOrder = currentOrder.filter((id) => id !== colId);
      const nextCustom = existingCustom.filter((c) => c.id !== colId);

      let nextRows = targetMonth.rows;
      if (removedCustom) {
        nextRows = { ...targetMonth.rows };
        for (const rId of Object.keys(nextRows)) {
          const row = nextRows[rId];
          if (row?.customCells && colId in row.customCells) {
            const updatedCustomCells = { ...row.customCells };
            delete updatedCustomCells[colId];
            nextRows[rId] = {
              ...row,
              customCells: Object.keys(updatedCustomCells).length > 0 ? updatedCustomCells : undefined,
            };
          }
        }
      }

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: nextRows,
        columnHeaders: {
          ...(targetMonth.columnHeaders || {}),
          customColumns: nextCustom,
          columnOrder: nextOrder,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);

      setActiveCell((prev) => (prev && prev.column === colId ? null : prev));

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'item_remove',
        actionLabel: 'Column Removed',
        column: removedLabel,
        oldValue: removedLabel,
        description: `Removed column "${removedLabel}"`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'item_remove',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          column: removedLabel,
          oldValue: removedLabel,
          description: `Removed column "${removedLabel}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Restore any hidden standard columns while preserving existing custom columns
  const handleRestoreStandardColumns = useCallback(() => {
    const targetMonth = months[activeMonthId] || currentMonth;
    const currentOrder =
      targetMonth.columnHeaders?.columnOrder && targetMonth.columnHeaders.columnOrder.length > 0
        ? [...targetMonth.columnHeaders.columnOrder]
        : ['payments', 'monthly', 'cutoff15th', 'remarks'];

    const defaults = ['payments', 'monthly', 'cutoff15th', 'remarks'];
    const restoredOrder = [...currentOrder];
    for (const defCol of defaults) {
      if (!restoredOrder.includes(defCol)) {
        if (defCol === 'payments') {
          restoredOrder.unshift('payments');
        } else {
          const idx = defaults.indexOf(defCol);
          const prevDefault = defaults[idx - 1];
          const prevPos = restoredOrder.indexOf(prevDefault);
          restoredOrder.splice(prevPos !== -1 ? prevPos + 1 : restoredOrder.length, 0, defCol);
        }
      }
    }

    const updatedMonth: MonthData = {
      ...targetMonth,
      columnHeaders: {
        ...(targetMonth.columnHeaders || {}),
        columnOrder: restoredOrder,
      },
      updatedAt: new Date().toISOString(),
    };

    const updatedMonths = {
      ...months,
      [activeMonthId]: updatedMonth,
    };
    persistMonths(updatedMonths);
  }, [months, activeMonthId, currentMonth, persistMonths]);

  // Rename a custom column header
  const handleUpdateCustomColumnLabel = useCallback(
    (colId: string, newTitle: string) => {
      const clean = newTitle.trim();
      if (!clean) return;
      const targetMonth = months[activeMonthId] || currentMonth;
      const existingCustom = targetMonth.columnHeaders?.customColumns || [];
      const nextCustom = existingCustom.map((c) =>
        c.id === colId ? { ...c, label: clean } : c
      );

      const updatedMonth: MonthData = {
        ...targetMonth,
        columnHeaders: {
          ...(targetMonth.columnHeaders || {}),
          customColumns: nextCustom,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);
    },
    [months, activeMonthId, currentMonth, persistMonths]
  );

  // Delete a custom added line item
  const handleDeleteCustomRow = useCallback(
    (rowId: RowId) => {
      handleDeleteRow(rowId);
    },
    [handleDeleteRow]
  );

  // Update Remarks column
  const handleUpdateRemarks = useCallback(
    (rowId: RowId, remarksValue: string) => {
      if (['total', 'salary', 'balance'].includes(rowId)) return;
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const oldRemarks = targetRow.remarks || '';

      const updatedRow = {
        ...targetRow,
        remarks: remarksValue,
      };

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: updatedRow,
        },
      };

      const recalculated = recalculateMonthData(updatedMonth);

      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };

      persistMonths(updatedMonths);

      if (oldRemarks !== remarksValue) {
        const formatRemarkLabel = (val: string) =>
          val === 'OK' ? 'Settled' : val === 'Next Payroll' ? 'Deferred' : val || '—';
        const oldLabel = formatRemarkLabel(oldRemarks);
        const newLabel = formatRemarkLabel(remarksValue);

        addChangeLog({
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          action: 'remarks_change',
          actionLabel: 'Remarks Change',
          rowLabel: targetRow.label,
          column: 'Remarks',
          oldValue: oldLabel,
          newValue: newLabel,
          description: `Updated remarks for "${targetRow.label}" from "${oldLabel}" to "${newLabel}"`,
        });

        if (!isOnline) {
          addOfflineChange({
            action: 'remarks_change',
            sheetName: targetMonth.name,
            year: targetMonth.year || selectedYear,
            rowLabel: targetRow.label,
            column: 'Remarks',
            oldValue: oldLabel,
            newValue: newLabel,
            description: `Updated remarks for "${targetRow.label}" to "${newLabel}"`,
          });
        }
      }

      setActiveCell((prev) => {
        if (prev && prev.rowId === rowId && prev.column === 'remarks') {
          return {
            ...prev,
            currentInput: remarksValue,
          };
        }
        return prev;
      });
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Batch update Remarks column in a single undoable step (e.g. "Settle Unset")
  const handleBatchUpdateRemarks = useCallback(
    (rowIds: RowId[], remarksValue: string) => {
      if (!rowIds || rowIds.length === 0) return;
      const targetMonth = months[activeMonthId] || currentMonth;
      const nextRows = { ...targetMonth.rows };
      const updatedLabels: string[] = [];

      for (const rowId of rowIds) {
        const row = nextRows[rowId];
        if (!row) continue;
        nextRows[rowId] = {
          ...row,
          remarks: remarksValue,
        };
        updatedLabels.push(row.label);
      }

      if (updatedLabels.length === 0) return;

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: nextRows,
      };
      const recalculated = recalculateMonthData(updatedMonth);

      persistMonths({
        ...months,
        [activeMonthId]: recalculated,
      });

      const statusLabel =
        remarksValue === 'OK' ? 'Settled' : remarksValue === 'Next Payroll' ? 'Deferred' : remarksValue || '—';
      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'remarks_change',
        actionLabel: 'Batch Remarks Update',
        column: 'Remarks',
        newValue: statusLabel,
        description: `Marked ${updatedLabels.length} unset bill(s) as "${statusLabel}": ${updatedLabels.join(', ')}`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'remarks_change',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          column: 'Remarks',
          newValue: statusLabel,
          description: `Marked ${updatedLabels.length} unset bill(s) as "${statusLabel}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Copy selected cell(s) with values, formulas, notes/comments, and remarks for same-sheet or cross-sheet paste
  const handleCopyCells = useCallback(
    (payload: CellClipboardPayload) => {
      setCellClipboard(payload);
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(payload.plainText).catch(() => {});
      }
      const extras: string[] = [];
      if (payload.formulasCount > 0) {
        extras.push(`${payload.formulasCount} formula${payload.formulasCount === 1 ? '' : 's'}`);
      }
      if (payload.notesCount > 0) {
        extras.push(`${payload.notesCount} note${payload.notesCount === 1 ? '' : 's'}`);
      }
      const extrasText = extras.length > 0 ? ` (with ${extras.join(' & ')})` : '';
      emitToast({
        type: 'info',
        title: payload.rowCount === 1 && payload.colCount === 1 ? 'Cell Copied' : 'Cells Copied',
        message: `Copied ${payload.summaryLabel} from ${payload.sourceSheetName}${extrasText}. Select a target cell on any sheet & press ${PLATFORM_SHORTCUTS.paste} or the top-right Paste icon.`,
        durationMs: 3200,
      });
    },
    [emitToast]
  );

  // Paste copied cell(s) into current active sheet (works across sheets and preserves formulas + notes)
  const handlePasteCells = useCallback(
    (
      targetAnchor: CellCoord,
      targetSelectionRange: CellSelectionRange | null,
      displayedRowOrder: RowId[],
      externalPayload?: CellClipboardPayload | null
    ) => {
      const payloadToUse = externalPayload || cellClipboard;
      if (!payloadToUse) return;

      const targetMonth = months[activeMonthId] || currentMonth;
      if (!targetMonth) return;

      const colOrder = getEffectiveColumnOrderForMonth(targetMonth);
      const result = applyCellClipboardPaste(
        targetMonth,
        payloadToUse,
        targetAnchor,
        targetSelectionRange,
        displayedRowOrder,
        colOrder
      );

      if (!result || result.pastedCount === 0) {
        emitToast({
          type: 'warning',
          title: 'Nothing Pasted',
          message:
            result && result.skippedAutoCells > 0
              ? 'Auto-calculated Total & Balance values stay automatic. Paste into editable cells or copy a formula/note.'
              : 'No compatible destination cells found at the selected position.',
          durationMs: 3200,
        });
        return;
      }

      const updatedMonths = {
        ...months,
        [activeMonthId]: result.updatedMonth,
      };
      persistMonths(updatedMonths);
      setCellClipboard(null);

      // Keep activeCell synced with newly pasted input & note
      const latestMonth = monthsRef.current[activeMonthId] || result.updatedMonth;
      const latestRow = latestMonth.rows[targetAnchor.rowId];
      if (latestRow) {
        let nextInput = '';
        let nextNote: string | undefined;
        if (targetAnchor.column === 'payments') {
          nextInput = latestRow.label;
          nextNote = latestRow.labelNote;
        } else if (targetAnchor.column === 'remarks') {
          nextInput = latestRow.remarks || '';
          nextNote = latestRow.remarksNote;
        } else if (targetAnchor.column === 'monthly' || targetAnchor.column === 'cutoff15th') {
          const c = targetAnchor.column === 'monthly' ? latestRow.monthly : latestRow.cutoff15th;
          nextInput =
            ['total', 'balance'].includes(targetAnchor.rowId) && !c?.rawInput?.startsWith('=') && c?.formula
              ? c.formula
              : c?.rawInput || '';
          nextNote = c?.note;
        } else {
          const customCell = latestRow.customCells?.[targetAnchor.column];
          nextInput = customCell?.rawInput || '';
          nextNote = customCell?.note;
        }

        setActiveCell((prev) =>
          prev && prev.rowId === targetAnchor.rowId && prev.column === targetAnchor.column
            ? {
                ...prev,
                rowLabel: latestRow.label,
                currentInput: nextInput,
                note: nextNote,
              }
            : prev
        );
      }

      const detailParts: string[] = [];
      if (result.formulasPastedCount > 0) {
        detailParts.push(
          `${result.formulasPastedCount} formula${result.formulasPastedCount === 1 ? '' : 's'}`
        );
      }
      if (result.notesPastedCount > 0) {
        detailParts.push(
          `${result.notesPastedCount} note${result.notesPastedCount === 1 ? '' : 's'}`
        );
      }
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(', ')})` : '';
      const fromText =
        payloadToUse.sourceSheetId !== targetMonth.id
          ? ` from "${payloadToUse.sourceSheetName}"`
          : '';

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: result.formulasPastedCount > 0 ? 'formula_update' : 'cell_edit',
        actionLabel: 'Cells Pasted',
        rowLabel: result.targetSummary,
        newValue: `${result.pastedCount} cell${result.pastedCount === 1 ? '' : 's'}${detailSuffix}`,
        description: `Pasted ${result.pastedCount} cell(s)${fromText} into ${result.targetSummary}${detailSuffix}`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: result.formulasPastedCount > 0 ? 'formula_update' : 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: result.targetSummary,
          newValue: `${result.pastedCount} cell${result.pastedCount === 1 ? '' : 's'}`,
          description: `Pasted ${result.pastedCount} cell(s)${fromText} into ${result.targetSummary}`,
        });
      }

      const skippedNote =
        result.skippedAutoCells > 0 ? ' Auto-calculated cells were preserved.' : '';
      emitToast({
        type: 'success',
        title: `Pasted ${result.pastedCount} ${result.pastedCount === 1 ? 'Cell' : 'Cells'}`,
        message: `Applied${fromText} to ${result.targetSummary}${detailSuffix}.${skippedNote}`,
        durationMs: 3200,
      });
    },
    [cellClipboard, months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline, emitToast]
  );

  // Merge contiguous cells across columns within a row
  const handleMergeRowCells = useCallback(
    (rowId: RowId, startCol: CellColumn, endCol: CellColumn) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const colOrder = getEffectiveColumnOrderForMonth(targetMonth);
      const mergedRow = mergeRowColumns(rowId, targetRow, startCol, endCol, colOrder);

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: mergedRow,
        },
        updatedAt: new Date().toISOString(),
      };

      const recalculated = recalculateMonthData(updatedMonth);
      persistMonths({
        ...months,
        [activeMonthId]: recalculated,
      });
      setActiveCell(null);

      const getColTitle = (c: string) =>
        c === 'monthly'
          ? targetMonth.columnHeaders?.monthly || 'Monthly'
          : c === 'cutoff15th'
          ? targetMonth.columnHeaders?.cutoff15th || 'Kinsenas'
          : c === 'remarks'
          ? targetMonth.columnHeaders?.remarks || 'Remarks'
          : targetMonth.columnHeaders?.customColumns?.find((x) => x.id === c)?.label || c;

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'cell_edit',
        actionLabel: 'Cells Merged',
        rowLabel: targetRow.label,
        column: `${getColTitle(startCol)} + ${getColTitle(endCol)}`,
        description: `Merged cells in "${targetRow.label}" from ${getColTitle(startCol)} to ${getColTitle(endCol)}`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: targetRow.label,
          column: `${getColTitle(startCol)} + ${getColTitle(endCol)}`,
          description: `Merged cells in "${targetRow.label}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Unmerge previously merged cells within a row
  const handleUnmergeRowCells = useCallback(
    (rowId: RowId, targetCol: CellColumn) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      const colOrder = getEffectiveColumnOrderForMonth(targetMonth);
      const unmergedRow = unmergeRowCells(rowId, targetRow, targetCol, colOrder);

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: unmergedRow,
        },
        updatedAt: new Date().toISOString(),
      };

      const recalculated = recalculateMonthData(updatedMonth);
      persistMonths({
        ...months,
        [activeMonthId]: recalculated,
      });
      setActiveCell(null);

      addChangeLog({
        sheetName: targetMonth.name,
        year: targetMonth.year || selectedYear,
        action: 'cell_edit',
        actionLabel: 'Cells Unmerged',
        rowLabel: targetRow.label,
        description: `Unmerged cells in "${targetRow.label}"`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: targetRow.label,
          description: `Unmerged cells in "${targetRow.label}"`,
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, selectedYear, isOnline]
  );

  // Save note to cell across any column (payments label, monthly, kinsenas, remarks)
  const handleSaveCellNote = useCallback(
    (noteText: string) => {
      if (!noteTarget) return;
      const { rowId, column } = noteTarget;
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      let updatedRow = { ...targetRow };

      if (column === 'payments') {
        updatedRow.labelNote = noteText || undefined;
      } else if (column === 'remarks') {
        updatedRow.remarksNote = noteText || undefined;
      } else if (column !== 'monthly' && column !== 'cutoff15th') {
        const existingCustomCell = targetRow.customCells?.[column] || { value: 0, rawInput: '' };
        updatedRow.customCells = {
          ...(targetRow.customCells || {}),
          [column]: {
            ...existingCustomCell,
            note: noteText || undefined,
          },
        };
      } else if (
        isMonthlyKinsenasMerged(rowId, targetRow, getEffectiveColumnOrderForMonth(targetMonth))
      ) {
        updatedRow.monthly = {
          ...targetRow.monthly,
          note: noteText || undefined,
        };
        updatedRow.cutoff15th = {
          ...targetRow.cutoff15th,
          note: noteText || undefined,
        };
      } else if (column === 'monthly') {
        updatedRow.monthly = {
          ...targetRow.monthly,
          note: noteText || undefined,
        };
      } else if (column === 'cutoff15th') {
        updatedRow.cutoff15th = {
          ...targetRow.cutoff15th,
          note: noteText || undefined,
        };
      }

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: updatedRow,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };

      persistMonths(updatedMonths);

      if (!isOnline) {
        addOfflineChange({
          action: 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: targetRow.label,
          column: String(column),
          newValue: noteText || 'Cleared note',
          description: noteText
            ? `Updated note on "${targetRow.label}"`
            : `Removed note on "${targetRow.label}"`,
        });
      }

      if (activeCell && activeCell.rowId === rowId && activeCell.column === column) {
        setActiveCell({
          ...activeCell,
          note: noteText || undefined,
        });
      }
    },
    [noteTarget, months, activeMonthId, currentMonth, activeCell, persistMonths, isOnline, selectedYear]
  );

  // Remove note attached to a specific cell
  const handleRemoveCellNote = useCallback(
    (rowId: RowId, column: CellColumn) => {
      const targetMonth = months[activeMonthId] || currentMonth;
      const targetRow = targetMonth.rows[rowId];
      if (!targetRow) return;

      let updatedRow = { ...targetRow };
      if (column === 'payments') updatedRow.labelNote = undefined;
      else if (column === 'remarks') updatedRow.remarksNote = undefined;
      else if (column !== 'monthly' && column !== 'cutoff15th') {
        const existingCustomCell = targetRow.customCells?.[column];
        if (existingCustomCell) {
          updatedRow.customCells = {
            ...(targetRow.customCells || {}),
            [column]: {
              ...existingCustomCell,
              note: undefined,
            },
          };
        }
      } else if (
        isMonthlyKinsenasMerged(rowId, targetRow, getEffectiveColumnOrderForMonth(targetMonth))
      ) {
        updatedRow.monthly = { ...targetRow.monthly, note: undefined };
        updatedRow.cutoff15th = { ...targetRow.cutoff15th, note: undefined };
      }
      else if (column === 'monthly') updatedRow.monthly = { ...targetRow.monthly, note: undefined };
      else if (column === 'cutoff15th') updatedRow.cutoff15th = { ...targetRow.cutoff15th, note: undefined };

      const updatedMonth: MonthData = {
        ...targetMonth,
        rows: {
          ...targetMonth.rows,
          [rowId]: updatedRow,
        },
        updatedAt: new Date().toISOString(),
      };

      const updatedMonths = {
        ...months,
        [activeMonthId]: updatedMonth,
      };
      persistMonths(updatedMonths);

      if (!isOnline) {
        addOfflineChange({
          action: 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: targetRow.label,
          column: String(column),
          description: `Removed note on "${targetRow.label}"`,
        });
      }

      if (activeCell && activeCell.rowId === rowId && activeCell.column === column) {
        setActiveCell({
          ...activeCell,
          note: undefined,
        });
      }
    },
    [months, activeMonthId, currentMonth, activeCell, persistMonths, isOnline, selectedYear]
  );

  // Save Salary configuration
  const handleSaveSalaryBreakdown = useCallback(
    (monthly: SalaryBreakdown, cutoff15th: SalaryBreakdown) => {
      const targetMonth = months[activeMonthId] || currentMonth;

      const updatedMonth: MonthData = {
        ...targetMonth,
        salaryBreakdown: {
          monthly,
          cutoff15th,
        },
      };

      const recalculated = recalculateMonthData(updatedMonth);
      const updatedMonths = {
        ...months,
        [activeMonthId]: recalculated,
      };

      persistMonths(updatedMonths);

      if (!isOnline) {
        addOfflineChange({
          action: 'cell_edit',
          sheetName: targetMonth.name,
          year: targetMonth.year || selectedYear,
          rowLabel: targetMonth.rows['salary']?.label || 'SALARY',
          description: 'Updated Salary Breakdown configuration',
        });
      }
    },
    [months, activeMonthId, currentMonth, persistMonths, isOnline, selectedYear]
  );

  // Create new month: default template has empty expense cells, preserved formulas, optional previous balance & deferred bills carryover
  const handleCreateMonth = (
    monthName: string,
    shouldCopyCurrent: boolean,
    manualSalaryMonthly?: number,
    manualSalaryKinsenas?: number,
    targetYear?: number,
    includePreviousBalance = true,
    carryOverDeferred = false,
    tableTitle?: string
  ) => {
    const yr = targetYear || selectedYear || 2026;
    const newId = `month_${Date.now()}`;
    const resolvedTableTitle =
      tableTitle && tableTitle.trim()
        ? tableTitle.trim().toUpperCase()
        : getDefaultTableTitle(monthName, yr);
    let newMonth: MonthData;

    // Carried over ending balance from previous month (or 0 when starting fresh / No Previous Balance)
    const carriedBalanceMonthly = hasAnySheets ? (currentMonth.rows['balance']?.monthly.value || 0) : 0;
    const carriedBalanceKinsenas = hasAnySheets ? (currentMonth.rows['balance']?.cutoff15th.value || 0) : 0;
    const effectiveCarriedMonthly =
      hasAnySheets && (shouldCopyCurrent || includePreviousBalance) ? carriedBalanceMonthly : 0;
    const effectiveCarriedKinsenas =
      hasAnySheets && (shouldCopyCurrent || includePreviousBalance) ? carriedBalanceKinsenas : 0;

    if (shouldCopyCurrent && hasAnySheets) {
      newMonth = {
        ...JSON.parse(JSON.stringify(currentMonth)),
        id: newId,
        name: monthName,
        sheetTitle: resolvedTableTitle,
        year: yr,
        salaryBreakdown: {
          monthly: {
            baseSalary: manualSalaryMonthly ?? currentMonth.salaryBreakdown.monthly.baseSalary,
            previousBalance: effectiveCarriedMonthly,
          },
          cutoff15th: {
            baseSalary: manualSalaryKinsenas ?? currentMonth.salaryBreakdown.cutoff15th.baseSalary,
            previousBalance: effectiveCarriedKinsenas,
          },
        },
        updatedAt: new Date().toISOString(),
      };
    } else {
      // Clean default template: All expenses are EMPTY except formula rows,
      // and salary equals (carried previous balance if enabled + manual input current salary)!
      newMonth = createEmptyDefaultMonth(
        newId,
        monthName,
        effectiveCarriedMonthly,
        effectiveCarriedKinsenas,
        manualSalaryMonthly ?? (hasAnySheets ? currentMonth.salaryBreakdown.monthly.baseSalary || 0 : 0),
        manualSalaryKinsenas ?? (hasAnySheets ? currentMonth.salaryBreakdown.cutoff15th.baseSalary || 0 : 0)
      );
      newMonth.year = yr;
      newMonth.sheetTitle = resolvedTableTitle;

      // Optional carryover of Deferred ("Next Payroll") bills from current sheet
      if (carryOverDeferred && currentMonth) {
        const srcOrder = currentMonth.rowOrder || INITIAL_ROW_ORDER;
        const targetOrder = [...(newMonth.rowOrder || INITIAL_ROW_ORDER)];

        for (const srcRowId of srcOrder) {
          const srcRow = currentMonth.rows[srcRowId];
          if (!srcRow || srcRow.rowType !== 'expense') continue;
          if (srcRow.remarks !== 'Next Payroll' && srcRow.remarks !== 'Deferred') continue;

          const monthlyVal = srcRow.monthly?.value || 0;
          const cutoffVal = srcRow.cutoff15th?.value || 0;
          if (monthlyVal <= 0 && cutoffVal <= 0) continue;

          const carryNote = `Deferred from ${currentMonth.name}`;
          const existingTarget = newMonth.rows[srcRowId];

          newMonth.rows[srcRowId] = {
            ...(existingTarget || srcRow),
            id: srcRowId,
            label: srcRow.label,
            rowType: 'expense',
            isAutoMetrobank: srcRow.isAutoMetrobank !== false,
            isCustomRow: srcRow.isCustomRow,
            monthly: {
              rawInput: monthlyVal > 0 ? String(monthlyVal) : '',
              value: monthlyVal,
              note: monthlyVal > 0 ? srcRow.monthly?.note || carryNote : undefined,
            },
            cutoff15th: {
              rawInput: cutoffVal > 0 ? String(cutoffVal) : '',
              value: cutoffVal,
              note: cutoffVal > 0 ? srcRow.cutoff15th?.note || carryNote : undefined,
            },
            remarks: '',
          };

          if (!targetOrder.includes(srcRowId)) {
            let insertAt = targetOrder.indexOf('total');
            if (insertAt === -1) insertAt = targetOrder.length;
            targetOrder.splice(insertAt, 0, srcRowId);
          }
        }
        newMonth.rowOrder = targetOrder;
      }
    }

    const existingYearSheets = Object.values(months).filter(
      (m) => (m.year || extractMonthKey(m).year) === yr
    );
    const maxSortOrder = existingYearSheets.reduce(
      (max, m, idx) => Math.max(max, typeof m.sortOrder === 'number' ? m.sortOrder : idx),
      -1
    );
    newMonth.sortOrder = maxSortOrder + 1;

    const recalculated = recalculateMonthData(newMonth);
    const updatedMonths = {
      ...months,
      [newId]: recalculated,
    };

    if (!managedYears.includes(yr)) {
      saveManagedYears([...managedYears, yr]);
    }
    setSelectedYear(yr);
    persistMonths(updatedMonths);
    handleSelectMonth(newId);

    addChangeLog({
      sheetName: monthName,
      year: yr,
      action: 'sheet_create',
      actionLabel: 'Sheet Created',
      description: `Created new monthly sheet "${monthName}" for Year ${yr}${
        !shouldCopyCurrent && carryOverDeferred ? ' with carried-over deferred bills' : ''
      }`,
    });

    if (!isOnline) {
      addOfflineChange({
        action: 'sheet_create',
        sheetName: monthName,
        year: yr,
        description: `Created new monthly sheet "${monthName}" (${yr})`,
      });
    }
  };

  // Rename sheet / month
  const handleRenameMonth = useCallback((monthId: string, newName: string) => {
    if (!newName.trim() || !months[monthId]) return;
    const targetMonth = months[monthId];
    const updated = {
      ...months,
      [monthId]: {
        ...targetMonth,
        name: newName.trim(),
      },
    };
    persistMonths(updated);

    addChangeLog({
      sheetName: newName.trim(),
      year: targetMonth.year || selectedYear,
      action: 'sheet_rename',
      actionLabel: 'Sheet Renamed',
      oldValue: targetMonth.name,
      newValue: newName.trim(),
      description: `Renamed sheet "${targetMonth.name}" to "${newName.trim()}"`,
    });

    if (!isOnline) {
      addOfflineChange({
        action: 'sheet_rename',
        sheetName: newName.trim(),
        year: targetMonth.year || selectedYear,
        oldValue: targetMonth.name,
        newValue: newName.trim(),
        description: `Renamed sheet "${targetMonth.name}" to "${newName.trim()}"`,
      });
    }
  }, [months, persistMonths, selectedYear, isOnline]);

  // Duplicate sheet / month
  const handleDuplicateMonth = useCallback((monthId: string) => {
    const sourceMonth = months[monthId];
    if (!sourceMonth) return;
    const newId = `month_${Date.now()}`;
    const dupYear = sourceMonth.year || selectedYear;
    const sameYearSheets = Object.values(months).filter(
      (m) => (m.year || extractMonthKey(m).year) === dupYear
    );
    const maxDupOrder = sameYearSheets.reduce(
      (max, m, idx) => Math.max(max, typeof m.sortOrder === 'number' ? m.sortOrder : idx),
      -1
    );
    const duplicated: MonthData = {
      ...JSON.parse(JSON.stringify(sourceMonth)),
      id: newId,
      name: `${sourceMonth.name} (Copy)`,
      sortOrder: maxDupOrder + 1,
      updatedAt: new Date().toISOString(),
    };
    const updatedMonths = {
      ...months,
      [newId]: duplicated,
    };
    persistMonths(updatedMonths);
    handleSelectMonth(newId);

    addChangeLog({
      sheetName: duplicated.name,
      year: dupYear,
      action: 'sheet_duplicate',
      actionLabel: 'Sheet Duplicated',
      description: `Duplicated sheet from "${sourceMonth.name}" to "${duplicated.name}"`,
    });

    if (!isOnline) {
      addOfflineChange({
        action: 'sheet_duplicate',
        sheetName: duplicated.name,
        year: duplicated.year || selectedYear,
        description: `Duplicated sheet "${sourceMonth.name}" to "${duplicated.name}"`,
      });
    }
  }, [months, persistMonths, selectedYear, isOnline]);

  // Reorder sheet tabs in the currently displayed year and persist order across reloads & cloud sync
  const handleReorderMonths = useCallback(
    (orderedIds: string[]) => {
      if (orderedIds.length < 2) return;
      const nowIso = new Date().toISOString();
      const updated: Record<string, MonthData> = {};

      // Preserve insertion order for reordered sheets in the active year first, then keep other years
      const orderedSet = new Set(orderedIds);
      orderedIds.forEach((id, idx) => {
        const sheet = months[id];
        if (!sheet) return;
        updated[id] = {
          ...sheet,
          sortOrder: idx,
          updatedAt: nowIso,
        };
      });

      Object.entries(months).forEach(([id, sheet]) => {
        if (!orderedSet.has(id)) {
          updated[id] = sheet;
        }
      });

      persistMonths(updated);

      const orderSummary = orderedIds
        .map((id) => months[id]?.name)
        .filter(Boolean)
        .join(' → ');

      addChangeLog({
        sheetName: `${selectedYear} Workbook`,
        year: selectedYear,
        action: 'sheet_reorder',
        actionLabel: 'Tabs Reordered',
        description: `Rearranged sheet tab order: ${orderSummary}`,
      });

      if (!isOnline) {
        addOfflineChange({
          action: 'sheet_reorder',
          sheetName: `${selectedYear} Workbook`,
          year: selectedYear,
          description: `Rearranged sheet tab order: ${orderSummary}`,
        });
      }
    },
    [months, persistMonths, selectedYear, isOnline]
  );

  // Delete sheet / month
  const handleDeleteMonth = useCallback((monthId: string) => {
    const monthKeys = Object.keys(months);
    if (monthKeys.length <= 1) {
      setActionModal({
        variant: 'blocked',
        title: 'Cannot Delete Sheet',
        message: 'Cannot delete the only sheet in the workbook.',
        detail: 'Add or duplicate another sheet first before removing this sheet.',
      });
      return;
    }
    const monthToDelete = months[monthId];
    const newMonths = { ...months };
    delete newMonths[monthId];
    persistMonths(newMonths);

    addChangeLog({
      sheetName: monthToDelete?.name || monthId,
      year: monthToDelete?.year || selectedYear,
      action: 'sheet_delete',
      actionLabel: 'Sheet Deleted',
      description: `Deleted monthly sheet "${monthToDelete?.name || monthId}"`,
    });

    if (!isOnline) {
      addOfflineChange({
        action: 'sheet_delete',
        sheetName: monthToDelete?.name || monthId,
        year: monthToDelete?.year || selectedYear,
        description: `Deleted monthly sheet "${monthToDelete?.name || monthId}"`,
      });
    }

    if (activeMonthId === monthId) {
      const remainingKeys = Object.keys(newMonths);
      const nextKey = remainingKeys[0];
      if (nextKey) {
        handleSelectMonth(nextKey);
      }
    }
  }, [months, activeMonthId, persistMonths, selectedYear, isOnline]);

  // Handle triggered print or PDF generation
  const handleTriggerPrint = useCallback(
    (targetSheet: 'active' | 'summary' | 'year' | 'all' | 'changelog', isPdf: boolean) => {
      const yearMonths: Record<string, MonthData> = {};
      Object.entries(months).forEach(([k, m]) => {
        if ((m.year && m.year === selectedYear) || (m.name && m.name.includes(String(selectedYear)))) {
          yearMonths[k] = m;
        }
      });
      const ctx = {
        months,
        yearMonths: Object.keys(yearMonths).length > 0 ? yearMonths : months,
        currentMonth,
        currentYear: selectedYear,
      };
      if (isPdf) {
        downloadBudgetPdf(targetSheet, ctx);
      } else {
        printBudgetDirectly(targetSheet, ctx);
      }
    },
    [months, selectedYear, currentMonth]
  );

  // Import handler for Excel / CSV
  const handleImportSuccess = (
    updatedMonths: Record<string, MonthData>,
    newActiveMonthId?: string
  ) => {
    persistMonths(updatedMonths);
    const targetKey =
      newActiveMonthId && updatedMonths[newActiveMonthId]
        ? newActiveMonthId
        : Object.keys(updatedMonths)[0];
    if (targetKey && updatedMonths[targetKey]) {
      const targetYear =
        updatedMonths[targetKey].year || extractMonthKey(updatedMonths[targetKey]).year;
      if (targetYear) {
        if (!managedYears.includes(targetYear)) {
          saveManagedYears([...managedYears, targetYear]);
        }
        setSelectedYear(targetYear);
      }
      handleSelectMonth(targetKey);
    }
  };

  // Reset to default template (blank on shared deployment, sample template in dev preview)
  const handleResetSampleData = () => {
    const confirmText = isSharedPublicDeployment()
      ? 'Reset all budget data to a blank starter template?'
      : 'Reset all budget data to default template from your spreadsheet?';
    setActionModal({
      variant: 'blocked',
      title: 'Reset Budget Workbook?',
      message: confirmText,
      detail: `You can undo immediately with ${PLATFORM_SHORTCUTS.undo} or restore from a JSON/cloud backup.`,
      confirmLabel: 'Reset Workbook',
      onConfirm: () => {
        const pairedMonths = isSharedPublicDeployment()
          ? createPairedBlankMonths()
          : createPairedDefaultMonths();
        persistMonths(pairedMonths);
        const firstId = Object.keys(pairedMonths)[0];
        if (firstId) handleSelectMonth(firstId);
      },
    });
  };

  /**
   * Restores spreadsheet data from Google Cloud backup snapshot.
   */
  const handleRestoreFromCloud = useCallback(() => {
    const backups = getCloudBackups();
    if (backups.length > 0 && backups[0].data && Object.keys(backups[0].data).length > 0) {
      const restored = backups[0].data;
      persistMonths(restored);
      const firstId = Object.keys(restored)[0];
      if (firstId) {
        setActiveMonthIdState(firstId);
        setActiveMonthId(firstId);
      }
    } else {
      // If no cloud backup snapshot exists yet, initialize a cloud snapshot of the current months
      const currentSnapshot = loadSavedMonths();
      persistMonths(currentSnapshot);
      createGoogleCloudBackup(currentSnapshot, securityProfile);
      const firstId = Object.keys(currentSnapshot)[0];
      if (firstId) {
        setActiveMonthIdState(firstId);
        setActiveMonthId(firstId);
      }
    }
    // Mark session as unlocked
    setSecurityProfile((prev) => {
      const updated = {
        ...prev,
        isSessionUnlocked: true,
        hasBiometrics: false,
        biometricBound: false,
      };
      saveSecurityProfile(updated);
      return updated;
    });
  }, [persistMonths, securityProfile]);

  /**
   * Initializes a fresh, clean default spreadsheet template.
   */
  const handleCreateNewSheet = useCallback(() => {
    // Generate fresh clean month (blank on shared deployment)
    const defaultMonth = isSharedPublicDeployment()
      ? Object.values(createPairedBlankMonths())[0]
      : createDefaultMonth();
    const freshMonths = { [defaultMonth.id]: defaultMonth };
    persistMonths(freshMonths);
    setActiveMonthIdState(defaultMonth.id);
    setActiveMonthId(defaultMonth.id);

    // Save cloud backup of the clean sheet
    createGoogleCloudBackup(freshMonths, securityProfile);

    // Mark session as unlocked
    setSecurityProfile((prev) => {
      const updated = {
        ...prev,
        isSessionUnlocked: true,
        hasBiometrics: false,
        biometricBound: false,
      };
      saveSecurityProfile(updated);
      return updated;
    });
  }, [persistMonths, securityProfile]);

  return (
    <div className="h-dvh max-h-dvh print:h-auto print:max-h-none print:overflow-visible w-full max-w-full min-w-0 flex flex-col font-sans overflow-hidden bg-slate-100 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors duration-150">
      {/* 1. Header with strict Top Bar Contract */}
      <div className="w-full min-w-0 shrink-0 no-print">
        <TopNav
          activeTab={activeTab}
          onTabChange={setActiveTab}
          onNewMonth={() => setIsNewMonthModalOpen(true)}
          onOpenImportExport={() => setIsImportExportModalOpen(true)}
          onOpenSettings={() => setIsSettingsModalOpen(true)}
          securityProfile={securityProfile}
          currentMonthName={currentMonth.name}
          isOnline={isOnline}
          offlineCount={offlineCount}
          onOpenSyncModal={() => setIsSyncModalOpen(true)}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          saveSyncActivity={saveSyncActivity}
        />
      </div>

      {/* 2. Modern Sheet Selector & Quick KPI Bar */}
      <div className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-2.5 sm:px-5 py-1.5 shrink-0 no-print transition-colors">
        <div className="w-full mx-auto flex flex-col xl:flex-row items-center justify-center gap-2 xl:gap-5">
          {/* Year Switcher & Quick Actions */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
            {/* Modern Year Selection Button & Dropdown Menu */}
            <div className="relative" ref={yearDropdownRef}>
              <button
                type="button"
                onClick={() => {
                  setIsYearDropdownOpen((prev) => !prev);
                  setYearActionError(null);
                  setConfirmDeleteYear(null);
                }}
                className="inline-flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs sm:text-[13px] lg:text-sm leading-5 whitespace-nowrap shadow-2xs transition-all cursor-pointer group hover:border-slate-400 dark:hover:border-slate-600"
                title="Click to select, add, or delete calendar year"
              >
                <Calendar className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-black text-slate-900 dark:text-slate-100 font-mono tracking-tight">
                  {selectedYear}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform duration-200 ${
                    isYearDropdownOpen ? 'rotate-180 text-emerald-600 dark:text-emerald-400' : 'group-hover:text-slate-700 dark:group-hover:text-slate-300'
                  }`}
                />
              </button>

              {/* Year Selection Dropdown Menu */}
              {isYearDropdownOpen && (
                <div className="absolute left-0 top-full mt-1.5 w-64 lg:w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-50 py-1.5 animate-in fade-in zoom-in-95 duration-150">
                  <div className="px-3 py-1.5 text-[11px] lg:text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    <span>Calendar Years</span>
                    <span className="font-mono text-slate-400 dark:text-slate-500">{availableYears.length}</span>
                  </div>

                  <div className="py-1 max-h-56 overflow-y-auto">
                    {availableYears.map((yr) => {
                      const sheetsInYr = Object.values(months).filter(
                        (m) => (m.year || extractMonthKey(m).year) === yr
                      );
                      const count = sheetsInYr.length;
                      const isCurrentYear = yr === selectedYear;

                      return (
                        <div
                          key={yr}
                          className={`px-2 py-1 flex items-center justify-between gap-1 transition-colors ${
                            isCurrentYear
                              ? 'bg-emerald-50/80 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-200 font-bold'
                              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectYear(yr)}
                            className="flex-1 text-left px-1.5 py-1 text-xs lg:text-sm flex items-center justify-between cursor-pointer min-w-0"
                          >
                            <div className="flex items-center gap-2">
                              <Calendar
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  isCurrentYear ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'
                                }`}
                              />
                              <span className="font-mono font-bold text-sm lg:text-base">{yr}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] lg:text-xs font-normal text-slate-400 dark:text-slate-500 font-mono">
                                {count} {count === 1 ? 'sheet' : 'sheets'}
                              </span>
                              {isCurrentYear && (
                                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              )}
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setYearActionError(null);
                              if (availableYears.length <= 1) {
                                setYearActionError('At least one year must remain.');
                                return;
                              }
                              const remainingEntries = Object.entries(months).filter(
                                ([_, m]) => (m.year || extractMonthKey(m).year) !== yr
                              );
                              if (count > 0 && remainingEntries.length === 0) {
                                setYearActionError('Cannot delete the only year with sheets.');
                                return;
                              }
                              if (count > 0 && confirmDeleteYear !== yr) {
                                setConfirmDeleteYear(yr);
                                return;
                              }

                              // Perform deletion
                              const nextYears = saveManagedYears(
                                availableYears.filter((y) => y !== yr)
                              );
                              if (count > 0) {
                                const remainingMonths = Object.fromEntries(remainingEntries);
                                persistMonths(remainingMonths);
                                addChangeLog({
                                  sheetName: `Year ${yr}`,
                                  year: yr,
                                  action: 'sheet_delete',
                                  actionLabel: 'Year Deleted',
                                  description: `Deleted Year ${yr} and ${count} monthly sheet(s)`,
                                });
                                if (!isOnline) {
                                  addOfflineChange({
                                    action: 'sheet_delete',
                                    sheetName: `Year ${yr}`,
                                    year: yr,
                                    description: `Deleted Year ${yr} and ${count} monthly sheet(s)`,
                                  });
                                }
                              }
                              if (noDataPopupYear === yr) {
                                setNoDataPopupYear(null);
                              }
                              if (yr === selectedYear && nextYears.length > 0) {
                                const fallbackMonth = remainingEntries[0]?.[1];
                                const nextYear =
                                  (fallbackMonth
                                    ? fallbackMonth.year || extractMonthKey(fallbackMonth).year
                                    : nextYears[0]) || nextYears[0];
                                setSelectedYear(nextYear);
                                if (fallbackMonth) {
                                  setActiveMonthIdState(fallbackMonth.id);
                                  setActiveMonthId(fallbackMonth.id);
                                }
                              }
                              setConfirmDeleteYear(null);
                            }}
                            disabled={availableYears.length <= 1}
                            title={
                              availableYears.length <= 1
                                ? 'Cannot delete the only remaining year'
                                : `Delete Year ${yr}`
                            }
                            className={`p-1.5 rounded-md transition-colors shrink-0 ${
                              availableYears.length <= 1
                                ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed'
                                : confirmDeleteYear === yr
                                ? 'bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 cursor-pointer'
                                : 'text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer'
                            }`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {/* Inline Confirmation Prompt for Deleting a Year That Has Sheets */}
                  {confirmDeleteYear !== null && (
                    <div className="mx-2 mt-1 mb-1.5 p-2 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-[11px] text-rose-900 dark:text-rose-200 space-y-1.5">
                      <p className="font-semibold leading-snug">
                        Delete <span className="font-mono font-bold">{confirmDeleteYear}</span> and all its sheets?
                      </p>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteYear(null);
                          }}
                          className="px-2 py-1 rounded-md bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 font-semibold cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const yr = confirmDeleteYear;
                            const remainingEntries = Object.entries(months).filter(
                              ([_, m]) => (m.year || extractMonthKey(m).year) !== yr
                            );
                            const deletedCount = Object.keys(months).length - remainingEntries.length;
                            const nextYears = saveManagedYears(
                              availableYears.filter((y) => y !== yr)
                            );
                            if (deletedCount > 0) {
                              const remainingMonths = Object.fromEntries(remainingEntries);
                              persistMonths(remainingMonths);
                              addChangeLog({
                                sheetName: `Year ${yr}`,
                                year: yr,
                                action: 'sheet_delete',
                                actionLabel: 'Year Deleted',
                                description: `Deleted Year ${yr} and ${deletedCount} monthly sheet(s)`,
                              });
                              if (!isOnline) {
                                addOfflineChange({
                                  action: 'sheet_delete',
                                  sheetName: `Year ${yr}`,
                                  year: yr,
                                  description: `Deleted Year ${yr} and ${deletedCount} monthly sheet(s)`,
                                });
                              }
                            }
                            if (noDataPopupYear === yr) {
                              setNoDataPopupYear(null);
                            }
                            if (yr === selectedYear && nextYears.length > 0) {
                              const fallbackMonth = remainingEntries[0]?.[1];
                              const nextYear =
                                (fallbackMonth
                                  ? fallbackMonth.year || extractMonthKey(fallbackMonth).year
                                  : nextYears[0]) || nextYears[0];
                              setSelectedYear(nextYear);
                              if (fallbackMonth) {
                                setActiveMonthIdState(fallbackMonth.id);
                                setActiveMonthId(fallbackMonth.id);
                              }
                            }
                            setConfirmDeleteYear(null);
                            setYearActionError(null);
                          }}
                          className="px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Inline Error Message */}
                  {yearActionError && (
                    <div className="mx-2 mt-1 mb-1 px-2 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                      {yearActionError}
                    </div>
                  )}

                  {/* Add Custom Calendar Year Footer */}
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const parsed = parseInt(newYearInput.trim(), 10);
                      if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
                        setYearActionError('Enter a valid year (2000–2100).');
                        return;
                      }
                      if (availableYears.includes(parsed)) {
                        setYearActionError(`Year ${parsed} already exists.`);
                        return;
                      }
                      saveManagedYears([...availableYears, parsed]);
                      setNewYearInput('');
                      setYearActionError(null);
                      setConfirmDeleteYear(null);
                    }}
                    className="px-2.5 pt-2 mt-1 border-t border-slate-100 dark:border-slate-800 flex items-center gap-1.5"
                  >
                    <input
                      type="number"
                      min={2000}
                      max={2100}
                      value={newYearInput}
                      onChange={(e) => {
                        setNewYearInput(e.target.value);
                        if (yearActionError) setYearActionError(null);
                      }}
                      placeholder="Add year (e.g. 2028)"
                      className="flex-1 min-w-0 px-2 py-1 text-xs font-mono bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </form>
                </div>
              )}
            </div>

            <button
              onClick={() => setIsNewMonthModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs sm:text-[13px] lg:text-sm leading-5 whitespace-nowrap font-semibold text-slate-700 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg border border-slate-300/80 dark:border-slate-700 transition-colors cursor-pointer shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Add Sheet</span>
            </button>

            <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">·</span>

            {/* Direct trigger for importing, exporting, and printing */}
            <button
              type="button"
              onClick={() => setIsImportExportModalOpen(true)}
              className="inline-flex items-center gap-1.5 text-xs sm:text-[13px] lg:text-sm leading-5 whitespace-nowrap text-slate-700 dark:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700 px-2.5 py-1 rounded-lg font-semibold transition-colors cursor-pointer shadow-2xs"
              title="Import, export, or print / save as PDF"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Import / Export / Print</span>
            </button>

            <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">·</span>

            {/* International Currency Toggle */}
            <div ref={currencyDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => setIsCurrencyMenuOpen((prev) => !prev)}
                aria-expanded={isCurrencyMenuOpen}
                aria-haspopup="listbox"
                title={`Display currency: ${currency.name} (${currency.code})`}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs sm:text-[13px] lg:text-sm leading-5 whitespace-nowrap font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300/80 dark:border-slate-700 rounded-lg transition-colors cursor-pointer shadow-2xs"
              >
                <Globe className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                  {currency.symbol.trim()} {currency.code}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-500 dark:text-slate-400 transition-transform duration-150 ${
                    isCurrencyMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isCurrencyMenuOpen && (
                <div className="absolute left-0 mt-1.5 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl py-2 z-50">
                  <div className="px-3 pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      Display Currency
                    </div>
                    <div className="mt-1.5 grid grid-cols-4 gap-1">
                      {(['PHP', 'USD', 'EUR', 'GBP'] as const).map((quickCode) => {
                        const quickCfg = SUPPORTED_CURRENCIES.find((c) => c.code === quickCode);
                        if (!quickCfg) return null;
                        const active = currencyCode === quickCode;
                        return (
                          <button
                            key={quickCode}
                            type="button"
                            onClick={() => {
                              setCurrency(quickCode);
                              setIsCurrencyMenuOpen(false);
                            }}
                            className={`px-1.5 py-1 rounded-md text-xs font-mono font-bold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                            }`}
                          >
                            {quickCfg.symbol.trim()} {quickCfg.code}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="max-h-56 overflow-y-auto px-1 space-y-0.5" role="listbox">
                    {SUPPORTED_CURRENCIES.map((item) => {
                      const active = currencyCode === item.code;
                      return (
                        <button
                          key={item.code}
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            setCurrency(item.code);
                            setIsCurrencyMenuOpen(false);
                          }}
                          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs sm:text-[13px] transition-colors cursor-pointer ${
                            active
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 font-bold'
                              : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="inline-flex items-center justify-center w-8 px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-xs font-bold text-slate-800 dark:text-slate-200 shrink-0">
                              {item.symbol.trim()}
                            </span>
                            <div className="text-left truncate">
                              <span className="font-mono font-bold mr-1.5">{item.code}</span>
                              <span className="text-slate-500 dark:text-slate-400 font-normal">
                                {item.name}
                              </span>
                            </div>
                          </div>
                          {active && (
                            <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Main Body Content Viewport (Maximizes available screen space, shows internal scrollbars when needed) */}
      <main className="flex-1 min-h-0 overflow-hidden w-full mx-auto px-1.5 sm:px-3 md:px-4 py-1.5 sm:py-2 flex flex-col gap-1.5">
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Tab 1: Interactive Spreadsheet Table */}
          {activeTab === 'sheet' && (
            hasDataForSelectedYear && currentMonth ? (
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                <BudgetTable
                  monthData={currentMonth}
                  activeCell={activeCell}
                  onSelectCell={(rowId, column, currentInput, note) => {
                    if (!rowId || !column) {
                      setActiveCell(null);
                      return;
                    }
                    const colOrder = getEffectiveColumnOrderForMonth(currentMonth);
                    const rowRanges = getEffectiveRowMergeRanges(
                      rowId,
                      currentMonth.rows[rowId],
                      colOrder
                    );
                    const isCellMerged = Boolean(
                      findMergeRangeCoveringColumn(rowRanges, column, colOrder)
                    );
                    setActiveCell({
                      rowId,
                      rowLabel: currentMonth.rows[rowId]?.label || rowId,
                      column,
                      currentInput,
                      note,
                      isMerged: isCellMerged,
                    });
                  }}
                  onUpdateCellInput={handleUpdateCellInput}
                  onUpdateRowLabel={handleUpdateRowLabel}
                  onUpdateRemarks={handleUpdateRemarks}
                  onOpenNotePopover={(rowId, column, currentNote, cellTitle) => {
                    setNoteTarget({
                      rowId,
                      column,
                      title: cellTitle,
                      initialNote: currentNote || '',
                    });
                  }}
                  onRemoveCellNote={handleRemoveCellNote}
                  onOpenSalaryModal={() => setIsSalaryModalOpen(true)}
                  onUpdateSheetTitle={handleUpdateSheetTitle}
                  onAddLoanRow={handleAddLoanRow}
                  onAddPaymentRow={handleAddPaymentRow}
                  onAddNewPaymentItem={handleAddNewPaymentItem}
                  onDeleteCustomRow={handleDeleteCustomRow}
                  onDeleteRow={handleDeleteRow}
                  onUpdateColumnHeader={handleUpdateColumnHeader}
                  onUpdateCustomCellInput={handleUpdateCustomCellInput}
                  onAddColumn={handleAddColumn}
                  onRemoveColumn={handleRemoveColumn}
                  onRestoreStandardColumns={handleRestoreStandardColumns}
                  onUpdateCustomColumnLabel={handleUpdateCustomColumnLabel}
                  onMergeRowCells={handleMergeRowCells}
                  onUnmergeRowCells={handleUnmergeRowCells}
                  onReorderRows={handleReorderRows}
                  canUndo={undoStack.length > 0}
                  canRedo={redoStack.length > 0}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  onBatchUpdateRemarks={handleBatchUpdateRemarks}
                  cellClipboard={cellClipboard}
                  onCopyCells={handleCopyCells}
                  onPasteCells={handlePasteCells}
                  onClearClipboard={() => setCellClipboard(null)}
                />
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-6 sm:p-8 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-xl text-center shadow-2xs space-y-4">
                <div
                  className={`w-16 h-16 rounded-2xl border flex items-center justify-center shadow-inner ${
                    !hasAnySheets
                      ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                      : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {!hasAnySheets ? (
                    <FileSpreadsheet className="w-8 h-8" />
                  ) : (
                    <AlertCircle className="w-8 h-8" />
                  )}
                </div>
                <div className="max-w-md lg:max-w-lg space-y-1.5">
                  <div
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] lg:text-xs font-mono font-bold ${
                      !hasAnySheets
                        ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                        : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300'
                    }`}
                  >
                    <span>{!hasAnySheets ? 'CLEAN START' : `YEAR ${selectedYear}`}</span>
                  </div>
                  <h2 className="text-xl lg:text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                    {!hasAnySheets ? 'Start Your Budget Workspace' : 'No Data Found'}
                  </h2>
                  <p className="text-xs lg:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                    {!hasAnySheets
                      ? `No default sheet is preloaded. Add your first budget sheet for ${selectedYear} to begin—the quick tour and interactive tips will start right after.`
                      : `There are no budget sheets or financial records found for Year ${selectedYear}.`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsNewMonthModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs lg:text-sm font-bold rounded-lg shadow-xs cursor-pointer transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>{!hasAnySheets ? 'Add Your First Sheet' : `Create First Sheet for ${selectedYear}`}</span>
                </button>
              </div>
            )
          )}

          {/* Tab 2: Summary Sheet with Visual Graphs & Multi-Month Analytics */}
          {activeTab === 'charts' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {hasDataForSelectedYear && currentMonth ? (
                <DataVisualization
                  key={`charts_${coachReplayTick}`}
                  monthData={currentMonth}
                  allMonths={displayedMonthsForTabs}
                  onSelectMonth={handleSelectMonth}
                  onCardChange={setChartsCardIndex}
                />
              ) : (
                <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center p-6 sm:p-8 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-xl text-center shadow-2xs space-y-4">
                  <div
                    className={`w-16 h-16 rounded-2xl border flex items-center justify-center shadow-inner ${
                      !hasAnySheets
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                        : 'bg-rose-50 dark:bg-rose-950/60 border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {!hasAnySheets ? (
                      <FileSpreadsheet className="w-8 h-8" />
                    ) : (
                      <AlertCircle className="w-8 h-8" />
                    )}
                  </div>
                  <div className="max-w-md lg:max-w-lg space-y-1.5">
                    <div
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] lg:text-xs font-mono font-bold ${
                        !hasAnySheets
                          ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                          : 'bg-rose-100 dark:bg-rose-950/70 text-rose-800 dark:text-rose-300'
                      }`}
                    >
                      <span>{!hasAnySheets ? 'CLEAN START' : `YEAR ${selectedYear}`}</span>
                    </div>
                    <h2 className="text-xl lg:text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                      {!hasAnySheets ? 'Add a Sheet to View Summary & Graphs' : 'No Data Found'}
                    </h2>
                    <p className="text-xs lg:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                      {!hasAnySheets
                        ? 'No default sheet is preloaded. Add your first budget sheet first—then charts, tour, and interactive tips will appear.'
                        : `There are no summary charts or analytics to display because no sheets exist for Year ${selectedYear}.`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsNewMonthModalOpen(true)}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs lg:text-sm font-bold rounded-lg shadow-xs cursor-pointer transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    <span>{!hasAnySheets ? 'Add Your First Sheet' : `Create First Sheet for ${selectedYear}`}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Audit Change Log Sheet */}
          {activeTab === 'changelog' && (
            <div className="flex-1 min-h-0 flex flex-col">
              <ChangeLogSheet
                currentYear={selectedYear}
                hasData={hasDataForSelectedYear}
                onAddNewMonth={() => setIsNewMonthModalOpen(true)}
              />
            </div>
          )}
        </div>

        {/* Excel-style Persistent Bottom Sheet Tabs dock */}
        <div className="shrink-0 no-print pb-safe-x">
          <MonthSheetTabs
            months={displayedMonthsForTabs}
            activeMonthId={hasDataForSelectedYear ? activeMonthId : ''}
            onSelectMonth={handleSelectMonth}
            onAddNewMonth={() => setIsNewMonthModalOpen(true)}
            onRenameMonth={handleRenameMonth}
            onDuplicateMonth={handleDuplicateMonth}
            onDeleteMonth={handleDeleteMonth}
            onReorderMonths={handleReorderMonths}
            onOpenSummarySheet={() => setActiveTab('charts')}
            isSummaryActive={activeTab === 'charts'}
            onOpenChangeLog={() => setActiveTab('changelog')}
            isChangeLogActive={activeTab === 'changelog'}
            isTableActive={activeTab === 'sheet'}
          />
        </div>
      </main>

      {/* 5. Locked Minimalist Clean Footer (Non-editable, permanently visible at bottom) */}
      <footer
        aria-label="Application attribution"
        className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 pt-1.5 sm:pt-2 pb-safe-footer shrink-0 select-none pointer-events-none transition-colors"
      >
        <div className="w-full mx-auto flex items-center justify-center text-xs sm:text-[13px] lg:text-sm text-slate-500 dark:text-slate-400 font-medium text-center">
          {LOCKED_AUTHOR_FOOTER.text}
        </div>
      </footer>

      {/* Modals & Popovers */}
      <CellNotePopover
        isOpen={Boolean(noteTarget)}
        cellTitle={noteTarget?.title || ''}
        initialNote={noteTarget?.initialNote || ''}
        onSave={handleSaveCellNote}
        onClose={() => setNoteTarget(null)}
      />

      <SalaryConfigModal
        isOpen={isSalaryModalOpen}
        onClose={() => setIsSalaryModalOpen(false)}
        monthlySalary={currentMonth.salaryBreakdown.monthly}
        cutoff15thSalary={currentMonth.salaryBreakdown.cutoff15th}
        onSave={handleSaveSalaryBreakdown}
      />

      <NewMonthModal
        isOpen={isNewMonthModalOpen}
        onClose={() => setIsNewMonthModalOpen(false)}
        currentMonthName={hasAnySheets ? currentMonth.name : ''}
        carriedBalanceMonthly={hasAnySheets ? currentMonth.rows['balance']?.monthly.value || 0 : 0}
        carriedBalanceKinsenas={hasAnySheets ? currentMonth.rows['balance']?.cutoff15th.value || 0 : 0}
        defaultBaseSalaryMonthly={hasAnySheets ? currentMonth.salaryBreakdown.monthly.baseSalary : 0}
        defaultBaseSalaryKinsenas={hasAnySheets ? currentMonth.salaryBreakdown.cutoff15th.baseSalary : 0}
        initialYear={selectedYear}
        availableYears={availableYears}
        deferredCount={hasAnySheets ? deferredStats.count : 0}
        deferredTotal={hasAnySheets ? deferredStats.total : 0}
        hasExistingSheets={hasAnySheets}
        onConfirm={handleCreateMonth}
      />

      <ImportExportModal
        isOpen={isImportExportModalOpen}
        onClose={() => setIsImportExportModalOpen(false)}
        months={months}
        currentMonth={currentMonth}
        currentYear={selectedYear}
        onImportSuccess={handleImportSuccess}
        onTriggerPrint={handleTriggerPrint}
      />

      {/* Settings Modal (Firebase Cloud Backup, Gmail OTP Sign-In, Admin Console, Portable HTML & Tour) */}
      <SettingsModal
        isOpen={isSettingsModalOpen}
        onClose={() => setIsSettingsModalOpen(false)}
        months={months}
        years={availableYears}
        activeMonthId={activeMonthId}
        onRestoreBackup={(restored) => {
          const ordered = normalizeMonthsTabOrder(restored, { stampMissing: true });
          const recalculated = normalizeMonthsTabOrder(recalculateWorkbookMonths(ordered), {
            stampMissing: false,
          });
          persistMonths(recalculated);
          const firstId = Object.keys(recalculated)[0];
          if (firstId && recalculated[firstId]) {
            const yr = recalculated[firstId].year || extractMonthKey(recalculated[firstId]).year;
            if (yr) setSelectedYear(yr);
            handleSelectMonth(firstId);
          }
        }}
        securityProfile={securityProfile}
        firebaseUid={firebaseUser?.uid || null}
        isOnline={isOnline}
        onUpdateSecurityProfile={(updated) => {
          setSecurityProfile(updated);
          saveSecurityProfile(updated);
        }}
        connectedFolderName={connectedDataFolder}
        onConnectedFolderChange={setConnectedDataFolder}
        onRestoreFolderData={(loaded: LoadedFolderDatabase) => {
          if (loaded.years && loaded.years.length > 0) {
            saveManagedYears(loaded.years);
          }
          if (loaded.changeLogs) {
            replaceChangeLogs(loaded.changeLogs);
          }
          if (loaded.offlineQueue) {
            replaceOfflineChanges(loaded.offlineQueue);
          }
          if (loaded.months && Object.keys(loaded.months).length > 0) {
            const ordered = normalizeMonthsTabOrder(loaded.months, { stampMissing: true });
            const recalculated = normalizeMonthsTabOrder(recalculateWorkbookMonths(ordered), {
              stampMissing: false,
            });
            persistMonths(recalculated);
            const targetId =
              loaded.activeMonthId && recalculated[loaded.activeMonthId]
                ? loaded.activeMonthId
                : Object.keys(recalculated)[0];
            if (targetId && recalculated[targetId]) {
              const yr = recalculated[targetId].year || extractMonthKey(recalculated[targetId]).year;
              if (yr) setSelectedYear(yr);
              handleSelectMonth(targetId);
            }
          }
        }}
        onOpenAdmin={() => setIsAdminModalOpen(true)}
        onReplayTour={() => setIsTourOpen(true)}
        onReplayCellTips={() => {
          if (!hasAnySheets) {
            setIsFirstSheetPromptOpen(true);
            return;
          }
          if (!hasDataForSelectedYear) {
            setNoDataPopupYear(selectedYear);
            return;
          }
          resetAllTabCoachTutorials();
          setChartsCardIndex(0);
          setActiveCell(null);
          setCoachReplayTick((prev) => prev + 1);
          setIsCoachTutorialOpen(true);
        }}
        onEmitToast={emitToast}
      />

      {/* Modern Offline & Online Sync Modal (Preserves & Uploads Offline Edits Permanently) */}
      <SyncOfflineModal
        isOpen={isSyncModalOpen}
        onClose={() => setIsSyncModalOpen(false)}
        isOnline={isOnline}
        offlineChanges={offlineChanges}
        months={months}
        securityProfile={securityProfile}
        firebaseUid={firebaseUser?.uid || null}
        onUpdateSecurityProfile={(updated) => {
          setSecurityProfile(updated);
          saveSecurityProfile(updated);
        }}
        onMonthsSynchronized={(synced) => {
          acknowledgeSyncedSnapshot(synced);
          handleRestoreMonthsFromSync(synced);
        }}
        onDiscardOfflineAndRestoreCloud={async () => {
          if (!firebaseUser?.uid || !isOnline) return false;
          const cloudMonths = await fetchSheetsFromFirestore(firebaseUser.uid);
          if (cloudMonths && Object.keys(cloudMonths).length > 0) {
            acknowledgeSyncedSnapshot(cloudMonths);
            handleRestoreMonthsFromSync(cloudMonths);
            return true;
          }
          return false;
        }}
        onEmitToast={emitToast}
        simulateOffline={simulateOffline}
        onToggleSimulateOffline={toggleSimulateOffline}
      />

      {/* Developer-Only Admin Console (Visible exclusively to archiejp21@gmail.com) */}
      <AdminModal
        isOpen={isAdminModalOpen}
        onClose={() => setIsAdminModalOpen(false)}
        currentEmail={securityProfile.isAuthenticated ? securityProfile.email : undefined}
        isOnline={isOnline}
        linkStatus={linkStatus}
        onCheckPublicLink={checkPublicLink}
        onEmitToast={emitToast}
      />

      {/* Guided Interactive Onboarding Tour Popup */}
      <OnboardingTourModal
        isOpen={isTourOpen}
        onClose={() => setIsTourOpen(false)}
        onOpenSettings={() => setIsSettingsModalOpen(true)}
      />

      {/* Contextual Floating Arrow Tutorial per Sheet / Swiped Page */}
      <FeatureCoachTutorial
        isOpen={isCoachTutorialOpen}
        scopeKey={activeCoachScopeKey}
        onComplete={() => setIsCoachTutorialOpen(false)}
        onSkip={() => setIsCoachTutorialOpen(false)}
      />

      {/* Modern 5-Second Loading Screen when Year is Selected */}
      {isLoadingYear && (
        <div className="pb-modal-backdrop z-50 flex items-center justify-center bg-slate-900/50 dark:bg-slate-950/75 backdrop-blur-sm transition-opacity duration-200">
          <div className="pb-modal-card overflow-y-auto bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl p-6 sm:p-7 flex flex-col items-center gap-4 max-w-sm lg:max-w-md w-full text-center animate-in zoom-in-95 duration-200 select-none">
            {/* Animated Modern Spinner & Calendar Icon */}
            <div className="relative flex items-center justify-center">
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shadow-inner">
                <Calendar className="w-8 h-8 text-emerald-600 dark:text-emerald-400 animate-pulse" />
              </div>
              <div className="absolute -inset-1 rounded-3xl border-2 border-emerald-500 border-t-transparent animate-spin" />
            </div>

            {/* Title & Status */}
            <div className="space-y-1.5 w-full">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 text-[11px] lg:text-xs font-mono font-bold mb-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                <span>FISCAL YEAR {loadingYearTarget}</span>
              </div>
              <h3 className="font-black text-slate-900 dark:text-slate-100 text-base sm:text-lg lg:text-xl tracking-tight">
                Refreshing {loadingYearTarget} Data Table...
              </h3>
              <p className="text-xs lg:text-sm text-slate-600 dark:text-slate-400 min-h-[36px] flex items-center justify-center font-medium px-2 leading-relaxed">
                {loadingMessage || `Loading ${loadingYearTarget} fiscal sheets & balances...`}
              </p>
            </div>

            {/* Modern Animated Progress Bar over 5 seconds */}
            <div className="w-full space-y-1.5">
              <div className="w-full bg-slate-100 dark:bg-slate-800 rounded-full h-2 overflow-hidden border border-slate-200 dark:border-slate-700 shadow-inner">
                <div
                  className="h-full bg-gradient-to-r from-emerald-500 to-teal-600 rounded-full transition-all duration-700 ease-out"
                  style={{ width: `${loadingProgress}%` }}
                />
              </div>
              <div className="flex justify-between items-center text-[10px] lg:text-xs text-slate-500 dark:text-slate-400 font-mono">
                <span>Refreshing Fiscal Data</span>
                <span className="font-bold text-emerald-700 dark:text-emerald-400">{loadingProgress}%</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* First-Time User Prompt: Add First Sheet BEFORE Onboarding Tour & Interactive Tips */}
      {isFirstSheetPromptOpen && !hasAnySheets && (
        <div
          className="pb-modal-backdrop z-[105] flex items-center justify-center bg-slate-950/70 backdrop-blur-xs animate-in fade-in duration-150 p-3 sm:p-4"
          onClick={() => setIsFirstSheetPromptOpen(false)}
        >
          <div
            className="pb-modal-card overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 max-w-md w-full p-6 text-center space-y-4 animate-in zoom-in-95 duration-150 select-none"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Add Your First Budget Sheet"
          >
            <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto shadow-inner">
              <Sparkles className="w-7 h-7" />
            </div>

            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/80 text-emerald-800 dark:text-emerald-300 text-[10px] lg:text-xs font-mono font-bold">
                <span>STEP 1 · CLEAN START</span>
              </div>
              <h3 className="text-lg lg:text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                Add Your First Budget Sheet
              </h3>
              <p className="text-xs lg:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                No default sheet is preloaded on the public link. Create your first budget sheet first, and the quick welcome tour and interactive cell tips will follow right after.
              </p>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-left space-y-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-emerald-700 dark:text-emerald-300">
                <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">1</span>
                <span>Add your first month or 15-day cutoff sheet</span>
              </div>
              <div className="flex items-center gap-2 font-medium text-slate-600 dark:text-slate-300">
                <span className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-black flex items-center justify-center shrink-0">2</span>
                <span>Take the quick walkthrough tour</span>
              </div>
              <div className="flex items-center gap-2 font-medium text-slate-600 dark:text-slate-300">
                <span className="w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-black flex items-center justify-center shrink-0">3</span>
                <span>Explore interactive spotlight tips on your live sheet</span>
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setIsFirstSheetPromptOpen(false);
                  setIsNewMonthModalOpen(true);
                }}
                autoFocus
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs lg:text-sm font-bold rounded-xl shadow-xs cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Add Your First Sheet</span>
              </button>
              <button
                type="button"
                onClick={() => setIsFirstSheetPromptOpen(false)}
                className="w-full py-2 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs lg:text-sm font-semibold rounded-xl cursor-pointer transition-colors"
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Error Popup Modal: "No Data Found." when an empty year is selected */}
      {noDataPopupYear !== null && (
        <div className="pb-modal-backdrop z-50 flex items-center justify-center bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs animate-in fade-in duration-150">
          <div
            className="pb-modal-card overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-700 max-w-sm lg:max-w-md w-full p-6 text-center space-y-4 animate-in zoom-in-95 duration-150 select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto shadow-inner">
              <AlertCircle className="w-7 h-7" />
            </div>

            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/80 text-rose-800 dark:text-rose-300 text-[10px] lg:text-xs font-mono font-bold">
                <span>YEAR {noDataPopupYear}</span>
              </div>
              <h3 className="text-lg lg:text-xl font-black text-slate-900 dark:text-slate-100 tracking-tight">
                No Data Found.
              </h3>
              <p className="text-xs lg:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                There are no budget sheets or financial records available for Year {noDataPopupYear}.
              </p>
            </div>

            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setNoDataPopupYear(null);
                  setIsNewMonthModalOpen(true);
                }}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 text-white text-xs lg:text-sm font-bold rounded-xl shadow-xs cursor-pointer transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Create Sheet for {noDataPopupYear}</span>
              </button>
              <button
                type="button"
                onClick={() => setNoDataPopupYear(null)}
                className="w-full py-2 px-4 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs lg:text-sm font-semibold rounded-xl cursor-pointer transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top-Anchored Modern Toast Notifications (All app notices appear cleanly at the top) */}
      <TopToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Public Web Link Update & Republish Changes Popup */}
      <UpdateChangesModal
        isOpen={Boolean(updateNoticeState)}
        release={updateNoticeState?.release || LATEST_RELEASE}
        previousReleases={(updateNoticeState?.history || RELEASE_NOTES).slice(1)}
        requiresReload={Boolean(updateNoticeState?.requiresReload)}
        onConfirmOk={handleConfirmUpdateOk}
      />

      {/* Styled In-App Confirmation / Warning / Status Dialog */}
      <ActionMessageModal
        isOpen={Boolean(actionModal)}
        variant={actionModal?.variant || 'info'}
        title={actionModal?.title || ''}
        message={actionModal?.message || ''}
        detail={actionModal?.detail}
        confirmLabel={actionModal?.confirmLabel}
        onConfirm={actionModal?.onConfirm}
        onClose={() => setActionModal(null)}
      />
    </div>
  );
}
