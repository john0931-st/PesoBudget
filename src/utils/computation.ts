import { MonthData, RowId, BudgetRowState } from '../types/budget';
import { evaluateFormulaInput } from './formula';
import { getEffectiveColumnOrderForMonth, isMonthlyKinsenasMerged } from './cellMerge';

export const EXPENSE_SOURCE_ROW_IDS: string[] = [
  'rent',
  'loan',
  'water_bill',
  'electric_bill',
  'gas',
  'meal',
  'mobile_load',
  'others',
  'lazada',
  'mp2',
  'gotyme',
];

export const EXPENSE_DROPDOWN_ROW_IDS: string[] = [
  'rent',
  'loan',
  'water_bill',
  'electric_bill',
  'gas',
  'meal',
  'mobile_load',
  'others',
  'lazada',
  'mp2',
  'gotyme',
];

export type SummaryMetricKind = 'total' | 'salary' | 'balance';

export type ComparisonDirection = 'starting' | 'higher' | 'lower' | 'same';

export interface SummaryComparisonDetail {
  metric: SummaryMetricKind;
  remark: string;
  direction: ComparisonDirection;
  currentValue: number;
  previousValue: number | null;
  previousSheetName?: string;
}

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];

const MONTH_SHORT = [
  'jan', 'feb', 'mar', 'apr', 'may', 'jun',
  'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
];

