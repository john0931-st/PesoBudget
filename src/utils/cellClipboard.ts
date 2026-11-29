import {
  BudgetRowState,
  CellColumn,
  CellData,
  CustomColumnDef,
  MonthData,
  RowId,
} from '../types/budget';
import {
  findMergeRangeCoveringColumn,
  getEffectiveRowMergeRanges,
  isMonthlyKinsenasMerged,
  resolveMergePrimaryColumn,
} from './cellMerge';
import { evaluateFormulaInput } from './formula';

export interface CellCoord {
  rowId: RowId;
  column: CellColumn;
}

export interface CellSelectionRange {
  anchorRowId: RowId;
  anchorCol: CellColumn;
  focusRowId: RowId;
  focusCol: CellColumn;
}

export interface NormalizedSelectionRect {
  minRowIdx: number;
  maxRowIdx: number;
  minColIdx: number;
  maxColIdx: number;
  rowCount: number;
  colCount: number;
}

export interface CopiedCellData {
  rowOffset: number;
  colOffset: number;
  sourceRowId: RowId;
  sourceRowLabel: string;
  sourceColumn: CellColumn;
  sourceColumnKind: 'payments' | 'currency' | 'remarks' | 'text';
  rawInput: string;
  value: number;
  formula?: string;
  note?: string;
  remarksValue?: string;
  wasAutoFormula?: boolean;
  isMergedShadow?: boolean;
}

export interface CellClipboardPayload {
  id: string;
  copiedAt: string;
  sourceSheetId: string;
  sourceSheetName: string;
  sourceYear?: number;
  rowCount: number;
  colCount: number;
  cells: CopiedCellData[];
  plainText: string;
  summaryLabel: string;
  notesCount: number;
  formulasCount: number;
}

export interface PasteExecutionResult {
  updatedMonth: MonthData;
  pastedCount: number;
  notesPastedCount: number;
  formulasPastedCount: number;
  skippedAutoCells: number;
  targetSummary: string;
}

const CORE_PROTECTED_LABEL_ROWS = new Set(['total', 'salary', 'balance']);
const AUTO_COMPUTED_VALUE_ROWS = new Set(['total', 'balance']);

export function normalizeSelectionRect(
  range: CellSelectionRange,
  rowOrder: RowId[],
  colOrder: string[]
): NormalizedSelectionRect | null {
  const r1 = rowOrder.indexOf(range.anchorRowId);
  const r2 = rowOrder.indexOf(range.focusRowId);
  const c1 = colOrder.indexOf(range.anchorCol);
  const c2 = colOrder.indexOf(range.focusCol);

  if (r1 === -1 || r2 === -1 || c1 === -1 || c2 === -1) return null;

  const minRowIdx = Math.min(r1, r2);
  const maxRowIdx = Math.max(r1, r2);
  const minColIdx = Math.min(c1, c2);
  const maxColIdx = Math.max(c1, c2);

  return {
    minRowIdx,
    maxRowIdx,
    minColIdx,
    maxColIdx,
    rowCount: maxRowIdx - minRowIdx + 1,
    colCount: maxColIdx - minColIdx + 1,
  };
}

function getCustomColMap(month: MonthData): Record<string, CustomColumnDef> {
  const map: Record<string, CustomColumnDef> = {};
  for (const col of month.columnHeaders?.customColumns || []) {
    map[col.id] = col;
  }
  return map;
}

function formatRemarksPlainText(remarksVal: string): string {
  if (remarksVal === 'OK' || remarksVal === 'Settled') return 'Settled';
  if (remarksVal === 'Next Payroll' || remarksVal === 'Deferred') return 'Deferred';
  return remarksVal || '';
}

function normalizeRemarksForTarget(rawInput: string, explicitRemarks?: string): string {
  const candidate = explicitRemarks !== undefined ? explicitRemarks : rawInput;
  const trimmed = (candidate || '').trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === '—' || lower === '-' || lower === 'clear' || lower === 'none') {
    return '';
  }
  if (lower === 'ok' || lower === 'settled' || lower === 'paid') {
    return 'OK';
  }
  if (lower === 'next payroll' || lower === 'deferred') {
    return 'Next Payroll';
  }
  return trimmed;
}

