import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHarvestProfitability,
  buildMonthlyReportCsv,
  buildYearlyCashflowSeries,
  calculateHarvestNet,
  checkTransactionSanityWarnings,
  escapeCsvField,
  filterTransactionsByBlock,
  filterTransactionsByRole,
  formatDigitsWithDots,
  formatIdr,
  generateMonthlyReport,
  getAvailableYears,
  paginateItems,
  parseDigitsOnly,
  summarizeBlockProfitability,
  validateTransactionInput,
} from './calculations';
import {
  decryptPayload,
  encryptPayload,
  generateMemberDataKey,
  hashNumericPin,
  unwrapMemberDek,
  verifyNumericPin,
  wrapMemberDek,
} from './crypto';
import {
  validateAdminPasswordInput,
  validateFarmerIdentityStep,
  validateFarmerRecoveryInput,
  validateFarmerRegistrationInput,
  validateHarvestBlockInput,
} from './authValidation';
import { ALL_PALM_VARIETIES } from './palmVarieties';
import type { DecryptedTransaction, HarvestBlock } from '../types/plantation';

const dummyEncrypted = {
  alg: 'AES-256-GCM' as const,
  iv: 'iv123456789012',
  ciphertext: 'cipher123456789012',
  keyVersion: 1,
};

function makeTx(overrides: Partial<DecryptedTransaction> & { payload: DecryptedTransaction['payload'] }): DecryptedTransaction {
  return {
    txId: 'tx-1',
    memberId: 'farmer-a',
    memberName: 'Pak Hendra',
    memberCode: 'KOP-01',
    cooperativeId: 'coop-sawit',
    txType: 'income',
    monthKey: '2026-12',
    clientCreatedIso: '2026-12-08T08:00:00Z',
    syncSource: 'online',
    syncState: 'synced',
    encryptedPayload: dummyEncrypted,
    ...overrides,
  };
}

test('calculateHarvestNet computes gross, sortasi %, transport deduction, and net amount accurately', () => {
  const res = calculateHarvestNet({
    tbsWeightKg: 2500,
    pricePerKg: 2800,
    deductionPct: 4,
    transportDeduction: 250000,
  });
  assert.equal(res.grossAmount, 7000000);
  assert.equal(res.sortasiDeduction, 280000);
  assert.equal(res.netAmount, 6470000);
  assert.equal(res.effectivePricePerKg, 2588);
});

test('generateMonthlyReport computes accurate monthly income, expense breakdown, cost/kg, and profit/Ha', () => {
  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 't1',
      txType: 'income',
      payload: {
        dateIso: '2026-12-03',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        tbsWeightKg: 3000,
        bunchCount: 150,
        pricePerKg: 2800,
        netAmount: 8400000,
        counterparty: 'PKS Sumber Sawit',
        notes: 'Panen rotasi 1',
      },
    }),
    makeTx({
      txId: 't2',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-04',
        category: 'Pupuk & Nutrisi',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        netAmount: 2400000,
        counterparty: 'Toko Tani Makmur',
        notes: 'NPK 13-6-27-4+0.65B',
      },
    }),
    makeTx({
      txId: 't3',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-05',
        category: 'Upah Panen & Muat',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        netAmount: 600000,
        counterparty: 'Regu Panen',
        notes: 'Dodos & lansir',
      },
    }),
  ];

  const report = generateMonthlyReport(txs, '2026-12', 3);
  assert.equal(report.totalIncome, 8400000);
  assert.equal(report.totalExpense, 3000000);
  assert.equal(report.netProfit, 5400000);
  assert.equal(report.totalTbsKg, 3000);
  assert.equal(report.costPerKgTbs, 1000);
  assert.equal(report.profitPerHa, 1800000);
  assert.equal(report.expenseBreakdown[0].category, 'Pupuk & Nutrisi');
  assert.equal(report.expenseBreakdown[0].percentage, 80);
});