export function roundCurrency(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

/**
 * Extracts additive terms from an expression like "=500+250" or "=SUM(500, 250)"
 * for displaying readable dynamic "=SUM(...)" formulas on Total.
 */
function extractSumDisplayTerms(rawInput: string, evaluatedValue: number): number[] {
  const trimmed = (rawInput || '').trim();
  if (evaluatedValue === 0) return [];

  if (trimmed.startsWith('=')) {
    const body = trimmed.slice(1).trim();
    const sumMatch = body.match(/^SUM\s*\((.+)\)$/i);
    if (sumMatch) {
      const parts = sumMatch[1]
        .split(',')
        .map((p) => evaluateFormulaInput(p.trim()))
        .filter((r) => r.isValid && r.value !== 0)
        .map((r) => r.value);
      if (parts.length > 0) return parts;
    }
    if (/^[\d\s.,₱$+]+$/.test(body) && body.includes('+')) {
      const parts = body
        .split('+')
        .map((p) => evaluateFormulaInput(p.trim()))
        .filter((r) => r.isValid && r.value !== 0)
        .map((r) => r.value);
      if (parts.length > 0) return parts;
    }
  }

  return [evaluatedValue];
}

function buildAutoSumFormula(terms: number[], fallbackTotal: number): string {
  if (fallbackTotal === 0 || terms.length === 0) {
    return '=SUM(0)';
  }
  const formattedTerms = terms.map((n) => (Number.isInteger(n) ? String(n) : String(roundCurrency(n))));
  return `=SUM(${formattedTerms.join(', ')})`;
}

/**
 * Resolves the primary numeric value of a summary row (total, salary, balance) for a sheet.
 */
export function getSheetSummaryMetricValue(
  month: MonthData | undefined,
  metric: SummaryMetricKind
): number {
  if (!month?.rows?.[metric]) return 0;
  const row = month.rows[metric];
  const colOrder = getEffectiveColumnOrderForMonth(month);
  const merged = isMonthlyKinsenasMerged(metric, row, colOrder);

  const kRaw = (row.cutoff15th?.rawInput || '').trim();
  const mRaw = (row.monthly?.rawInput || '').trim();
  const kVal = row.cutoff15th?.value ?? 0;
  const mVal = row.monthly?.value ?? 0;

  if (merged) {
    if (kRaw !== '' || kVal !== 0) return roundCurrency(kVal);
    return roundCurrency(mVal);
  }

  if (kRaw !== '' || kVal !== 0) return roundCurrency(kVal);
  return roundCurrency(mVal);
}

/**
 * Returns crisp, standardized remark text comparing a sheet's metric against the previous sheet.
 */
export function getComparisonRemark(
  metric: SummaryMetricKind,
  currentVal: number,
  previousVal: number | null,
  previousSheetName?: string
): SummaryComparisonDetail {
  const curr = roundCurrency(currentVal);
  if (previousVal === null || !Number.isFinite(previousVal)) {
    const startingTerm =
      metric === 'total'
        ? 'Starting Total'
        : metric === 'salary'
        ? 'Starting Salary'
        : 'Starting Balance';
    return {
      metric,
      remark: startingTerm,
      direction: 'starting',
      currentValue: curr,
      previousValue: null,
    };
  }

  const prev = roundCurrency(previousVal);
  const diff = curr - prev;

  if (Math.abs(diff) < 0.005) {
    const sameTerm =
      metric === 'total'
        ? 'Same Total'
        : metric === 'salary'
        ? 'Same Salary'
        : 'Same Balance';
    return {
      metric,
      remark: sameTerm,
      direction: 'same',
      currentValue: curr,
      previousValue: prev,
      previousSheetName,
    };
  }

  if (diff > 0) {
    const higherTerm =
      metric === 'total'
        ? 'Higher Expenses'
        : metric === 'salary'
        ? 'Higher Salary'
        : 'Higher Balance';
    return {
      metric,
      remark: higherTerm,
      direction: 'higher',
      currentValue: curr,
      previousValue: prev,
      previousSheetName,
    };
  }

  const lowerTerm =
    metric === 'total'
      ? 'Lower Expenses'
      : metric === 'salary'
      ? 'Lower Salary'
      : 'Lower Balance';
  return {
    metric,
    remark: lowerTerm,
    direction: 'lower',
    currentValue: curr,
    previousValue: prev,
    previousSheetName,
  };
}

/**
 * Extracts chronological sort tuple for a MonthData sheet across years, months, and cutoffs.
 */
function getChronologicalSortKey(sheet: MonthData, originalIndex: number): [number, number, number, number] {
  const combined = `${sheet.name || ''} ${sheet.sheetTitle || ''} ${sheet.id || ''}`.toLowerCase();
  const yearMatch = combined.match(/\b(202[0-9]|203[0-5])\b/);
  const year = sheet.year || (yearMatch ? parseInt(yearMatch[1], 10) : 2026);

  let monthIndex = -1;
  for (let i = 0; i < 12; i++) {
    const regex = new RegExp(`\\b(${MONTH_NAMES[i]}|${MONTH_SHORT[i]})\\b`, 'i');
    if (regex.test(combined)) {
      monthIndex = i;
      break;
    }
  }
  if (monthIndex === -1) {
    const idMatch = (sheet.id || '').match(/(\d{4})-(\d{2})/);
    if (idMatch) {
      monthIndex = parseInt(idMatch[2], 10) - 1;
    }
  }
  if (monthIndex < 0 || monthIndex > 11) {
    monthIndex = 9;
  }

  let cutoffRank = 3;
  if (/1\s*[-–toTO]+\s*15|1st|first/i.test(sheet.name || '') || /-1$/.test(sheet.id || '')) {
    cutoffRank = 1;
  } else if (/16\s*[-–toTO]+\s*(28|29|30|31)|2nd|second/i.test(sheet.name || '') || /-2$/.test(sheet.id || '')) {
    cutoffRank = 2;
  }

  return [year, monthIndex, cutoffRank, originalIndex];
}

export function sortMonthsChronologically(months: Record<string, MonthData>): MonthData[] {
  return Object.values(months)
    .map((sheet, idx) => ({
      sheet,
      key: getChronologicalSortKey(sheet, idx),
    }))
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i++) {
        if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
      }
      return 0;
    })
    .map((item) => item.sheet);
}

/**
 * Computes comparison detail for a specific metric on a sheet by finding its chronologically preceding sheet.
 */
export function getComparisonForSheetMetric(
  months: Record<string, MonthData>,
  sheetId: string,
  metric: SummaryMetricKind
): SummaryComparisonDetail {
  const ordered = sortMonthsChronologically(months);
  const idx = ordered.findIndex((m) => m.id === sheetId);
  const currentSheet = idx >= 0 ? ordered[idx] : months[sheetId];
  const prevSheet = idx > 0 ? ordered[idx - 1] : undefined;

  const currVal = getSheetSummaryMetricValue(currentSheet, metric);
  const prevVal = prevSheet ? getSheetSummaryMetricValue(prevSheet, metric) : null;
  return getComparisonRemark(metric, currVal, prevVal, prevSheet?.name);
}

