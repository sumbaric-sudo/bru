import type {
  DecryptedTransaction,
  TransactionCategory,
  TransactionLineItem,
  TransactionType,
} from '../types/plantation';
import { formatIdr } from './calculations';

export type TransportChargeMode = 'flat' | 'per_kg';
export type ExpenseCalcMode = 'item' | 'labor' | 'direct';

export interface SmartHistorySuggestions {
  lastPricePerKg: number | null;
  lastTransportAmount: number | null;
  lastTbsWeightKg: number | null;
  recentPartners: string[];
  quickTemplates: Array<{
    txId: string;
    label: string;
    sublabel: string;
    tx: DecryptedTransaction;
  }>;
}

export interface ExpenseBreakdownInput {
  mode: ExpenseCalcMode;
  directAmount: number;
  unitQty: number;
  unitLabel: string;
  unitPrice: number;
  workerCount: number;
  workDays: number;
  dailyWage: number;
  extraFee: number;
}

export interface ExpenseBreakdownResult {
  netAmount: number;
  itemQuantity?: string;
  workerCount?: number;
  formulaSummary: string;
}

const TOKEN_OPERATOR_REGEX = /([+\-*/×÷])/;

function normalizeNumericToken(rawToken: string, allowDecimal: boolean): number | null {
  const cleaned = rawToken.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  if (!allowDecimal) {
    // Integer currency/kg mode: treat dots and commas as thousand separators if purely grouping digits
    const digitsOnly = cleaned.replace(/[.,]/g, '');
    if (!/^\d+$/.test(digitsOnly)) return null;
    const val = Number(digitsOnly);
    return Number.isFinite(val) ? val : null;
  }

  // Decimal mode (e.g., sortasi % or kg/liter quantity)
  // Normalize comma to dot if used as decimal separator (e.g. "3,5" -> "3.5")
  // If multiple dots exist like "1.250,5" or "1.250.000", strip thousand dots first.
  let normalized = cleaned;
  if (normalized.includes(',') && normalized.includes('.')) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (normalized.includes(',')) {
    const commaParts = normalized.split(',');
    if (commaParts.length === 2 && commaParts[1].length !== 3) {
      normalized = normalized.replace(',', '.');
    } else if (commaParts.length === 2 && commaParts[1].length <= 2) {
      normalized = normalized.replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '.');
    }
  } else {
    const dotParts = normalized.split('.');
    if (dotParts.length > 2) {
      // e.g. 1.250.000
      normalized = normalized.replace(/\./g, '');
    }
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const val = Number(normalized);
  return Number.isFinite(val) ? val : null;
}

/**
 * Safely evaluates pocket-calculator arithmetic expressions (+, -, *, /, ×, ÷)
 * without eval() or dynamic code execution. Supports Indonesian dot thousand separators.
 */
export function evaluateCalculatorExpression(
  rawExpr: string,
  options: { allowDecimal?: boolean } = {}
): number | null {
  const allowDecimal = options.allowDecimal ?? false;
  const trimmed = rawExpr.trim();
  if (!trimmed) return null;

  const normalizedOps = trimmed.replace(/×/g, '*').replace(/÷/g, '/');
  // Strip trailing operator so live preview still shows current subtotal while typing "1200 +"
  const withoutTrailingOp = normalizedOps.replace(/[+\-*/\s]+$/, '');
  if (!withoutTrailingOp) return null;

  // Support optional leading minus for simple negative entry clamping safely to 0 downstream
  const rawTokens = withoutTrailingOp
    .split(TOKEN_OPERATOR_REGEX)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (rawTokens.length === 0) return null;

  // Handle leading '-' if present (e.g. "-500+1000")
  if (rawTokens[0] === '-' && rawTokens.length >= 2) {
    const firstVal = normalizeNumericToken(rawTokens[1], allowDecimal);
    if (firstVal === null) return null;
    rawTokens.splice(0, 2, String(-firstVal));
  }

  const values: number[] = [];
  const ops: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    if (i % 2 === 0) {
      let num: number | null;
      if (tok.startsWith('-') && /^-\d/.test(tok)) {
        const inner = normalizeNumericToken(tok.slice(1), allowDecimal);
        num = inner === null ? null : -inner;
      } else {
        num = normalizeNumericToken(tok, allowDecimal);
      }
      if (num === null) return null;
      values.push(num);
    } else {
      if (!['+', '-', '*', '/'].includes(tok)) return null;
      ops.push(tok);
    }
  }

  if (values.length !== ops.length + 1) return null;

  // First pass: * and /
  const passValues: number[] = [values[0]];
  const passOps: string[] = [];

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    const nextVal = values[i + 1];
    if (op === '*' || op === '/') {
      const prevVal = passValues.pop() ?? 0;
      if (op === '/') {
        if (nextVal === 0) return null;
        passValues.push(prevVal / nextVal);
      } else {
        passValues.push(prevVal * nextVal);
      }
    } else {
      passOps.push(op);
      passValues.push(nextVal);
    }
  }

  // Second pass: + and -
  let acc = passValues[0];
  for (let i = 0; i < passOps.length; i++) {
    const op = passOps[i];
    const rhs = passValues[i + 1];
    if (op === '+') acc += rhs;
    else acc -= rhs;
  }

  if (!Number.isFinite(acc)) return null;
  if (allowDecimal) {
    return Math.round(acc * 100) / 100;
  }
  return Math.round(acc);
}

