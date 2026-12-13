import type {
  CommitteeRole,
  CoopAssetCategory,
  CoopAssetCondition,
  CoopAssetItem,
  CoopMemberSummary,
} from '../types/plantation';

export const COMMITTEE_ROLES: CommitteeRole[] = [
  'Ketua',
  'Wakil Ketua',
  'Bendahara',
  'Sekretaris I',
  'Sekretaris II',
  'Anggota',
];

export const COOP_ASSET_CATEGORIES: CoopAssetCategory[] = [
  'Aset Hibah',
  'Aset Lainnya',
];

export const COOP_ASSET_CONDITIONS: CoopAssetCondition[] = [
  'Baik',
  'Perlu Perawatan',
  'Rusak',
];

export interface CoopAssetFormInput {
  name: string;
  category: CoopAssetCategory;
  source: string;
  estimatedValue: number;
  quantity: number;
  unit: string;
  acquiredYear: number;
  condition: CoopAssetCondition;
  notes: string;
}

export interface MemberDuesUpdateInput {
  committeeRole?: CommitteeRole;
  monthlyDuesAmount?: number;
  unpaidDuesMonths?: number;
  lastDuesPaidMonth?: string;
  accessFrozen?: boolean;
  frozenReason?: string;
}

export function resolveCommitteeRole(
  member: Pick<CoopMemberSummary, 'role' | 'committeeRole'>
): CommitteeRole {
  if (member.committeeRole && COMMITTEE_ROLES.includes(member.committeeRole)) {
    return member.committeeRole;
  }
  return member.role === 'pengurus' ? 'Ketua' : 'Anggota';
}

export function canAccessCoopAssets(
  user: Pick<CoopMemberSummary, 'role' | 'committeeRole'> | null | undefined
): boolean {
  if (!user) return false;
  return user.role === 'pengurus' || resolveCommitteeRole(user) === 'Bendahara';
}

export function isDuesOverdueForFreeze(unpaidDuesMonths?: number): boolean {
  return (Number(unpaidDuesMonths) || 0) >= 2;
}

export function getCommitteeRoleRank(role: CommitteeRole): number {
  const idx = COMMITTEE_ROLES.indexOf(role);
  return idx >= 0 ? idx : COMMITTEE_ROLES.length;
}

export function sortMembersByCommitteeAndName(
  members: CoopMemberSummary[]
): CoopMemberSummary[] {
  return [...members].sort((a, b) => {
    const rankDiff =
      getCommitteeRoleRank(resolveCommitteeRole(a)) -
      getCommitteeRoleRank(resolveCommitteeRole(b));
    if (rankDiff !== 0) return rankDiff;
    return a.displayName.localeCompare(b.displayName, 'id-ID');
  });
}