/**
 * Extracts a rich cell or multi-cell rectangular selection (values, formulas, notes/comments, remarks)
 * so it can be pasted onto the same sheet or across to any other sheet.
 */
export function buildCellClipboardPayload(
  monthData: MonthData,
  range: CellSelectionRange,
  rowOrder: RowId[],
  colOrder: string[]
): CellClipboardPayload | null {
  const rect = normalizeSelectionRect(range, rowOrder, colOrder);
  if (!rect) return null;

  const customColMap = getCustomColMap(monthData);
  const cells: CopiedCellData[] = [];
  const tsvRows: string[] = [];
  let notesCount = 0;
  let formulasCount = 0;

  for (let rIdx = rect.minRowIdx; rIdx <= rect.maxRowIdx; rIdx++) {
    const rowId = rowOrder[rIdx];
    const row = monthData.rows[rowId];
    if (!row) continue;

    const rowOffset = rIdx - rect.minRowIdx;
    const rowRanges = getEffectiveRowMergeRanges(rowId, row, colOrder);
    const seenMergeKeys = new Set<string>();
    const tsvCols: string[] = [];

    for (let cIdx = rect.minColIdx; cIdx <= rect.maxColIdx; cIdx++) {
      const colId = colOrder[cIdx];
      const colOffset = cIdx - rect.minColIdx;

      const mergeMatch = findMergeRangeCoveringColumn(rowRanges, colId, colOrder);
      let effectiveCol = colId;
      let isMergedShadow = false;

      if (mergeMatch && mergeMatch.colSpan > 1) {
        const mergeKey = mergeMatch.columns.join('|');
        effectiveCol = resolveMergePrimaryColumn(mergeMatch.range, colOrder);
        if (seenMergeKeys.has(mergeKey)) {
          isMergedShadow = true;
        } else {
          seenMergeKeys.add(mergeKey);
        }
      }

      if (isMergedShadow) {
        cells.push({
          rowOffset,
          colOffset,
          sourceRowId: rowId,
          sourceRowLabel: row.label,
          sourceColumn: colId,
          sourceColumnKind: 'currency',
          rawInput: '',
          value: 0,
          isMergedShadow: true,
        });
        tsvCols.push('');
        continue;
      }

      let sourceColumnKind: CopiedCellData['sourceColumnKind'] = 'currency';
      let rawInput = '';
      let value = 0;
      let formula: string | undefined;
      let note: string | undefined;
      let remarksValue: string | undefined;
      let wasAutoFormula = false;

      if (effectiveCol === 'payments') {
        sourceColumnKind = 'payments';
        rawInput = row.label || '';
        note = row.labelNote || undefined;
        tsvCols.push(rawInput);
      } else if (effectiveCol === 'remarks') {
        sourceColumnKind = 'remarks';
        remarksValue = row.remarks || '';
        rawInput = formatRemarksPlainText(remarksValue);
        note = row.remarksNote || undefined;
        tsvCols.push(rawInput);
      } else if (effectiveCol === 'monthly' || effectiveCol === 'cutoff15th') {
        sourceColumnKind = 'currency';
        const primaryCell: CellData | undefined =
          effectiveCol === 'monthly' ? row.monthly : row.cutoff15th;
        const altCell: CellData | undefined =
          mergeMatch && mergeMatch.colSpan > 1
            ? effectiveCol === 'monthly'
              ? row.cutoff15th
              : row.monthly
            : undefined;
        const cell: CellData | undefined =
          primaryCell?.rawInput || primaryCell?.value || primaryCell?.note
            ? primaryCell
            : altCell || primaryCell;
        const isAutoRow = AUTO_COMPUTED_VALUE_ROWS.has(rowId);
        const explicitFormula = Boolean(cell?.rawInput?.trim().startsWith('='));

        if (isAutoRow && !explicitFormula) {
          wasAutoFormula = true;
          rawInput = cell?.formula || cell?.rawInput || String(cell?.value ?? 0);
          formula = cell?.formula || (rawInput.startsWith('=') ? rawInput : undefined);
        } else {
          rawInput =
            cell?.rawInput ||
            (cell?.value !== undefined && cell.value !== 0 ? String(cell.value) : '');
          if (rawInput.trim().startsWith('=')) {
            formula = rawInput.trim();
          } else if (cell?.formula) {
            formula = cell.formula;
          }
        }
        value = cell?.value || 0;
        note = primaryCell?.note || altCell?.note || undefined;
        tsvCols.push(rawInput || (value ? String(value) : ''));
      } else if (customColMap[effectiveCol]) {
        const customDef = customColMap[effectiveCol];
        const customCell = row.customCells?.[effectiveCol];
        sourceColumnKind = customDef.type === 'currency' ? 'currency' : 'text';
        rawInput = customCell?.rawInput || '';
        value = customCell?.value || 0;
        formula =
          customDef.type === 'currency' && rawInput.trim().startsWith('=')
            ? rawInput.trim()
            : customCell?.formula;
        note = customCell?.note || undefined;
        tsvCols.push(rawInput || (value ? String(value) : ''));
      }

      if (note && note.trim()) notesCount += 1;
      if (formula || rawInput.trim().startsWith('=')) formulasCount += 1;

      cells.push({
        rowOffset,
        colOffset,
        sourceRowId: rowId,
        sourceRowLabel: row.label,
        sourceColumn: effectiveCol,
        sourceColumnKind,
        rawInput,
        value,
        formula,
        note,
        remarksValue,
        wasAutoFormula,
      });
    }

    tsvRows.push(tsvCols.join('\t'));
  }

  if (cells.length === 0) return null;

  const nonShadowCells = cells.filter((c) => !c.isMergedShadow);
  const firstCell = nonShadowCells[0];
  const summaryLabel =
    rect.rowCount === 1 && rect.colCount === 1 && firstCell
      ? `${firstCell.sourceRowLabel}`
      : `${nonShadowCells.length} cell${nonShadowCells.length === 1 ? '' : 's'} (${rect.rowCount}×${rect.colCount})`;

  return {
    id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    copiedAt: new Date().toISOString(),
    sourceSheetId: monthData.id,
    sourceSheetName: monthData.name,
    sourceYear: monthData.year,
    rowCount: rect.rowCount,
    colCount: rect.colCount,
    cells,
    plainText: tsvRows.join('\n'),
    summaryLabel,
    notesCount,
    formulasCount,
  };
}