/**
 * Formats an expression for LCD display with Indonesian thousand separators,
 * e.g. "1250+1400" -> "1.250 + 1.400", "5*320000" -> "5 × 320.000".
 */
export function formatCalculatorExpressionDisplay(
  rawExpr: string,
  options: { allowDecimal?: boolean } = {}
): string {
  const allowDecimal = options.allowDecimal ?? false;
  if (!rawExpr.trim()) return '';
  const parts = rawExpr.split(/([+\-*/×÷])/);
  return parts
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return '';
      if (['+', '-', '*', '/', '×', '÷'].includes(trimmed)) {
        const displayOp = trimmed === '*' ? '×' : trimmed === '/' ? '÷' : trimmed === '-' ? '−' : trimmed;
        return ` ${displayOp} `;
      }
      if (!allowDecimal) {
        const digits = trimmed.replace(/\D/g, '');
        if (!digits) return '';
        return Number(digits).toLocaleString('id-ID');
      }
      // Decimal display: preserve trailing dot while typing "3."
      const normalized = trimmed.replace(',', '.');
      const [intPart, decPart] = normalized.split('.');
      const formattedInt = intPart ? Number(intPart.replace(/\D/g, '') || '0').toLocaleString('id-ID') : '0';
      if (normalized.endsWith('.')) return `${formattedInt}.`;
      if (decPart !== undefined) return `${formattedInt}.${decPart.replace(/\D/g, '')}`;
      return formattedInt;
    })
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function applyCalculatorKey(
  currentExpr: string,
  key: string,
  options: { allowDecimal?: boolean; maxNumericLength?: number } = {}
): string {
  const allowDecimal = options.allowDecimal ?? false;
  const maxLen = options.maxNumericLength ?? 12;

  if (key === 'C') return '';

  if (key === 'BACKSPACE') {
    return currentExpr.slice(0, -1);
  }

  if (key === '=') {
    const result = evaluateCalculatorExpression(currentExpr, { allowDecimal });
    if (result === null) return currentExpr;
    const clamped = Math.max(0, result);
    if (!allowDecimal) {
      return clamped === 0 ? '0' : String(Math.round(clamped));
    }
    return String(clamped);
  }

  const isOperator = ['+', '-', '*', '/', '×', '÷'].includes(key);
  if (isOperator) {
    const normalizedOp = key === '×' ? '*' : key === '÷' ? '/' : key;
    if (!currentExpr) return '';
    if (/[+\-*/×÷]$/.test(currentExpr)) {
      return `${currentExpr.slice(0, -1)}${normalizedOp}`;
    }
    return `${currentExpr}${normalizedOp}`;
  }

  if (key === '.') {
    if (!allowDecimal) return currentExpr;
    const segments = currentExpr.split(/[+\-*/×÷]/);
    const activeSegment = segments[segments.length - 1] ?? '';
    if (activeSegment.includes('.')) return currentExpr;
    if (!activeSegment) return `${currentExpr}0.`;
    return `${currentExpr}.`;
  }

  // Digit or '000' / '00'
  if (/^\d+$/.test(key)) {
    const segments = currentExpr.split(/[+\-*/×÷]/);
    const activeSegment = segments[segments.length - 1] ?? '';
    const activeDigits = activeSegment.replace(/\D/g, '');
    if (activeDigits.length + key.length > maxLen) {
      return currentExpr;
    }
    if (activeSegment === '0' && (key === '0' || key === '000' || key === '00')) {
      return currentExpr;
    }
    if (activeSegment === '0' && !allowDecimal) {
      return `${currentExpr.slice(0, -1)}${key}`;
    }
    return `${currentExpr}${key}`;
  }

  return currentExpr;
}

