import type {
  BlockProfitabilitySummary,
  DecryptedTransaction,
  ExpenseCategory,
  HarvestBlock,
  HarvestProfitabilityItem,
  MonthlyCategoryBreakdown,
  MonthlyFinancialReport,
  PlantationTransactionPayload,
  TransactionType,
  UserRole,
} from '../types/plantation';

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Pupuk & Nutrisi',
  'Upah Panen & Muat',
  'Herbisida & Perawatan',
  'Transport & Solar',
  'Peralatan & Lainnya',
];

const INDONESIAN_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const INDONESIAN_SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export function formatMonthLabel(monthKey: string): string {
  const [yearStr, monthStr] = monthKey.split('-');
  const monthIdx = Number(monthStr) - 1;
  const monthName = INDONESIAN_MONTHS[monthIdx] ?? monthStr;
  return `${monthName} ${yearStr}`;
}

export function formatShortMonthLabel(monthKey: string): string {
  const [, monthStr] = monthKey.split('-');
  const monthIdx = Number(monthStr) - 1;
  return INDONESIAN_SHORT_MONTHS[monthIdx] ?? monthStr;
}

export function formatIdr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.round(Math.abs(safe));
  const formatted = abs.toLocaleString('id-ID');
  return safe < 0 ? `-Rp ${formatted}` : `Rp ${formatted}`;
}

export function formatNumber(value: number, decimals = 0): string {
  return value.toLocaleString('id-ID', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatDigitsWithDots(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  return Number(digits).toLocaleString('id-ID');
}

export function parseDigitsOnly(formatted: string): number {
  const digits = formatted.replace(/\D/g, '');
  return digits ? Number(digits) : 0;
}

export interface HarvestCalculationInput {
  tbsWeightKg: number;
  pricePerKg: number;
  deductionPct?: number;
  transportDeduction?: number;
}

export interface HarvestCalculationResult {
  grossAmount: number;
  sortasiDeduction: number;
  transportDeduction: number;
  netAmount: number;
  effectivePricePerKg: number;
}

export function calculateHarvestNet(input: HarvestCalculationInput): HarvestCalculationResult {
  const weight = Math.max(0, Number(input.tbsWeightKg) || 0);
  const price = Math.max(0, Number(input.pricePerKg) || 0);
  const deductionPct = Math.min(50, Math.max(0, Number(input.deductionPct) || 0));
  const transportDeduction = Math.max(0, Math.round(Number(input.transportDeduction) || 0));

  const grossAmount = Math.round(weight * price);
  const sortasiDeduction = Math.round(grossAmount * (deductionPct / 100));
  const netAmount = Math.max(0, grossAmount - sortasiDeduction - transportDeduction);
  const effectivePricePerKg = weight > 0 ? Math.round(netAmount / weight) : 0;

  return {
    grossAmount,
    sortasiDeduction,
    transportDeduction,
    netAmount,
    effectivePricePerKg,
  };
}

/**
 * Enforces member privacy isolation strictly in application state as a defense-in-depth
 * companion to Firestore security rules.
 */
export function filterTransactionsByRole(
  transactions: DecryptedTransaction[],
  viewerUid: string,
  viewerRole: UserRole,
  selectedMemberId?: string
): DecryptedTransaction[] {
  if (viewerRole === 'pengurus') {
    if (selectedMemberId && selectedMemberId !== 'all') {
      return transactions.filter((t) => t.memberId === selectedMemberId);
    }
    return transactions;
  }
  return transactions.filter((t) => t.memberId === viewerUid);
}

export function generateMonthlyReport(
  transactions: DecryptedTransaction[],
  monthKey: string,
  totalHectares: number
): MonthlyFinancialReport {
  const monthTx = transactions.filter((t) => t.monthKey === monthKey);
  const incomes = monthTx.filter((t) => t.txType === 'income');
  const expenses = monthTx.filter((t) => t.txType === 'expense');

  const totalIncome = incomes.reduce((acc, t) => acc + t.payload.netAmount, 0);
  const totalExpense = expenses.reduce((acc, t) => acc + t.payload.netAmount, 0);
  const netProfit = totalIncome - totalExpense;
  const profitMarginPct = totalIncome > 0 ? Number(((netProfit / totalIncome) * 100).toFixed(1)) : 0;

  const totalTbsKg = incomes.reduce((acc, t) => acc + (t.payload.tbsWeightKg || 0), 0);
  const totalBunches = incomes.reduce((acc, t) => acc + (t.payload.bunchCount || 0), 0);
  const avgPricePerKg = totalTbsKg > 0 ? Math.round(totalIncome / totalTbsKg) : 0;
  const costPerKgTbs = totalTbsKg > 0 ? Math.round(totalExpense / totalTbsKg) : 0;

  const safeHa = Math.max(0.1, totalHectares || 1);
  const yieldKgPerHa = totalHectares > 0 ? Math.round(totalTbsKg / safeHa) : 0;
  const profitPerHa = totalHectares > 0 ? Math.round(netProfit / safeHa) : 0;

  const categoryTotals = new Map<ExpenseCategory, number>();
  EXPENSE_CATEGORIES.forEach((cat) => categoryTotals.set(cat, 0));
  for (const exp of expenses) {
    const cat = exp.payload.category as ExpenseCategory;
    const prev = categoryTotals.get(cat) ?? 0;
    categoryTotals.set(cat, prev + exp.payload.netAmount);
  }

  const expenseBreakdown: MonthlyCategoryBreakdown[] = EXPENSE_CATEGORIES.map((category) => {
    const amount = categoryTotals.get(category) ?? 0;
    return {
      category,
      amount,
      percentage: totalExpense > 0 ? Number(((amount / totalExpense) * 100).toFixed(1)) : 0,
    };
  }).sort((a, b) => b.amount - a.amount);

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey),
    totalIncome,
    totalExpense,
    netProfit,
    profitMarginPct,
    totalTbsKg,
    totalBunches,
    avgPricePerKg,
    costPerKgTbs,
    yieldKgPerHa,
    profitPerHa,
    harvestCount: incomes.length,
    expenseCount: expenses.length,
    expenseBreakdown,
  };
}