export function resolveCommitteeSignatories(
  members: CoopMemberSummary[],
  fallbackUser?: CoopMemberSummary | null
): { ketuaName: string; bendaharaName: string } {
  const pool =
    members.length > 0 ? members : fallbackUser ? [fallbackUser] : [];
  const activePool = pool.filter(
    (m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
  );
  const ketua =
    activePool.find((m) => resolveCommitteeRole(m) === 'Ketua') ??
    activePool.find((m) => m.role === 'pengurus');
  const bendahara = activePool.find(
    (m) => resolveCommitteeRole(m) === 'Bendahara'
  );

  return {
    ketuaName: ketua?.displayName || 'Ketua Koperasi',
    bendaharaName: bendahara?.displayName || 'Bendahara Koperasi',
  };
}

export function validateCoopAssetInput(input: CoopAssetFormInput): string | null {
  const name = input.name.trim();
  if (name.length < 2) {
    return 'Nama aset koperasi minimal 2 karakter.';
  }
  if (name.length > 120) {
    return 'Nama aset koperasi maksimal 120 karakter.';
  }
  if (!COOP_ASSET_CATEGORIES.includes(input.category)) {
    return 'Pilih kategori aset (Aset Hibah atau Aset Lainnya).';
  }
  const source = input.source.trim();
  if (source.length < 2) {
    return 'Sumber perolehan / pemberi hibah wajib diisi.';
  }
  if (source.length > 120) {
    return 'Sumber perolehan aset maksimal 120 karakter.';
  }
  if (
    !Number.isFinite(input.estimatedValue) ||
    input.estimatedValue < 0 ||
    input.estimatedValue > 1_000_000_000_000
  ) {
    return 'Perkiraan nilai aset harus berupa angka valid (minimal Rp 0).';
  }
  if (
    !Number.isFinite(input.quantity) ||
    !Number.isInteger(input.quantity) ||
    input.quantity < 1 ||
    input.quantity > 1_000_000
  ) {
    return 'Jumlah unit aset harus bilangan bulat minimal 1.';
  }
  const unit = input.unit.trim();
  if (unit.length < 1 || unit.length > 32) {
    return 'Satuan aset wajib diisi (maksimal 32 karakter).';
  }
  if (
    !Number.isFinite(input.acquiredYear) ||
    !Number.isInteger(input.acquiredYear) ||
    input.acquiredYear < 1970 ||
    input.acquiredYear > 2050
  ) {
    return 'Tahun perolehan aset harus berada di antara 1970 hingga 2050.';
  }
  if (!COOP_ASSET_CONDITIONS.includes(input.condition)) {
    return 'Pilih kondisi aset koperasi.';
  }
  if (input.notes.trim().length > 400) {
    return 'Catatan aset maksimal 400 karakter.';
  }
  return null;
}

export function validateMemberDuesUpdate(input: MemberDuesUpdateInput): string | null {
  if (
    input.committeeRole !== undefined &&
    !COMMITTEE_ROLES.includes(input.committeeRole)
  ) {
    return 'Jabatan pengurus/anggota tidak valid.';
  }
  if (
    input.monthlyDuesAmount !== undefined &&
    (!Number.isFinite(input.monthlyDuesAmount) ||
      input.monthlyDuesAmount < 0 ||
      input.monthlyDuesAmount > 100_000_000)
  ) {
    return 'Nominal iuran bulanan harus berada di antara Rp 0 hingga Rp 100.000.000.';
  }
  if (
    input.unpaidDuesMonths !== undefined &&
    (!Number.isFinite(input.unpaidDuesMonths) ||
      !Number.isInteger(input.unpaidDuesMonths) ||
      input.unpaidDuesMonths < 0 ||
      input.unpaidDuesMonths > 240)
  ) {
    return 'Lama tunggakan iuran harus berupa bilangan bulat 0 sampai 240 bulan.';
  }
  if (
    input.lastDuesPaidMonth !== undefined &&
    input.lastDuesPaidMonth !== '' &&
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.lastDuesPaidMonth)
  ) {
    return 'Format bulan pembayaran terakhir harus YYYY-MM (contoh: 2026-12).';
  }
  if (input.frozenReason !== undefined && input.frozenReason.length > 200) {
    return 'Alasan pembekuan maksimal 200 karakter.';
  }
  return null;
}

export interface CoopAssetsSummaryStats {
  totalAssetCount: number;
  totalAssetValue: number;
  grantAssetCount: number;
  grantAssetValue: number;
  otherAssetCount: number;
  otherAssetValue: number;
  activeMemberCount: number;
  frozenMemberCount: number;
  overdueMemberCount: number;
  compliantMemberCount: number;
  duesComplianceRatePct: number;
  totalMonthlyDuesExpected: number;
  totalUnpaidDuesAmount: number;
}