export function calculateBrutoNetto(brutoKg: number, taraKg: number): number {
  const safeBruto = Math.max(0, Number(brutoKg) || 0);
  const safeTara = Math.max(0, Number(taraKg) || 0);
  return Math.max(0, Math.round(safeBruto - safeTara));
}

export function calculateTransportTotal(
  mode: TransportChargeMode,
  inputValue: number,
  tbsWeightKg: number
): number {
  const safeVal = Math.max(0, Number(inputValue) || 0);
  if (mode === 'per_kg') {
    const safeWeight = Math.max(0, Number(tbsWeightKg) || 0);
    return Math.round(safeVal * safeWeight);
  }
  return Math.round(safeVal);
}

export function calculateBjr(tbsWeightKg: number, bunchCount: number): number | null {
  if (!Number.isFinite(tbsWeightKg) || !Number.isFinite(bunchCount)) return null;
  if (tbsWeightKg <= 0 || bunchCount <= 0) return null;
  return Number((tbsWeightKg / bunchCount).toFixed(1));
}

export function calculateExpenseBreakdown(
  input: ExpenseBreakdownInput
): ExpenseBreakdownResult {
  const safeExtra = Math.max(0, Math.round(Number(input.extraFee) || 0));

  if (input.mode === 'item') {
    const qty = Math.max(0, Number(input.unitQty) || 0);
    const unitPrice = Math.max(0, Math.round(Number(input.unitPrice) || 0));
    const baseTotal = Math.round(qty * unitPrice);
    const netAmount = Math.max(0, baseTotal + safeExtra);
    const cleanUnit = input.unitLabel.trim() || 'Satuan';
    const qtyText = qty > 0 ? `${qty.toLocaleString('id-ID')} ${cleanUnit}` : '';
    const itemQuantity =
      qty > 0 && unitPrice > 0
        ? `${qtyText} × ${formatIdr(unitPrice)}${safeExtra > 0 ? ` (+ ${formatIdr(safeExtra)})` : ''}`
        : qtyText || undefined;
    const formulaSummary =
      qty > 0 && unitPrice > 0
        ? `${qtyText} × ${formatIdr(unitPrice)}${safeExtra > 0 ? ` + ${formatIdr(safeExtra)}` : ''}`
        : 'Isi jumlah barang & harga satuan';
    return {
      netAmount,
      itemQuantity,
      workerCount: input.workerCount > 0 ? Math.round(input.workerCount) : undefined,
      formulaSummary,
    };
  }

  if (input.mode === 'labor') {
    const workers = Math.max(0, Math.round(Number(input.workerCount) || 0));
    const days = Math.max(1, Number(input.workDays) || 1);
    const wage = Math.max(0, Math.round(Number(input.dailyWage) || 0));
    const baseTotal = Math.round(workers * days * wage);
    const netAmount = Math.max(0, baseTotal + safeExtra);
    const daySuffix = days === 1 ? '1 hari' : `${days.toLocaleString('id-ID')} hari`;
    const itemQuantity =
      workers > 0 && wage > 0
        ? `${workers} pekerja × ${daySuffix} @ ${formatIdr(wage)}${safeExtra > 0 ? ` (+ ${formatIdr(safeExtra)})` : ''}`
        : workers > 0
          ? `${workers} pekerja · ${daySuffix}`
          : undefined;
    const formulaSummary =
      workers > 0 && wage > 0
        ? `${workers} org × ${daySuffix} × ${formatIdr(wage)}${safeExtra > 0 ? ` + ${formatIdr(safeExtra)}` : ''}`
        : 'Isi jumlah pekerja & upah per hari';
    return {
      netAmount,
      itemQuantity,
      workerCount: workers > 0 ? workers : undefined,
      formulaSummary,
    };
  }

  const direct = Math.max(0, Math.round(Number(input.directAmount) || 0));
  return {
    netAmount: direct,
    formulaSummary: direct > 0 ? `Total langsung ${formatIdr(direct)}` : 'Ketik atau hitung di kalkulator',
  };
}

