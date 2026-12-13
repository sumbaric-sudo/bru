import type {
  CoopAssetItem,
  CoopMemberSummary,
  HarvestBlockPayload,
  PlantationTransactionPayload,
} from '../types/plantation';
import {
  encryptPayload,
  generateMemberDataKey,
  wrapMemberDek,
} from './crypto';
import {
  loadMeta,
  loadSavedCoopAssets,
  loadSavedMembers,
  saveCoopAssetsList,
  saveEncryptedBlock,
  saveEncryptedTransaction,
  saveKeyVaultEntry,
  saveMembersList,
  saveMeta,
  type StoredEncryptedTxRecord,
} from './offlineDb';

export const DEFAULT_COOP_ID = 'coop-sawit-makmur';
export const DEFAULT_COOP_NAME = 'Koperasi Mentari Harapan Sejahtera';
export const DEFAULT_MONTHLY_DUES_IDR = 50000;

export const DEMO_MEMBERS: CoopMemberSummary[] = [
  {
    uid: 'member-hendra-01',
    displayName: 'Hendra Wijaya',
    memberCode: 'KSM-014',
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    committeeRole: 'Wakil Ketua',
    monthlyDuesAmount: 50000,
    unpaidDuesMonths: 0,
    lastDuesPaidMonth: '2026-12',
    accessFrozen: false,
    totalHectares: 6.0,
    village: 'Desa Sei Meranti, Kec. Torgamba',
  },
  {
    uid: 'member-siti-02',
    displayName: 'Siti Aminah',
    memberCode: 'KSM-021',
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    committeeRole: 'Bendahara',
    monthlyDuesAmount: 50000,
    unpaidDuesMonths: 0,
    lastDuesPaidMonth: '2026-12',
    accessFrozen: false,
    totalHectares: 4.5,
    village: 'Desa Sungai Napal, Kec. Torgamba',
  },
  {
    uid: 'member-darmawan-03',
    displayName: 'Darmawan Lubis',
    memberCode: 'KSM-008',
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    committeeRole: 'Anggota',
    monthlyDuesAmount: 50000,
    unpaidDuesMonths: 2,
    lastDuesPaidMonth: '2026-09',
    accessFrozen: false,
    totalHectares: 8.0,
    village: 'Desa Bukit Kerikil, Kec. Torgamba',
  },
  {
    uid: 'pengurus-koperasi-00',
    displayName: 'Bambang Sutrisno (Pengurus)',
    memberCode: 'PGR-001',
    cooperativeId: DEFAULT_COOP_ID,
    role: 'pengurus',
    committeeRole: 'Ketua',
    monthlyDuesAmount: 50000,
    unpaidDuesMonths: 0,
    lastDuesPaidMonth: '2026-12',
    accessFrozen: false,
    totalHectares: 5.0,
    village: 'Kantor Koperasi Mentari Harapan Sejahtera',
  },
];

export const DEFAULT_COOP_ASSETS: CoopAssetItem[] = [
  {
    assetId: 'asset-hibah-01',
    cooperativeId: DEFAULT_COOP_ID,
    name: 'Timbangan Jembatan & RAM Mini 10 Ton',
    category: 'Aset Hibah',
    source: 'Hibah Dinas Perkebunan Provinsi Riau',
    estimatedValue: 185000000,
    quantity: 1,
    unit: 'Unit',
    acquiredYear: 2024,
    condition: 'Baik',
    notes: 'Dipakai bersama untuk penimbangan TBS anggota sebelum pengiriman ke PKS.',
    recordedByUid: 'pengurus-koperasi-00',
    recordedByName: 'Bambang Sutrisno (Pengurus)',
    updatedAtIso: '2026-12-01T08:00:00Z',
  },
  {
    assetId: 'asset-hibah-02',
    cooperativeId: DEFAULT_COOP_ID,
    name: 'Gudang Saprotan & Penyimpanan Pupuk (12x18 m)',
    category: 'Aset Hibah',
    source: 'Bantuan Sarpras PSR BPDPKS',
    estimatedValue: 240000000,
    quantity: 1,
    unit: 'Bangunan',
    acquiredYear: 2023,
    condition: 'Baik',
    notes: 'Menyimpan stok pupuk NPK, dolomit, dan herbisida subsidi kelompok.',
    recordedByUid: 'pengurus-koperasi-00',
    recordedByName: 'Bambang Sutrisno (Pengurus)',
    updatedAtIso: '2026-12-01T08:00:00Z',
  },
  {
    assetId: 'asset-lain-01',
    cooperativeId: DEFAULT_COOP_ID,
    name: 'Angkong & Alat Lansir Kebun Kelompok',
    category: 'Aset Lainnya',
    source: 'Kas Iuran Wajib Anggota 2025',
    estimatedValue: 14500000,
    quantity: 10,
    unit: 'Unit',
    acquiredYear: 2025,
    condition: 'Baik',
    notes: 'Dipinjamkan bergilir saat rotasi panen blok gambut dan bukit.',
    recordedByUid: 'member-siti-02',
    recordedByName: 'Siti Aminah',
    updatedAtIso: '2026-12-02T09:00:00Z',
  },
  {
    assetId: 'asset-lain-02',
    cooperativeId: DEFAULT_COOP_ID,
    name: 'Mesin Pompa Air & Tangki Semprot Bermotor',
    category: 'Aset Lainnya',
    source: 'Swadaya Kas Koperasi',
    estimatedValue: 22000000,
    quantity: 4,
    unit: 'Unit',
    acquiredYear: 2024,
    condition: 'Perlu Perawatan',
    notes: 'Servis karburator berkala setiap 3 bulan oleh tim perawatan koperasi.',
    recordedByUid: 'member-siti-02',
    recordedByName: 'Siti Aminah',
    updatedAtIso: '2026-12-03T10:00:00Z',
  },
];