export function summarizeCoopAssets(
  assets: CoopAssetItem[],
  members: CoopMemberSummary[]
): CoopAssetsSummaryStats {
  const grantAssets = assets.filter((a) => a.category === 'Aset Hibah');
  const otherAssets = assets.filter((a) => a.category === 'Aset Lainnya');
  const approvedMembers = members.filter(
    (m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
  );

  const grantAssetValue = grantAssets.reduce(
    (sum, a) => sum + (Number(a.estimatedValue) || 0),
    0
  );
  const otherAssetValue = otherAssets.reduce(
    (sum, a) => sum + (Number(a.estimatedValue) || 0),
    0
  );
  const frozenMemberCount = approvedMembers.filter(
    (m) => m.accessFrozen === true
  ).length;
  const overdueMemberCount = approvedMembers.filter((m) =>
    isDuesOverdueForFreeze(m.unpaidDuesMonths)
  ).length;
  const compliantMemberCount = approvedMembers.filter(
    (m) => m.accessFrozen !== true && Math.max(0, Number(m.unpaidDuesMonths) || 0) === 0
  ).length;
  const duesComplianceRatePct =
    approvedMembers.length > 0
      ? Math.round((compliantMemberCount / approvedMembers.length) * 100)
      : 100;
  const totalMonthlyDuesExpected = approvedMembers.reduce(
    (sum, m) => sum + (Number(m.monthlyDuesAmount) || 0),
    0
  );
  const totalUnpaidDuesAmount = approvedMembers.reduce(
    (sum, m) =>
      sum +
      (Number(m.monthlyDuesAmount) || 0) * Math.max(0, Number(m.unpaidDuesMonths) || 0),
    0
  );

  return {
    totalAssetCount: assets.length,
    totalAssetValue: grantAssetValue + otherAssetValue,
    grantAssetCount: grantAssets.length,
    grantAssetValue,
    otherAssetCount: otherAssets.length,
    otherAssetValue,
    activeMemberCount: approvedMembers.length,
    frozenMemberCount,
    overdueMemberCount,
    compliantMemberCount,
    duesComplianceRatePct,
    totalMonthlyDuesExpected,
    totalUnpaidDuesAmount,
  };
}

export const COMMITTEE_OFFICE_SLOTS: CommitteeRole[] = [
  'Ketua',
  'Wakil Ketua',
  'Bendahara',
  'Sekretaris I',
  'Sekretaris II',
];

export interface CommitteeStructureSummary {
  offices: Array<{ roleTitle: CommitteeRole; holders: CoopMemberSummary[] }>;
  regularMemberCount: number;
  activeMemberCount: number;
}

export function summarizeCommitteeStructure(
  members: CoopMemberSummary[]
): CommitteeStructureSummary {
  const approvedMembers = sortMembersByCommitteeAndName(
    members.filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
  );
  const offices = COMMITTEE_OFFICE_SLOTS.map((roleTitle) => ({
    roleTitle,
    holders: approvedMembers.filter((m) => resolveCommitteeRole(m) === roleTitle),
  }));
  const regularMemberCount = approvedMembers.filter(
    (m) => resolveCommitteeRole(m) === 'Anggota'
  ).length;

  return {
    offices,
    regularMemberCount,
    activeMemberCount: approvedMembers.length,
  };
}

export interface AssetConditionGroupStat {
  condition: CoopAssetCondition;
  count: number;
  value: number;
  valueSharePct: number;
}

export interface AssetConditionBreakdown {
  groups: AssetConditionGroupStat[];
  attentionAssets: CoopAssetItem[];
  healthySharePct: number;
}

export function summarizeAssetConditions(
  assets: CoopAssetItem[]
): AssetConditionBreakdown {
  const totalValue = assets.reduce((sum, a) => sum + (Number(a.estimatedValue) || 0), 0);
  const groups: AssetConditionGroupStat[] = COOP_ASSET_CONDITIONS.map((condition) => {
    const matching = assets.filter((a) => a.condition === condition);
    const value = matching.reduce((sum, a) => sum + (Number(a.estimatedValue) || 0), 0);
    const valueSharePct =
      totalValue > 0 ? Math.round((value / totalValue) * 100) : 0;
    return {
      condition,
      count: matching.length,
      value,
      valueSharePct,
    };
  });

  const attentionAssets = [...assets]
    .filter((a) => a.condition === 'Rusak' || a.condition === 'Perlu Perawatan')
    .sort((a, b) => {
      if (a.condition !== b.condition) {
        return a.condition === 'Rusak' ? -1 : 1;
      }
      return (Number(b.estimatedValue) || 0) - (Number(a.estimatedValue) || 0);
    });

  const baikGroup = groups.find((g) => g.condition === 'Baik');
  const healthySharePct =
    assets.length > 0 && baikGroup
      ? Math.round((baikGroup.count / assets.length) * 100)
      : 100;

  return {
    groups,
    attentionAssets,
    healthySharePct,
  };
}

export function getOverdueUnfrozenMembers(
  members: CoopMemberSummary[],
  excludeUid?: string | null
): CoopMemberSummary[] {
  return sortMembersByCommitteeAndName(
    members.filter(
      (m) =>
        m.approvalStatus !== 'pending' &&
        m.approvalStatus !== 'rejected' &&
        m.role !== 'pengurus' &&
        m.uid !== excludeUid &&
        m.accessFrozen !== true &&
        isDuesOverdueForFreeze(m.unpaidDuesMonths)
    )
  );
}