/**
 * Strips obsolete QR PH & Metrobank rows from a MonthData object and ensures clean rowOrder.
 */
export function stripObsoleteSummaryRows(month: MonthData): MonthData {
  const hasQr = Boolean(month.rows?.['qr_ph']);
  const hasMetro = Boolean(month.rows?.['metrobank']);
  const orderHasObsolete = Boolean(
    month.rowOrder?.some((id) => id === 'qr_ph' || id === 'metrobank')
  );

  if (!hasQr && !hasMetro && !orderHasObsolete) {
    return month;
  }

  const nextRows = { ...month.rows };
  delete nextRows['qr_ph'];
  delete nextRows['metrobank'];

  const nextRowOrder = month.rowOrder
    ? month.rowOrder.filter((id) => id !== 'qr_ph' && id !== 'metrobank')
    : undefined;

  return {
    ...month,
    rows: nextRows,
    rowOrder: nextRowOrder,
  };
}

/**
 * Syncs a merged Monthly + Kinsenas row so both backing cells hold the same value.
 */
function syncMergedCellPair(rowId: string, row: BudgetRowState, colOrder: string[]): BudgetRowState {
  if (!isMonthlyKinsenasMerged(rowId, row, colOrder)) {
    return row;
  }

  const mRaw = (row.monthly?.rawInput || '').trim();
  const kRaw = (row.cutoff15th?.rawInput || '').trim();
  const mVal = row.monthly?.value || 0;
  const kVal = row.cutoff15th?.value || 0;

  if (!kRaw && kVal === 0 && (mRaw !== '' || mVal !== 0)) {
    return {
      ...row,
      cutoff15th: { ...row.monthly },
    };
  }
  if (!mRaw && mVal === 0 && (kRaw !== '' || kVal !== 0)) {
    return {
      ...row,
      monthly: { ...row.cutoff15th },
    };
  }
  if (
    row.mergedRanges === undefined &&
    mVal > 0 &&
    kVal > 0 &&
    mVal !== kVal
  ) {
    // Legacy unmerged row (e.g. Others or Lazada) had distinct non-zero Monthly & Kinsenas: combine on merge
    const combinedVal = roundCurrency(mVal + kVal);
    const combinedFormula = `=${mVal}+${kVal}`;
    const combinedCell = {
      value: combinedVal,
      rawInput: combinedFormula,
      formula: combinedFormula,
      note: row.cutoff15th?.note || row.monthly?.note,
    };
    return {
      ...row,
      monthly: combinedCell,
      cutoff15th: combinedCell,
    };
  }
  return row;
}

/**
 * Recalculates all dependent rows and automatic comparison remarks for a single MonthData.
 * When `previousMonth` is provided, Total / Salary / Balance remarks compare directly against it;
 * otherwise they default to the starting-record remark.
 */
