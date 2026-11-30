import React, { useState, useRef, useMemo, useEffect } from 'react';
import { MonthData } from '../types/budget';
import { ChangeLogEntry } from '../types/changelog';
import { parseCSVData, parseJSONBackup, ImportResult } from '../utils/importer';
import {
  exportMonthToExcel,
  exportAllMonthsToExcel,
  exportSummaryToExcel,
  importFromExcelFile,
} from '../utils/excelService';
import {
  exportMonthToCSV,
  exportAllMonthsToCSV,
  exportSummaryToCSV,
  exportAllMonthsToJSON,
} from '../utils/exporter';
import { extractMonthKey } from '../utils/monthGrouping';
import { generateJanuaryToPresentHistory } from '../utils/historyGenerator';
import { getChangeLogs, subscribeChangeLogs, exportChangeLogsToCSV } from '../utils/changeLogService';
import { getStoredPortableLock, type PortableLockMetadata } from '../utils/portableCrypto';
import { downloadBudgetPdf, printBudgetDirectly } from '../utils/printService';
import { PasswordConfirmModal } from './PasswordConfirmModal';
import { ActionMessageModal, type ActionMessageVariant } from './ActionMessageModal';
import { useCurrency } from '../hooks/useCurrency';
import {
  X,
  Upload,
  Download,
  FileSpreadsheet,
  FileCode,
  FileText,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  ArrowRight,
  Printer,
  FileDown,
  Layers,
  History,
  BarChart3,
  Calendar,
  Check,
} from 'lucide-react';

interface ImportExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  months?: Record<string, MonthData>;
  currentMonth?: MonthData;
  currentYear?: number;
  onImportSuccess: (updatedMonths: Record<string, MonthData>, activeMonthId?: string) => void;
  onTriggerPrint: (
    targetSheet: 'active' | 'summary' | 'year' | 'all' | 'changelog',
    isPdf: boolean
  ) => void;
}