/**
 * Computes profitability per TBS harvest event by charging monthly expenses
 * recorded for a specific block directly to that block's harvests in the same
 * month. Expenses on a block with zero harvests in that month (or general farm
 * expenses) are pooled proportionally by TBS weight across the month's harvests.
 */
export function analyzeHarvestProfitability(
  transactions: DecryptedTransaction[]
): HarvestProfitabilityItem[] {
  const directExpenseByMemberMonthBlock = new Map<string, number>();
  const directTbsByMemberMonthBlock = new Map<string, number>();
  const monthlyTbsByMemberMonth = new Map<string, number>();

  for (const tx of transactions) {
    const memberMonthKey = `${tx.memberId}::${tx.monthKey}`;
    const blockKey = `${tx.memberId}::${tx.monthKey}::${tx.payload.blockId || 'unknown'}`;
    if (tx.txType === 'expense') {
      directExpenseByMemberMonthBlock.set(
        blockKey,
        (directExpenseByMemberMonthBlock.get(blockKey) || 0) + tx.payload.netAmount
      );
    } else if ((tx.payload.tbsWeightKg || 0) > 0) {
      const weight = tx.payload.tbsWeightKg || 0;
      directTbsByMemberMonthBlock.set(
        blockKey,
        (directTbsByMemberMonthBlock.get(blockKey) || 0) + weight
      );
      monthlyTbsByMemberMonth.set(
        memberMonthKey,
        (monthlyTbsByMemberMonth.get(memberMonthKey) || 0) + weight
      );
    }
  }

  // Expenses for blocks without harvests in the same month fall into that member's shared monthly pool
  const sharedPoolExpenseByMemberMonth = new Map<string, number>();
  for (const [blockKey, expenseAmount] of directExpenseByMemberMonthBlock.entries()) {
    const [memberId, monthKey] = blockKey.split('::');
    const memberMonthKey = `${memberId}::${monthKey}`;
    const blockHarvestWeight = directTbsByMemberMonthBlock.get(blockKey) || 0;
    if (blockHarvestWeight <= 0) {
      sharedPoolExpenseByMemberMonth.set(
        memberMonthKey,
        (sharedPoolExpenseByMemberMonth.get(memberMonthKey) || 0) + expenseAmount
      );
    }
  }

  const harvestTx = transactions
    .filter((t) => t.txType === 'income' && (t.payload.tbsWeightKg || 0) > 0)
    .sort((a, b) => b.payload.dateIso.localeCompare(a.payload.dateIso));

  return harvestTx.map((tx) => {
    const weight = tx.payload.tbsWeightKg || 0;
    const memberMonthKey = `${tx.memberId}::${tx.monthKey}`;
    const blockKey = `${tx.memberId}::${tx.monthKey}::${tx.payload.blockId || 'unknown'}`;

    const blockTotalTbs = directTbsByMemberMonthBlock.get(blockKey) || weight;
    const blockDirectExpense = directExpenseByMemberMonthBlock.get(blockKey) || 0;
    const directShare = blockTotalTbs > 0 ? weight / blockTotalTbs : 0;

    const monthTotalTbs = monthlyTbsByMemberMonth.get(memberMonthKey) || weight;
    const monthSharedExpense = sharedPoolExpenseByMemberMonth.get(memberMonthKey) || 0;
    const sharedShare = monthTotalTbs > 0 ? weight / monthTotalTbs : 0;

    const allocatedCost = Math.round(
      blockDirectExpense * directShare + monthSharedExpense * sharedShare
    );
    const netRevenue = tx.payload.netAmount;
    const estimatedProfit = netRevenue - allocatedCost;
    const marginPct = netRevenue > 0 ? Number(((estimatedProfit / netRevenue) * 100).toFixed(1)) : 0;
    const costPerKg = weight > 0 ? Math.round(allocatedCost / weight) : 0;

    return {
      txId: tx.txId,
      dateIso: tx.payload.dateIso,
      blockName: tx.payload.blockName,
      tbsWeightKg: weight,
      pricePerKg: tx.payload.pricePerKg || (weight > 0 ? Math.round(netRevenue / weight) : 0),
      netRevenue,
      allocatedCost,
      estimatedProfit,
      marginPct,
      costPerKg,
    };
  });
}