interface SeedBlockSpec {
  blockId: string;
  memberId: string;
  payload: HarvestBlockPayload;
}

const SEED_BLOCKS: SeedBlockSpec[] = [
  {
    blockId: 'blk-hendra-a1',
    memberId: 'member-hendra-01',
    payload: {
      name: 'Blok A1 · Sei Meranti',
      hectares: 3.5,
      plantingYear: 2016,
      palmCount: 476,
      soilType: 'Mineral',
      variety: 'Tenera DxP',
    },
  },
  {
    blockId: 'blk-hendra-b2',
    memberId: 'member-hendra-01',
    payload: {
      name: 'Blok B2 · Sungai Napal',
      hectares: 2.5,
      plantingYear: 2019,
      palmCount: 340,
      soilType: 'Gambut',
      variety: 'Marihat',
    },
  },
  {
    blockId: 'blk-siti-c1',
    memberId: 'member-siti-02',
    payload: {
      name: 'Blok C1 · Napal Barat',
      hectares: 4.5,
      plantingYear: 2017,
      palmCount: 610,
      soilType: 'Mineral',
      variety: 'Socfindo',
    },
  },
  {
    blockId: 'blk-darmawan-d1',
    memberId: 'member-darmawan-03',
    payload: {
      name: 'Blok D1 · Bukit Kerikil',
      hectares: 8.0,
      plantingYear: 2015,
      palmCount: 1088,
      soilType: 'Bukit',
      variety: 'Tenera DxP',
    },
  },
  {
    blockId: 'blk-pengurus-p1',
    memberId: 'pengurus-koperasi-00',
    payload: {
      name: 'Blok Kas Koperasi P1',
      hectares: 5.0,
      plantingYear: 2016,
      palmCount: 680,
      soilType: 'Mineral',
      variety: 'Tenera DxP',
    },
  },
];

interface SeedTxSpec {
  txId: string;
  memberId: string;
  txType: 'income' | 'expense';
  syncState?: 'synced' | 'pending_sync';
  payload: PlantationTransactionPayload;
}