/**
 * Parses external clipboard plain text (including Excel/Google Sheets TSV or single values/formulas)
 * into a CellClipboardPayload so Ctrl+V from outside PesoBudget also works cleanly.
 */
export function parseExternalClipboardToPayload(text: string): CellClipboardPayload | null {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return null;

  // Trim trailing single newline added by Excel/Sheets copies
  const lines = normalized.endsWith('\n')
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n');

  const grid = lines.map((line) => line.split('\t'));
  const rowCount = grid.length;
  const colCount = Math.max(...grid.map((r) => r.length), 1);

  const cells: CopiedCellData[] = [];
  let formulasCount = 0;

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const raw = (grid[r]?.[c] ?? '').trim();
      const evalRes = evaluateFormulaInput(raw);
      const isFormula = raw.startsWith('=');
      if (isFormula) formulasCount += 1;

      cells.push({
        rowOffset: r,
        colOffset: c,
        sourceRowId: 'external',
        sourceRowLabel: 'External Clipboard',
        sourceColumn: 'monthly',
        sourceColumnKind: evalRes.isValid ? 'currency' : 'text',
        rawInput: raw,
        value: evalRes.isValid ? evalRes.value : 0,
        formula: isFormula ? raw : undefined,
      });
    }
  }

  return {
    id: `ext_${Date.now()}`,
    copiedAt: new Date().toISOString(),
    sourceSheetId: 'external',
    sourceSheetName: 'External Clipboard',
    rowCount,
    colCount,
    cells,
    plainText: normalized,
    summaryLabel:
      rowCount === 1 && colCount === 1
        ? grid[0][0] || 'External Cell'
        : `${cells.length} external cells`,
    notesCount: 0,
    formulasCount,
  };
}