export function summarizeBlockProfitability(
  transactions: DecryptedTransaction[],
  blocks: HarvestBlock[]
): BlockProfitabilitySummary[] {
  return blocks.map((block) => {
    const blockTx = transactions.filter((t) => t.payload.blockId === block.blockId);
    const totalRevenue = blockTx
      .filter((t) => t.txType === 'income')
      .reduce((acc, t) => acc + t.payload.netAmount, 0);
    const totalDirectCost = blockTx
      .filter((t) => t.txType === 'expense')
      .reduce((acc, t) => acc + t.payload.netAmount, 0);
    const totalTbsKg = blockTx
      .filter((t) => t.txType === 'income')
      .reduce((acc, t) => acc + (t.payload.tbsWeightKg || 0), 0);
    const netProfit = totalRevenue - totalDirectCost;
    const ha = Math.max(0.1, block.payload.hectares);
    const yieldTonPerHa = Number((totalTbsKg / 1000 / ha).toFixed(2));
    const roiPct =
      totalDirectCost > 0
        ? Number(((netProfit / totalDirectCost) * 100).toFixed(1))
        : totalRevenue > 0
          ? 100
          : 0;

    return {
      blockId: block.blockId,
      blockName: block.payload.name,
      hectares: block.payload.hectares,
      totalTbsKg,
      totalRevenue,
      totalDirectCost,
      netProfit,
      yieldTonPerHa,
      roiPct,
    };
  });
}