const SEED_TRANSACTIONS: SeedTxSpec[] = [
  // Desember 2026 - Hendra
  {
    txId: 'tx-seed-h1',
    memberId: 'member-hendra-01',
    txType: 'income',
    payload: {
      dateIso: '2026-12-02',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Buah Besar (Grade A)',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      tbsWeightKg: 4280,
      bunchCount: 214,
      pricePerKg: 2860,
      deductionPct: 3.5,
      transportDeduction: 350000,
      grossAmount: 12240800,
      netAmount: 11462372,
      counterparty: 'PKS Sumber Sawit Lestari',
      notes: 'Panen rotasi 1 Desember, buah matang optimal (brondolan normal).',
    },
  },
  {
    txId: 'tx-seed-h2',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-12-03',
      category: 'Upah Panen & Muat',
      productName: 'Upah Panen Dodos & Lansir Angkong',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      itemQuantity: '4.28 Ton (Dodos + Lansir Angkong)',
      workerCount: 4,
      netAmount: 1284000,
      counterparty: 'Regu Panen Pak Mulyadi',
      notes: 'Upah panen Rp 250/kg + muat truk Rp 50/kg.',
    },
  },
  {
    txId: 'tx-seed-h3',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-12-05',
      category: 'Pupuk & Nutrisi',
      productName: 'NPK 13-6-27-4+0.65B',
      blockId: 'blk-hendra-b2',
      blockName: 'Blok B2 · Sungai Napal',
      itemQuantity: '12 Sak NPK 13-6-27-4+0.65B',
      lineItems: [
        {
          productName: 'NPK 13-6-27-4+0.65B',
          quantity: 12,
          unit: 'Sak',
          unitPrice: 260000,
          subtotal: 3120000,
        },
      ],
      workerCount: 2,
      netAmount: 3120000,
      counterparty: 'Gudang Saprotan Koperasi',
      notes: 'Pemupukan semester II Blok B2 gambut + borat.',
    },
  },
  {
    txId: 'tx-seed-h4',
    memberId: 'member-hendra-01',
    txType: 'income',
    payload: {
      dateIso: '2026-12-07',
      category: 'Penjualan TBS Pengepul',
      productName: 'TBS Matang Normal',
      blockId: 'blk-hendra-b2',
      blockName: 'Blok B2 · Sungai Napal',
      tbsWeightKg: 2650,
      bunchCount: 148,
      pricePerKg: 2740,
      deductionPct: 4.0,
      transportDeduction: 200000,
      grossAmount: 7261000,
      netAmount: 6770560,
      counterparty: 'RAM Berkah Tani',
      notes: 'Timbang langsung di RAM desa saat akses truk besar becek.',
    },
  },
  {
    txId: 'tx-seed-h5',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-12-08',
      category: 'Herbisida & Perawatan',
      productName: 'Herbisida Paraquat',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      itemQuantity: '8 Liter Herbisida Paraquat',
      lineItems: [
        {
          productName: 'Herbisida Paraquat',
          quantity: 8,
          unit: 'Liter',
          unitPrice: 120000,
          subtotal: 960000,
        },
      ],
      workerCount: 2,
      netAmount: 960000,
      counterparty: 'Toko Tani Harapan',
      notes: 'Semprot piringan & pasar pikul menjelang rotasi berikutnya.',
    },
  },
  // November 2026 - Hendra (untuk tren profitabilitas antar bulan)
  {
    txId: 'tx-seed-h6',
    memberId: 'member-hendra-01',
    txType: 'income',
    payload: {
      dateIso: '2026-11-12',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Matang Normal',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      tbsWeightKg: 3950,
      bunchCount: 196,
      pricePerKg: 2790,
      deductionPct: 3.0,
      transportDeduction: 320000,
      grossAmount: 11020500,
      netAmount: 10369885,
      counterparty: 'PKS Sumber Sawit Lestari',
      notes: 'Panen rotasi tengah November.',
    },
  },
  {
    txId: 'tx-seed-h7',
    memberId: 'member-hendra-01',
    txType: 'income',
    payload: {
      dateIso: '2026-11-26',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Matang Normal + Brondolan',
      blockId: 'blk-hendra-b2',
      blockName: 'Blok B2 · Sungai Napal',
      tbsWeightKg: 2420,
      bunchCount: 132,
      pricePerKg: 2810,
      deductionPct: 3.5,
      transportDeduction: 250000,
      grossAmount: 6800200,
      netAmount: 6312193,
      counterparty: 'PKS Sumber Sawit Lestari',
      notes: 'Panen akhir November + brondolan.',
    },
  },
  {
    txId: 'tx-seed-h8',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-11-14',
      category: 'Upah Panen & Muat',
      productName: 'Upah Panen & Muat Truk',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      itemQuantity: '6.37 Ton Panen + Bongkar',
      workerCount: 5,
      netAmount: 1850000,
      counterparty: 'Regu Panen Pak Mulyadi',
      notes: 'Upah panen November.',
    },
  },
  {
    txId: 'tx-seed-h9',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-11-18',
      category: 'Transport & Solar',
      productName: 'Solar Lansir & Sewa Excavator Mini',
      blockId: 'blk-hendra-b2',
      blockName: 'Blok B2 · Sungai Napal',
      itemQuantity: 'Perbaikan Jalan Kebun & Solar Lansir',
      netAmount: 1150000,
      counterparty: 'SPBU & Sewa Excavator Mini',
      notes: 'Pembersihan parit akses blok B2.',
    },
  },
  // Oktober 2026 - Hendra
  {
    txId: 'tx-seed-h10',
    memberId: 'member-hendra-01',
    txType: 'income',
    payload: {
      dateIso: '2026-10-18',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Buah Besar (Grade A)',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      tbsWeightKg: 5820,
      bunchCount: 285,
      pricePerKg: 2680,
      deductionPct: 4.0,
      transportDeduction: 400000,
      grossAmount: 15597600,
      netAmount: 14573696,
      counterparty: 'PKS Sumber Sawit Lestari',
      notes: 'Akumulasi panen Oktober.',
    },
  },
  {
    txId: 'tx-seed-h11',
    memberId: 'member-hendra-01',
    txType: 'expense',
    payload: {
      dateIso: '2026-10-20',
      category: 'Pupuk & Nutrisi',
      productName: 'Dolomit + KCL / MOP Mahkota',
      blockId: 'blk-hendra-a1',
      blockName: 'Blok A1 · Sei Meranti',
      itemQuantity: '10 Sak Dolomit + 5 Sak KCL / MOP Mahkota',
      lineItems: [
        {
          productName: 'Dolomit',
          quantity: 10,
          unit: 'Sak',
          unitPrice: 95000,
          subtotal: 950000,
        },
        {
          productName: 'KCL / MOP Mahkota',
          quantity: 5,
          unit: 'Sak',
          unitPrice: 660000,
          subtotal: 3300000,
        },
      ],
      netAmount: 4250000,
      counterparty: 'Gudang Saprotan Koperasi',
      notes: 'Aplikasi kapur dolomit & KCL.',
    },
  },
  // Anggota Lain (Hanya terlihat oleh Pengurus Koperasi!)
  {
    txId: 'tx-seed-s1',
    memberId: 'member-siti-02',
    txType: 'income',
    payload: {
      dateIso: '2026-12-04',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Matang Normal',
      blockId: 'blk-siti-c1',
      blockName: 'Blok C1 · Napal Barat',
      tbsWeightKg: 3890,
      bunchCount: 192,
      pricePerKg: 2860,
      deductionPct: 3.0,
      transportDeduction: 280000,
      grossAmount: 11125400,
      netAmount: 10511638,
      counterparty: 'PKS Sumber Sawit Lestari',
      notes: 'Setoran TBS kelompok tani Napal Barat.',
    },
  },
  {
    txId: 'tx-seed-s2',
    memberId: 'member-siti-02',
    txType: 'expense',
    payload: {
      dateIso: '2026-12-06',
      category: 'Upah Panen & Muat',
      productName: 'Upah Panen & Tunas Pelepah',
      blockId: 'blk-siti-c1',
      blockName: 'Blok C1 · Napal Barat',
      itemQuantity: '3.89 Ton + Tunas Pelepah',
      workerCount: 3,
      netAmount: 1350000,
      counterparty: 'Tim Dodos Napal',
      notes: 'Panen dan pruning ringan.',
    },
  },
  {
    txId: 'tx-seed-d1',
    memberId: 'member-darmawan-03',
    txType: 'income',
    payload: {
      dateIso: '2026-12-05',
      category: 'Penjualan TBS PKS',
      productName: 'TBS Buah Besar (Grade A)',
      blockId: 'blk-darmawan-d1',
      blockName: 'Blok D1 · Bukit Kerikil',
      tbsWeightKg: 7140,
      bunchCount: 340,
      pricePerKg: 2875,
      deductionPct: 2.5,
      transportDeduction: 450000,
      grossAmount: 20527500,
      netAmount: 19564313,
      counterparty: 'PKS Mitra Agribisnis',
      notes: 'Panen puncak awal Desember, sortir buah mentah < 1%.',
    },
  },
  {
    txId: 'tx-seed-d2',
    memberId: 'member-darmawan-03',
    txType: 'expense',
    payload: {
      dateIso: '2026-12-06',
      category: 'Pupuk & Nutrisi',
      productName: 'Pupuk Urea + KCL / MOP',
      blockId: 'blk-darmawan-d1',
      blockName: 'Blok D1 · Bukit Kerikil',
      itemQuantity: '24 Sak Urea + MOP',
      workerCount: 4,
      netAmount: 6480000,
      counterparty: 'Gudang Saprotan Koperasi',
      notes: 'Pemupukan blok D1 8 Ha.',
    },
  },
];