export function extractSmartHistorySuggestions(
  transactions: DecryptedTransaction[],
  txType: TransactionType
): SmartHistorySuggestions {
  const sorted = [...transactions].sort((a, b) =>
    b.payload.dateIso.localeCompare(a.payload.dateIso)
  );
  const ofType = sorted.filter((t) => t.txType === txType);

  let lastPricePerKg: number | null = null;
  let lastTransportAmount: number | null = null;
  let lastTbsWeightKg: number | null = null;

  for (const tx of sorted) {
    if (tx.txType === 'income') {
      if (lastPricePerKg === null && (tx.payload.pricePerKg || 0) > 0) {
        lastPricePerKg = tx.payload.pricePerKg || null;
      }
      if (lastTransportAmount === null && (tx.payload.transportDeduction || 0) > 0) {
        lastTransportAmount = tx.payload.transportDeduction || null;
      }
      if (lastTbsWeightKg === null && (tx.payload.tbsWeightKg || 0) > 0) {
        lastTbsWeightKg = tx.payload.tbsWeightKg || null;
      }
    }
  }

  const seenPartners = new Set<string>();
  const recentPartners: string[] = [];
  for (const tx of ofType) {
    const partner = tx.payload.counterparty?.trim();
    if (partner && !seenPartners.has(partner)) {
      seenPartners.add(partner);
      recentPartners.push(partner);
      if (recentPartners.length >= 4) break;
    }
  }

  const seenTemplates = new Set<string>();
  const quickTemplates: SmartHistorySuggestions['quickTemplates'] = [];
  for (const tx of ofType) {
    const key = `${tx.payload.category}::${tx.payload.blockId}::${tx.payload.counterparty}`;
    if (seenTemplates.has(key)) continue;
    seenTemplates.add(key);
    const label =
      tx.txType === 'income'
        ? `${tx.payload.blockName} · ${tx.payload.counterparty}`
        : `${tx.payload.category} · ${tx.payload.counterparty}`;
    const sublabel =
      tx.txType === 'income'
        ? `${(tx.payload.tbsWeightKg || 0).toLocaleString('id-ID')} kg @ ${formatIdr(tx.payload.pricePerKg || 0)}`
        : formatIdr(tx.payload.netAmount);
    quickTemplates.push({
      txId: tx.txId,
      label,
      sublabel,
      tx,
    });
    if (quickTemplates.length >= 3) break;
  }

  return {
    lastPricePerKg,
    lastTransportAmount,
    lastTbsWeightKg,
    recentPartners,
    quickTemplates,
  };
}

export const PRODUCT_PRESETS_BY_CATEGORY: Record<TransactionCategory, string[]> = {
  'Penjualan TBS PKS': [
    'TBS Matang Normal',
    'TBS Buah Besar (Grade A)',
    'TBS Restan',
    'TBS Buah Pasir',
  ],
  'Penjualan TBS Pengepul': [
    'TBS Matang Normal',
    'TBS Campur Pengepul',
    'TBS Buah Muda/Pasir',
  ],
  Brondolan: ['Brondolan Segar Bersih', 'Brondolan Kering'],
  'Koperasi MHS': ['TBS Setoran Koperasi', 'SHU / Sisa Hasil Usaha'],
  'Pupuk & Nutrisi': [
    'NPK 13-6-27-4+0.65B',
    'NPK 12-12-17+TE',
    'NPK 13-8-27-4+0.5B',
    'KCL / MOP Mahkota',
    'Dolomit',
    'Pupuk Urea',
    'Borate / Kieserite',
  ],
  'Upah Panen & Muat': [
    'Upah Panen Dodos/Egrek',
    'Upah Lansir Angkong',
    'Upah Muat Truk',
    'Upah Tunas Pelepah',
  ],
  'Herbisida & Perawatan': [
    'Herbisida Glifosat',
    'Herbisida Paraquat',
    'Semprot Piringan & Pasar Pikul',
    'Babat Gawang',
  ],
  'Transport & Solar': [
    'Solar Lansir / Genset',
    'Sewa Truk Angkut TBS',
    'Servis & Oli Alat Kebun',
  ],
  'Peralatan & Lainnya': [
    'Egrek / Dodos Sawit',
    'Angkong / Kereta Sorong',
    'Karung / Goni Brondolan',
    'APD & Sarung Tangan',
  ],
};

export interface ProductCatalogSuggestion {
  presets: string[];
  recentProducts: Array<{
    productName: string;
    lastUnitPrice: number | null;
    lastUnit: string | null;
  }>;
}

