import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Download,
  FileText,
  Lock,
  Pencil,
  Plus,
  ShieldAlert,
  Trash2,
  Unlock,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type {
  CommitteeRole,
  CoopAssetCategory,
  CoopAssetCondition,
  CoopAssetItem,
  CoopMemberSummary,
} from '../types/plantation';
import { formatFriendlyErrorMessage } from '../utils/authValidation';
import {
  formatDigitsWithDots,
  formatIdr,
  paginateItems,
  parseDigitsOnly,
} from '../utils/calculations';
import {
  COMMITTEE_ROLES,
  COOP_ASSET_CATEGORIES,
  COOP_ASSET_CONDITIONS,
  canAccessCoopAssets,
  getOverdueUnfrozenMembers,
  isDuesOverdueForFreeze,
  resolveCommitteeRole,
  resolveCommitteeSignatories,
  sortMembersByCommitteeAndName,
  summarizeAssetConditions,
  summarizeCommitteeStructure,
  summarizeCoopAssets,
  validateCoopAssetInput,
  validateMemberDuesUpdate,
  type CoopAssetFormInput,
  type MemberDuesUpdateInput,
} from '../utils/coopAssets';
import { exportCoopAssetsPdf, exportCoopAssetsXlsx } from '../utils/exportReports';
import { getLocalTodayIso } from '../utils/schedules';
import { DEFAULT_MONTHLY_DUES_IDR } from '../utils/seedData';

interface CoopAssetsViewProps {
  activeUser: CoopMemberSummary;
  members: CoopMemberSummary[];
  assets: CoopAssetItem[];
  isOnline: boolean;
  isCloudUser: boolean;
  onSaveAsset: (input: CoopAssetFormInput, existingAssetId?: string | null) => Promise<void>;
  onDeleteAsset: (asset: CoopAssetItem) => Promise<void>;
  onUpdateMemberDues: (
    targetMember: CoopMemberSummary,
    updates: MemberDuesUpdateInput
  ) => Promise<void>;
}

interface EmptyAssetFormState {
  name: string;
  category: '' | CoopAssetCategory;
  source: string;
  estimatedValueText: string;
  quantityText: string;
  unit: string;
  acquiredYearText: string;
  condition: '' | CoopAssetCondition;
  notes: string;
}

function emptyAssetForm(): EmptyAssetFormState {
  return {
    name: '',
    category: '',
    source: '',
    estimatedValueText: '',
    quantityText: '',
    unit: '',
    acquiredYearText: '',
    condition: '',
    notes: '',
  };
}