export function recalculateMonthData(
  month: MonthData,
  previousMonth?: MonthData
): MonthData {
  const cleaned = stripObsoleteSummaryRows(month);
  const updatedRows: Record<RowId, BudgetRowState> = { ...cleaned.rows };
  const colOrder = getEffectiveColumnOrderForMonth(cleaned);

  // 1. Sync newly-merged expense/savings rows (e.g., Others, Lazada, MP2, GoTyme) and sum into TOTAL
  let totalMonthly = 0;
  let totalKinsenas = 0;
  const totalTermsMonthly: number[] = [];
  const totalTermsKinsenas: number[] = [];

  for (const [rowId, row] of Object.entries(updatedRows)) {
    if (!row) continue;
    const isExpenseRow =
      row.rowType === 'expense' ||
      row.isAutoMetrobank === true ||
      EXPENSE_SOURCE_ROW_IDS.includes(rowId) ||
      rowId.startsWith('loan_') ||
      rowId.startsWith('lazada_');

    if (!isExpenseRow) continue;

    const syncedRow = syncMergedCellPair(rowId, row, colOrder);
    if (syncedRow !== row) {
      updatedRows[rowId] = syncedRow;
    }

    const isRowMerged = isMonthlyKinsenasMerged(rowId, syncedRow, colOrder);

    if (isRowMerged) {
      const singleCell =
        (syncedRow.cutoff15th?.rawInput || '').trim() !== '' || (syncedRow.cutoff15th?.value || 0) !== 0
          ? syncedRow.cutoff15th
          : syncedRow.monthly;
      const singleVal = roundCurrency(singleCell?.value || 0);
      totalMonthly = roundCurrency(totalMonthly + singleVal);
      totalKinsenas = roundCurrency(totalKinsenas + singleVal);
      const terms = extractSumDisplayTerms(singleCell?.rawInput || '', singleVal);
      totalTermsMonthly.push(...terms);
      totalTermsKinsenas.push(...terms);
    } else {
      const mVal = roundCurrency(syncedRow.monthly?.value || 0);
      const kVal = roundCurrency(syncedRow.cutoff15th?.value || 0);

      if (mVal > 0) {
        totalMonthly = roundCurrency(totalMonthly + mVal);
        totalTermsMonthly.push(...extractSumDisplayTerms(syncedRow.monthly?.rawInput || '', mVal));
      } else if (kVal > 0) {
        totalMonthly = roundCurrency(totalMonthly + kVal);
        totalTermsMonthly.push(...extractSumDisplayTerms(syncedRow.cutoff15th?.rawInput || '', kVal));
      }

      if (kVal > 0) {
        totalKinsenas = roundCurrency(totalKinsenas + kVal);
        totalTermsKinsenas.push(...extractSumDisplayTerms(syncedRow.cutoff15th?.rawInput || '', kVal));
      } else if (mVal > 0 && syncedRow.remarks !== 'Next Payroll' && syncedRow.remarks !== 'Deferred') {
        totalKinsenas = roundCurrency(totalKinsenas + mVal);
        totalTermsKinsenas.push(...extractSumDisplayTerms(syncedRow.monthly?.rawInput || '', mVal));
      }
    }
  }

  let totalFormulaMonthly = buildAutoSumFormula(totalTermsMonthly, totalMonthly);
  let totalFormulaKinsenas = buildAutoSumFormula(totalTermsKinsenas, totalKinsenas);

  const customTotalMonthly = updatedRows['total']?.monthly?.rawInput;
  if (customTotalMonthly && customTotalMonthly.startsWith('=')) {
    const evalM = evaluateFormulaInput(customTotalMonthly);
    if (evalM.isValid && evalM.isFormula) {
      totalMonthly = evalM.value;
      totalFormulaMonthly = customTotalMonthly;
    }
  }

  const customTotalKinsenas = updatedRows['total']?.cutoff15th?.rawInput;
  if (customTotalKinsenas && customTotalKinsenas.startsWith('=')) {
    const evalK = evaluateFormulaInput(customTotalKinsenas);
    if (evalK.isValid && evalK.isFormula) {
      totalKinsenas = evalK.value;
      totalFormulaKinsenas = customTotalKinsenas;
    }
  }

  if (updatedRows['total']) {
    updatedRows['total'] = {
      ...updatedRows['total'],
      monthly: {
        ...updatedRows['total'].monthly,
        value: totalMonthly,
        rawInput: customTotalMonthly?.startsWith('=') ? customTotalMonthly : totalMonthly.toString(),
        formula: totalFormulaMonthly,
      },
      cutoff15th: {
        ...updatedRows['total'].cutoff15th,
        value: totalKinsenas,
        rawInput: customTotalKinsenas?.startsWith('=') ? customTotalKinsenas : totalKinsenas.toString(),
        formula: totalFormulaKinsenas,
      },
      readOnlyMonthly: true,
      readOnly15th: true,
    };
  }

  // 2. Calculate Salary (Manually input salary plus previous balance)
  let salaryMonthly = roundCurrency(
    (cleaned.salaryBreakdown.monthly.baseSalary || 0) +
      (cleaned.salaryBreakdown.monthly.previousBalance || 0)
  );

  let salaryKinsenas = roundCurrency(
    (cleaned.salaryBreakdown.cutoff15th.baseSalary || 0) +
      (cleaned.salaryBreakdown.cutoff15th.previousBalance || 0)
  );

  const customSalaryMonthly = updatedRows['salary']?.monthly?.rawInput;
  if (customSalaryMonthly && customSalaryMonthly.startsWith('=')) {
    const evalM = evaluateFormulaInput(customSalaryMonthly);
    if (evalM.isValid && evalM.isFormula) {
      salaryMonthly = evalM.value;
    }
  }

  const customSalaryKinsenas = updatedRows['salary']?.cutoff15th?.rawInput;
  if (customSalaryKinsenas && customSalaryKinsenas.startsWith('=')) {
    const evalK = evaluateFormulaInput(customSalaryKinsenas);
    if (evalK.isValid && evalK.isFormula) {
      salaryKinsenas = evalK.value;
    }
  }

  if (updatedRows['salary']) {
    updatedRows['salary'] = {
      ...updatedRows['salary'],
      label: updatedRows['salary'].label === 'Salary' ? 'SALARY' : updatedRows['salary'].label,
      monthly: {
        ...updatedRows['salary'].monthly,
        value: salaryMonthly,
        rawInput: customSalaryMonthly?.startsWith('=') ? customSalaryMonthly : salaryMonthly.toString(),
      },
      cutoff15th: {
        ...updatedRows['salary'].cutoff15th,
        value: salaryKinsenas,
        rawInput: customSalaryKinsenas?.startsWith('=') ? customSalaryKinsenas : salaryKinsenas.toString(),
      },
      readOnlyMonthly: false,
      readOnly15th: false,
    };
  }

  // 3. Calculate Balance: Salary - Total (Total already includes MP2 + GoTyme)
  if (updatedRows['mp2']) {
    updatedRows['mp2'] = syncMergedCellPair('mp2', updatedRows['mp2'], colOrder);
  }
  if (updatedRows['gotyme']) {
    updatedRows['gotyme'] = syncMergedCellPair('gotyme', updatedRows['gotyme'], colOrder);
  }

  let balanceMonthly = roundCurrency(salaryMonthly - totalMonthly);
  let balanceKinsenas = roundCurrency(salaryKinsenas - totalKinsenas);

  const customBalMonthly = updatedRows['balance']?.monthly?.rawInput;
  if (customBalMonthly && customBalMonthly.startsWith('=')) {
    const evalM = evaluateFormulaInput(customBalMonthly);
    if (evalM.isValid && evalM.isFormula) {
      balanceMonthly = evalM.value;
    }
  }

  const customBalKinsenas = updatedRows['balance']?.cutoff15th?.rawInput;
  if (customBalKinsenas && customBalKinsenas.startsWith('=')) {
    const evalK = evaluateFormulaInput(customBalKinsenas);
    if (evalK.isValid && evalK.isFormula) {
      balanceKinsenas = evalK.value;
    }
  }

  if (updatedRows['balance']) {
    updatedRows['balance'] = {
      ...updatedRows['balance'],
      label: updatedRows['balance'].label === 'Balance' ? 'BALANCE' : updatedRows['balance'].label,
      monthly: {
        ...updatedRows['balance'].monthly,
        value: balanceMonthly,
        rawInput: customBalMonthly?.startsWith('=') ? customBalMonthly : balanceMonthly.toString(),
      },
      cutoff15th: {
        ...updatedRows['balance'].cutoff15th,
        value: balanceKinsenas,
        rawInput: customBalKinsenas?.startsWith('=') ? customBalKinsenas : balanceKinsenas.toString(),
      },
      readOnlyMonthly: true,
      readOnly15th: true,
    };
  }

  // 4. Automatic Comparison Remarks for Total, Salary, and Balance
  const interimSheet: MonthData = {
    ...cleaned,
    rows: updatedRows,
  };

  if (updatedRows['total']) {
    const currTotal = getSheetSummaryMetricValue(interimSheet, 'total');
    const prevTotal = previousMonth ? getSheetSummaryMetricValue(previousMonth, 'total') : null;
    updatedRows['total'] = {
      ...updatedRows['total'],
      remarks: getComparisonRemark('total', currTotal, prevTotal, previousMonth?.name).remark,
    };
  }

  if (updatedRows['salary']) {
    const currSalary = getSheetSummaryMetricValue(interimSheet, 'salary');
    const prevSalary = previousMonth ? getSheetSummaryMetricValue(previousMonth, 'salary') : null;
    updatedRows['salary'] = {
      ...updatedRows['salary'],
      remarks: getComparisonRemark('salary', currSalary, prevSalary, previousMonth?.name).remark,
    };
  }

  if (updatedRows['balance']) {
    const currBalance = getSheetSummaryMetricValue(interimSheet, 'balance');
    const prevBalance = previousMonth ? getSheetSummaryMetricValue(previousMonth, 'balance') : null;
    updatedRows['balance'] = {
      ...updatedRows['balance'],
      remarks: getComparisonRemark('balance', currBalance, prevBalance, previousMonth?.name).remark,
    };
  }

  return {
    ...cleaned,
    rows: updatedRows,
    updatedAt: cleaned.updatedAt || new Date().toISOString(),
  };
}