export function extractProductCatalogSuggestions(
  transactions: DecryptedTransaction[],
  txType: TransactionType,
  category: TransactionCategory
): ProductCatalogSuggestion {
  const presets = PRODUCT_PRESETS_BY_CATEGORY[category] ?? [];
  const sorted = [...transactions]
    .filter((t) => t.txType === txType)
    .sort((a, b) => b.payload.dateIso.localeCompare(a.payload.dateIso));

  const seen = new Map<
    string,
    { productName: string; lastUnitPrice: number | null; lastUnit: string | null; sameCategory: boolean }
  >();

  const recordProduct = (
    rawName: string | undefined,
    price: number | null,
    unit: string | null,
    sameCategory: boolean
  ) => {
    const trimmed = rawName?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, {
        productName: trimmed,
        lastUnitPrice: price && price > 0 ? price : null,
        lastUnit: unit,
        sameCategory,
      });
    } else if (existing.lastUnitPrice === null && price && price > 0) {
      existing.lastUnitPrice = price;
      existing.lastUnit = unit ?? existing.lastUnit;
    }
  };

  for (const tx of sorted) {
    const sameCat = tx.payload.category === category;
    if (tx.payload.lineItems && tx.payload.lineItems.length > 0) {
      for (const item of tx.payload.lineItems) {
        recordProduct(item.productName, item.unitPrice, item.unit, sameCat);
      }
    } else {
      const inferredPrice =
        tx.txType === 'income' ? (tx.payload.pricePerKg ?? null) : null;
      recordProduct(
        tx.payload.productName,
        inferredPrice,
        tx.txType === 'income' ? 'kg' : null,
        sameCat
      );
    }
  }

  const recentList = Array.from(seen.values()).sort((a, b) =>
    a.sameCategory === b.sameCategory ? 0 : a.sameCategory ? -1 : 1
  );

  // Merge custom recent names from the SAME category that are NOT already in presets
  const presetLowerSet = new Set(presets.map((p) => p.toLowerCase()));
  const customRecentNames = recentList
    .filter((item) => item.sameCategory && !presetLowerSet.has(item.productName.toLowerCase()))
    .map((item) => item.productName)
    .slice(0, 4);

  return {
    presets: [...customRecentNames, ...presets].slice(0, 8),
    recentProducts: recentList.map(({ productName, lastUnitPrice, lastUnit }) => ({
      productName,
      lastUnitPrice,
      lastUnit,
    })),
  };
}

export interface MultiItemReceiptSummary {
  totalNetAmount: number;
  combinedProductName?: string;
  combinedItemQuantity?: string;
  combinedLineItems?: TransactionLineItem[];
  formulaSummary: string;
}

export function summarizeExpenseReceiptWithLineItems(params: {
  savedItems: TransactionLineItem[];
  currentDraftItem: TransactionLineItem | null;
  fallbackBreakdown: ExpenseBreakdownResult;
  currentProductName: string;
}): MultiItemReceiptSummary {
  const { savedItems, currentDraftItem, fallbackBreakdown, currentProductName } = params;
  const allItems = [...savedItems];
  if (currentDraftItem && currentDraftItem.subtotal > 0) {
    allItems.push(currentDraftItem);
  }

  if (allItems.length === 0) {
    const cleanProduct = currentProductName.trim();
    return {
      totalNetAmount: fallbackBreakdown.netAmount,
      combinedProductName: cleanProduct || undefined,
      combinedItemQuantity: fallbackBreakdown.itemQuantity,
      combinedLineItems: undefined,
      formulaSummary: fallbackBreakdown.formulaSummary,
    };
  }

  const totalNetAmount = allItems.reduce((sum, item) => sum + Math.max(0, Math.round(item.subtotal)), 0);
  const uniqueNames: string[] = [];
  for (const item of allItems) {
    const name = item.productName.trim() || 'Item Kebun';
    if (!uniqueNames.includes(name)) uniqueNames.push(name);
  }
  const combinedProductName =
    uniqueNames.length <= 2
      ? uniqueNames.join(' + ')
      : `${uniqueNames.slice(0, 2).join(', ')} (+${uniqueNames.length - 2} lainnya)`;

  const combinedItemQuantity = allItems
    .map((item) => `${item.quantity.toLocaleString('id-ID')} ${item.unit} ${item.productName || 'Item'}`.trim())
    .join(' + ')
    .slice(0, 235);

  const formulaSummary =
    allItems.length === 1
      ? `${allItems[0].quantity.toLocaleString('id-ID')} ${allItems[0].unit} × ${formatIdr(allItems[0].unitPrice)}`
      : `${allItems.length} item belanja kebun`;

  return {
    totalNetAmount,
    combinedProductName: combinedProductName.slice(0, 120),
    combinedItemQuantity: combinedItemQuantity || undefined,
    combinedLineItems: allItems,
    formulaSummary,
  };
}