export const CoopAssetsView: React.FC<CoopAssetsViewProps> = ({
  activeUser,
  members,
  assets,
  isOnline,
  isCloudUser,
  onSaveAsset,
  onDeleteAsset,
  onUpdateMemberDues,
}) => {
  const isAdmin = activeUser.role === 'pengurus';
  const hasAccess = canAccessCoopAssets(activeUser);
  const cloudBlocked = isCloudUser && !isOnline;

  // Dedicated workspace sub-tabs (isolated inside Aset Koperasi)
  const [assetWorkspaceView, setAssetWorkspaceView] = useState<
    'semua' | 'pengurus_iuran' | 'inventaris'
  >('semua');

  // Member list filters & pagination
  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState<
    'all' | 'active' | 'overdue' | 'frozen'
  >('all');
  const [memberPage, setMemberPage] = useState(1);
  const [memberActionError, setMemberActionError] = useState<string | null>(null);
  const [busyMemberUid, setBusyMemberUid] = useState<string | null>(null);
  const [confirmFreezeUid, setConfirmFreezeUid] = useState<string | null>(null);
  const [confirmBulkFreeze, setConfirmBulkFreeze] = useState(false);
  const [runningBulkFreeze, setRunningBulkFreeze] = useState(false);

  // Dues edit modal/drawer per member
  const [editingDuesMember, setEditingDuesMember] = useState<CoopMemberSummary | null>(null);
  const [duesAmountText, setDuesAmountText] = useState('');
  const [unpaidMonthsText, setUnpaidMonthsText] = useState('');
  const [lastPaidMonthText, setLastPaidMonthText] = useState('');
  const [duesError, setDuesError] = useState<string | null>(null);
  const [savingDues, setSavingDues] = useState(false);

  // Asset list filters & pagination
  const [assetCategoryFilter, setAssetCategoryFilter] = useState<
    'all' | CoopAssetCategory
  >('all');
  const [assetConditionFilter, setAssetConditionFilter] = useState<
    'all' | CoopAssetCondition
  >('all');
  const [assetSearch, setAssetSearch] = useState('');
  const [assetPage, setAssetPage] = useState(1);

  // Add / Edit Asset form state
  const [isAssetFormOpen, setIsAssetFormOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<CoopAssetItem | null>(null);
  const [assetForm, setAssetForm] = useState<EmptyAssetFormState>(emptyAssetForm);
  const [assetFormError, setAssetFormError] = useState<string | null>(null);
  const [savingAsset, setSavingAsset] = useState(false);
  const [confirmDeleteAssetId, setConfirmDeleteAssetId] = useState<string | null>(null);
  const [deletingAssetId, setDeletingAssetId] = useState<string | null>(null);
  const [updatingConditionAssetId, setUpdatingConditionAssetId] = useState<string | null>(null);
  const [assetActionError, setAssetActionError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const approvedMembers = useMemo(
    () =>
      sortMembersByCommitteeAndName(
        members.filter(
          (m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
        )
      ),
    [members]
  );

  const summary = useMemo(
    () => summarizeCoopAssets(assets, approvedMembers),
    [assets, approvedMembers]
  );

  const committeeStructure = useMemo(
    () => summarizeCommitteeStructure(approvedMembers),
    [approvedMembers]
  );

  const conditionStats = useMemo(
    () => summarizeAssetConditions(assets),
    [assets]
  );

  const overdueUnfrozenMembers = useMemo(
    () => getOverdueUnfrozenMembers(approvedMembers, activeUser.uid),
    [approvedMembers, activeUser.uid]
  );

  const signatories = useMemo(
    () => resolveCommitteeSignatories(approvedMembers, activeUser),
    [approvedMembers, activeUser]
  );

  const filteredMembers = useMemo(() => {
    return approvedMembers.filter((m) => {
      if (memberStatusFilter === 'active' && m.accessFrozen) return false;
      if (memberStatusFilter === 'frozen' && !m.accessFrozen) return false;
      if (
        memberStatusFilter === 'overdue' &&
        !isDuesOverdueForFreeze(m.unpaidDuesMonths)
      ) {
        return false;
      }
      if (memberSearch.trim()) {
        const q = memberSearch.toLowerCase();
        const hay = `${m.displayName} ${m.memberCode} ${resolveCommitteeRole(m)} ${m.village ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [approvedMembers, memberStatusFilter, memberSearch]);

  useEffect(() => {
    setMemberPage(1);
  }, [memberSearch, memberStatusFilter]);

  const paginatedMembers = useMemo(
    () => paginateItems(filteredMembers, memberPage, 8),
    [filteredMembers, memberPage]
  );

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (assetCategoryFilter !== 'all' && a.category !== assetCategoryFilter) {
        return false;
      }
      if (assetConditionFilter !== 'all' && a.condition !== assetConditionFilter) {
        return false;
      }
      if (assetSearch.trim()) {
        const q = assetSearch.toLowerCase();
        const hay = `${a.name} ${a.source} ${a.notes} ${a.condition}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assets, assetCategoryFilter, assetConditionFilter, assetSearch]);

  useEffect(() => {
    setAssetPage(1);
  }, [assetCategoryFilter, assetConditionFilter, assetSearch]);

  const paginatedAssets = useMemo(
    () => paginateItems(filteredAssets, assetPage, 8),
    [filteredAssets, assetPage]
  );

  if (!hasAccess) {
    return (
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-8 text-center max-w-lg mx-auto">
        <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto mb-4">
          <ShieldAlert className="w-6 h-6 text-[#C2410C]" />
        </div>
        <h2 className="text-lg font-semibold text-[#11221B]">
          Halaman Khusus Admin &amp; Bendahara Koperasi
        </h2>
        <p className="text-sm text-slate-600 mt-2 leading-relaxed">
          Data aset hibah koperasi, susunan pengurus, dan catatan iuran anggota hanya
          dapat dibuka oleh Admin / Owner atau Bendahara yang ditunjuk.
        </p>
      </div>
    );
  }

  const openAddAssetForm = () => {
    setEditingAsset(null);
    setAssetForm(emptyAssetForm());
    setAssetFormError(null);
    setIsAssetFormOpen(true);
  };

  const openEditAssetForm = (asset: CoopAssetItem) => {
    setEditingAsset(asset);
    setAssetForm({
      name: asset.name,
      category: asset.category,
      source: asset.source,
      estimatedValueText: formatDigitsWithDots(String(asset.estimatedValue)),
      quantityText: String(asset.quantity),
      unit: asset.unit,
      acquiredYearText: String(asset.acquiredYear),
      condition: asset.condition,
      notes: asset.notes,
    });
    setAssetFormError(null);
    setIsAssetFormOpen(true);
  };

  const handleSubmitAssetForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssetFormError(null);

    if (!assetForm.category) {
      setAssetFormError('Pilih kategori aset (Aset Hibah atau Aset Lainnya).');
      return;
    }
    if (!assetForm.condition) {
      setAssetFormError('Pilih kondisi aset saat ini.');
      return;
    }
    const parsedInput: CoopAssetFormInput = {
      name: assetForm.name,
      category: assetForm.category,
      source: assetForm.source,
      estimatedValue: parseDigitsOnly(assetForm.estimatedValueText),
      quantity: Number(assetForm.quantityText || 0),
      unit: assetForm.unit,
      acquiredYear: Number(assetForm.acquiredYearText || 0),
      condition: assetForm.condition,
      notes: assetForm.notes,
    };

    const validationErr = validateCoopAssetInput(parsedInput);
    if (validationErr) {
      setAssetFormError(validationErr);
      return;
    }

    setSavingAsset(true);
    try {
      await onSaveAsset(parsedInput, editingAsset?.assetId ?? null);
      setIsAssetFormOpen(false);
      setEditingAsset(null);
      setAssetForm(emptyAssetForm());
    } catch (err) {
      setAssetFormError(
        formatFriendlyErrorMessage(err, 'Gagal menyimpan data aset koperasi.')
      );
    } finally {
      setSavingAsset(false);
    }
  };

  const handleRoleChange = async (
    member: CoopMemberSummary,
    nextRole: CommitteeRole
  ) => {
    setMemberActionError(null);
    setBusyMemberUid(member.uid);
    try {
      await onUpdateMemberDues(member, { committeeRole: nextRole });
    } catch (err) {
      setMemberActionError(
        formatFriendlyErrorMessage(err, 'Gagal mengubah jabatan pengurus.')
      );
    } finally {
      setBusyMemberUid(null);
    }
  };

  const handleMarkDuesPaid = async (member: CoopMemberSummary) => {
    setMemberActionError(null);
    setConfirmFreezeUid(null);
    setBusyMemberUid(member.uid);
    const currentMonth = getLocalTodayIso().slice(0, 7);
    try {
      await onUpdateMemberDues(member, {
        unpaidDuesMonths: 0,
        lastDuesPaidMonth: currentMonth,
        accessFrozen: false,
        frozenReason: '',
      });
    } catch (err) {
      setMemberActionError(
        formatFriendlyErrorMessage(err, 'Gagal mencatat pelunasan iuran anggota.')
      );
    } finally {
      setBusyMemberUid(null);
    }
  };

  const handleToggleFreeze = async (
    member: CoopMemberSummary,
    freeze: boolean
  ) => {
    setMemberActionError(null);
    setConfirmFreezeUid(null);
    setBusyMemberUid(member.uid);
    try {
      await onUpdateMemberDues(member, {
        accessFrozen: freeze,
        frozenReason: freeze
          ? `Tunggakan iuran kas koperasi ${member.unpaidDuesMonths ?? 0} bulan (aturan AD/ART 2 bulan).`
          : '',
      });
    } catch (err) {
      setMemberActionError(
        formatFriendlyErrorMessage(
          err,
          freeze
            ? 'Gagal membekukan akses anggota.'
            : 'Gagal membuka kembali akses anggota.'
        )
      );
    } finally {
      setBusyMemberUid(null);
    }
  };

  const openEditDuesPanel = (member: CoopMemberSummary) => {
    setEditingDuesMember(member);
    setDuesAmountText(
      formatDigitsWithDots(
        String(member.monthlyDuesAmount ?? DEFAULT_MONTHLY_DUES_IDR)
      )
    );
    setUnpaidMonthsText(String(member.unpaidDuesMonths ?? 0));
    setLastPaidMonthText(member.lastDuesPaidMonth ?? '');
    setDuesError(null);
  };

  const handleSaveMemberDuesEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDuesMember) return;
    setDuesError(null);

    const parsedDues = parseDigitsOnly(duesAmountText);
    const parsedUnpaid = Number(unpaidMonthsText.trim() === '' ? '0' : unpaidMonthsText);
    const cleanLastMonth = lastPaidMonthText.trim();

    const updates: MemberDuesUpdateInput = {
      monthlyDuesAmount: parsedDues,
      unpaidDuesMonths: parsedUnpaid,
      lastDuesPaidMonth: cleanLastMonth,
    };

    const err = validateMemberDuesUpdate(updates);
    if (err) {
      setDuesError(err);
      return;
    }

    setSavingDues(true);
    try {
      await onUpdateMemberDues(editingDuesMember, updates);
      setEditingDuesMember(null);
    } catch (saveErr) {
      setDuesError(
        formatFriendlyErrorMessage(saveErr, 'Gagal menyimpan perubahan iuran anggota.')
      );
    } finally {
      setSavingDues(false);
    }
  };

  const handleBulkFreezeOverdue = async () => {
    if (overdueUnfrozenMembers.length === 0) return;
    setMemberActionError(null);
    setRunningBulkFreeze(true);
    try {
      for (const member of overdueUnfrozenMembers) {
        await onUpdateMemberDues(member, {
          accessFrozen: true,
          frozenReason: `Tunggakan iuran kas koperasi ${member.unpaidDuesMonths ?? 0} bulan (penertiban AD/ART 2 bulan).`,
        });
      }
      setConfirmBulkFreeze(false);
    } catch (err) {
      setMemberActionError(
        formatFriendlyErrorMessage(err, 'Sebagian pembekuan massal gagal diproses.')
      );
    } finally {
      setRunningBulkFreeze(false);
    }
  };

  const handleQuickAssetCondition = async (
    asset: CoopAssetItem,
    nextCondition: CoopAssetCondition
  ) => {
    if (asset.condition === nextCondition) return;
    setAssetActionError(null);
    setUpdatingConditionAssetId(asset.assetId);
    try {
      await onSaveAsset(
        {
          name: asset.name,
          category: asset.category,
          source: asset.source,
          estimatedValue: asset.estimatedValue,
          quantity: asset.quantity,
          unit: asset.unit,
          acquiredYear: asset.acquiredYear,
          condition: nextCondition,
          notes: asset.notes,
        },
        asset.assetId
      );
    } catch (err) {
      setAssetActionError(
        formatFriendlyErrorMessage(err, 'Gagal memperbarui kondisi aset koperasi.')
      );
    } finally {
      setUpdatingConditionAssetId(null);
    }
  };

  const handleConfirmDeleteAsset = async (asset: CoopAssetItem) => {
    setAssetActionError(null);
    setDeletingAssetId(asset.assetId);
    try {
      await onDeleteAsset(asset);
      setConfirmDeleteAssetId(null);
    } catch (err) {
      setAssetActionError(
        formatFriendlyErrorMessage(err, 'Gagal menghapus aset koperasi.')
      );
    } finally {
      setDeletingAssetId(null);
    }
  };

  const handleDownloadXlsx = async () => {
    setExportError(null);
    try {
      await exportCoopAssetsXlsx({
        members: approvedMembers,
        assets,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal membuat file Excel (.xlsx).')
      );
    }
  };

  const handleDownloadPdf = () => {
    setExportError(null);
    try {
      exportCoopAssetsPdf({
        members: approvedMembers,
        assets,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal membuat laporan PDF resmi.')
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Exports */}
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-[#11221B]">
            Aset Koperasi, Pengurus &amp; Iuran AD/ART
          </h2>
          <p className="text-sm text-slate-700 mt-0.5">
            Daftar iuran bulanan anggota, susunan pengurus, aset hibah &amp; aset lainnya · Pembekuan akses tidak menghapus data kebun anggota
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openAddAssetForm}
            disabled={cloudBlocked}
            className="h-11 px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Tambah Aset
          </button>
          <button
            type="button"
            onClick={handleDownloadXlsx}
            className="h-11 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 text-[#15803D]" />
            Unduh XLSX
          </button>
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="h-11 px-4 rounded-xl bg-[#11221B] hover:bg-[#1D352B] text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
          >
            <FileText className="w-4 h-4" />
            Cetak Laporan PDF
          </button>
        </div>
      </div>

      {exportError && (
        <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {exportError}
        </p>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Total Nilai Aset Koperasi</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {formatIdr(summary.totalAssetValue)}
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {summary.totalAssetCount} item · {conditionStats.healthySharePct}% kondisi baik
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Aset Hibah</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#15803D]">
            {formatIdr(summary.grantAssetValue)}
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {summary.grantAssetCount} aset bantuan / hibah
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Aset Lainnya (Swadaya)</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {formatIdr(summary.otherAssetValue)}
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {summary.otherAssetCount} aset kas &amp; inventaris
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Kepatuhan Iuran AD/ART</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#C2410C]">
            {summary.frozenMemberCount} Dibekukan
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {summary.overdueMemberCount} nunggak ≥ 2 bln · {formatIdr(summary.totalUnpaidDuesAmount)}
          </p>
        </div>
      </div>

      {/* Dedicated Workspace Sub-Tabs inside Aset Koperasi */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Bagian Halaman Aset Koperasi"
          className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#EAECE6] rounded-xl"
        >
          {(
            [
              { id: 'semua', label: 'Ringkasan Lengkap' },
              {
                id: 'pengurus_iuran',
                label: `Pengurus & Iuran (${approvedMembers.length})`,
              },
              {
                id: 'inventaris',
                label: `Inventaris Hibah & Aset (${assets.length})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={assetWorkspaceView === tab.id}
              onClick={() => setAssetWorkspaceView(tab.id)}
              className={`h-9 px-3.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition ${
                assetWorkspaceView === tab.id
                  ? 'bg-white text-[#11221B]'
                  : 'text-slate-700 hover:text-[#11221B]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <p className="text-xs sm:text-sm text-slate-700 font-mono tabular-nums">
          Tertib iuran: {summary.duesComplianceRatePct}% ({summary.compliantMemberCount}/
          {summary.activeMemberCount}) · Potensi kas {formatIdr(summary.totalMonthlyDuesExpected)}/bln
        </p>
      </div>

      {/* Governance Org Chart & Asset Health Overview Panel */}
      {assetWorkspaceView === 'semua' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Left: Committee Office Holders & Dues Progress */}
          <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#11221B]">
                  Susunan Pengurus Inti Koperasi
                </h3>
                <span className="text-xs font-mono text-slate-600">
                  {committeeStructure.regularMemberCount} Anggota Biasa
                </span>
              </div>

              <div className="divide-y divide-[#E2E6DF] border-t border-b border-[#E2E6DF]">
                {committeeStructure.offices.map((office) => (
                  <div
                    key={office.roleTitle}
                    className="py-2.5 flex items-center justify-between gap-3 text-sm"
                  >
                    <span className="font-semibold text-slate-700 whitespace-nowrap">
                      {office.roleTitle}
                    </span>
                    {office.holders.length > 0 ? (
                      <span className="text-right font-semibold text-[#11221B] truncate">
                        {office.holders
                          .map((h) => `${h.displayName} (${h.memberCode})`)
                          .join(' · ')}
                      </span>
                    ) : (
                      <span className="text-xs text-slate-500 italic">
                        Belum ditunjuk
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>Kepatuhan Iuran Bulanan Anggota</span>
                <span className="font-mono tabular-nums text-[#15803D]">
                  {summary.duesComplianceRatePct}% ({summary.compliantMemberCount}/
                  {summary.activeMemberCount} tertib)
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-[#ECEEE8] overflow-hidden">
                <div
                  className="h-full bg-[#15803D] rounded-full transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, summary.duesComplianceRatePct))}%` }}
                />
              </div>
            </div>
          </section>

          {/* Right: Asset Composition, Condition Health & Maintenance Priority */}
          <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[#11221B]">
                  Kesehatan &amp; Komposisi Aset
                </h3>
                <span className="text-xs font-mono text-slate-600 tabular-nums">
                  {assets.length} total item
                </span>
              </div>

              <div className="grid grid-cols-3 divide-x divide-[#E2E6DF] border border-[#E2E6DF] rounded-xl bg-[#FAFBF8] overflow-hidden">
                {conditionStats.groups.map((grp) => (
                  <div
                    key={grp.condition}
                    className="p-3 space-y-0.5"
                  >
                    <p className="text-xs font-semibold text-slate-700 truncate">
                      {grp.condition}
                    </p>
                    <p
                      className={`text-lg font-bold font-mono tabular-nums ${
                        grp.condition === 'Baik'
                          ? 'text-[#15803D]'
                          : grp.condition === 'Perlu Perawatan'
                            ? 'text-[#C2410C]'
                            : 'text-red-700'
                      }`}
                    >
                      {grp.count} item
                    </p>
                    <p className="text-xs font-mono tabular-nums text-slate-600 truncate">
                      {formatIdr(grp.value)}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {conditionStats.attentionAssets.length > 0 ? (
              <div className="pt-2 border-t border-[#E2E6DF] space-y-2">
                <p className="text-xs font-bold text-[#C2410C] flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5" />
                  Prioritas Perawatan Aset ({conditionStats.attentionAssets.length})
                </p>
                <div className="divide-y divide-[#E2E6DF]">
                  {conditionStats.attentionAssets.slice(0, 3).map((asset) => (
                    <div
                      key={asset.assetId}
                      className="py-2 flex items-center justify-between gap-2 text-xs sm:text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-[#11221B] truncate">
                          {asset.name}
                        </p>
                        <p className="text-xs text-slate-600">
                          {asset.condition} · {formatIdr(asset.estimatedValue)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={cloudBlocked || updatingConditionAssetId === asset.assetId}
                        onClick={() => void handleQuickAssetCondition(asset, 'Baik')}
                        className="h-8 px-2.5 rounded-lg border border-[#E2E6DF] bg-white hover:bg-emerald-50 hover:text-[#15803D] text-xs font-semibold text-[#11221B] whitespace-nowrap shrink-0"
                      >
                        Tandai Baik
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="pt-2 border-t border-[#E2E6DF] text-xs sm:text-sm text-[#14532D] font-medium">
                Seluruh inventaris aset koperasi saat ini dalam kondisi Baik dan siap pakai.
              </div>
            )}
          </section>
        </div>
      )}

      {/* Add / Edit Asset Panel */}
      {isAssetFormOpen && (
        <section className="bg-white border border-[#15803D] rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-bold text-[#11221B]">
                {editingAsset ? `Ubah Aset: ${editingAsset.name}` : 'Catat Aset Koperasi Baru'}
              </h3>
              <p className="text-sm text-slate-700">
                Isi data aset hibah atau aset milik koperasi lainnya dengan lengkap
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsAssetFormOpen(false);
                setEditingAsset(null);
              }}
              aria-label="Tutup form aset"
              className="w-10 h-10 rounded-xl border border-[#E2E6DF] flex items-center justify-center text-slate-600 hover:bg-slate-50"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSubmitAssetForm} noValidate className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label htmlFor="asset-name" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                  Nama Aset
                </label>
                <input
                  id="asset-name"
                  type="text"
                  value={assetForm.name}
                  onChange={(e) => setAssetForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="Contoh: Timbangan Jembatan RAM 10 Ton"
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="asset-category" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                  Kategori Aset
                </label>
                <select
                  id="asset-category"
                  value={assetForm.category}
                  onChange={(e) =>
                    setAssetForm((f) => ({
                      ...f,
                      category: e.target.value as CoopAssetCategory | '',
                    }))
                  }
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
                >
                  <option value="">-- Pilih kategori aset --</option>
                  {COOP_ASSET_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="asset-source" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                  Sumber / Asal Perolehan
                </label>
                <input
                  id="asset-source"
                  type="text"
                  value={assetForm.source}
                  onChange={(e) => setAssetForm((f) => ({ ...f, source: e.target.value }))}
                  placeholder="Contoh: Hibah Dinas Perkebunan / Kas Iuran"
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="asset-value" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                  Perkiraan Nilai Aset (Rp)
                </label>
                <input
                  id="asset-value"
                  type="text"
                  inputMode="numeric"
                  value={assetForm.estimatedValueText}
                  onChange={(e) =>
                    setAssetForm((f) => ({
                      ...f,
                      estimatedValueText: formatDigitsWithDots(e.target.value),
                    }))
                  }
                  placeholder="Contoh: 150.000.000"
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-sm font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="asset-qty" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Jumlah
                  </label>
                  <input
                    id="asset-qty"
                    type="number"
                    min="1"
                    step="1"
                    value={assetForm.quantityText}
                    onChange={(e) => setAssetForm((f) => ({ ...f, quantityText: e.target.value }))}
                    placeholder="Contoh: 2"
                    className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="asset-unit" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Satuan
                  </label>
                  <input
                    id="asset-unit"
                    type="text"
                    value={assetForm.unit}
                    onChange={(e) => setAssetForm((f) => ({ ...f, unit: e.target.value }))}
                    placeholder="Unit / Gedung"
                    className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="asset-year" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Tahun Perolehan
                  </label>
                  <input
                    id="asset-year"
                    type="number"
                    min="1970"
                    max="2050"
                    value={assetForm.acquiredYearText}
                    onChange={(e) =>
                      setAssetForm((f) => ({ ...f, acquiredYearText: e.target.value }))
                    }
                    placeholder="Contoh: 2025"
                    className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                  />
                </div>
                <div>
                  <label htmlFor="asset-condition" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Kondisi
                  </label>
                  <select
                    id="asset-condition"
                    value={assetForm.condition}
                    onChange={(e) =>
                      setAssetForm((f) => ({
                        ...f,
                        condition: e.target.value as CoopAssetCondition | '',
                      }))
                    }
                    className="w-full h-11 px-2.5 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
                  >
                    <option value="">-- Kondisi --</option>
                    {COOP_ASSET_CONDITIONS.map((cond) => (
                      <option key={cond} value={cond}>
                        {cond}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="asset-notes" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                Keterangan &amp; Lokasi Pemakaian (Opsional)
              </label>
              <input
                id="asset-notes"
                type="text"
                value={assetForm.notes}
                onChange={(e) => setAssetForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Contoh: Disimpan di gudang utama, digunakan bergilir saat panen anggota"
                className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
              />
            </div>

            {assetFormError && (
              <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
                {assetFormError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsAssetFormOpen(false);
                  setEditingAsset(null);
                }}
                className="h-11 px-4 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingAsset || cloudBlocked}
                className="h-11 px-5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-bold"
              >
                {savingAsset
                  ? 'Menyimpan...'
                  : editingAsset
                    ? 'Simpan Perubahan Aset'
                    : 'Simpan Aset Baru'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Section 1: Member Dues, Committee Roles & AD/ART Access Suspension */}
      {(assetWorkspaceView === 'semua' || assetWorkspaceView === 'pengurus_iuran') && (
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold text-[#11221B] flex items-center gap-2">
              <Users className="w-5 h-5 text-[#15803D] shrink-0" />
              Susunan Pengurus, Iuran Bulanan &amp; Kontrol Akses Anggota
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              {isAdmin
                ? 'Admin / Owner dapat menunjuk Bendahara & pengurus lain. Anggota yang menunggak iuran ≥ 2 bulan dapat dibekukan sesuai AD/ART dan dibuka kembali tanpa kehilangan data.'
                : `Anda masuk sebagai Bendahara (${activeUser.displayName}). Kelola iuran bulanan dan pembekuan akun anggota yang menunggak ≥ 2 bulan.`}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <select
              aria-label="Filter status iuran anggota"
              value={memberStatusFilter}
              onChange={(e) =>
                setMemberStatusFilter(
                  e.target.value as 'all' | 'active' | 'overdue' | 'frozen'
                )
              }
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B] shrink-0"
            >
              <option value="all">Semua Anggota ({approvedMembers.length})</option>
              <option value="active">Akses Aktif</option>
              <option value="overdue">Menunggak ≥ 2 Bulan ({summary.overdueMemberCount})</option>
              <option value="frozen">Dibekukan ({summary.frozenMemberCount})</option>
            </select>
            <input
              type="search"
              aria-label="Cari nama atau jabatan anggota"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Cari nama, kode, jabatan..."
              className="h-10 w-full sm:w-64 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
            />
          </div>
        </div>

        {memberActionError && (
          <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
            {memberActionError}
          </p>
        )}

        {overdueUnfrozenMembers.length > 0 && (
          <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <p className="text-sm font-bold text-amber-950 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-[#C2410C] shrink-0" />
                Penertiban AD/ART: Ada {overdueUnfrozenMembers.length} anggota menunggak &ge; 2 bulan namun akses masih aktif
              </p>
              <p className="text-xs sm:text-sm text-amber-900">
                Pembekuan hanya menahan login sementara hingga iuran kas dilunasi — seluruh riwayat kebun &amp; kas petani tetap aman 100%.
              </p>
            </div>
            {confirmBulkFreeze ? (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={runningBulkFreeze}
                  onClick={() => setConfirmBulkFreeze(false)}
                  className="h-10 px-3.5 rounded-xl bg-white border border-[#E2E6DF] text-xs sm:text-sm font-semibold text-[#11221B]"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={runningBulkFreeze || cloudBlocked}
                  onClick={handleBulkFreezeOverdue}
                  className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs sm:text-sm font-bold"
                >
                  {runningBulkFreeze
                    ? 'Memproses...'
                    : `Konfirmasi Bekukan (${overdueUnfrozenMembers.length})`}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={cloudBlocked || runningBulkFreeze}
                onClick={() => setConfirmBulkFreeze(true)}
                className="h-10 px-4 rounded-xl bg-[#C2410C] hover:bg-[#9A3412] disabled:opacity-50 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 shrink-0"
              >
                <Lock className="w-4 h-4" />
                Bekukan Semua Penunggak ({overdueUnfrozenMembers.length})
              </button>
            )}
          </div>
        )}

        {/* Inline Dues Edit Box */}
        {editingDuesMember && (
          <form
            onSubmit={handleSaveMemberDuesEdit}
            noValidate
            className="p-4 rounded-xl bg-[#FAFBF8] border border-[#15803D] space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-bold text-[#11221B]">
                Atur Iuran Bulanan: {editingDuesMember.displayName} ({editingDuesMember.memberCode})
              </p>
              <button
                type="button"
                onClick={() => setEditingDuesMember(null)}
                className="text-xs font-semibold text-slate-600 hover:underline"
              >
                Tutup
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="edit-dues-amount" className="block text-xs font-semibold text-[#11221B] mb-1">
                  Iuran Bulanan (Rp)
                </label>
                <input
                  id="edit-dues-amount"
                  type="text"
                  inputMode="numeric"
                  value={duesAmountText}
                  onChange={(e) => setDuesAmountText(formatDigitsWithDots(e.target.value))}
                  placeholder="Contoh: 50.000"
                  className="w-full h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="edit-unpaid-months" className="block text-xs font-semibold text-[#11221B] mb-1">
                  Tunggakan (Bulan)
                </label>
                <input
                  id="edit-unpaid-months"
                  type="number"
                  min="0"
                  max="240"
                  step="1"
                  value={unpaidMonthsText}
                  onChange={(e) => setUnpaidMonthsText(e.target.value)}
                  placeholder="Contoh: 2 (0–240)"
                  className="w-full h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="edit-last-paid-month" className="block text-xs font-semibold text-[#11221B] mb-1">
                  Bulan Terakhir Lunas (YYYY-MM)
                </label>
                <input
                  id="edit-last-paid-month"
                  type="month"
                  value={lastPaidMonthText}
                  onChange={(e) => setLastPaidMonthText(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-mono"
                />
              </div>
            </div>
            {duesError && (
              <p role="alert" className="text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {duesError}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingDuesMember(null)}
                className="h-9 px-3.5 rounded-lg border border-[#E2E6DF] bg-white text-xs sm:text-sm font-semibold text-[#11221B]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingDues || cloudBlocked}
                className="h-9 px-4 rounded-lg bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-xs sm:text-sm font-bold"
              >
                {savingDues ? 'Menyimpan...' : 'Simpan Iuran'}
              </button>
            </div>
          </form>
        )}

        {filteredMembers.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-600">
            Tidak ada anggota yang sesuai dengan filter ini.
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E6DF] text-xs sm:text-sm text-slate-700">
                    <th className="py-2.5 pr-3 font-semibold">Anggota</th>
                    <th className="py-2.5 pr-3 font-semibold">Jabatan Pengurus</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Iuran / Bulan</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Tunggakan</th>
                    <th className="py-2.5 pr-3 font-semibold">Status Akses</th>
                    <th className="py-2.5 font-semibold text-right">Kontrol Iuran &amp; Akses</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E6DF] text-sm">
                  {paginatedMembers.items.map((member) => {
                    const roleLabel = resolveCommitteeRole(member);
                    const monthlyDues = member.monthlyDuesAmount ?? DEFAULT_MONTHLY_DUES_IDR;
                    const unpaid = Math.max(0, member.unpaidDuesMonths ?? 0);
                    const overdue = isDuesOverdueForFreeze(unpaid);
                    const isFrozen = member.accessFrozen === true;
                    const isBusy = busyMemberUid === member.uid;
                    const isSelf = member.uid === activeUser.uid;
                    const canChangeFreeze = member.role !== 'pengurus' && !isSelf;
                    const isConfirmingEarlyFreeze = confirmFreezeUid === member.uid;

                    return (
                      <React.Fragment key={member.uid}>
                        <tr className={isFrozen ? 'bg-red-50/40' : 'hover:bg-[#F7F8F5]/70'}>
                          <td className="py-3.5 pr-3">
                            <p className="font-bold text-[#11221B]">{member.displayName}</p>
                            <p className="text-xs font-mono text-slate-600">
                              {member.memberCode}
                              {member.lastDuesPaidMonth
                                ? ` · Lunas s.d. ${member.lastDuesPaidMonth}`
                                : ''}
                            </p>
                          </td>
                          <td className="py-3.5 pr-3">
                            {isAdmin ? (
                              <select
                                aria-label={`Jabatan pengurus untuk ${member.displayName}`}
                                value={roleLabel}
                                disabled={isBusy || cloudBlocked}
                                onChange={(e) =>
                                  handleRoleChange(member, e.target.value as CommitteeRole)
                                }
                                className="h-10 px-2.5 rounded-xl border border-[#E2E6DF] bg-white text-xs sm:text-sm font-semibold text-[#11221B] disabled:opacity-50"
                              >
                                {COMMITTEE_ROLES.map((r) => (
                                  <option key={r} value={r}>
                                    {r}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="inline-block px-2.5 py-1 rounded-lg bg-[#F2F4EF] text-xs sm:text-sm font-semibold text-[#11221B]">
                                {roleLabel}
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 pr-3 text-right font-mono tabular-nums text-[#11221B]">
                            {formatIdr(monthlyDues)}
                          </td>
                          <td className="py-3.5 pr-3 text-right font-mono tabular-nums">
                            <span
                              className={
                                unpaid >= 2
                                  ? 'font-bold text-red-700'
                                  : unpaid === 1
                                    ? 'font-semibold text-[#C2410C]'
                                    : 'text-[#15803D] font-semibold'
                              }
                            >
                              {unpaid} bln
                            </span>
                            {unpaid > 0 && (
                              <span className="block text-xs text-slate-600">
                                {formatIdr(monthlyDues * unpaid)}
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 pr-3">
                            {isFrozen ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-100 text-red-800 text-xs font-bold">
                                <Lock className="w-3.5 h-3.5" />
                                Dibekukan
                              </span>
                            ) : overdue ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 text-xs font-bold">
                                <ShieldAlert className="w-3.5 h-3.5" />
                                Siap Dibekukan
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-100 text-[#14532D] text-xs font-bold">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Aktif
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy || cloudBlocked}
                                onClick={() => openEditDuesPanel(member)}
                                className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-xs sm:text-sm font-semibold text-[#11221B] inline-flex items-center gap-1"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                Atur Iuran
                              </button>

                              {(unpaid > 0 || isFrozen) && (
                                <button
                                  type="button"
                                  disabled={isBusy || cloudBlocked}
                                  onClick={() => handleMarkDuesPaid(member)}
                                  className="h-10 px-3 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Catat Lunas
                                </button>
                              )}

                              {canChangeFreeze && (
                                isFrozen ? (
                                  <button
                                    type="button"
                                    disabled={isBusy || cloudBlocked}
                                    onClick={() => handleToggleFreeze(member, false)}
                                    className="h-10 px-3 rounded-xl bg-[#11221B] hover:bg-[#1D352B] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1"
                                  >
                                    <Unlock className="w-3.5 h-3.5" />
                                    Buka Kembali Akses
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy || cloudBlocked}
                                    onClick={() => {
                                      if (overdue) {
                                        void handleToggleFreeze(member, true);
                                      } else {
                                        setConfirmFreezeUid((prev) =>
                                          prev === member.uid ? null : member.uid
                                        );
                                      }
                                    }}
                                    className={`h-10 px-3 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center gap-1 disabled:opacity-50 ${
                                      overdue
                                        ? 'bg-red-700 hover:bg-red-800 border-red-700 text-white'
                                        : 'bg-white hover:bg-red-50 border-[#E2E6DF] hover:border-red-200 text-red-800'
                                    }`}
                                  >
                                    <Lock className="w-3.5 h-3.5" />
                                    Bekukan Akses
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>

                        {isConfirmingEarlyFreeze && (
                          <tr className="bg-amber-50/70">
                            <td colSpan={6} className="p-3.5">
                              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                                <span className="text-sm font-medium text-amber-950">
                                  Tunggakan {member.displayName} saat ini {unpaid} bulan (di bawah 2 bulan AD/ART). Tetap bekukan akses akun ini sementara? Data kebunnya tidak akan hilang.
                                </span>
                                <div className="flex items-center gap-2 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => setConfirmFreezeUid(null)}
                                    className="h-9 px-3.5 rounded-lg bg-white border border-[#E2E6DF] text-xs sm:text-sm font-semibold text-[#11221B]"
                                  >
                                    Batal
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleToggleFreeze(member, true)}
                                    className="h-9 px-3.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs sm:text-sm font-bold"
                                  >
                                    Ya, Bekukan Sementara
                                  </button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {paginatedMembers.totalPages > 1 && (
              <div className="pt-3 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
                <span className="text-sm text-slate-700 font-mono tabular-nums">
                  Halaman {paginatedMembers.currentPage} dari {paginatedMembers.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={paginatedMembers.currentPage <= 1}
                    onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    disabled={paginatedMembers.currentPage >= paginatedMembers.totalPages}
                    onClick={() =>
                      setMemberPage((p) => Math.min(paginatedMembers.totalPages, p + 1))
                    }
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Berikutnya
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
      )}

      {/* Section 2: Grant Assets & Other Cooperative Assets */}
      {(assetWorkspaceView === 'semua' || assetWorkspaceView === 'inventaris') && (
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-[#11221B] flex items-center gap-2">
              <Building2 className="w-5 h-5 text-[#15803D] shrink-0" />
              Inventaris Aset Hibah &amp; Aset Lainnya Koperasi
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Pencatatan sarana kebun hibah pemerintah/mitra serta perlengkapan hasil kas koperasi
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 p-1 bg-[#F2F4EF] rounded-xl">
              {(['all', 'Aset Hibah', 'Aset Lainnya'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setAssetCategoryFilter(cat)}
                  className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap ${
                    assetCategoryFilter === cat
                      ? 'bg-white text-[#11221B]'
                      : 'text-slate-700 hover:text-[#11221B]'
                  }`}
                >
                  {cat === 'all' ? 'Semua Aset' : cat}
                </button>
              ))}
            </div>
            <select
              aria-label="Filter kondisi aset"
              value={assetConditionFilter}
              onChange={(e) =>
                setAssetConditionFilter(e.target.value as 'all' | CoopAssetCondition)
              }
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B] shrink-0"
            >
              <option value="all">Semua Kondisi</option>
              {COOP_ASSET_CONDITIONS.map((cond) => (
                <option key={cond} value={cond}>
                  Kondisi: {cond}
                </option>
              ))}
            </select>
            <input
              type="search"
              aria-label="Cari aset koperasi"
              value={assetSearch}
              onChange={(e) => setAssetSearch(e.target.value)}
              placeholder="Cari nama/sumber aset..."
              className="h-10 w-full sm:w-64 px-3.5 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
            />
          </div>
        </div>

        {assetActionError && (
          <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
            {assetActionError}
          </p>
        )}

        {filteredAssets.length === 0 ? (
          <div className="py-10 text-center space-y-3">
            <p className="text-sm text-slate-600">
              Belum ada data aset yang sesuai dengan filter ini.
            </p>
            <button
              type="button"
              onClick={openAddAssetForm}
              className="h-10 px-4 rounded-xl bg-[#15803D] text-white text-sm font-semibold"
            >
              Catat Aset Pertama
            </button>
          </div>
        ) : (
          <>
            <div className="divide-y divide-[#E2E6DF] border-t border-[#E2E6DF]">
              {paginatedAssets.items.map((asset) => {
                const isConfirmingDelete = confirmDeleteAssetId === asset.assetId;
                const isDeletingThis = deletingAssetId === asset.assetId;
                const isUpdatingCondition = updatingConditionAssetId === asset.assetId;
                const updatedDateText = asset.updatedAtIso
                  ? new Date(asset.updatedAtIso).toLocaleDateString('id-ID', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                    })
                  : '';
                return (
                  <div key={asset.assetId} className="py-4 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className="text-base font-bold text-[#11221B]">
                            {asset.name}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md border text-xs font-bold ${
                              asset.category === 'Aset Hibah'
                                ? 'bg-emerald-50 border-emerald-200 text-[#14532D]'
                                : 'bg-[#FAFBF8] border-[#E2E6DF] text-slate-700'
                            }`}
                          >
                            {asset.category}
                          </span>
                          <span
                            className={`text-xs font-bold ${
                              asset.condition === 'Baik'
                                ? 'text-[#15803D]'
                                : asset.condition === 'Perlu Perawatan'
                                  ? 'text-[#C2410C]'
                                  : 'text-red-700'
                            }`}
                          >
                            · Kondisi {asset.condition}
                          </span>
                        </div>
                        <p className="text-sm text-slate-700">
                          {asset.source} · {asset.quantity} {asset.unit} · Tahun{' '}
                          <span className="font-mono">{asset.acquiredYear}</span>
                        </p>
                        {asset.notes && (
                          <p className="text-sm text-slate-600 italic">{asset.notes}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div className="text-left sm:text-right">
                          <p className="text-base font-bold font-mono tabular-nums text-[#11221B]">
                            {formatIdr(asset.estimatedValue)}
                          </p>
                          <p className="text-xs text-slate-600">
                            Dicatat {asset.recordedByName}
                            {updatedDateText ? ` · ${updatedDateText}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            aria-label={`Ubah kondisi ${asset.name}`}
                            value={asset.condition}
                            disabled={cloudBlocked || isUpdatingCondition}
                            onChange={(e) =>
                              handleQuickAssetCondition(
                                asset,
                                e.target.value as CoopAssetCondition
                              )
                            }
                            className="h-10 px-2.5 rounded-xl border border-[#E2E6DF] bg-white text-xs sm:text-sm font-semibold text-[#11221B] disabled:opacity-50"
                          >
                            {COOP_ASSET_CONDITIONS.map((cond) => (
                              <option key={cond} value={cond}>
                                {cond}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={cloudBlocked}
                            onClick={() => openEditAssetForm(asset)}
                            aria-label={`Ubah aset ${asset.name}`}
                            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
                          >
                            <Pencil className="w-4 h-4" />
                            Ubah
                          </button>
                          <button
                            type="button"
                            disabled={cloudBlocked || isDeletingThis}
                            onClick={() =>
                              setConfirmDeleteAssetId((prev) =>
                                prev === asset.assetId ? null : asset.assetId
                              )
                            }
                            aria-label={`Hapus aset ${asset.name}`}
                            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white hover:bg-red-50 hover:text-red-800 hover:border-red-200 text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5"
                          >
                            <Trash2 className="w-4 h-4" />
                            Hapus
                          </button>
                        </div>
                      </div>
                    </div>

                    {isConfirmingDelete && (
                      <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                        <span className="text-sm font-semibold text-red-900">
                          Hapus aset &ldquo;{asset.name}&rdquo; ({formatIdr(asset.estimatedValue)}) dari daftar inventaris koperasi?
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={isDeletingThis}
                            onClick={() => setConfirmDeleteAssetId(null)}
                            className="h-10 px-4 rounded-xl bg-white border border-[#E2E6DF] text-sm font-semibold text-[#11221B]"
                          >
                            Batal
                          </button>
                          <button
                            type="button"
                            disabled={isDeletingThis}
                            onClick={() => handleConfirmDeleteAsset(asset)}
                            className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-sm font-bold"
                          >
                            {isDeletingThis ? 'Menghapus...' : 'Ya, Hapus Aset'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {paginatedAssets.totalPages > 1 && (
              <div className="pt-3 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
                <span className="text-sm text-slate-700 font-mono tabular-nums">
                  Halaman {paginatedAssets.currentPage} dari {paginatedAssets.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={paginatedAssets.currentPage <= 1}
                    onClick={() => setAssetPage((p) => Math.max(1, p - 1))}
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    disabled={paginatedAssets.currentPage >= paginatedAssets.totalPages}
                    onClick={() =>
                      setAssetPage((p) => Math.min(paginatedAssets.totalPages, p + 1))
                    }
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Berikutnya
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
      )}
    </div>
  );
};