test('analyzeHarvestProfitability allocates direct block expenses to that block and only shares unharvested block expenses', () => {
  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 'h1',
      txType: 'income',
      payload: {
        dateIso: '2026-12-02',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        tbsWeightKg: 1000,
        pricePerKg: 2800,
        netAmount: 2800000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 'h2',
      txType: 'income',
      payload: {
        dateIso: '2026-12-16',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-2',
        blockName: 'Blok B2',
        tbsWeightKg: 3000,
        pricePerKg: 2900,
        netAmount: 8700000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 'e1',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-10',
        category: 'Pupuk & Nutrisi',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        netAmount: 2000000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
    makeTx({
      txId: 'e3',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-12',
        category: 'Herbisida & Perawatan',
        blockId: 'blk-3-no-harvest',
        blockName: 'Blok C3',
        netAmount: 800000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
  ];

  const items = analyzeHarvestProfitability(txs);
  assert.equal(items.length, 2);
  // Sorted newest first (h2 then h1)
  // h2 (blk-2, 3000/4000 = 75% of unharvested blk-3 cost 800,000 -> 600,000)
  assert.equal(items[0].txId, 'h2');
  assert.equal(items[0].allocatedCost, 600000);
  assert.equal(items[0].estimatedProfit, 8100000);
  // h1 (blk-1, 100% of direct blk-1 cost 2,000,000 + 25% of blk-3 cost 200,000 -> 2,200,000)
  assert.equal(items[1].txId, 'h1');
  assert.equal(items[1].allocatedCost, 2200000);
  assert.equal(items[1].estimatedProfit, 600000);
});

test('filterTransactionsByRole blocks member-to-member data access while permitting pengurus monitoring', () => {
  const txs: DecryptedTransaction[] = [
    makeTx({ txId: 'a1', memberId: 'farmer-a', payload: { dateIso: '2026-12-01', category: 'Penjualan TBS PKS', blockId: 'b1', blockName: 'Blok A', tbsWeightKg: 1000, pricePerKg: 2800, netAmount: 2800000, counterparty: 'PKS', notes: '' } }),
    makeTx({ txId: 'b1', memberId: 'farmer-b', payload: { dateIso: '2026-12-02', category: 'Penjualan TBS PKS', blockId: 'b2', blockName: 'Blok B', tbsWeightKg: 1500, pricePerKg: 2800, netAmount: 4200000, counterparty: 'PKS', notes: '' } }),
  ];

  assert.equal(filterTransactionsByRole(txs, 'farmer-a', 'anggota', 'farmer-b').length, 1);
  assert.equal(filterTransactionsByRole(txs, 'farmer-a', 'anggota', 'farmer-b')[0].memberId, 'farmer-a');
  assert.equal(filterTransactionsByRole(txs, 'manager-1', 'pengurus', 'all').length, 2);
  assert.equal(filterTransactionsByRole(txs, 'manager-1', 'pengurus', 'farmer-b').length, 1);
});

test('AES-256-GCM encryption round-trip and PBKDF2 numeric PIN verification succeed', async () => {
  const dek = await generateMemberDataKey();
  const wrapped = await wrapMemberDek(dek, 'coop-sawit', 'farmer-a');
  const unwrapped = await unwrapMemberDek(wrapped.wrappedDekBase64, wrapped.keyIvBase64, 'coop-sawit', 'farmer-a');

  const secretInput = { tbsWeightKg: 4250, netAmount: 11900000, notes: 'Catatan rahasia kebun' };
  const encrypted = await encryptPayload(secretInput, dek);
  assert.equal(encrypted.alg, 'AES-256-GCM');
  assert.equal(encrypted.ciphertext.includes('11900000'), false);

  const decrypted = await decryptPayload<typeof secretInput>(encrypted, unwrapped);
  assert.deepEqual(decrypted, secretInput);

  const pinHash = await hashNumericPin('258046');
  assert.equal(await verifyNumericPin('258046', pinHash.hashBase64, pinHash.saltBase64), true);
  assert.equal(await verifyNumericPin('111111', pinHash.hashBase64, pinHash.saltBase64), false);
});

test('validateTransactionInput rejects empty/invalid inputs, impossible calendar dates, and negative deductions cleanly', () => {
  const err = validateTransactionInput('income', {
    dateIso: '2026-12-08',
    category: 'Penjualan TBS PKS',
    blockId: 'b1',
    blockName: 'Blok A',
    tbsWeightKg: 0,
    pricePerKg: 2800,
    counterparty: 'PKS',
  });
  assert.ok(err !== null);

  const badDate = validateTransactionInput('expense', {
    dateIso: '2026-02-31',
    category: 'Pupuk & Nutrisi',
    blockId: 'b1',
    blockName: 'Blok A',
    netAmount: 500000,
    counterparty: 'Toko Tani',
  });
  assert.ok(badDate !== null);

  const negTransport = validateTransactionInput('income', {
    dateIso: '2026-12-08',
    category: 'Penjualan TBS PKS',
    blockId: 'b1',
    blockName: 'Blok A',
    tbsWeightKg: 1000,
    pricePerKg: 2800,
    transportDeduction: -50000,
    counterparty: 'PKS',
  });
  assert.ok(negTransport !== null);

  const badSortasi = validateTransactionInput('income', {
    dateIso: '2026-12-08',
    category: 'Penjualan TBS PKS',
    blockId: 'b1',
    blockName: 'Blok A',
    tbsWeightKg: 1000,
    pricePerKg: 2800,
    deductionPct: 75,
    counterparty: 'PKS',
  });
  assert.ok(badSortasi !== null);
});

test('formatDigitsWithDots and parseDigitsOnly handle Indonesian thousand separators safely', () => {
  assert.equal(formatDigitsWithDots('2500000'), '2.500.000');
  assert.equal(formatDigitsWithDots('Rp 1.250.000'), '1.250.000');
  assert.equal(parseDigitsOnly('2.500.000'), 2500000);
  assert.equal(parseDigitsOnly(''), 0);
});

test('4-digit numeric PIN hashes and verifies accurately', async () => {
  const pinHash = await hashNumericPin('2580');
  assert.equal(await verifyNumericPin('2580', pinHash.hashBase64, pinHash.saltBase64), true);
  assert.equal(await verifyNumericPin('2581', pinHash.hashBase64, pinHash.saltBase64), false);
});

test('validateFarmerRegistrationInput validates farmer identity and plantation fields', () => {
  const valid = validateFarmerRegistrationInput({
    displayName: 'Bapak Sugianto',
    village: 'Desa Sungai Bahar',
    phone: '08123456789',
    blockName: 'Blok A1',
    hectares: 3.5,
    plantingYear: 2017,
    palmCount: 476,
    soilType: 'Mineral',
    variety: 'Tenera DxP',
  });
  assert.equal(valid, null);

  const missingVillage = validateFarmerRegistrationInput({
    displayName: 'Bapak Sugianto',
    village: '',
    blockName: 'Blok A1',
    hectares: 3.5,
    plantingYear: 2017,
    palmCount: 476,
    soilType: 'Mineral',
    variety: 'Tenera DxP',
  });
  assert.ok(missingVillage !== null);
  assert.ok(validateAdminPasswordInput('12345') !== null);
});

test('ALL_PALM_VARIETIES includes major Kementan/Ditjenbun registered varieties without duplicates', () => {
  assert.ok(ALL_PALM_VARIETIES.length >= 45);
  assert.equal(new Set(ALL_PALM_VARIETIES).size, ALL_PALM_VARIETIES.length);
  for (const expected of ['DxP PPKS 540', 'DxP Simalungun', 'DxP Socfindo (La Me)', 'DxP Topaz 1', 'DxP Sriwijaya 1', 'DxP Lonsum Bah Lias 1', 'DxP Dami Mas (Reguler)', 'DxP Musim Mas GS1']) {
    assert.ok(ALL_PALM_VARIETIES.includes(expected), `Missing ${expected}`);
  }
});

test('validateFarmerIdentityStep validates step 1 fields cleanly before step 2', () => {
  assert.ok(validateFarmerIdentityStep({ displayName: 'A', village: 'Desa Maju' }) !== null);
  assert.ok(validateFarmerIdentityStep({ displayName: 'Pak Budi', village: '' }) !== null);
  assert.equal(validateFarmerIdentityStep({ displayName: 'Pak Budi', village: 'Desa Sungai Bahar' }), null);
});

test('getAvailableYears and buildYearlyCashflowSeries handle multi-year data accurately', () => {
  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 'y1',
      monthKey: '2025-06',
      txType: 'income',
      payload: {
        dateIso: '2025-06-15',
        category: 'Penjualan TBS PKS',
        blockId: 'b1',
        blockName: 'Blok A',
        tbsWeightKg: 2000,
        pricePerKg: 2500,
        netAmount: 5000000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 'y2',
      monthKey: '2026-12',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-03',
        category: 'Pupuk & Nutrisi',
        blockId: 'b1',
        blockName: 'Blok A',
        netAmount: 1500000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
  ];

  assert.deepEqual(getAvailableYears(txs), ['2026', '2025']);
  const series2025 = buildYearlyCashflowSeries(txs, '2025', 2);
  assert.equal(series2025.length, 12);
  assert.equal(series2025[5].monthKey, '2025-06');
  assert.equal(series2025[5].income, 5000000);
  assert.equal(series2025[0].income, 0);
});

test('paginateItems slices cleanly and clamps out-of-range pages', () => {
  const arr = Array.from({ length: 23 }, (_, i) => i + 1);
  const page1 = paginateItems(arr, 1, 10);
  assert.equal(page1.totalPages, 3);
  assert.equal(page1.items.length, 10);
  assert.equal(page1.startIndex, 1);
  assert.equal(page1.endIndex, 10);

  const page3 = paginateItems(arr, 99, 10);
  assert.equal(page3.currentPage, 3);
  assert.deepEqual(page3.items, [21, 22, 23]);
  assert.equal(page3.startIndex, 21);
  assert.equal(page3.endIndex, 23);
});

test('checkTransactionSanityWarnings flags unusual prices, weights, and sortasi without blocking valid numbers', () => {
  assert.deepEqual(
    checkTransactionSanityWarnings('income', {
      tbsWeightKg: 2500,
      pricePerKg: 2850,
      deductionPct: 3.5,
    }),
    []
  );

  const highPriceWarn = checkTransactionSanityWarnings('income', {
    tbsWeightKg: 2500,
    pricePerKg: 18500,
    deductionPct: 30,
  });
  assert.equal(highPriceWarn.length, 2);

  const lowPriceWarn = checkTransactionSanityWarnings('income', {
    tbsWeightKg: 120000,
    pricePerKg: 250,
    deductionPct: 2,
  });
  assert.equal(lowPriceWarn.length, 2);
});

test('buildMonthlyReportCsv emits UTF-8 BOM, semicolon header, and neutralizes CSV formula injection', () => {
  assert.equal(escapeCsvField('=SUM(A1:A2)'), "'=SUM(A1:A2)");
  assert.equal(escapeCsvField('+cmd|calc'), "'+cmd|calc");
  assert.equal(escapeCsvField('-1+1'), "'-1+1");
  assert.equal(escapeCsvField('@SUM(1,2)'), "'@SUM(1,2)");

  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 'csv-1',
      txType: 'income',
      payload: {
        dateIso: '2026-12-03',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-1',
        blockName: 'Blok A1; Utara',
        tbsWeightKg: 3000,
        pricePerKg: 2800,
        netAmount: 8400000,
        counterparty: '=HYPERLINK("https://evil.test","PKS")',
        notes: 'Panen bagus',
      },
    }),
  ];
  const report = generateMonthlyReport(txs, '2026-12', 3);
  const csv = buildMonthlyReportCsv(report, txs, 'Ibu Ratna');
  assert.ok(csv.startsWith('\uFEFFsep=;\r\n'));
  assert.ok(csv.includes('Tanggal;Jenis;Kategori;Blok Kebun;'));
  assert.ok(csv.includes('"Blok A1; Utara"'));
  assert.ok(csv.includes(`"'=HYPERLINK(""https://evil.test"",""PKS"")"`));
});