/**
 * Recalculates every sheet in a workbook in chronological order so that Total, Salary,
 * and Balance remarks dynamically reflect comparison against each sheet's predecessor.
 */
export function recalculateWorkbookMonths(
  months: Record<string, MonthData>
): Record<string, MonthData> {
  const ordered = sortMonthsChronologically(months);
  const recalculatedList: MonthData[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const prevRecalc = i > 0 ? recalculatedList[i - 1] : undefined;
    recalculatedList.push(recalculateMonthData(ordered[i], prevRecalc));
  }

  const byId = new Map(recalculatedList.map((m) => [m.id, m]));
  const result: Record<string, MonthData> = {};
  for (const key of Object.keys(months)) {
    const matched = byId.get(months[key]?.id || key) || byId.get(key);
    result[key] = matched || months[key];
  }
  return result;
}

/**
 * Preserves and normalizes sheet tab ordering (sortOrder) across backups, restores,
 * Firestore sync, and reloads without disturbing custom rowOrder, columnHeaders,
 * mergedRanges, formulas, or cell notes.
 */
export function normalizeMonthsTabOrder(
  months: Record<string, MonthData>,
  options?: { explicitOrder?: string[]; stampMissing?: boolean }
): Record<string, MonthData> {
  const entries = Object.entries(months || {}).filter(([, sheet]) => Boolean(sheet));
  if (entries.length === 0) return {};

  const explicitIndex = new Map<string, number>();
  if (Array.isArray(options?.explicitOrder)) {
    options.explicitOrder.forEach((id, idx) => {
      if (typeof id === 'string' && !explicitIndex.has(id)) {
        explicitIndex.set(id, idx);
      }
    });
  }

  const hasAnyExplicit = explicitIndex.size > 0;
  const indexed = entries.map(([key, sheet], originalIdx) => {
    const orderFromExplicit = hasAnyExplicit
      ? explicitIndex.get(key) ?? explicitIndex.get(sheet.id)
      : undefined;
    const hasNumericSort = typeof sheet.sortOrder === 'number' && Number.isFinite(sheet.sortOrder);
    const effectiveOrder =
      orderFromExplicit !== undefined
        ? orderFromExplicit
        : hasNumericSort
          ? (sheet.sortOrder as number)
          : originalIdx;
    return { key, sheet, originalIdx, effectiveOrder, hasNumericSort, orderFromExplicit };
  });

  indexed.sort((a, b) => {
    if (a.effectiveOrder !== b.effectiveOrder) return a.effectiveOrder - b.effectiveOrder;
    return a.originalIdx - b.originalIdx;
  });

  const shouldStamp = options?.stampMissing !== false;
  const yearCounters = new Map<number, number>();
  const result: Record<string, MonthData> = {};

  for (const item of indexed) {
    const yr = typeof item.sheet.year === 'number' ? item.sheet.year : 2026;
    const nextPos = yearCounters.get(yr) ?? 0;
    yearCounters.set(yr, nextPos + 1);

    if (shouldStamp && (!item.hasNumericSort || item.orderFromExplicit !== undefined)) {
      result[item.key] = {
        ...item.sheet,
        sortOrder: item.orderFromExplicit !== undefined ? item.orderFromExplicit : nextPos,
      };
    } else {
      result[item.key] = item.sheet;
    }
  }

  return result;
}