let seedInFlight: Promise<void> | null = null;

export function ensureEncryptedSeedVault(): Promise<void> {
  if (seedInFlight) return seedInFlight;
  seedInFlight = runSeedVaultOnce().catch((err) => {
    seedInFlight = null;
    throw err;
  });
  return seedInFlight;
}

async function backfillMissingCoopFields(): Promise<void> {
  const savedMembers = await loadSavedMembers();
  if (savedMembers.length > 0) {
    let changed = false;
    const demoMap = new Map(DEMO_MEMBERS.map((d) => [d.uid, d]));
    const updated = savedMembers.map((m) => {
      const demo = demoMap.get(m.uid);
      const nextCommitteeRole =
        m.committeeRole ?? demo?.committeeRole ?? (m.role === 'pengurus' ? 'Ketua' : 'Anggota');
      const nextMonthlyDues =
        typeof m.monthlyDuesAmount === 'number' ? m.monthlyDuesAmount : DEFAULT_MONTHLY_DUES_IDR;
      const nextUnpaid =
        typeof m.unpaidDuesMonths === 'number'
          ? m.unpaidDuesMonths
          : (demo?.unpaidDuesMonths ?? 0);
      const nextLastPaid = m.lastDuesPaidMonth ?? demo?.lastDuesPaidMonth ?? '2026-12';
      const nextFrozen = typeof m.accessFrozen === 'boolean' ? m.accessFrozen : false;

      if (
        m.committeeRole !== nextCommitteeRole ||
        m.monthlyDuesAmount !== nextMonthlyDues ||
        m.unpaidDuesMonths !== nextUnpaid ||
        m.lastDuesPaidMonth !== nextLastPaid ||
        m.accessFrozen !== nextFrozen
      ) {
        changed = true;
        return {
          ...m,
          committeeRole: nextCommitteeRole,
          monthlyDuesAmount: nextMonthlyDues,
          unpaidDuesMonths: nextUnpaid,
          lastDuesPaidMonth: nextLastPaid,
          accessFrozen: nextFrozen,
        };
      }
      return m;
    });
    if (changed) {
      await saveMembersList(updated);
    }
  }

  const savedAssets = await loadSavedCoopAssets();
  if (savedAssets.length === 0) {
    const assetSeeded = await loadMeta<boolean>('coop_assets_seeded_v1');
    if (!assetSeeded) {
      await saveCoopAssetsList(DEFAULT_COOP_ASSETS);
      await saveMeta('coop_assets_seeded_v1', true);
    }
  }
}