test('validateFarmerRecoveryInput validates memberCode and 4-digit PIN', () => {
  assert.ok(validateFarmerRecoveryInput('', '2580') !== null);
  assert.ok(validateFarmerRecoveryInput('KSM-019', '12') !== null);
});

test('analyzeHarvestProfitability isolates unharvested pool costs per member, summarizeBlockProfitability returns 0 ROI when empty, and formatIdr handles NaN', () => {
  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 'm1-inc',
      memberId: 'farmer-a',
      txType: 'income',
      payload: {
        dateIso: '2026-12-02',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-a',
        blockName: 'Blok A',
        tbsWeightKg: 1000,
        pricePerKg: 2800,
        netAmount: 2800000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 'm2-exp-unharvested',
      memberId: 'farmer-b',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-03',
        category: 'Pupuk & Nutrisi',
        blockId: 'blk-b-empty',
        blockName: 'Blok B',
        netAmount: 1500000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
  ];

  const items = analyzeHarvestProfitability(txs);
  assert.equal(items.length, 1);
  // Farmer B's unharvested block cost must NOT bleed into Farmer A's harvest profitability
  assert.equal(items[0].allocatedCost, 0);
  assert.equal(items[0].estimatedProfit, 2800000);

  const emptyBlockSummary = summarizeBlockProfitability(txs, [
    {
      blockId: 'blk-unused',
      memberId: 'farmer-a',
      cooperativeId: 'coop-sawit',
      payload: {
        name: 'Blok Kosong',
        hectares: 2,
        plantingYear: 2020,
        palmCount: 272,
        soilType: 'Mineral',
        variety: 'Tenera DxP',
      },
      encryptedPayload: dummyEncrypted,
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
  ]);
  assert.equal(emptyBlockSummary[0].roiPct, 0);

  assert.equal(formatIdr(Number.NaN), 'Rp 0');
  assert.equal(formatIdr(Number.POSITIVE_INFINITY), 'Rp 0');

  const maxHectaresErr = validateFarmerRegistrationInput({
    displayName: 'Bapak Budi',
    village: 'Desa Maju',
    blockName: 'Blok Besar',
    hectares: 5001,
    plantingYear: 2017,
    palmCount: 1000,
    soilType: 'Mineral',
    variety: 'Tenera DxP',
  });
  assert.equal(maxHectaresErr, 'Luas kebun maksimal 5.000 hektar.');

  const missingSoilErr = validateFarmerRegistrationInput({
    displayName: 'Bapak Budi',
    village: 'Desa Maju',
    blockName: 'Blok A1',
    hectares: 3,
    plantingYear: 2017,
    palmCount: 408,
    soilType: '' as unknown as 'Mineral',
    variety: 'DxP PPKS 540',
  });
  assert.equal(missingSoilErr, 'Pilih jenis lahan kebun terlebih dahulu.');

  const missingVarietyErr = validateFarmerRegistrationInput({
    displayName: 'Bapak Budi',
    village: 'Desa Maju',
    blockName: 'Blok A1',
    hectares: 3,
    plantingYear: 2017,
    palmCount: 408,
    soilType: 'Mineral',
    variety: '',
  });
  assert.equal(missingVarietyErr, 'Pilih jenis bibit sawit terlebih dahulu.');
});

import {
  computeBlockSchedules,
  extractActionableScheduleAlerts,
  getRecommendedBlockSchedule,
  validateBlockScheduleInput,
} from './schedules';

test('getRecommendedBlockSchedule tailors harvest (10-14d) and fertilizer semester cycles by palm age and soil type', () => {
  const youngPeat = getRecommendedBlockSchedule(
    { plantingYear: 2021, soilType: 'Gambut' },
    2026
  );
  assert.equal(youngPeat.harvestDays, 10);
  assert.equal(youngPeat.fertilizerDays, 120);

  const primeMineral = getRecommendedBlockSchedule(
    { plantingYear: 2016, soilType: 'Mineral' },
    2026
  );
  assert.equal(primeMineral.harvestDays, 12);
  assert.equal(primeMineral.fertilizerDays, 180);

  const hillBlock = getRecommendedBlockSchedule(
    { plantingYear: 2015, soilType: 'Bukit' },
    2026
  );
  assert.equal(hillBlock.harvestDays, 14);
  assert.equal(hillBlock.fertilizerDays, 180);
});

test('computeBlockSchedules supports both recommended and custom schedules and ranks actionable alerts', () => {
  const blocks: HarvestBlock[] = [
    {
      blockId: 'blk-a1',
      memberId: 'farmer-a',
      cooperativeId: 'coop-sawit',
      payload: {
        name: 'Blok A1',
        hectares: 3.5,
        plantingYear: 2016,
        palmCount: 476,
        soilType: 'Mineral',
        variety: 'DxP PPKS 540',
        harvestScheduleMode: 'recommended',
        fertilizerScheduleMode: 'custom',
        fertilizerIntervalDays: 60,
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
    {
      blockId: 'blk-b2',
      memberId: 'farmer-a',
      cooperativeId: 'coop-sawit',
      payload: {
        name: 'Blok B2',
        hectares: 2.0,
        plantingYear: 2019,
        palmCount: 272,
        soilType: 'Gambut',
        variety: 'Marihat',
        harvestScheduleMode: 'custom',
        harvestIntervalDays: 7,
        fertilizerScheduleMode: 'recommended',
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
  ];

  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 't-harv-a1',
      txType: 'income',
      payload: {
        dateIso: '2026-11-28', // +12d -> 2026-12-10 => due_soon (H-1) on 2026-12-09
        category: 'Penjualan TBS PKS',
        blockId: 'blk-a1',
        blockName: 'Blok A1',
        tbsWeightKg: 3500,
        pricePerKg: 2800,
        netAmount: 9800000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 't-fert-a1',
      txType: 'expense',
      payload: {
        dateIso: '2026-10-01', // +60d custom -> 2026-11-30 => overdue (-9d) on 2026-12-09
        category: 'Pupuk & Nutrisi',
        blockId: 'blk-a1',
        blockName: 'Blok A1',
        netAmount: 2500000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
    makeTx({
      txId: 't-harv-b2',
      txType: 'income',
      payload: {
        dateIso: '2026-12-07', // +7d custom -> 2026-12-14 => on_track (+5d) on 2026-12-09
        category: 'Penjualan TBS PKS',
        blockId: 'blk-b2',
        blockName: 'Blok B2',
        tbsWeightKg: 2000,
        pricePerKg: 2800,
        netAmount: 5600000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
  ];

  const summaries = computeBlockSchedules(blocks, txs, '2026-12-09');
  assert.equal(summaries[0].harvest.mode, 'recommended');
  assert.equal(summaries[0].harvest.intervalDays, 12);
  assert.equal(summaries[0].harvest.urgency, 'due_soon');
  assert.equal(summaries[0].harvest.daysRemaining, 1);

  assert.equal(summaries[0].fertilizer.mode, 'custom');
  assert.equal(summaries[0].fertilizer.intervalDays, 60);
  assert.equal(summaries[0].fertilizer.urgency, 'overdue');
  assert.equal(summaries[0].fertilizer.daysRemaining, -9);

  assert.equal(summaries[1].harvest.mode, 'custom');
  assert.equal(summaries[1].harvest.intervalDays, 7);
  assert.equal(summaries[1].harvest.urgency, 'on_track');
  assert.equal(summaries[1].fertilizer.urgency, 'no_history');

  const alerts = extractActionableScheduleAlerts(summaries);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[0].kind, 'fertilizer');
  assert.equal(alerts[0].urgency, 'overdue');
  assert.equal(alerts[1].kind, 'harvest');
  assert.equal(alerts[1].urgency, 'due_soon');

  assert.ok(
    validateBlockScheduleInput({
      harvestScheduleMode: 'custom',
      harvestIntervalDays: 2,
      fertilizerScheduleMode: 'recommended',
    }) !== null
  );
  assert.equal(
    validateBlockScheduleInput({
      harvestScheduleMode: 'custom',
      harvestIntervalDays: 10,
      fertilizerScheduleMode: 'custom',
      fertilizerIntervalDays: 150,
    }),
    null
  );
});

import {
  buildScheduleCalendarIcs,
  collectCalendarEventsFromSummaries,
} from './schedules';
import {
  filterUnsentDailyNotifications,
  formatAlertNotificationCopy,
} from './deviceNotifications';

test('buildScheduleCalendarIcs produces valid RFC 5545 calendar events with alarms and escaping', () => {
  const ics = buildScheduleCalendarIcs(
    [
      {
        blockId: 'blk-a1',
        blockName: 'Blok A1, Sei Meranti; Utara',
        kind: 'harvest',
        dueDateIso: '2026-12-14',
        lastDateIso: '2026-12-02',
        intervalDays: 12,
        mode: 'recommended',
      },
      {
        blockId: 'blk-b2',
        blockName: 'Blok B2',
        kind: 'fertilizer',
        dueDateIso: '2027-04-04',
        lastDateIso: '2026-12-05',
        intervalDays: 120,
        mode: 'recommended',
      },
    ],
    new Date('2026-12-09T04:00:00Z')
  );

  assert.ok(ics.includes('BEGIN:VCALENDAR\r\nVERSION:2.0'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261214\r\nDTEND;VALUE=DATE:20261215'));
  assert.ok(ics.includes('SUMMARY:Panen TBS Sawit: Blok A1\\, Sei Meranti\\; Utara'));
  assert.ok(ics.includes('SUMMARY:Pemupukan Sawit: Blok B2'));
  assert.ok(ics.includes('BEGIN:VALARM'));
  assert.ok(ics.includes('TRIGGER:-P1D'));
  assert.ok(ics.includes('TRIGGER:PT7H'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));

  const summaries = computeBlockSchedules(
    [
      {
        blockId: 'blk-1',
        memberId: 'm1',
        cooperativeId: 'coop',
        payload: {
          name: 'Blok A1',
          hectares: 3,
          plantingYear: 2018,
          palmCount: 400,
          soilType: 'Mineral',
          variety: 'Tenera',
        },
        updatedAtIso: '2026-12-01T00:00:00Z',
      },
    ],
    [
      makeTx({
        txId: 't1',
        memberId: 'm1',
        memberName: 'Petani',
        txType: 'income',
        payload: {
          dateIso: '2026-12-02',
          category: 'Penjualan TBS PKS',
          blockId: 'blk-1',
          blockName: 'Blok A1',
          tbsWeightKg: 3000,
          pricePerKg: 2800,
          netAmount: 8148000,
          counterparty: 'PKS',
          notes: '',
        },
      }),
    ],
    '2026-12-09'
  );
  const events = collectCalendarEventsFromSummaries(summaries);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'harvest');
  assert.equal(events[0].dueDateIso, '2026-12-14');
});

test('filterUnsentDailyNotifications dedupes sent alerts per day and formats clear Indonesian notification copy', () => {
  const sampleAlerts = [
    {
      id: 'blk-a1::harvest',
      blockId: 'blk-a1',
      blockName: 'Blok A1',
      kind: 'harvest' as const,
      urgency: 'overdue' as const,
      statusLabel: 'Waktunya panen (lewat 2 hari)',
      nextDueDateIso: '2026-12-07',
      lastDateIso: '2026-12-02',
      intervalDays: 5,
      mode: 'custom' as const,
      daysRemaining: -2,
    },
  ];

  const firstPass = filterUnsentDailyNotifications(sampleAlerts, '2026-12-09', null);
  assert.equal(firstPass.toNotify.length, 1);

  const sameDaySecondPass = filterUnsentDailyNotifications(
    sampleAlerts,
    '2026-12-09',
    firstPass.nextRecord
  );
  assert.equal(sameDaySecondPass.toNotify.length, 0);

  const nextDayPass = filterUnsentDailyNotifications(
    sampleAlerts,
    '2026-12-10',
    firstPass.nextRecord
  );
  assert.equal(nextDayPass.toNotify.length, 1);

  const copy = formatAlertNotificationCopy(sampleAlerts);
  assert.ok(copy);
  assert.equal(copy.title, 'SawitKas · Blok A1');
  assert.ok(copy.body.includes('Waktunya panen (lewat 2 hari)'));
});

test('sumMemberBlockHectares and findStaleSyncedBlockIds protect pending offline blocks while pruning remotely removed blocks', async () => {
  const { sumMemberBlockHectares, findStaleSyncedBlockIds } = await import('./calculations');

  const total = sumMemberBlockHectares(
    [
      { memberId: 'farmer-1', payload: { hectares: 2.35 } },
      { memberId: 'farmer-1', payload: { hectares: 1.4 } },
      { memberId: 'farmer-2', payload: { hectares: 5.0 } },
    ],
    'farmer-1',
    0
  );
  assert.equal(total, 3.75);
  assert.equal(sumMemberBlockHectares([], 'farmer-1', 4.0), 4.0);

  const stale = findStaleSyncedBlockIds({
    localBlocks: [
      { blockId: 'blk-remote-kept', memberId: 'farmer-1' },
      { blockId: 'blk-remote-deleted', memberId: 'farmer-1' },
      { blockId: 'blk-offline-new', memberId: 'farmer-1' },
      { blockId: 'blk-other-member', memberId: 'farmer-2' },
      { blockId: 'blk-demo', memberId: 'farmer-ratna-01' },
    ],
    cloudBlockIds: new Set(['blk-remote-kept']),
    pendingBlockIds: new Set(['blk-offline-new']),
    viewerUid: 'farmer-1',
    viewerRole: 'anggota',
    demoUidSet: new Set(['farmer-ratna-01']),
  });
  assert.deepEqual(stale, ['blk-remote-deleted']);
});

test('isSecurityLockEnabled and mapBiometricErrorMessage handle PIN-only, biometric-only, and iframe WebAuthn restrictions', async () => {
  const { isSecurityLockEnabled, mapBiometricErrorMessage } = await import('./crypto');

  assert.equal(
    isSecurityLockEnabled({ pinEnabled: false, biometricEnabled: false, autoLockMinutes: 5 }),
    false
  );
  assert.equal(
    isSecurityLockEnabled({
      pinEnabled: true,
      pinHashBase64: 'abc',
      pinSaltBase64: 'def',
      biometricEnabled: false,
      autoLockMinutes: 5,
    }),
    true
  );
  assert.equal(
    isSecurityLockEnabled({
      pinEnabled: false,
      biometricEnabled: true,
      biometricCredentialId: 'cred-123',
      autoLockMinutes: 5,
    }),
    true
  );
  // Broken incomplete biometric config without credentialId shouldn't lock user out
  assert.equal(
    isSecurityLockEnabled({
      pinEnabled: false,
      biometricEnabled: true,
      autoLockMinutes: 5,
    }),
    false
  );

  const iframeMsg = mapBiometricErrorMessage(new Error('Permissions policy'), true);
  assert.ok(iframeMsg.includes('jendela pratinjau'));
  const cancelMsg = mapBiometricErrorMessage(
    Object.assign(new Error('User cancelled'), { name: 'NotAllowedError' }),
    false
  );
  assert.ok(cancelMsg.includes('dibatalkan'));
});

test('audit fixes: duplicate block names stay isolated by explicit blockId, field limits & error sanitization hold', async () => {
  const { formatFriendlyErrorMessage } = await import('./authValidation');

  assert.equal(
    formatFriendlyErrorMessage(new Error('{"error":"permission-denied"}'), 'Fallback aman'),
    'Fallback aman'
  );
  assert.equal(
    formatFriendlyErrorMessage(new Error('Pesan ramah pengguna'), 'Fallback'),
    'Pesan ramah pengguna'
  );

  // Max lengths & integer palmCount bounds aligned with Firestore schema
  const tooLongName = validateFarmerRegistrationInput({
    displayName: 'A'.repeat(101),
    village: 'Desa Sungai Bahar',
    blockName: 'Blok A1',
    hectares: 3,
    plantingYear: 2017,
    palmCount: 400,
    soilType: 'Mineral',
    variety: 'DxP PPKS 540',
  });
  assert.ok(tooLongName?.includes('100 karakter'));

  const decimalPalmErr = validateFarmerRegistrationInput({
    displayName: 'Pak Hendra',
    village: 'Desa Sungai Bahar',
    blockName: 'Blok A1',
    hectares: 3,
    plantingYear: 2017,
    palmCount: 400.5,
    soilType: 'Mineral',
    variety: 'DxP PPKS 540',
  });
  assert.ok(decimalPalmErr?.includes('bilangan bulat'));

  // Transport deduction absorbing 100% gross triggers sanity warning
  const transportWarn = checkTransactionSanityWarnings('income', {
    tbsWeightKg: 1000,
    pricePerKg: 2500,
    deductionPct: 0,
    transportDeduction: 3000000,
  });
  assert.ok(transportWarn.some((w) => w.includes('ongkos angkut')));

  // Two blocks sharing identical name stay isolated when tx carries explicit blockId
  const sameNameBlocks: HarvestBlock[] = [
    {
      blockId: 'blk-1',
      memberId: 'm1',
      cooperativeId: 'coop',
      payload: {
        name: 'Blok Utama',
        hectares: 3,
        plantingYear: 2016,
        palmCount: 408,
        soilType: 'Mineral',
        variety: 'Tenera DxP',
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
    {
      blockId: 'blk-2',
      memberId: 'm1',
      cooperativeId: 'coop',
      payload: {
        name: 'Blok Utama',
        hectares: 2,
        plantingYear: 2016,
        palmCount: 272,
        soilType: 'Mineral',
        variety: 'Tenera DxP',
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
  ];
  const txsForBlk1Only: DecryptedTransaction[] = [
    makeTx({
      txId: 't-blk1',
      memberId: 'm1',
      txType: 'income',
      payload: {
        dateIso: '2026-12-01',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-1',
        blockName: 'Blok Utama',
        tbsWeightKg: 3000,
        pricePerKg: 2800,
        netAmount: 8400000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
  ];
  const res = computeBlockSchedules(sameNameBlocks, txsForBlk1Only, '2026-12-09');
  assert.equal(res[0].harvest.lastDateIso, '2026-12-01');
  assert.equal(res[1].harvest.urgency, 'no_history');
});

test('coopAssets helpers enforce Bendahara visibility, 2-month AD/ART dues freeze threshold, validation, and signatories', async () => {
  const {
    canAccessCoopAssets,
    isDuesOverdueForFreeze,
    resolveCommitteeRole,
    resolveCommitteeSignatories,
    summarizeCoopAssets,
    validateCoopAssetInput,
    validateMemberDuesUpdate,
  } = await import('./coopAssets');

  assert.equal(canAccessCoopAssets({ role: 'pengurus', committeeRole: 'Ketua' }), true);
  assert.equal(canAccessCoopAssets({ role: 'anggota', committeeRole: 'Bendahara' }), true);
  assert.equal(canAccessCoopAssets({ role: 'anggota', committeeRole: 'Wakil Ketua' }), false);
  assert.equal(canAccessCoopAssets({ role: 'anggota', committeeRole: 'Sekretaris I' }), false);
  assert.equal(canAccessCoopAssets({ role: 'anggota' }), false);

  assert.equal(isDuesOverdueForFreeze(0), false);
  assert.equal(isDuesOverdueForFreeze(1), false);
  assert.equal(isDuesOverdueForFreeze(2), true);
  assert.equal(isDuesOverdueForFreeze(4), true);

  assert.equal(resolveCommitteeRole({ role: 'pengurus' }), 'Ketua');
  assert.equal(resolveCommitteeRole({ role: 'anggota', committeeRole: 'Sekretaris II' }), 'Sekretaris II');

  const sampleMembers = [
    {
      uid: 'm1',
      displayName: 'Bambang Ketua',
      memberCode: 'PGR-001',
      cooperativeId: 'c1',
      role: 'pengurus' as const,
      committeeRole: 'Ketua' as const,
      monthlyDuesAmount: 50000,
      unpaidDuesMonths: 0,
      accessFrozen: false,
      totalHectares: 5,
      approvalStatus: 'approved' as const,
    },
    {
      uid: 'm2',
      displayName: 'Ibu Siti Bendahara',
      memberCode: 'KSM-021',
      cooperativeId: 'c1',
      role: 'anggota' as const,
      committeeRole: 'Bendahara' as const,
      monthlyDuesAmount: 50000,
      unpaidDuesMonths: 0,
      accessFrozen: false,
      totalHectares: 4.5,
      approvalStatus: 'approved' as const,
    },
    {
      uid: 'm3',
      displayName: 'Pak Darmawan',
      memberCode: 'KSM-008',
      cooperativeId: 'c1',
      role: 'anggota' as const,
      committeeRole: 'Anggota' as const,
      monthlyDuesAmount: 50000,
      unpaidDuesMonths: 2,
      accessFrozen: true,
      totalHectares: 8,
      approvalStatus: 'approved' as const,
    },
  ];

  const signatories = resolveCommitteeSignatories(sampleMembers);
  assert.equal(signatories.ketuaName, 'Bambang Ketua');
  assert.equal(signatories.bendaharaName, 'Ibu Siti Bendahara');

  const stats = summarizeCoopAssets(
    [
      {
        assetId: 'a1',
        cooperativeId: 'c1',
        name: 'Timbangan Hibah',
        category: 'Aset Hibah',
        source: 'Dinas Perkebunan',
        estimatedValue: 100000000,
        quantity: 1,
        unit: 'Unit',
        acquiredYear: 2024,
        condition: 'Baik',
        notes: '',
        recordedByUid: 'm1',
        recordedByName: 'Bambang',
        updatedAtIso: '2026-12-01T00:00:00Z',
      },
      {
        assetId: 'a2',
        cooperativeId: 'c1',
        name: 'Angkong Kas',
        category: 'Aset Lainnya',
        source: 'Kas Iuran',
        estimatedValue: 15000000,
        quantity: 10,
        unit: 'Unit',
        acquiredYear: 2025,
        condition: 'Baik',
        notes: '',
        recordedByUid: 'm2',
        recordedByName: 'Siti',
        updatedAtIso: '2026-12-01T00:00:00Z',
      },
    ],
    sampleMembers
  );
  assert.equal(stats.totalAssetValue, 115000000);
  assert.equal(stats.grantAssetValue, 100000000);
  assert.equal(stats.otherAssetValue, 15000000);
  assert.equal(stats.frozenMemberCount, 1);
  assert.equal(stats.overdueMemberCount, 1);
  assert.equal(stats.totalUnpaidDuesAmount, 100000);
  assert.equal(stats.compliantMemberCount, 2);
  assert.equal(stats.duesComplianceRatePct, 67);

  const {
    summarizeCommitteeStructure,
    summarizeAssetConditions,
    getOverdueUnfrozenMembers,
  } = await import('./coopAssets');

  const committee = summarizeCommitteeStructure(sampleMembers);
  assert.equal(committee.offices.length, 5);
  assert.equal(committee.offices.find((o) => o.roleTitle === 'Ketua')?.holders[0].uid, 'm1');
  assert.equal(committee.offices.find((o) => o.roleTitle === 'Bendahara')?.holders[0].uid, 'm2');
  assert.equal(committee.offices.find((o) => o.roleTitle === 'Sekretaris I')?.holders.length, 0);
  assert.equal(committee.regularMemberCount, 1);

  const conditionStats = summarizeAssetConditions([
    {
      assetId: 'a1',
      cooperativeId: 'c1',
      name: 'Timbangan Hibah',
      category: 'Aset Hibah',
      source: 'Dinas',
      estimatedValue: 80000000,
      quantity: 1,
      unit: 'Unit',
      acquiredYear: 2024,
      condition: 'Baik',
      notes: '',
      recordedByUid: 'm1',
      recordedByName: 'Bambang',
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
    {
      assetId: 'a2',
      cooperativeId: 'c1',
      name: 'Pompa Air Kebun',
      category: 'Aset Lainnya',
      source: 'Kas',
      estimatedValue: 20000000,
      quantity: 2,
      unit: 'Unit',
      acquiredYear: 2022,
      condition: 'Perlu Perawatan',
      notes: 'Perlu servis karburator',
      recordedByUid: 'm2',
      recordedByName: 'Siti',
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
  ]);
  assert.equal(conditionStats.healthySharePct, 50);
  assert.equal(conditionStats.attentionAssets.length, 1);
  assert.equal(conditionStats.attentionAssets[0].assetId, 'a2');

  const unfrozenOverdue = getOverdueUnfrozenMembers([
    ...sampleMembers,
    {
      ...sampleMembers[2],
      uid: 'm4',
      displayName: 'Pak Belum Beku',
      accessFrozen: false,
      unpaidDuesMonths: 3,
    },
  ]);
  assert.equal(unfrozenOverdue.length, 1);
  assert.equal(unfrozenOverdue[0].uid, 'm4');

  assert.ok(
    validateCoopAssetInput({
      name: '',
      category: 'Aset Hibah',
      source: 'Pemprov',
      estimatedValue: 1000000,
      quantity: 1,
      unit: 'Unit',
      acquiredYear: 2024,
      condition: 'Baik',
      notes: '',
    }) !== null
  );
  assert.equal(
    validateMemberDuesUpdate({
      monthlyDuesAmount: 50000,
      unpaidDuesMonths: 2,
      lastDuesPaidMonth: '2026-10',
    }),
    null
  );
  assert.ok(validateMemberDuesUpdate({ unpaidDuesMonths: -1 }) !== null);
});

test('transactionCalculator evaluates arithmetic expressions, keypad input, Bruto-Tara, per-kg transport, BJR, expense breakdowns, and smart presets accurately', async () => {
  const {
    applyCalculatorKey,
    calculateBjr,
    calculateBrutoNetto,
    calculateExpenseBreakdown,
    calculateTransportTotal,
    evaluateCalculatorExpression,
    extractSmartHistorySuggestions,
    formatCalculatorExpressionDisplay,
  } = await import('./transactionCalculator');

  // Arithmetic evaluation with Indonesian dot separators & operator precedence
  assert.equal(evaluateCalculatorExpression('1.250 + 1.400'), 2650);
  assert.equal(evaluateCalculatorExpression('500000 + 3 * 180000'), 1040000);
  assert.equal(evaluateCalculatorExpression('1250 + '), 1250);
  assert.equal(evaluateCalculatorExpression('100 / 0'), null);
  assert.equal(evaluateCalculatorExpression('3,5 + 1.5', { allowDecimal: true }), 5);

  // LCD expression display formatting
  assert.equal(formatCalculatorExpressionDisplay('1250+1400'), '1.250 + 1.400');
  assert.equal(formatCalculatorExpressionDisplay('5*320000'), '5 × 320.000');

  // Keypad press state machine
  let expr = '';
  for (const k of ['1', '2', '5', '0', '+', '1', '3', '5', '0', '=']) {
    expr = applyCalculatorKey(expr, k);
  }
  assert.equal(expr, '2600');
  assert.equal(applyCalculatorKey('25', '000'), '25000');
  assert.equal(applyCalculatorKey('250', 'BACKSPACE'), '25');
  assert.equal(applyCalculatorKey('250', 'C'), '');
  assert.equal(applyCalculatorKey('3', '.', { allowDecimal: true }), '3.');
  assert.equal(applyCalculatorKey('3.5', '.', { allowDecimal: true }), '3.5');
  assert.equal(applyCalculatorKey('3', '.', { allowDecimal: false }), '3');

  // Bruto - Tara, Transport, and BJR
  assert.equal(calculateBrutoNetto(7850, 5200), 2650);
  assert.equal(calculateBrutoNetto(4000, 5000), 0);
  assert.equal(calculateTransportTotal('flat', 250000, 3000), 250000);
  assert.equal(calculateTransportTotal('per_kg', 120, 2500), 300000);
  assert.equal(calculateBjr(2500, 130), 19.2);
  assert.equal(calculateBjr(2500, 0), null);

  // Automated Expense Breakdown (item & labor)
  const itemExp = calculateExpenseBreakdown({
    mode: 'item',
    directAmount: 0,
    unitQty: 10,
    unitLabel: 'Sak',
    unitPrice: 320000,
    workerCount: 0,
    workDays: 1,
    dailyWage: 0,
    extraFee: 50000,
  });
  assert.equal(itemExp.netAmount, 3250000);
  assert.ok(itemExp.itemQuantity?.includes('10 Sak'));

  const laborExp = calculateExpenseBreakdown({
    mode: 'labor',
    directAmount: 0,
    unitQty: 0,
    unitLabel: 'Sak',
    unitPrice: 0,
    workerCount: 3,
    workDays: 2,
    dailyWage: 150000,
    extraFee: 75000,
  });
  assert.equal(laborExp.netAmount, 975000);
  assert.equal(laborExp.workerCount, 3);
  assert.ok(laborExp.itemQuantity?.includes('3 pekerja × 2 hari'));

  // Smart history suggestions
  const sampleHistory: DecryptedTransaction[] = [
    makeTx({
      txId: 'h-new',
      txType: 'income',
      payload: {
        dateIso: '2026-12-10',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        tbsWeightKg: 2800,
        pricePerKg: 2950,
        transportDeduction: 250000,
        netAmount: 8010000,
        counterparty: 'PKS Sumber Sawit',
        notes: '',
      },
    }),
    makeTx({
      txId: 'h-old',
      txType: 'income',
      payload: {
        dateIso: '2026-12-01',
        category: 'Penjualan TBS Pengepul',
        blockId: 'blk-2',
        blockName: 'Blok B2',
        tbsWeightKg: 1500,
        pricePerKg: 2700,
        netAmount: 4050000,
        counterparty: 'RAM Berkah',
        notes: '',
      },
    }),
  ];

  const suggestions = extractSmartHistorySuggestions(sampleHistory, 'income');
  assert.equal(suggestions.lastPricePerKg, 2950);
  assert.equal(suggestions.lastTransportAmount, 250000);
  assert.equal(suggestions.lastTbsWeightKg, 2800);
  assert.deepEqual(suggestions.recentPartners, ['PKS Sumber Sawit', 'RAM Berkah']);
  assert.equal(suggestions.quickTemplates.length, 2);
});

test('product catalog suggestions, multi-item receipt summary, productName validation, and CSV column work seamlessly', async () => {
  const {
    calculateExpenseBreakdown,
    extractProductCatalogSuggestions,
    summarizeExpenseReceiptWithLineItems,
  } = await import('./transactionCalculator');

  const history: DecryptedTransaction[] = [
    makeTx({
      txId: 'prod-1',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-08',
        category: 'Pupuk & Nutrisi',
        productName: 'NPK 13-6-27-4+0.65B + Dolomit',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        lineItems: [
          {
            productName: 'NPK Khusus Sawit Custom',
            quantity: 10,
            unit: 'Sak',
            unitPrice: 315000,
            subtotal: 3150000,
          },
          {
            productName: 'Dolomit',
            quantity: 4,
            unit: 'Sak',
            unitPrice: 92000,
            subtotal: 368000,
          },
        ],
        netAmount: 3518000,
        counterparty: 'Gudang Saprotan',
        notes: '',
      },
    }),
    makeTx({
      txId: 'prod-2',
      txType: 'income',
      payload: {
        dateIso: '2026-12-09',
        category: 'Penjualan TBS PKS',
        productName: 'TBS Buah Besar (Grade A)',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        tbsWeightKg: 3200,
        pricePerKg: 2890,
        netAmount: 9248000,
        counterparty: 'PKS Sumber Sawit',
        notes: '',
      },
    }),
    makeTx({
      txId: 'prod-other-cat',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-07',
        category: 'Herbisida & Perawatan',
        productName: 'Paraquat Khusus Tes',
        blockId: 'blk-1',
        blockName: 'Blok A1',
        netAmount: 450000,
        counterparty: 'Toko Tani',
        notes: '',
      },
    }),
  ];

  const expCatalog = extractProductCatalogSuggestions(history, 'expense', 'Pupuk & Nutrisi');
  assert.equal(expCatalog.presets[0], 'NPK Khusus Sawit Custom');
  assert.ok(expCatalog.presets.includes('NPK 13-6-27-4+0.65B'));
  assert.ok(expCatalog.presets.includes('NPK 12-12-17+TE'));
  assert.ok(expCatalog.presets.includes('NPK 13-8-27-4+0.5B'));
  assert.ok(!expCatalog.presets.includes('Paraquat Khusus Tes'));
  assert.ok(!expCatalog.presets.includes('NPK 13-6-27-4+0.65B + Dolomit'));
  const dolomitRec = expCatalog.recentProducts.find((p) => p.productName === 'Dolomit');
  assert.equal(dolomitRec?.lastUnitPrice, 92000);
  assert.equal(dolomitRec?.lastUnit, 'Sak');

  const incCatalog = extractProductCatalogSuggestions(history, 'income', 'Penjualan TBS PKS');
  const gradeARec = incCatalog.recentProducts.find(
    (p) => p.productName === 'TBS Buah Besar (Grade A)'
  );
  assert.equal(gradeARec?.lastUnitPrice, 2890);
  assert.equal(gradeARec?.lastUnit, 'kg');

  const fallback = calculateExpenseBreakdown({
    mode: 'item',
    directAmount: 0,
    unitQty: 4,
    unitLabel: 'Sak',
    unitPrice: 95000,
    workerCount: 0,
    workDays: 1,
    dailyWage: 0,
    extraFee: 0,
  });

  const multiSummary = summarizeExpenseReceiptWithLineItems({
    savedItems: [
      {
        productName: 'NPK 13-6-27-4+0.65B',
        quantity: 10,
        unit: 'Sak',
        unitPrice: 320000,
        subtotal: 3200000,
      },
    ],
    currentDraftItem: {
      productName: 'Dolomit',
      quantity: 4,
      unit: 'Sak',
      unitPrice: 95000,
      subtotal: 380000,
    },
    fallbackBreakdown: fallback,
    currentProductName: 'Dolomit',
  });
  assert.equal(multiSummary.totalNetAmount, 3580000);
  assert.equal(multiSummary.combinedProductName, 'NPK 13-6-27-4+0.65B + Dolomit');
  assert.equal(multiSummary.combinedLineItems?.length, 2);
  assert.ok(multiSummary.combinedItemQuantity?.includes('10 Sak NPK 13-6-27-4+0.65B'));
  assert.ok(multiSummary.combinedItemQuantity?.includes('4 Sak Dolomit'));

  // Empty product name works, >120 chars is rejected
  assert.equal(
    validateTransactionInput('expense', {
      dateIso: '2026-12-09',
      category: 'Pupuk & Nutrisi',
      productName: 'A'.repeat(121),
      blockId: 'blk-1',
      blockName: 'Blok A1',
      netAmount: 100000,
      counterparty: 'Toko Tani',
      notes: '',
    }),
    'Nama produk / barang maksimal 120 karakter.'
  );

  // CSV contains Produk / Barang column and values
  const report = generateMonthlyReport(history, '2026-12', 3);
  const csv = buildMonthlyReportCsv(report, history, 'Hendra Wijaya');
  assert.ok(csv.includes(';Produk / Barang;Catatan'));
  assert.ok(csv.includes('NPK 13-6-27-4+0.65B + Dolomit'));
  assert.ok(csv.includes('TBS Buah Besar (Grade A)'));
});

test('validateHarvestBlockInput enforces field constraints and filterTransactionsByBlock isolates location finances', () => {
  // Invalid block inputs
  assert.ok(
    validateHarvestBlockInput({
      name: 'A',
      hectares: 2,
      plantingYear: 2019,
      palmCount: 272,
      soilType: 'Mineral',
      variety: 'Marihat',
    }) !== null
  );
  assert.ok(
    validateHarvestBlockInput({
      name: 'Blok C3',
      hectares: 0,
      plantingYear: 2019,
      palmCount: 272,
      soilType: 'Mineral',
      variety: 'Marihat',
    }) !== null
  );
  assert.ok(
    validateHarvestBlockInput({
      name: 'Blok C3',
      hectares: 2,
      plantingYear: 1960,
      palmCount: 272,
      soilType: 'Mineral',
      variety: 'Marihat',
    }) !== null
  );
  assert.ok(
    validateHarvestBlockInput({
      name: 'Blok C3',
      hectares: 2,
      plantingYear: 2019,
      palmCount: 272.5,
      soilType: 'Mineral',
      variety: 'Marihat',
    }) !== null
  );
  assert.ok(
    validateHarvestBlockInput({
      name: 'Blok C3',
      hectares: 2,
      plantingYear: 2019,
      palmCount: 272,
      soilType: 'Pasir' as 'Mineral',
      variety: 'Marihat',
    }) !== null
  );
  assert.ok(
    validateHarvestBlockInput({
      name: 'Blok C3',
      hectares: 2,
      plantingYear: 2019,
      palmCount: 272,
      soilType: 'Gambut',
      variety: 'X',
    }) !== null
  );
  assert.equal(
    validateHarvestBlockInput({
      name: 'Blok C3 · Plasma Utara',
      hectares: 2.5,
      plantingYear: 2019,
      palmCount: 340,
      soilType: 'Mineral',
      variety: 'Marihat',
    }),
    null
  );

  // Per-block financial filtering
  const sampleBlocks: HarvestBlock[] = [
    {
      blockId: 'blk-a1',
      memberId: 'farmer-a',
      cooperativeId: 'coop-sawit',
      payload: {
        name: 'Blok A1 · Sei Meranti',
        hectares: 2.5,
        plantingYear: 2017,
        palmCount: 340,
        soilType: 'Mineral',
        variety: 'DxP PPKS 540',
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
    {
      blockId: 'blk-b2',
      memberId: 'farmer-a',
      cooperativeId: 'coop-sawit',
      payload: {
        name: 'Blok B2 · Sungai Napal',
        hectares: 3.0,
        plantingYear: 2019,
        palmCount: 408,
        soilType: 'Gambut',
        variety: 'Marihat',
      },
      updatedAtIso: '2026-12-01T00:00:00Z',
    },
  ];

  const txs: DecryptedTransaction[] = [
    makeTx({
      txId: 'tx-a1',
      txType: 'income',
      payload: {
        dateIso: '2026-12-05',
        category: 'Penjualan TBS PKS',
        blockId: 'blk-a1',
        blockName: 'Blok A1 · Sei Meranti',
        tbsWeightKg: 2500,
        pricePerKg: 2800,
        netAmount: 7000000,
        counterparty: 'PKS',
        notes: '',
      },
    }),
    makeTx({
      txId: 'tx-b2-legacy',
      txType: 'expense',
      payload: {
        dateIso: '2026-12-06',
        category: 'Pupuk & Nutrisi',
        blockId: '',
        blockName: 'Blok B2 · Sungai Napal',
        netAmount: 1500000,
        counterparty: 'Toko Tani',
        notes: 'Matched by legacy blockName',
      },
    }),
  ];

  assert.equal(filterTransactionsByBlock(txs, 'all', sampleBlocks).length, 2);
  assert.deepEqual(
    filterTransactionsByBlock(txs, 'blk-a1', sampleBlocks).map((t) => t.txId),
    ['tx-a1']
  );
  assert.deepEqual(
    filterTransactionsByBlock(txs, 'blk-b2', sampleBlocks).map((t) => t.txId),
    ['tx-b2-legacy']
  );
});