export const ImportExportModal: React.FC<ImportExportModalProps> = ({
  isOpen,
  onClose,
  months = {},
  currentMonth,
  currentYear = 2026,
  onImportSuccess,
  onTriggerPrint,
}) => {
  const { currency } = useCurrency();
  // All hooks must be defined unconditionally at the top of the component
  const [activeTab, setActiveTab] = useState<'export' | 'print' | 'import' | 'template'>('export');
  const [pastedText, setPastedText] = useState('');
  const [importStatus, setImportStatus] = useState<{
    type: 'idle' | 'success' | 'error';
    message: string;
    detail?: string;
  }>({ type: 'idle', message: '' });

  // Export selection options
  const [selectedExportYear, setSelectedExportYear] = useState<number | null>(null);
  const [selectedExportSheetId, setSelectedExportSheetId] = useState<string>('');
  const [exportSheetTarget, setExportSheetTarget] = useState<
    'active' | 'summary' | 'year' | 'all' | 'changelog' | null
  >('summary');
  const [exportFormat, setExportFormat] = useState<'xlsx' | 'csv' | 'json'>('xlsx');
  const [allChangeLogs, setAllChangeLogs] = useState<ChangeLogEntry[]>(() => getChangeLogs());

  // Print selection options
  const [selectedPrintYear, setSelectedPrintYear] = useState<number | null>(null);
  const [selectedPrintSheetId, setSelectedPrintSheetId] = useState<string>('');
  const [printSheetTarget, setPrintSheetTarget] = useState<
    'active' | 'summary' | 'year' | 'all' | 'changelog' | null
  >('active');
  const [showSeedConfirm, setShowSeedConfirm] = useState(false);
  const [passwordConfirmRequest, setPasswordConfirmRequest] = useState<{
    title: string;
    description: string;
    run: () => void;
  } | null>(null);
  const [actionPopup, setActionPopup] = useState<{
    variant: ActionMessageVariant;
    title: string;
    message: string;
    detail?: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync change logs whenever modal is open
  useEffect(() => {
    if (!isOpen) return;
    setAllChangeLogs(getChangeLogs());
    const unsubscribe = subscribeChangeLogs(() => {
      setAllChangeLogs(getChangeLogs());
    });
    return unsubscribe;
  }, [isOpen]);

  // Safe month collection and filtering
  const safeMonths = useMemo(() => months || {}, [months]);
  const totalMonthsCount = useMemo(() => Object.keys(safeMonths).length, [safeMonths]);

  // Safe current month name
  const currentMonthName = useMemo(() => currentMonth?.name || 'Active Month', [currentMonth]);

  // Group sheets & summaries by year
  const sheetsByYear = useMemo(() => {
    const grouped: Record<number, Record<string, MonthData>> = {};
    Object.entries(safeMonths).forEach(([k, m]) => {
      if (!m) return;
      const yr = m.year || extractMonthKey(m).year;
      if (!yr) return;
      if (!grouped[yr]) grouped[yr] = {};
      grouped[yr][k] = m;
    });
    return grouped;
  }, [safeMonths]);

  // Group change logs by year
  const logsByYear = useMemo(() => {
    const grouped: Record<number, ChangeLogEntry[]> = {};
    allChangeLogs.forEach((log) => {
      let yr: number | null = null;
      if (log.year !== undefined && log.year !== null) {
        yr = log.year;
      } else if (log.timestamp) {
        const parsed = new Date(log.timestamp).getFullYear();
        if (!Number.isNaN(parsed)) yr = parsed;
      }
      if (!yr) return;
      if (!grouped[yr]) grouped[yr] = [];
      grouped[yr].push(log);
    });
    return grouped;
  }, [allChangeLogs]);

  // All years that actually have sheets, summary, or change log data
  const yearsWithData = useMemo(() => {
    const yearSet = new Set<number>();
    Object.entries(sheetsByYear).forEach(([yrStr, map]) => {
      if (Object.keys(map).length > 0) yearSet.add(Number(yrStr));
    });
    Object.entries(logsByYear).forEach(([yrStr, list]) => {
      if (list.length > 0) yearSet.add(Number(yrStr));
    });
    return Array.from(yearSet).sort((a, b) => a - b);
  }, [sheetsByYear, logsByYear]);

  const hasMultipleYearsWithData = yearsWithData.length > 1;

  // Reset export year selection cleanly each time modal opens
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      const latestLogs = getChangeLogs();
      const logYearSet = new Set<number>();
      latestLogs.forEach((log) => {
        const yr =
          log.year !== undefined && log.year !== null
            ? log.year
            : log.timestamp
            ? new Date(log.timestamp).getFullYear()
            : null;
        if (yr && !Number.isNaN(yr)) logYearSet.add(yr);
      });
      const combinedYears = Array.from(
        new Set<number>([
          ...Object.entries(sheetsByYear)
            .filter(([, map]) => Object.keys(map).length > 0)
            .map(([yr]) => Number(yr)),
          ...Array.from(logYearSet),
        ])
      ).sort((a, b) => a - b);

      if (combinedYears.length > 1) {
        setSelectedExportYear(null);
        setSelectedExportSheetId('');
        setExportSheetTarget(null);

        setSelectedPrintYear(null);
        setSelectedPrintSheetId('');
        setPrintSheetTarget(null);
      } else {
        const onlyYear = combinedYears[0] ?? currentYear;
        setSelectedExportYear(onlyYear);
        setSelectedPrintYear(onlyYear);
        const yrSheets = sheetsByYear[onlyYear] || {};
        const yrSheetList = Object.values(yrSheets);
        const defaultSheetId =
          currentMonth && yrSheets[currentMonth.id]
            ? currentMonth.id
            : yrSheetList.length > 0
            ? yrSheetList[yrSheetList.length - 1].id
            : '';
        setSelectedExportSheetId(defaultSheetId);
        setSelectedPrintSheetId(defaultSheetId);

        const onlyYearLogsCount = latestLogs.filter((log) => {
          const yr =
            log.year !== undefined && log.year !== null
              ? log.year
              : log.timestamp
              ? new Date(log.timestamp).getFullYear()
              : null;
          return yr === onlyYear;
        }).length;
        setExportSheetTarget(
          yrSheetList.length > 0 ? 'summary' : onlyYearLogsCount > 0 ? 'changelog' : null
        );
        setPrintSheetTarget(
          yrSheetList.length > 0 ? 'active' : onlyYearLogsCount > 0 ? 'changelog' : null
        );
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, sheetsByYear, currentYear, currentMonth]);

  const effectiveExportYear: number | null = hasMultipleYearsWithData
    ? selectedExportYear
    : yearsWithData[0] ?? currentYear;

  const exportYearMonths = useMemo(() => {
    if (effectiveExportYear === null) return {};
    return sheetsByYear[effectiveExportYear] || {};
  }, [sheetsByYear, effectiveExportYear]);

  const exportYearMonthsList = useMemo(
    () => Object.values(exportYearMonths),
    [exportYearMonths]
  );

  const exportYearSheetsCount = exportYearMonthsList.length;

  const exportYearLogs = useMemo(() => {
    if (effectiveExportYear === null) return [];
    return logsByYear[effectiveExportYear] || [];
  }, [logsByYear, effectiveExportYear]);

  const exportYearLogsCount = exportYearLogs.length;

  const targetSingleSheet: MonthData | undefined = useMemo(() => {
    if (exportYearMonthsList.length === 0) return undefined;
    if (selectedExportSheetId && exportYearMonths[selectedExportSheetId]) {
      return exportYearMonths[selectedExportSheetId];
    }
    if (currentMonth && exportYearMonths[currentMonth.id]) {
      return exportYearMonths[currentMonth.id];
    }
    return exportYearMonthsList[exportYearMonthsList.length - 1];
  }, [exportYearMonths, exportYearMonthsList, selectedExportSheetId, currentMonth]);

  // Derived Print / PDF year & sheet selections
  const effectivePrintYear: number | null = hasMultipleYearsWithData
    ? selectedPrintYear
    : yearsWithData[0] ?? currentYear;

  const printYearMonths = useMemo(() => {
    if (effectivePrintYear === null) return {};
    return sheetsByYear[effectivePrintYear] || {};
  }, [sheetsByYear, effectivePrintYear]);

  const printYearMonthsList = useMemo(
    () => Object.values(printYearMonths),
    [printYearMonths]
  );

  const printYearSheetsCount = printYearMonthsList.length;

  const printYearLogs = useMemo(() => {
    if (effectivePrintYear === null) return [];
    return logsByYear[effectivePrintYear] || [];
  }, [logsByYear, effectivePrintYear]);

  const printYearLogsCount = printYearLogs.length;

  const targetPrintSingleSheet: MonthData | undefined = useMemo(() => {
    if (printYearMonthsList.length === 0) return undefined;
    if (selectedPrintSheetId && printYearMonths[selectedPrintSheetId]) {
      return printYearMonths[selectedPrintSheetId];
    }
    if (currentMonth && printYearMonths[currentMonth.id]) {
      return printYearMonths[currentMonth.id];
    }
    return printYearMonthsList[printYearMonthsList.length - 1];
  }, [printYearMonths, printYearMonthsList, selectedPrintSheetId, currentMonth]);

  // Conditional return only AFTER all hooks are defined
  if (!isOpen) return null;

  const getActiveLockMeta = (): PortableLockMetadata | null => {
    const embeddedLock =
      typeof window !== 'undefined' ? window.__PESOBUDGET_PORTABLE_LOCK__ : undefined;
    return embeddedLock || getStoredPortableLock();
  };

  const isPortableLockSet = Boolean(getActiveLockMeta());

  const requireLockPassword = (title: string, description: string, action: () => void) => {
    const activeLock = getActiveLockMeta();
    if (!activeLock) {
      setActionPopup({
        variant: 'blocked',
        title: 'Not Permitted',
        message: `${title} is not permitted without a Portable Password Lock.`,
        detail: 'Open Settings → Portable Password Lock → Set Password first.',
      });
      return;
    }
    setPasswordConfirmRequest({ title, description, run: action });
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();

    // Native Excel (.xlsx, .xls)
    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
      try {
        const result = await importFromExcelFile(file, safeMonths);
        if (result.success) {
          const msg = `Successfully imported Excel file (${result.importedMonthsCount} sheet/month)!`;
          const detail = `Months loaded: ${result.monthNames.join(', ')}`;
          setImportStatus({
            type: 'success',
            message: msg,
            detail,
          });
          onImportSuccess(result.data, Object.keys(result.data)[Object.keys(result.data).length - 1]);
          setActionPopup({
            variant: 'success',
            title: 'Import Successful',
            message: msg,
            detail,
          });
        } else {
          setImportStatus({
            type: 'error',
            message: 'Could not parse Excel spreadsheet.',
            detail: result.errors.join(' | ') || 'Check sheet layout and column headers.',
          });
        }
      } catch (err) {
        setImportStatus({
          type: 'error',
          message: 'Error reading Excel file.',
          detail: err instanceof Error ? err.message : 'Unknown error',
        });
      }
      return;
    }

    // CSV or JSON text
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result as string;
      processTextContent(text, file.name);
    };
    reader.readAsText(file);
  };

  const processTextContent = (content: string, name: string) => {
    const trimmed = content.trim();

    let result: ImportResult;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      result = parseJSONBackup(trimmed, safeMonths);
    } else {
      result = parseCSVData(trimmed, safeMonths, currentMonthName);
    }

    if (result.success) {
      const msg = `Successfully imported ${result.importedMonthsCount} month(s) from ${name}!`;
      const detail = `Months: ${result.monthNames.join(', ')}`;
      setImportStatus({
        type: 'success',
        message: msg,
        detail,
      });
      onImportSuccess(result.data, Object.keys(result.data)[Object.keys(result.data).length - 1]);
      setActionPopup({
        variant: 'success',
        title: 'Import Successful',
        message: msg,
        detail,
      });
    } else {
      setImportStatus({
        type: 'error',
        message: 'Could not parse import data.',
        detail: result.errors.join(' | ') || 'Please verify the columns and structure.',
      });
    }
  };

  const handlePasteSubmit = () => {
    if (!pastedText.trim()) return;
    requireLockPassword(
      'Import Pasted Data',
      'Enter your lock password to parse and import pasted spreadsheet data.',
      () => {
        processTextContent(pastedText, 'pasted_data.csv');
      }
    );
  };

  const handleSelectExportYear = (yr: number) => {
    setSelectedExportYear(yr);
    const yrSheets = sheetsByYear[yr] || {};
    const yrSheetList = Object.values(yrSheets);
    const yrLogs = logsByYear[yr] || [];

    if (currentMonth && yrSheets[currentMonth.id]) {
      setSelectedExportSheetId(currentMonth.id);
    } else if (yrSheetList.length > 0) {
      setSelectedExportSheetId(yrSheetList[yrSheetList.length - 1].id);
    } else {
      setSelectedExportSheetId('');
    }

    if (exportSheetTarget === 'all' || exportSheetTarget === null) {
      setExportSheetTarget(yrSheetList.length > 0 ? 'summary' : yrLogs.length > 0 ? 'changelog' : null);
    } else if (exportSheetTarget === 'changelog' && yrLogs.length === 0 && yrSheetList.length > 0) {
      setExportSheetTarget('summary');
    } else if (
      (exportSheetTarget === 'active' || exportSheetTarget === 'summary' || exportSheetTarget === 'year') &&
      yrSheetList.length === 0 &&
      yrLogs.length > 0
    ) {
      setExportSheetTarget('changelog');
    }
  };

  const executeExport = () => {
    if (!exportSheetTarget) return;
    let exportedMessage = 'Export completed successfully.';
    const yearNum = effectiveExportYear ?? undefined;

    if (exportSheetTarget === 'changelog') {
      exportChangeLogsToCSV(exportYearLogs, yearNum);
      exportedMessage = `Exported ${yearNum ? `${yearNum} ` : ''}Change Log ledger (${exportYearLogs.length} entries) as CSV (.csv).`;
    } else if (exportSheetTarget === 'summary') {
      if (exportFormat === 'xlsx') {
        exportSummaryToExcel(exportYearMonths, yearNum);
        exportedMessage = `Exported ${yearNum ? `${yearNum} ` : ''}Overall Summary (7 pages) as Excel (.xlsx).`;
      } else if (exportFormat === 'csv') {
        exportSummaryToCSV(exportYearMonths, yearNum);
        exportedMessage = `Exported ${yearNum ? `${yearNum} ` : ''}Overall Summary as CSV (.csv).`;
      } else {
        exportAllMonthsToJSON(exportYearMonths, yearNum);
        exportedMessage = `Exported ${yearNum ? `${yearNum} ` : ''}JSON Backup (${exportYearSheetsCount} month(s)) as .json.`;
      }
    } else if (exportSheetTarget === 'all') {
      if (exportFormat === 'xlsx') {
        exportAllMonthsToExcel(safeMonths);
        exportedMessage = `Exported Entire Workbook (${totalMonthsCount} month(s)) as Excel (.xlsx).`;
      } else if (exportFormat === 'csv') {
        exportAllMonthsToCSV(safeMonths);
        exportedMessage = `Exported Entire Workbook (${totalMonthsCount} month(s)) as CSV (.csv).`;
      } else {
        exportAllMonthsToJSON(safeMonths);
        exportedMessage = `Exported Entire Workbook (${totalMonthsCount} month(s)) JSON Backup (.json).`;
      }
    } else if (exportSheetTarget === 'active') {
      if (!targetSingleSheet) return;
      if (exportFormat === 'xlsx') {
        exportMonthToExcel(targetSingleSheet);
        exportedMessage = `Exported ${targetSingleSheet.name} as Excel (.xlsx).`;
      } else if (exportFormat === 'csv') {
        exportMonthToCSV(targetSingleSheet);
        exportedMessage = `Exported ${targetSingleSheet.name} as CSV (.csv).`;
      } else {
        const singleMonth: Record<string, MonthData> = { [targetSingleSheet.id]: targetSingleSheet };
        exportAllMonthsToJSON(singleMonth, yearNum);
        exportedMessage = `Exported ${targetSingleSheet.name} JSON Backup (.json).`;
      }
    } else if (exportFormat === 'xlsx') {
      exportAllMonthsToExcel(exportYearMonths, yearNum);
      exportedMessage = `Exported All ${yearNum ?? currentYear} Sheets (${exportYearSheetsCount} month(s)) as Excel (.xlsx).`;
    } else if (exportFormat === 'csv') {
      exportAllMonthsToCSV(exportYearMonths, yearNum);
      exportedMessage = `Exported All ${yearNum ?? currentYear} Sheets (${exportYearSheetsCount} month(s)) as CSV (.csv).`;
    } else if (exportFormat === 'json') {
      exportAllMonthsToJSON(exportYearMonths, yearNum);
      exportedMessage = `Exported All ${yearNum ?? currentYear} Sheets (${exportYearSheetsCount} month(s)) JSON Backup (.json).`;
    }

    setActionPopup({
      variant: 'success',
      title: 'Export Successful',
      message: exportedMessage,
    });
  };

  const handleExecuteExport = () => {
    if (!exportSheetTarget) return;
    const formatLabel =
      exportSheetTarget === 'changelog'
        ? 'CSV (.csv)'
        : exportFormat === 'xlsx'
          ? 'Excel (.xlsx)'
          : exportFormat === 'csv'
            ? 'CSV (.csv)'
            : 'JSON Backup (.json)';
    requireLockPassword(
      `Export ${formatLabel}`,
      `Enter your lock password to export your budget data as ${formatLabel}.`,
      executeExport
    );
  };

  const handleSelectPrintYear = (yr: number) => {
    setSelectedPrintYear(yr);
    const yrSheets = sheetsByYear[yr] || {};
    const yrSheetList = Object.values(yrSheets);
    const yrLogs = logsByYear[yr] || [];

    if (currentMonth && yrSheets[currentMonth.id]) {
      setSelectedPrintSheetId(currentMonth.id);
    } else if (yrSheetList.length > 0) {
      setSelectedPrintSheetId(yrSheetList[yrSheetList.length - 1].id);
    } else {
      setSelectedPrintSheetId('');
    }

    if (printSheetTarget === 'all' || printSheetTarget === null) {
      setPrintSheetTarget(yrSheetList.length > 0 ? 'active' : yrLogs.length > 0 ? 'changelog' : null);
    } else if (printSheetTarget === 'changelog' && yrLogs.length === 0 && yrSheetList.length > 0) {
      setPrintSheetTarget('active');
    } else if (
      (printSheetTarget === 'active' || printSheetTarget === 'summary' || printSheetTarget === 'year') &&
      yrSheetList.length === 0 &&
      yrLogs.length > 0
    ) {
      setPrintSheetTarget('changelog');
    }
  };

  const handleExecutePrint = (isPdf: boolean) => {
    if (!printSheetTarget) return;
    if (printSheetTarget === 'active' && !targetPrintSingleSheet) return;

    const actionLabel = isPdf ? 'Save as PDF Document' : 'Print to Printer';
    const actionDesc = isPdf
      ? 'Enter your lock password to generate and download a formatted PDF report.'
      : 'Enter your lock password to open the printer dialog for your budget report.';

    const resolvedYear = effectivePrintYear ?? currentYear;
    const printCtx = {
      months: safeMonths,
      yearMonths: printYearMonths,
      currentMonth: targetPrintSingleSheet,
      currentYear: resolvedYear,
      yearLabel: printSheetTarget === 'all' ? undefined : effectivePrintYear ?? undefined,
      changeLogs: printYearLogs,
    };

    requireLockPassword(actionLabel, actionDesc, () => {
      if (isPdf) {
        try {
          const { filename, detail } = downloadBudgetPdf(printSheetTarget, printCtx);
          setActionPopup({
            variant: 'success',
            title: 'PDF Saved Successful',
            message: `Downloaded ${filename}`,
            detail,
          });
        } catch (err) {
          setActionPopup({
            variant: 'error',
            title: 'PDF Export Failed',
            message: err instanceof Error ? err.message : 'Could not generate PDF document.',
          });
        }
        return;
      }

      try {
        const { title, isEmbeddedFrame } = printBudgetDirectly(printSheetTarget, printCtx);
        setActionPopup({
          variant: isEmbeddedFrame ? 'info' : 'success',
          title: 'Print Sent to Printer',
          message: `Prepared "${title}" for printing.`,
          detail: isEmbeddedFrame
            ? 'If your browser preview blocks the native print dialog inside an iframe, use "Save as PDF Document" next to Print to download and print immediately.'
            : 'Print dialog opened with landscape layout.',
        });
      } catch (err) {
        onTriggerPrint(printSheetTarget, false);
        setActionPopup({
          variant: 'info',
          title: 'Print Triggered',
          message: err instanceof Error ? err.message : 'Sent document to browser print.',
        });
      }
    });
  };

  const handleSeedHistory = () => {
    requireLockPassword(
      'Load Jan–Oct 2026 Starter Data',
      'Enter your lock password to load the 10-month starter template.',
      () => {
        const history = generateJanuaryToPresentHistory();
        onImportSuccess(history, '2026-10');
        setShowSeedConfirm(false);
        const msg = 'Loaded January to Present (10 months)!';
        const detail = 'Months: January through October 2026 populated with historical cutoffs.';
        setImportStatus({
          type: 'success',
          message: msg,
          detail,
        });
        setActionPopup({
          variant: 'success',
          title: 'Load Successful',
          message: msg,
          detail,
        });
      }
    );
  };

  const handleTriggerFileImport = () => {
    requireLockPassword(
      'Import Excel / CSV / JSON File',
      'Enter your lock password before selecting a .xlsx, .xls, .csv, or .json file to import.',
      () => {
        fileInputRef.current?.click();
      }
    );
  };

  const handleDownloadXlsxTemplate = () => {
    requireLockPassword(
      'Download Excel (.xlsx) Template',
      'Enter your lock password to download the starter Excel workbook template.',
      () => {
        const history = generateJanuaryToPresentHistory();
        exportAllMonthsToExcel(history);
        setActionPopup({
          variant: 'success',
          title: 'Export Successful',
          message: 'Downloaded the Jan–Oct 2026 Excel (.xlsx) starter template.',
        });
      }
    );
  };

  return (
    <div
      className="pb-modal-backdrop z-50 flex items-center justify-center bg-slate-900/60 dark:bg-slate-950/75 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="pb-modal-card w-full max-w-2xl lg:max-w-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-center font-bold text-sm lg:text-base shadow-xs border border-transparent dark:border-slate-700">
              {currency.symbol.trim()}
            </div>
            <div>
              <h2 className="text-sm lg:text-base font-bold text-slate-900 dark:text-slate-100">
                Import / Export / Print Hub
              </h2>
              <p className="text-xs lg:text-sm text-slate-500 dark:text-slate-400">
                Spreadsheet data exchange, multi-format export, and print to physical printer or PDF
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1.5 rounded-lg hover:bg-slate-200/60 dark:hover:bg-slate-800 cursor-pointer transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 gap-2 shrink-0 overflow-x-auto">
          <button
            type="button"
            onClick={() => {
              setActiveTab('export');
              setImportStatus({ type: 'idle', message: '' });
            }}
            className={`py-3 px-4 text-xs lg:text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'export'
                ? 'border-emerald-600 dark:border-emerald-400 text-emerald-700 dark:text-emerald-400 font-bold'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Download className="w-3.5 h-3.5 lg:w-4 lg:h-4" />
            <span>Export</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('print');
              setImportStatus({ type: 'idle', message: '' });
            }}
            className={`py-3 px-4 text-xs lg:text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'print'
                ? 'border-blue-600 dark:border-blue-400 text-blue-700 dark:text-blue-400 font-bold'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Printer className="w-3.5 h-3.5 lg:w-4 lg:h-4" />
            <span>Print / PDF</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('import');
              setImportStatus({ type: 'idle', message: '' });
            }}
            className={`py-3 px-4 text-xs lg:text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'import'
                ? 'border-slate-900 dark:border-emerald-400 text-slate-900 dark:text-emerald-400 font-bold'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5 lg:w-4 lg:h-4" />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('template');
              setImportStatus({ type: 'idle', message: '' });
            }}
            className={`py-3 px-4 text-xs lg:text-sm font-semibold border-b-2 transition-all cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'template'
                ? 'border-slate-900 dark:border-emerald-400 text-slate-900 dark:text-emerald-400 font-bold'
                : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 lg:w-4 lg:h-4" />
            <span>Starter Tools</span>
          </button>
        </div>

        {/* Content Area */}
        <div className="p-6 overflow-y-auto overscroll-contain space-y-5 text-xs lg:text-sm flex-1 min-h-0">
          {!isPortableLockSet && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200 flex items-start gap-2.5 text-xs">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Portable Password Lock Required</div>
                <p className="text-[11px] opacity-90 mt-0.5 leading-snug">
                  Export, Print/PDF, Import, and Starter Template buttons are disabled until you sign in with Google and set a Portable Password Lock in <strong>Settings</strong>.
                </p>
              </div>
            </div>
          )}

          {/* Status Message */}
          {importStatus.type !== 'idle' && (
            <div
              className={`p-3 rounded-xl border text-xs lg:text-sm flex items-start gap-2.5 ${
                importStatus.type === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-950 dark:text-emerald-200'
                  : 'bg-rose-50 dark:bg-rose-950/50 border-rose-300 dark:border-rose-800 text-rose-950 dark:text-rose-200'
              }`}
            >
              {importStatus.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-0.5">
                <div className="font-bold">{importStatus.message}</div>
                {importStatus.detail && (
                  <div className="text-[11px] lg:text-xs opacity-90 font-mono leading-relaxed">
                    {importStatus.detail}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 1: EXPORT (Year-Aware Detection + Multi-Year Picker + Standalone Entire Workbook) */}
          {activeTab === 'export' && (
            <div className="space-y-5">
              {/* Step 1: Select Year (Shown when multiple years have Sheets, Summary, or Change Log data) */}
              {hasMultipleYearsWithData && (
                <div>
                  <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                    1. Select Year to Export (Years with Data):
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {yearsWithData.map((yr) => {
                      const yrSheetCount = Object.keys(sheetsByYear[yr] || {}).length;
                      const yrLogCount = (logsByYear[yr] || []).length;
                      const isYrSelected = selectedExportYear === yr && exportSheetTarget !== 'all';

                      return (
                        <button
                          key={yr}
                          type="button"
                          onClick={() => handleSelectExportYear(yr)}
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-1 ${
                            isYrSelected
                              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/50 ring-2 ring-emerald-500/20'
                              : selectedExportYear === yr
                              ? 'border-emerald-400/70 bg-emerald-50/30 dark:bg-emerald-950/20'
                              : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1.5 font-extrabold text-sm text-slate-900 dark:text-slate-100">
                              <Calendar className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              <span>{yr}</span>
                            </span>
                            {yr === currentYear && (
                              <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                                Current
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-tight">
                            {yrSheetCount > 0
                              ? `${yrSheetCount} sheet${yrSheetCount > 1 ? 's' : ''} · Summary`
                              : 'No sheets'}
                            {yrLogCount > 0 ? ` · ${yrLogCount} log${yrLogCount > 1 ? 's' : ''}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Per-Year Export Options (Shown once a year is selected, or automatically when only 1 year has data) */}
              {effectiveExportYear !== null ? (
                <div>
                  <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                    {hasMultipleYearsWithData
                      ? `2. Select What to Export for ${effectiveExportYear}:`
                      : `1. Select What to Export (${effectiveExportYear}):`}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {/* Option: Active / Single Sheet in Selected Year */}
                    <div
                      onClick={() => {
                        if (exportYearSheetsCount > 0) setExportSheetTarget('active');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        exportYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : exportSheetTarget === 'active'
                          ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/40 ring-2 ring-emerald-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          exportSheetTarget === 'active'
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {exportSheetTarget === 'active' && <Check className="w-3 h-3" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span className="truncate">
                            {targetSingleSheet && currentMonth?.id === targetSingleSheet.id
                              ? `Active Sheet (${targetSingleSheet.name})`
                              : targetSingleSheet
                              ? `Single Sheet (${targetSingleSheet.name})`
                              : `Active Sheet (${effectiveExportYear})`}
                          </span>
                        </div>
                        {exportYearMonthsList.length > 1 && targetSingleSheet ? (
                          <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                            <select
                              value={targetSingleSheet.id}
                              onChange={(e) => {
                                setSelectedExportSheetId(e.target.value);
                                setExportSheetTarget('active');
                              }}
                              aria-label={`Select sheet in ${effectiveExportYear}`}
                              className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-[11px] font-medium focus:outline-none focus:ring-1 focus:ring-emerald-500 cursor-pointer"
                            >
                              {exportYearMonthsList.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : (
                          <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {exportYearSheetsCount > 0
                              ? `Only exports this single ${effectiveExportYear} budget sheet.`
                              : `No sheets found for ${effectiveExportYear}.`}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Option: Selected Year Summary (All 7 Pages) */}
                    <div
                      onClick={() => {
                        if (exportYearSheetsCount > 0) setExportSheetTarget('summary');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        exportYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : exportSheetTarget === 'summary'
                          ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/40 ring-2 ring-emerald-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          exportSheetTarget === 'summary'
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {exportSheetTarget === 'summary' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <BarChart3 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>{effectiveExportYear} Summary (All 7 Pages)</span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {exportYearSheetsCount > 0
                            ? `Exports ${effectiveExportYear} summary: Snapshot, Cutoffs, Categories, Cash Flow, Savings, Waterfall & History.`
                            : `No summary data found for ${effectiveExportYear}.`}
                        </p>
                      </div>
                    </div>

                    {/* Option: All YEAR Sheets */}
                    <div
                      onClick={() => {
                        if (exportYearSheetsCount > 0) setExportSheetTarget('year');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        exportYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : exportSheetTarget === 'year'
                          ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/40 ring-2 ring-emerald-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          exportSheetTarget === 'year'
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {exportSheetTarget === 'year' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                          <span>
                            All {effectiveExportYear} Sheets ({exportYearSheetsCount}{' '}
                            {exportYearSheetsCount === 1 ? 'Sheet' : 'Sheets'})
                          </span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {exportYearSheetsCount > 0
                            ? `Exports all monthly tabs for calendar year ${effectiveExportYear}.`
                            : `No sheets recorded for ${effectiveExportYear}.`}
                        </p>
                      </div>
                    </div>

                    {/* Option: Selected Year Change Log */}
                    <div
                      onClick={() => {
                        if (exportYearLogsCount > 0) setExportSheetTarget('changelog');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        exportYearLogsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : exportSheetTarget === 'changelog'
                          ? 'border-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/40 ring-2 ring-emerald-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          exportSheetTarget === 'changelog'
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {exportSheetTarget === 'changelog' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <History className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>
                            {effectiveExportYear} Change Log ({exportYearLogsCount}{' '}
                            {exportYearLogsCount === 1 ? 'Entry' : 'Entries'})
                          </span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {exportYearLogsCount > 0
                            ? `Exports the audit trail of ${effectiveExportYear} cell edits, formulas & actions.`
                            : `No change log entries recorded for ${effectiveExportYear}.`}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-600 dark:text-slate-300 text-xs flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span>
                    Select a year above to see its Active Sheet, Summary, All Year Sheets, and Change Log export options — or export the Entire Workbook below.
                  </span>
                </div>
              )}

              {/* Standalone Full Multi-Year Option: Entire Workbook (Outside Year Selection) */}
              <div className="pt-1 border-t border-slate-200/80 dark:border-slate-800">
                <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                  All-Years Archive:
                </label>
                <div
                  onClick={() => {
                    if (totalMonthsCount > 0) setExportSheetTarget('all');
                  }}
                  className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                    totalMonthsCount === 0
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                      : exportSheetTarget === 'all'
                      ? 'border-purple-500 bg-purple-50/60 dark:bg-purple-950/35 ring-2 ring-purple-500/20 cursor-pointer'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                      exportSheetTarget === 'all'
                        ? 'border-purple-600 bg-purple-600 text-white'
                        : 'border-slate-300 dark:border-slate-600'
                    }`}
                  >
                    {exportSheetTarget === 'all' && <Check className="w-3 h-3" />}
                  </div>
                  <div>
                    <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                      <span>
                        Entire Workbook ({totalMonthsCount} Total{' '}
                        {totalMonthsCount === 1 ? 'Sheet' : 'Sheets'}
                        {yearsWithData.length > 1 ? ` · ${yearsWithData.length} Years` : ''})
                      </span>
                    </div>
                    <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Exports your complete multi-year archive with every sheet across all years as tabs.
                    </p>
                  </div>
                </div>
              </div>

              {/* Format Selector (shown once an export target other than changelog is selected) */}
              {exportSheetTarget !== null && exportSheetTarget !== 'changelog' && (
                <div>
                  <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                    {hasMultipleYearsWithData && exportSheetTarget !== 'all'
                      ? '3. Select File Format:'
                      : '2. Select File Format:'}
                  </label>
                  <div className="grid grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setExportFormat('xlsx')}
                      className={`p-3 rounded-xl border text-center transition-all cursor-pointer ${
                        exportFormat === 'xlsx'
                          ? 'border-emerald-600 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 font-bold ring-2 ring-emerald-500/20'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <FileSpreadsheet className="w-5 h-5 mx-auto mb-1 text-emerald-600 dark:text-emerald-400" />
                      <span className="block text-xs lg:text-sm">Excel (.xlsx)</span>
                      <span className="text-[10px] lg:text-xs text-slate-500 dark:text-slate-400">Recommended</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setExportFormat('csv')}
                      className={`p-3 rounded-xl border text-center transition-all cursor-pointer ${
                        exportFormat === 'csv'
                          ? 'border-emerald-600 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 font-bold ring-2 ring-emerald-500/20'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <FileText className="w-5 h-5 mx-auto mb-1 text-blue-600 dark:text-blue-400" />
                      <span className="block text-xs lg:text-sm">CSV Text (.csv)</span>
                      <span className="text-[10px] lg:text-xs text-slate-500 dark:text-slate-400">Universal table</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setExportFormat('json')}
                      className={`p-3 rounded-xl border text-center transition-all cursor-pointer ${
                        exportFormat === 'json'
                          ? 'border-emerald-600 dark:border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 font-bold ring-2 ring-emerald-500/20'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-slate-600'
                      }`}
                    >
                      <FileCode className="w-5 h-5 mx-auto mb-1 text-purple-600 dark:text-purple-400" />
                      <span className="block text-xs lg:text-sm">JSON Backup (.json)</span>
                      <span className="text-[10px] lg:text-xs text-slate-500 dark:text-slate-400">Full backup</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Action Button */}
              <div className="pt-2">
                <button
                  type="button"
                  disabled={!isPortableLockSet || !exportSheetTarget}
                  onClick={handleExecuteExport}
                  title={
                    !isPortableLockSet
                      ? 'Set a Portable Password Lock in Settings first'
                      : !exportSheetTarget
                      ? 'Select a year or Entire Workbook first'
                      : undefined
                  }
                  className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 text-white font-bold text-xs lg:text-sm shadow-md disabled:shadow-none transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4" />
                  <span>
                    {!exportSheetTarget
                      ? 'Select a Year Option or Entire Workbook'
                      : exportSheetTarget === 'changelog'
                      ? `Export ${effectiveExportYear ?? ''} Change Log Ledger (.csv)`.replace(/\s+/g, ' ')
                      : exportSheetTarget === 'summary'
                      ? `Download ${effectiveExportYear ?? ''} Summary (.${exportFormat.toUpperCase()})`.replace(/\s+/g, ' ')
                      : exportSheetTarget === 'active'
                      ? `Download ${targetSingleSheet?.name || 'Sheet'} (.${exportFormat.toUpperCase()})`
                      : exportSheetTarget === 'year'
                      ? `Download All ${effectiveExportYear ?? currentYear} Sheets (.${exportFormat.toUpperCase()})`
                      : `Download Entire Workbook (.${exportFormat.toUpperCase()})`}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: PRINT / PDF (Year-Aware Detection + Multi-Year Picker + Standalone Entire Workbook) */}
          {activeTab === 'print' && (
            <div className="space-y-5">
              {/* Step 1: Select Year (Shown when multiple years have Sheets, Summary, or Change Log data) */}
              {hasMultipleYearsWithData && (
                <div>
                  <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                    1. Select Year to Print or Save as PDF (Years with Data):
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {yearsWithData.map((yr) => {
                      const yrSheetCount = Object.keys(sheetsByYear[yr] || {}).length;
                      const yrLogCount = (logsByYear[yr] || []).length;
                      const isYrSelected = selectedPrintYear === yr && printSheetTarget !== 'all';

                      return (
                        <button
                          key={yr}
                          type="button"
                          onClick={() => handleSelectPrintYear(yr)}
                          className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-1 ${
                            isYrSelected
                              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-950/50 ring-2 ring-blue-500/20'
                              : selectedPrintYear === yr
                              ? 'border-blue-400/70 bg-blue-50/30 dark:bg-blue-950/20'
                              : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1.5 font-extrabold text-sm text-slate-900 dark:text-slate-100">
                              <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                              <span>{yr}</span>
                            </span>
                            {yr === currentYear && (
                              <span className="text-[9.5px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                                Current
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-tight">
                            {yrSheetCount > 0
                              ? `${yrSheetCount} sheet${yrSheetCount > 1 ? 's' : ''} · Summary`
                              : 'No sheets'}
                            {yrLogCount > 0 ? ` · ${yrLogCount} log${yrLogCount > 1 ? 's' : ''}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Per-Year Print Options (Shown once a year is selected, or automatically when only 1 year has data) */}
              {effectivePrintYear !== null ? (
                <div>
                  <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                    {hasMultipleYearsWithData
                      ? `2. Select Which Sheet(s) to Print or Save as PDF for ${effectivePrintYear}:`
                      : `1. Select Which Sheet(s) to Print or Save as PDF (${effectivePrintYear}):`}
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {/* Option: Selected Year Summary (All 7 Pages) */}
                    <div
                      onClick={() => {
                        if (printYearSheetsCount > 0) setPrintSheetTarget('summary');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        printYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : printSheetTarget === 'summary'
                          ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/40 ring-2 ring-blue-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          printSheetTarget === 'summary'
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {printSheetTarget === 'summary' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <BarChart3 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>{effectivePrintYear} Summary (All 7 Pages)</span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {printYearSheetsCount > 0
                            ? `Prints ${effectivePrintYear} summary: Snapshot, Cutoffs, Categories, Cash Flow, Savings, Waterfall & History.`
                            : `No summary data found for ${effectivePrintYear}.`}
                        </p>
                      </div>
                    </div>

                    {/* Option: Active / Single Month Sheet */}
                    <div
                      onClick={() => {
                        if (printYearSheetsCount > 0) setPrintSheetTarget('active');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        printYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : printSheetTarget === 'active'
                          ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/40 ring-2 ring-blue-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          printSheetTarget === 'active'
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {printSheetTarget === 'active' && <Check className="w-3 h-3" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                          <span className="truncate">
                            {targetPrintSingleSheet && currentMonth?.id === targetPrintSingleSheet.id
                              ? `Active Sheet (${targetPrintSingleSheet.name})`
                              : targetPrintSingleSheet
                              ? `Single Sheet (${targetPrintSingleSheet.name})`
                              : `Active Sheet (${effectivePrintYear})`}
                          </span>
                        </div>
                        {printYearMonthsList.length > 1 && targetPrintSingleSheet ? (
                          <div className="mt-1.5" onClick={(e) => e.stopPropagation()}>
                            <select
                              value={targetPrintSingleSheet.id}
                              onChange={(e) => {
                                setSelectedPrintSheetId(e.target.value);
                                setPrintSheetTarget('active');
                              }}
                              aria-label={`Select sheet to print in ${effectivePrintYear}`}
                              className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 text-[11px] font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
                            >
                              {printYearMonthsList.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : (
                          <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {printYearSheetsCount > 0
                              ? `Prints this single ${effectivePrintYear} monthly table with payments, cutoffs, and balances.`
                              : `No sheets found for ${effectivePrintYear}.`}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Option: All Sheets in Selected Year */}
                    <div
                      onClick={() => {
                        if (printYearSheetsCount > 0) setPrintSheetTarget('year');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        printYearSheetsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : printSheetTarget === 'year'
                          ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/40 ring-2 ring-blue-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          printSheetTarget === 'year'
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {printSheetTarget === 'year' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          <span>
                            All {effectivePrintYear} Sheets ({printYearSheetsCount}{' '}
                            {printYearSheetsCount === 1 ? 'Sheet' : 'Sheets'})
                          </span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {printYearSheetsCount > 0
                            ? `Comprehensive year printout covering all months in ${effectivePrintYear}.`
                            : `No sheets recorded for ${effectivePrintYear}.`}
                        </p>
                      </div>
                    </div>

                    {/* Option: Selected Year Change Log Sheet */}
                    <div
                      onClick={() => {
                        if (printYearLogsCount > 0) setPrintSheetTarget('changelog');
                      }}
                      className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                        printYearLogsCount === 0
                          ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                          : printSheetTarget === 'changelog'
                          ? 'border-blue-500 bg-blue-50/60 dark:bg-blue-950/40 ring-2 ring-blue-500/20 cursor-pointer'
                          : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                      }`}
                    >
                      <div
                        className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                          printSheetTarget === 'changelog'
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {printSheetTarget === 'changelog' && <Check className="w-3 h-3" />}
                      </div>
                      <div>
                        <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                          <History className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                          <span>
                            {effectivePrintYear} Change Log ({printYearLogsCount}{' '}
                            {printYearLogsCount === 1 ? 'Entry' : 'Entries'})
                          </span>
                        </div>
                        <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {printYearLogsCount > 0
                            ? `Audit report of ${effectivePrintYear} cell revisions and structural changes.`
                            : `No change log entries recorded for ${effectivePrintYear}.`}
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-slate-600 dark:text-slate-300 text-xs flex items-center gap-2.5">
                  <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>
                    Select a year above to see its Summary, Active Sheet, All Year Sheets, and Change Log print options — or print the Entire Workbook below.
                  </span>
                </div>
              )}

              {/* Standalone Full Multi-Year Option: Entire Workbook (Outside Year Selection) */}
              <div className="pt-1 border-t border-slate-200/80 dark:border-slate-800">
                <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                  All-Years Archive:
                </label>
                <div
                  onClick={() => {
                    if (totalMonthsCount > 0) setPrintSheetTarget('all');
                  }}
                  className={`p-3 rounded-xl border transition-all flex items-start gap-3 ${
                    totalMonthsCount === 0
                      ? 'opacity-50 cursor-not-allowed border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50'
                      : printSheetTarget === 'all'
                      ? 'border-purple-500 bg-purple-50/60 dark:bg-purple-950/35 ring-2 ring-purple-500/20 cursor-pointer'
                      : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600 bg-white dark:bg-slate-800/60 cursor-pointer'
                  }`}
                >
                  <div
                    className={`w-4 h-4 rounded-full mt-0.5 border flex items-center justify-center shrink-0 ${
                      printSheetTarget === 'all'
                        ? 'border-purple-600 bg-purple-600 text-white'
                        : 'border-slate-300 dark:border-slate-600'
                    }`}
                  >
                    {printSheetTarget === 'all' && <Check className="w-3 h-3" />}
                  </div>
                  <div>
                    <div className="font-bold text-slate-800 dark:text-slate-100 text-xs lg:text-sm flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                      <span>
                        Entire Workbook ({totalMonthsCount} Total{' '}
                        {totalMonthsCount === 1 ? 'Sheet' : 'Sheets'}
                        {yearsWithData.length > 1 ? ` · ${yearsWithData.length} Years` : ''})
                      </span>
                    </div>
                    <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Prints or saves a multi-page PDF covering every sheet across all years.
                    </p>
                  </div>
                </div>
              </div>

              {/* Step 2 / Step 3: Output Options (Print vs PDF) */}
              <div>
                <label className="block text-slate-800 dark:text-slate-200 font-bold mb-2">
                  {hasMultipleYearsWithData && printSheetTarget !== 'all'
                    ? '3. Choose Print Output Mode:'
                    : '2. Choose Print Output Mode:'}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Option A: Direct Physical Print */}
                  <button
                    type="button"
                    disabled={!isPortableLockSet || !printSheetTarget}
                    onClick={() => handleExecutePrint(false)}
                    title={
                      !isPortableLockSet
                        ? 'Set a Portable Password Lock in Settings first'
                        : !printSheetTarget
                        ? 'Select a year option or Entire Workbook first'
                        : undefined
                    }
                    className="p-3.5 rounded-xl border border-blue-300 dark:border-blue-700 bg-blue-50/50 dark:bg-blue-950/40 hover:bg-blue-100/70 dark:hover:bg-blue-950/70 disabled:bg-slate-100 dark:disabled:bg-slate-800/70 disabled:border-slate-200 dark:disabled:border-slate-700 disabled:text-slate-400 dark:disabled:text-slate-500 disabled:opacity-60 disabled:grayscale text-blue-900 dark:text-blue-200 transition-all flex items-center gap-3 text-left cursor-pointer disabled:cursor-not-allowed group shadow-xs disabled:shadow-none"
                  >
                    <div className="w-9 h-9 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs group-hover:scale-105 transition-transform">
                      <Printer className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-bold text-xs lg:text-sm flex items-center gap-1">
                        <span>Print to Printer</span>
                        <ArrowRight className="w-3 h-3 opacity-60 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                      <p className="text-[11px] lg:text-xs text-blue-700/80 dark:text-blue-300/80 mt-0.5">
                        Sends clean document directly to connected printer.
                      </p>
                    </div>
                  </button>

                  {/* Option B: Save as PDF */}
                  <button
                    type="button"
                    disabled={!isPortableLockSet || !printSheetTarget}
                    onClick={() => handleExecutePrint(true)}
                    title={
                      !isPortableLockSet
                        ? 'Set a Portable Password Lock in Settings first'
                        : !printSheetTarget
                        ? 'Select a year option or Entire Workbook first'
                        : undefined
                    }
                    className="p-3.5 rounded-xl border border-rose-300 dark:border-rose-700 bg-rose-50/50 dark:bg-rose-950/40 hover:bg-rose-100/70 dark:hover:bg-rose-950/70 disabled:bg-slate-100 dark:disabled:bg-slate-800/70 disabled:border-slate-200 dark:disabled:border-slate-700 disabled:text-slate-400 dark:disabled:text-slate-500 disabled:opacity-60 disabled:grayscale text-rose-950 dark:text-rose-200 transition-all flex items-center gap-3 text-left cursor-pointer disabled:cursor-not-allowed group shadow-xs disabled:shadow-none"
                  >
                    <div className="w-9 h-9 rounded-lg bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-xs group-hover:scale-105 transition-transform">
                      <FileDown className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="font-bold text-xs lg:text-sm flex items-center gap-1">
                        <span>Save as PDF Document</span>
                        <ArrowRight className="w-3 h-3 opacity-60 group-hover:translate-x-0.5 transition-transform" />
                      </div>
                      <p className="text-[11px] lg:text-xs text-rose-800/80 dark:text-rose-300/80 mt-0.5">
                        Downloads a formatted landscape .pdf file directly to your device.
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              {/* Formatting & Printing Tips Box */}
              <div className="p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl space-y-1.5 text-slate-600 dark:text-slate-300">
                <div className="font-semibold text-slate-800 dark:text-slate-100 text-[11px] lg:text-xs flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                  <span>Pro Tip for Clean PDF / Print Layout:</span>
                </div>
                <p className="text-[11px] lg:text-xs leading-relaxed">
                  In your browser's print dialog, select <strong>Landscape orientation</strong> and ensure <strong>"Background graphics"</strong> is checked to preserve currency badges and alternating row colors.
                </p>
              </div>
            </div>
          )}

          {/* TAB 3: IMPORT */}
          {activeTab === 'import' && (
            <div className="space-y-5">
              {/* File upload dropzone */}
              <div>
                <label className="block text-slate-700 dark:text-slate-300 font-semibold mb-2">
                  Upload Excel File (.xlsx, .xls) or CSV
                </label>
                <button
                  type="button"
                  disabled={!isPortableLockSet}
                  onClick={handleTriggerFileImport}
                  title={
                    !isPortableLockSet
                      ? 'Set a Portable Password Lock in Settings first'
                      : undefined
                  }
                  className="w-full border-2 border-dashed border-emerald-400 dark:border-emerald-600 hover:border-emerald-600 dark:hover:border-emerald-400 disabled:border-slate-300 dark:disabled:border-slate-700 bg-emerald-50/40 dark:bg-emerald-950/30 hover:bg-emerald-50/70 dark:hover:bg-emerald-950/50 disabled:bg-slate-100 dark:disabled:bg-slate-800/60 disabled:opacity-55 disabled:grayscale rounded-xl p-6 text-center cursor-pointer disabled:cursor-not-allowed transition-colors"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                  <FileSpreadsheet className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mx-auto mb-2" />
                  <div className="font-bold text-slate-900 dark:text-slate-100 text-sm lg:text-base">
                    Click to select Excel (.xlsx) file from WPS Office or Microsoft Excel
                  </div>
                  <div className="text-[11px] lg:text-xs text-slate-600 dark:text-slate-300 mt-1">
                    Extracts values, formulas, comments, and remarks automatically. No limits on rows, sheets, or date ranges!
                  </div>
                </button>
              </div>

              {/* Paste Text Area */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-slate-700 dark:text-slate-300 font-semibold">
                    Or Copy & Paste Spreadsheet Table Directly
                  </label>
                  <span className="text-[11px] lg:text-xs text-slate-400 dark:text-slate-500">
                    Works directly with cells copied from Excel/WPS
                  </span>
                </div>
                <textarea
                  value={pastedText}
                  onChange={(e) => setPastedText(e.target.value)}
                  placeholder={`PAYMENTS\tMONTHLY\tKINSENAS\tREMARKS\nHouse\t\t2500\tOK\nWater Bill\t310\t\tOK`}
                  rows={4}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 font-mono text-[11px] lg:text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-900 dark:focus:ring-emerald-500 resize-none leading-relaxed"
                />
                <div className="flex justify-end mt-2">
                  <button
                    type="button"
                    onClick={handlePasteSubmit}
                    disabled={!isPortableLockSet || !pastedText.trim()}
                    title={
                      !isPortableLockSet
                        ? 'Set a Portable Password Lock in Settings first'
                        : undefined
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs lg:text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 rounded-lg shadow-xs disabled:shadow-none cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    Parse & Import Pasted Table
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 4: STARTER TEMPLATES */}
          {activeTab === 'template' && (
            <div className="space-y-4">
              <div className="bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                    <span className="font-bold text-emerald-950 dark:text-emerald-200 text-xs lg:text-sm">
                      1-Click Historical Seed: January to Present
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={!isPortableLockSet}
                    onClick={() => setShowSeedConfirm((prev) => !prev)}
                    title={
                      !isPortableLockSet
                        ? 'Set a Portable Password Lock in Settings first'
                        : undefined
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs lg:text-sm font-semibold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 rounded-lg shadow-xs disabled:shadow-none cursor-pointer disabled:cursor-not-allowed shrink-0"
                  >
                    Load Jan–Oct 2026
                  </button>
                </div>
                <p className="text-[11px] lg:text-xs text-emerald-900 dark:text-emerald-300 leading-relaxed">
                  Automatically generates 10 complete months (January to October 2026) populated with your exact layout: House, Loan, Water Bill, Electricity, Gas, Meal, Mobile Load, Others, Lazada, Total, Salary, Balance, MP2, and Gotyme with salary carryover.
                </p>
                {showSeedConfirm && (
                  <div className="mt-2 p-2.5 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-[11px] lg:text-xs font-medium text-slate-700 dark:text-slate-200">
                      Generate 10-month Jan–Oct 2026 starter workbook with balance rollover?
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowSeedConfirm(false)}
                        className="px-2.5 py-1 text-[11px] lg:text-xs font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!isPortableLockSet}
                        onClick={handleSeedHistory}
                        className="px-3 py-1 text-[11px] lg:text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 rounded cursor-pointer disabled:cursor-not-allowed"
                      >
                        Confirm Load
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-slate-700 dark:text-slate-300" />
                    <span className="font-bold text-slate-900 dark:text-slate-100 text-xs lg:text-sm">
                      Download Excel (.xlsx) Template for January to Present
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={!isPortableLockSet}
                    onClick={handleDownloadXlsxTemplate}
                    title={
                      !isPortableLockSet
                        ? 'Set a Portable Password Lock in Settings first'
                        : undefined
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1 text-xs lg:text-sm font-semibold text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:bg-slate-100 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-500 rounded-lg shadow-xs disabled:shadow-none cursor-pointer disabled:cursor-not-allowed shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download .XLSX Template
                  </button>
                </div>
                <p className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Downloads an Excel workbook with sheets for all months. Fill in your figures directly in WPS Office or Excel and import back in one click!
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 shrink-0">
          <span className="text-[11px] lg:text-xs text-slate-500 dark:text-slate-400">
            {totalMonthsCount} month{totalMonthsCount > 1 ? 's' : ''} currently saved in local storage
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 text-xs lg:text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800 rounded-lg cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>

      <PasswordConfirmModal
        isOpen={Boolean(passwordConfirmRequest)}
        lockMeta={getActiveLockMeta()}
        actionTitle={passwordConfirmRequest?.title || ''}
        actionDescription={passwordConfirmRequest?.description}
        onCancel={() => setPasswordConfirmRequest(null)}
        onConfirm={() => {
          const pending = passwordConfirmRequest;
          setPasswordConfirmRequest(null);
          pending?.run();
        }}
      />

      <ActionMessageModal
        isOpen={Boolean(actionPopup)}
        variant={actionPopup?.variant || 'success'}
        title={actionPopup?.title || ''}
        message={actionPopup?.message || ''}
        detail={actionPopup?.detail}
        onClose={() => setActionPopup(null)}
      />
    </div>
  );
};