async function runSeedVaultOnce(): Promise<void> {
  const seeded = await loadMeta<boolean>('vault_seeded_v1');
  if (seeded) {
    await backfillMissingCoopFields();
    return;
  }

  await saveMembersList(DEMO_MEMBERS);
  await saveCoopAssetsList(DEFAULT_COOP_ASSETS);
  await saveMeta('coop_assets_seeded_v1', true);

  const memberKeys = new Map<string, CryptoKey>();
  for (const member of DEMO_MEMBERS) {
    const dek = await generateMemberDataKey();
    const wrapped = await wrapMemberDek(dek, member.cooperativeId, member.uid);
    await saveKeyVaultEntry({
      memberId: member.uid,
      cooperativeId: member.cooperativeId,
      wrappedDekBase64: wrapped.wrappedDekBase64,
      keyIvBase64: wrapped.keyIvBase64,
      keyVersion: 1,
    });
    memberKeys.set(member.uid, dek);
  }

  for (const blk of SEED_BLOCKS) {
    const dek = memberKeys.get(blk.memberId);
    if (!dek) continue;
    const encryptedPayload = await encryptPayload(blk.payload, dek, 1);
    await saveEncryptedBlock({
      blockId: blk.blockId,
      memberId: blk.memberId,
      cooperativeId: DEFAULT_COOP_ID,
      encryptedPayload,
      updatedAtIso: '2026-12-01T08:00:00Z',
    });
  }

  for (const tx of SEED_TRANSACTIONS) {
    const member = DEMO_MEMBERS.find((m) => m.uid === tx.memberId);
    const dek = memberKeys.get(tx.memberId);
    if (!member || !dek) continue;
    const encryptedPayload = await encryptPayload(tx.payload, dek, 1);
    const record: StoredEncryptedTxRecord = {
      txId: tx.txId,
      memberId: tx.memberId,
      memberName: member.displayName,
      memberCode: member.memberCode,
      cooperativeId: member.cooperativeId,
      txType: tx.txType,
      monthKey: tx.payload.dateIso.slice(0, 7),
      clientCreatedIso: `${tx.payload.dateIso}T09:30:00Z`,
      syncSource: 'online',
      syncState: tx.syncState ?? 'synced',
      encryptedPayload,
    };
    await saveEncryptedTransaction(record);
  }

  await saveMeta('vault_seeded_v1', true);
}
