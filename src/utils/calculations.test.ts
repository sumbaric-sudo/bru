import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHarvestProfitability,
  buildMonthlyReportCsv,
  buildYearlyCashflowSeries,
  calculateHarvestNet,
  checkTransactionSanityWarnings,
  escapeCsvField,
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
} from './authValidation';
import { ALL_PALM_VARIETIES } from './palmVarieties';
import type { DecryptedTransaction } from '../types/plantation';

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
        notes: 'NPK 15-15-15',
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
});