function isValidCalendarDateIso(dateIso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return false;
  const [yStr, mStr, dStr] = dateIso.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

export function validateTransactionInput(
  txType: TransactionType,
  payload: Partial<PlantationTransactionPayload>
): string | null {
  if (!payload.dateIso || !isValidCalendarDateIso(payload.dateIso)) {
    return 'Tanggal transaksi wajib diisi dengan tanggal kalender yang valid.';
  }
  if (!payload.category) {
    return 'Kategori aktivitas kebun wajib dipilih.';
  }
  if (!payload.blockId || !payload.blockName) {
    return 'Blok kebun kelapa sawit wajib dipilih.';
  }
  if (txType === 'income') {
    if (!payload.tbsWeightKg || !Number.isFinite(payload.tbsWeightKg) || payload.tbsWeightKg <= 0 || payload.tbsWeightKg > 500000) {
      return 'Berat panen TBS (kg) harus lebih dari 0 kg.';
    }
    if (!payload.pricePerKg || !Number.isFinite(payload.pricePerKg) || payload.pricePerKg <= 0 || payload.pricePerKg > 50000) {
      return 'Harga beli TBS per kg harus lebih dari Rp 0.';
    }
    if (
      payload.deductionPct !== undefined &&
      (!Number.isFinite(payload.deductionPct) || payload.deductionPct < 0 || payload.deductionPct > 50)
    ) {
      return 'Potongan sortasi harus berada di antara 0% hingga 50%.';
    }
    if (
      payload.transportDeduction !== undefined &&
      (!Number.isFinite(payload.transportDeduction) || payload.transportDeduction < 0 || payload.transportDeduction > 500000000)
    ) {
      return 'Potongan ongkos angkut tidak boleh bernilai negatif.';
    }
    if (
      payload.bunchCount !== undefined &&
      (!Number.isFinite(payload.bunchCount) || payload.bunchCount < 0 || payload.bunchCount > 1000000)
    ) {
      return 'Jumlah tandan TBS tidak boleh bernilai negatif.';
    }
  } else {
    if (!payload.netAmount || !Number.isFinite(payload.netAmount) || payload.netAmount <= 0 || payload.netAmount > 2000000000) {
      return 'Nominal pengeluaran kebun harus lebih dari Rp 0.';
    }
    if (
      payload.workerCount !== undefined &&
      (!Number.isFinite(payload.workerCount) || payload.workerCount < 0 || payload.workerCount > 10000)
    ) {
      return 'Jumlah tenaga kerja tidak boleh bernilai negatif.';
    }
  }
  if (!payload.counterparty || payload.counterparty.trim().length < 2) {
    return txType === 'income'
      ? 'Nama PKS / Pengepul / RAM wajib diisi.'
      : 'Nama toko tani / mandor / penerima wajib diisi.';
  }
  if (payload.counterparty.trim().length > 120) {
    return 'Nama mitra / penerima maksimal 120 karakter.';
  }
  if (payload.blockName.trim().length > 100) {
    return 'Nama blok kebun maksimal 100 karakter.';
  }
  if (payload.productName && payload.productName.trim().length > 120) {
    return 'Nama produk / barang maksimal 120 karakter.';
  }
  if (payload.itemQuantity && payload.itemQuantity.length > 240) {
    return 'Keterangan jumlah barang / kegiatan maksimal 240 karakter.';
  }
  if (payload.notes && payload.notes.length > 400) {
    return 'Catatan maksimal 400 karakter.';
  }
  return null;
}

export function checkTransactionSanityWarnings(
  txType: TransactionType,
  payload: Partial<PlantationTransactionPayload>
): string[] {
  const warnings: string[] = [];
  if (txType === 'income') {
    const weight = Number(payload.tbsWeightKg) || 0;
    const price = Number(payload.pricePerKg) || 0;
    const deduction = Number(payload.deductionPct) || 0;
    const transport = Number(payload.transportDeduction) || 0;

    if (weight > 100000) {
      warnings.push(
        `Berat timbang ${formatNumber(weight)} kg terlihat sangat besar. Pastikan tidak kelebihan angka nol.`
      );
    }
    if (price > 0 && price < 500) {
      warnings.push(
        `Harga ${formatIdr(price)}/kg terlihat sangat rendah. Pastikan harga per kg sudah sesuai.`
      );
    } else if (price > 10000) {
      warnings.push(
        `Harga ${formatIdr(price)}/kg terlihat sangat tinggi. Pastikan bukan salah ketik angka.`
      );
    }
    if (deduction > 25) {
      warnings.push(
        `Potongan sortasi ${deduction}% lebih dari seperempat hasil panen. Mohon cek kembali struk timbang.`
      );
    }
    if (weight > 0 && price > 0 && transport > 0) {
      const calc = calculateHarvestNet({
        tbsWeightKg: weight,
        pricePerKg: price,
        deductionPct: deduction,
        transportDeduction: transport,
      });
      if (calc.netAmount === 0) {
        warnings.push(
          'Potongan ongkos angkut sama atau melebihi hasil jual TBS sehingga hasil bersih menjadi Rp 0. Mohon periksa kembali angka potongan.'
        );
      }
    }
  } else {
    const amount = Number(payload.netAmount) || 0;
    if (amount > 100000000) {
      warnings.push(
        `Total biaya ${formatIdr(amount)} cukup besar. Pastikan jumlah angka nol sudah benar.`
      );
    }
  }
  return warnings;
}

export function escapeCsvField(value: string | number): string {
  const raw = String(value);
  // Neutralize spreadsheet formula triggers (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (
    neutralized.includes(';') ||
    neutralized.includes('"') ||
    neutralized.includes('\n') ||
    neutralized.includes('\r')
  ) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildMonthlyReportCsv(
  report: MonthlyFinancialReport,
  transactions: DecryptedTransaction[],
  memberName: string
): string {
  const header = [
    'sep=;',
    'Laporan Keuangan Bulanan Kebun Kelapa Sawit — Koperasi Mentari Harapan Sejahtera',
    ['Petani/Koperasi', escapeCsvField(memberName)].join(';'),
    ['Periode', escapeCsvField(report.monthLabel)].join(';'),
    ['Total Pendapatan TBS (Rp)', report.totalIncome].join(';'),
    ['Total Biaya Kebun (Rp)', report.totalExpense].join(';'),
    ['Sisa Untung Bersih (Rp)', report.netProfit].join(';'),
    ['Total Panen TBS (kg)', report.totalTbsKg].join(';'),
    ['Harga Rata-rata TBS (Rp/kg)', report.avgPricePerKg].join(';'),
    ['Biaya Produksi (Rp/kg)', report.costPerKgTbs].join(';'),
    '',
    [
      'Tanggal',
      'Jenis',
      'Kategori',
      'Blok Kebun',
      'Berat TBS (kg)',
      'Harga/kg (Rp)',
      'Nominal Bersih (Rp)',
      'Mitra/Penerima',
      'Status Sinkronisasi',
      'Produk / Barang',
      'Catatan',
    ].join(';'),
  ];

  const rows = transactions
    .filter((t) => t.monthKey === report.monthKey)
    .sort((a, b) => a.payload.dateIso.localeCompare(b.payload.dateIso))
    .map((t) => {
      const p = t.payload;
      return [
        escapeCsvField(p.dateIso),
        escapeCsvField(t.txType === 'income' ? 'Pemasukan Panen' : 'Pengeluaran Kebun'),
        escapeCsvField(p.category),
        escapeCsvField(p.blockName),
        Number.isFinite(p.tbsWeightKg) ? (p.tbsWeightKg ?? 0) : 0,
        Number.isFinite(p.pricePerKg) ? (p.pricePerKg ?? 0) : 0,
        Number.isFinite(p.netAmount) ? p.netAmount : 0,
        escapeCsvField(p.counterparty || ''),
        escapeCsvField(
          t.syncState === 'synced' ? 'Tersinkronisasi (Terenkripsi)' : 'Menunggu Sinkronisasi Offline'
        ),
        escapeCsvField(p.productName || ''),
        escapeCsvField(p.notes || ''),
      ].join(';');
    });

  return `\uFEFF${[...header, ...rows].join('\r\n')}`;
}

export interface YearlyCashflowDatum {
  monthKey: string;
  shortLabel: string;
  income: number;
  expense: number;
  netProfit: number;
  tbsKg: number;
  txCount: number;
}

export function getAvailableYears(
  transactions: DecryptedTransaction[],
  fallbackYear = '2026'
): string[] {
  const years = new Set<string>();
  for (const tx of transactions) {
    if (tx.monthKey && tx.monthKey.length >= 4) {
      years.add(tx.monthKey.slice(0, 4));
    }
  }
  if (years.size === 0) {
    years.add(fallbackYear);
  }
  return Array.from(years).sort((a, b) => b.localeCompare(a));
}

export function buildYearlyCashflowSeries(
  transactions: DecryptedTransaction[],
  year: string,
  totalHectares: number
): YearlyCashflowDatum[] {
  const months: YearlyCashflowDatum[] = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const monthKey = `${year}-${mm}`;
    const report = generateMonthlyReport(transactions, monthKey, totalHectares);
    months.push({
      monthKey,
      shortLabel: formatShortMonthLabel(monthKey),
      income: report.totalIncome,
      expense: report.totalExpense,
      netProfit: report.netProfit,
      tbsKg: report.totalTbsKg,
      txCount: report.harvestCount + report.expenseCount,
    });
  }
  return months;
}