/**
 * Applies copied cells (value, formula, note/comment, remarks) onto a destination sheet,
 * handling single-cell fill across a range, rectangular offset mapping, merged columns,
 * and protection of auto-computed summary cells.
 */
export function applyCellClipboardPaste(
  targetMonth: MonthData,
  clipboard: CellClipboardPayload,
  targetAnchor: CellCoord,
  targetSelectionRange: CellSelectionRange | null,
  rowOrder: RowId[],
  colOrder: string[]
): PasteExecutionResult | null {
  const anchorRowIdx = rowOrder.indexOf(targetAnchor.rowId);
  const anchorColIdx = colOrder.indexOf(targetAnchor.column);
  if (anchorRowIdx === -1 || anchorColIdx === -1) return null;

  const clonedMonth: MonthData = JSON.parse(JSON.stringify(targetMonth)) as MonthData;
  const customColMap = getCustomColMap(clonedMonth);

  // Build paste operations: either fill multi-cell selection with 1x1 source, or offset paste
  const targetRect = targetSelectionRange
    ? normalizeSelectionRect(targetSelectionRange, rowOrder, colOrder)
    : null;
  const isSingleSourceCell = clipboard.rowCount === 1 && clipboard.colCount === 1;
  const isMultiTargetSelection =
    Boolean(targetRect) && (targetRect!.rowCount > 1 || targetRect!.colCount > 1);

  interface PasteOp {
    targetRowIdx: number;
    targetColIdx: number;
    cell: CopiedCellData;
  }

  const ops: PasteOp[] = [];
  if (isSingleSourceCell && isMultiTargetSelection && targetRect) {
    const singleCell = clipboard.cells.find((c) => !c.isMergedShadow) || clipboard.cells[0];
    if (singleCell) {
      for (let r = targetRect.minRowIdx; r <= targetRect.maxRowIdx; r++) {
        for (let c = targetRect.minColIdx; c <= targetRect.maxColIdx; c++) {
          ops.push({ targetRowIdx: r, targetColIdx: c, cell: singleCell });
        }
      }
    }
  } else {
    for (const cell of clipboard.cells) {
      if (cell.isMergedShadow) continue;
      ops.push({
        targetRowIdx: anchorRowIdx + cell.rowOffset,
        targetColIdx: anchorColIdx + cell.colOffset,
        cell,
      });
    }
  }

  let pastedCount = 0;
  let notesPastedCount = 0;
  let formulasPastedCount = 0;
  let skippedAutoCells = 0;
  const touchedRowLabels: string[] = [];
  const writtenMergedTargets = new Set<string>();

  for (const op of ops) {
    if (
      op.targetRowIdx < 0 ||
      op.targetRowIdx >= rowOrder.length ||
      op.targetColIdx < 0 ||
      op.targetColIdx >= colOrder.length
    ) {
      continue;
    }

    const targetRowId = rowOrder[op.targetRowIdx];
    const targetColRaw = colOrder[op.targetColIdx];
    const row: BudgetRowState | undefined = clonedMonth.rows[targetRowId];
    if (!row) continue;

    // Respect merged horizontal spans on the target row
    const targetRowRanges = getEffectiveRowMergeRanges(targetRowId, row, colOrder);
    const targetMerge = findMergeRangeCoveringColumn(targetRowRanges, targetColRaw, colOrder);
    let targetCol = targetColRaw;
    if (targetMerge && targetMerge.colSpan > 1) {
      const mergeWriteKey = `${targetRowId}::${targetMerge.columns.join('|')}`;
      if (writtenMergedTargets.has(mergeWriteKey)) {
        continue;
      }
      writtenMergedTargets.add(mergeWriteKey);
      targetCol = resolveMergePrimaryColumn(targetMerge.range, colOrder);
    }

    const src = op.cell;
    const cleanNote = src.note?.trim() ? src.note.trim() : undefined;

    if (targetCol === 'payments') {
      const nextLabel = src.rawInput.trim();
      if (!CORE_PROTECTED_LABEL_ROWS.has(targetRowId) && nextLabel) {
        row.label = nextLabel;
        pastedCount += 1;
      } else if (cleanNote !== undefined) {
        pastedCount += 1;
      } else if (CORE_PROTECTED_LABEL_ROWS.has(targetRowId)) {
        skippedAutoCells += 1;
      }
      if (cleanNote !== undefined || !CORE_PROTECTED_LABEL_ROWS.has(targetRowId)) {
        row.labelNote = cleanNote;
        if (cleanNote) notesPastedCount += 1;
      }
      if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
      continue;
    }

    if (targetCol === 'remarks') {
      if (CORE_PROTECTED_LABEL_ROWS.has(targetRowId)) {
        // Total / Salary / Balance remarks are auto-comparison only; still copy note if present
        if (cleanNote !== undefined) {
          row.remarksNote = cleanNote;
          notesPastedCount += 1;
          pastedCount += 1;
        } else {
          skippedAutoCells += 1;
        }
        continue;
      }

      row.remarks = normalizeRemarksForTarget(src.rawInput, src.remarksValue);
      row.remarksNote = cleanNote;
      pastedCount += 1;
      if (cleanNote) notesPastedCount += 1;
      if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
      continue;
    }

    if (targetCol === 'monthly' || targetCol === 'cutoff15th') {
      const rawToApply = src.rawInput || '';
      const trimmedRaw = rawToApply.trim();
      const isFormulaInput = trimmedRaw.startsWith('=');

      if (AUTO_COMPUTED_VALUE_ROWS.has(targetRowId)) {
        // Auto-computed Total / Balance cells: allow explicit custom user formulas (=...) or copy note only
        if (isFormulaInput && !src.wasAutoFormula) {
          const evalRes = evaluateFormulaInput(trimmedRaw);
          if (evalRes.isValid) {
            const pairMerged = isMonthlyKinsenasMerged(targetRowId, row, colOrder);
            const nextCell: CellData = {
              ...(targetCol === 'monthly' ? row.monthly : row.cutoff15th),
              rawInput: trimmedRaw,
              value: evalRes.value,
              formula: trimmedRaw,
              note: cleanNote,
            };
            if (pairMerged) {
              row.monthly = { ...nextCell };
              row.cutoff15th = { ...nextCell };
            } else {
              row[targetCol] = nextCell;
            }
            pastedCount += 1;
            formulasPastedCount += 1;
            if (cleanNote) notesPastedCount += 1;
            if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
            continue;
          }
        }

        if (cleanNote !== undefined) {
          const pairMerged = isMonthlyKinsenasMerged(targetRowId, row, colOrder);
          if (pairMerged) {
            row.monthly = { ...row.monthly, note: cleanNote };
            row.cutoff15th = { ...row.cutoff15th, note: cleanNote };
          } else {
            row[targetCol] = { ...row[targetCol], note: cleanNote };
          }
          notesPastedCount += 1;
          pastedCount += 1;
        } else {
          skippedAutoCells += 1;
        }
        continue;
      }

      const evalRes = evaluateFormulaInput(trimmedRaw);
      if (trimmedRaw !== '' && !evalRes.isValid) {
        // Invalid text for numeric currency cell — skip overwriting number, preserve note if present
        if (cleanNote !== undefined) {
          const pairMerged = isMonthlyKinsenasMerged(targetRowId, row, colOrder);
          if (pairMerged) {
            row.monthly = { ...row.monthly, note: cleanNote };
            row.cutoff15th = { ...row.cutoff15th, note: cleanNote };
          } else {
            row[targetCol] = { ...row[targetCol], note: cleanNote };
          }
          notesPastedCount += 1;
          pastedCount += 1;
        } else {
          skippedAutoCells += 1;
        }
        continue;
      }

      const pairMerged = isMonthlyKinsenasMerged(targetRowId, row, colOrder);

      if (targetRowId === 'salary') {
        if (isFormulaInput) {
          const nextCell: CellData = {
            ...(targetCol === 'monthly' ? row.monthly : row.cutoff15th),
            rawInput: trimmedRaw,
            value: evalRes.value,
            formula: trimmedRaw,
            note: cleanNote,
          };
          if (pairMerged) {
            row.monthly = { ...nextCell };
            row.cutoff15th = { ...nextCell };
          } else {
            row[targetCol] = nextCell;
          }
          formulasPastedCount += 1;
        } else {
          if (pairMerged) {
            clonedMonth.salaryBreakdown.monthly.baseSalary = evalRes.value;
            clonedMonth.salaryBreakdown.cutoff15th.baseSalary = evalRes.value;
            row.monthly = { ...row.monthly, rawInput: '', formula: undefined, note: cleanNote };
            row.cutoff15th = { ...row.cutoff15th, rawInput: '', formula: undefined, note: cleanNote };
          } else {
            clonedMonth.salaryBreakdown[targetCol].baseSalary = evalRes.value;
            row[targetCol] = { ...row[targetCol], rawInput: '', formula: undefined, note: cleanNote };
          }
        }
        pastedCount += 1;
        if (cleanNote) notesPastedCount += 1;
        if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
        continue;
      }

      const updatedCell: CellData = {
        ...(targetCol === 'monthly' ? row.monthly : row.cutoff15th),
        rawInput: trimmedRaw,
        value: trimmedRaw === '' ? 0 : evalRes.value,
        formula: isFormulaInput ? trimmedRaw : undefined,
        note: cleanNote,
      };

      if (pairMerged) {
        row.monthly = { ...updatedCell };
        row.cutoff15th = { ...updatedCell };
      } else {
        row[targetCol] = updatedCell;
      }

      pastedCount += 1;
      if (isFormulaInput) formulasPastedCount += 1;
      if (cleanNote) notesPastedCount += 1;
      if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
      continue;
    }

    // Custom column
    const customDef = customColMap[targetCol];
    if (customDef) {
      const prevCustom = row.customCells?.[targetCol] || { value: 0, rawInput: '' };
      if (customDef.type === 'currency') {
        const trimmedRaw = (src.rawInput || '').trim();
        const evalRes = evaluateFormulaInput(trimmedRaw);
        if (trimmedRaw !== '' && !evalRes.isValid) {
          if (cleanNote !== undefined) {
            row.customCells = {
              ...(row.customCells || {}),
              [targetCol]: { ...prevCustom, note: cleanNote },
            };
            notesPastedCount += 1;
            pastedCount += 1;
          } else {
            skippedAutoCells += 1;
          }
          continue;
        }
        const isFormulaInput = trimmedRaw.startsWith('=');
        row.customCells = {
          ...(row.customCells || {}),
          [targetCol]: {
            ...prevCustom,
            rawInput: trimmedRaw,
            value: trimmedRaw === '' ? 0 : evalRes.value,
            formula: isFormulaInput ? trimmedRaw : undefined,
            note: cleanNote,
          },
        };
        if (isFormulaInput) formulasPastedCount += 1;
      } else {
        row.customCells = {
          ...(row.customCells || {}),
          [targetCol]: {
            ...prevCustom,
            rawInput: src.rawInput || '',
            value: 0,
            formula: undefined,
            note: cleanNote,
          },
        };
      }
      pastedCount += 1;
      if (cleanNote) notesPastedCount += 1;
      if (!touchedRowLabels.includes(row.label)) touchedRowLabels.push(row.label);
    }
  }

  clonedMonth.updatedAt = new Date().toISOString();

  const targetSummary =
    touchedRowLabels.length === 1
      ? touchedRowLabels[0]
      : touchedRowLabels.length > 1
      ? `${touchedRowLabels.slice(0, 2).join(', ')}${
          touchedRowLabels.length > 2 ? ` +${touchedRowLabels.length - 2} more` : ''
        }`
      : clonedMonth.name;

  return {
    updatedMonth: clonedMonth,
    pastedCount,
    notesPastedCount,
    formulasPastedCount,
    skippedAutoCells,
    targetSummary,
  };
}