export interface PaginatedResult<T> {
  items: T[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  startIndex: number;
  endIndex: number;
}

export function paginateItems<T>(
  allItems: T[],
  requestedPage: number,
  pageSize: number
): PaginatedResult<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const currentPage = Math.min(totalPages, Math.max(1, Math.floor(requestedPage)));
  const start = (currentPage - 1) * safePageSize;
  const end = Math.min(totalItems, start + safePageSize);

  return {
    items: allItems.slice(start, end),
    currentPage,
    totalPages,
    totalItems,
    startIndex: totalItems === 0 ? 0 : start + 1,
    endIndex: end,
  };
}

export function sumMemberBlockHectares(
  blocks: Array<{ memberId: string; payload: { hectares: number } }>,
  memberId: string,
  fallbackTotal = 0
): number {
  const own = blocks.filter((b) => b.memberId === memberId);
  if (own.length === 0) return fallbackTotal;
  const total = own.reduce((sum, b) => sum + (Number(b.payload.hectares) || 0), 0);
  return Math.round(total * 100) / 100;
}

export function findStaleSyncedBlockIds(params: {
  localBlocks: Array<{ blockId: string; memberId: string }>;
  cloudBlockIds: Set<string>;
  pendingBlockIds: Set<string>;
  viewerUid: string;
  viewerRole: UserRole;
  demoUidSet: Set<string>;
}): string[] {
  const {
    localBlocks,
    cloudBlockIds,
    pendingBlockIds,
    viewerUid,
    viewerRole,
    demoUidSet,
  } = params;
  const staleIds: string[] = [];
  for (const blk of localBlocks) {
    const inScope = viewerRole === 'pengurus' || blk.memberId === viewerUid;
    if (
      inScope &&
      !demoUidSet.has(blk.memberId) &&
      !pendingBlockIds.has(blk.blockId) &&
      !cloudBlockIds.has(blk.blockId)
    ) {
      staleIds.push(blk.blockId);
    }
  }
  return staleIds;
}

export function filterTransactionsByBlock(
  transactions: DecryptedTransaction[],
  blockIdFilter: string,
  blocks: HarvestBlock[]
): DecryptedTransaction[] {
  if (!blockIdFilter || blockIdFilter === 'all') {
    return transactions;
  }
  const targetBlock = blocks.find((b) => b.blockId === blockIdFilter);
  const targetName = targetBlock?.payload.name.trim().toLowerCase() ?? '';
  return transactions.filter((t) => {
    if (t.payload.blockId === blockIdFilter) return true;
    if (!t.payload.blockId && targetName && t.payload.blockName.trim().toLowerCase() === targetName) {
      return true;
    }
    return false;
  });
}


