import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileText,
  ShieldAlert,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import type { CoopMemberSummary, DecryptedTransaction } from '../types/plantation';
import { formatFriendlyErrorMessage } from '../utils/authValidation';
import {
  formatIdr,
  formatMonthLabel,
  formatNumber,
  getAvailableYears,
  paginateItems,
} from '../utils/calculations';
import { resolveCommitteeRole } from '../utils/coopAssets';
import {
  exportCoopOversightPdf,
  exportCoopOversightXlsx,
  type CommitteeSignatories,
} from '../utils/exportReports';

interface CoopOversightViewProps {
  viewerRole: 'anggota' | 'pengurus';
  viewerUid?: string;
  isOnline?: boolean;
  isCloudUser?: boolean;
  members: CoopMemberSummary[];
  transactions: DecryptedTransaction[];
  selectedMemberFilter: string;
  onSelectMemberFilter: (memberId: string) => void;
  onApproveMember?: (uid: string) => Promise<void>;
  onRejectMember?: (uid: string, reason?: string) => Promise<void>;
  onDeleteMember?: (member: CoopMemberSummary) => Promise<void>;
  signatories?: CommitteeSignatories;
}

type MemberSortBy = 'tbs' | 'profit' | 'name';

export const CoopOversightView: React.FC<CoopOversightViewProps> = ({
  viewerRole,
  viewerUid,
  isOnline = true,
  isCloudUser = true,
  members,
  transactions,
  selectedMemberFilter,
  onSelectMemberFilter,
  onApproveMember,
  onRejectMember,
  onDeleteMember,
  signatories = {
    ketuaName: 'Ketua Koperasi',
    bendaharaName: 'Bendahara Koperasi',
  },
}) => {
  const [periodYear, setPeriodYear] = useState('all');
  const [periodMonth, setPeriodMonth] = useState('all');
  const [memberSearch, setMemberSearch] = useState('');
  const [memberSortBy, setMemberSortBy] = useState<MemberSortBy>('tbs');
  const [memberPage, setMemberPage] = useState(1);

  const [txTypeFilter, setTxTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
  const [txSyncFilter, setTxSyncFilter] = useState<'all' | 'pending_sync'>('all');
  const [txSearch, setTxSearch] = useState('');
  const [txPage, setTxPage] = useState(1);
  const [processingUid, setProcessingUid] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [deletingUid, setDeletingUid] = useState<string | null>(null);
  const [memberActionError, setMemberActionError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportingXlsx, setExportingXlsx] = useState(false);

  const pendingMembers = useMemo(
    () =>
      members
        .filter((m) => m.role === 'anggota' && m.approvalStatus === 'pending')
        .sort((a, b) => (b.requestedAtIso ?? '').localeCompare(a.requestedAtIso ?? '')),
    [members]
  );

  const rejectedMembers = useMemo(
    () =>
      members
        .filter((m) => m.role === 'anggota' && m.approvalStatus === 'rejected')
        .sort((a, b) => (b.requestedAtIso ?? '').localeCompare(a.requestedAtIso ?? '')),
    [members]
  );

  const activeMembers = useMemo(
    () =>
      members.filter(
        (m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
      ),
    [members]
  );

  const availableYears = useMemo(
    () => getAvailableYears(transactions, '2026'),
    [transactions]
  );

  const availableMonthsInYear = useMemo(() => {
    const set = new Set<string>();
    transactions.forEach((t) => {
      if (periodYear === 'all' || t.monthKey.startsWith(`${periodYear}-`)) {
        set.add(t.monthKey);
      }
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [transactions, periodYear]);

  useEffect(() => {
    if (periodMonth !== 'all' && !availableMonthsInYear.includes(periodMonth)) {
      setPeriodMonth('all');
    }
  }, [periodMonth, availableMonthsInYear]);

  // Period-scoped transactions across the coop
  const periodTransactions = useMemo(() => {
    return transactions.filter((t) => {
      if (periodYear !== 'all' && !t.monthKey.startsWith(`${periodYear}-`)) return false;
      if (periodMonth !== 'all' && t.monthKey !== periodMonth) return false;
      return true;
    });
  }, [transactions, periodYear, periodMonth]);

  const memberStats = useMemo(() => {
    const stats = activeMembers.map((m) => {
      const mTx = periodTransactions.filter((t) => t.memberId === m.uid);
      const income = mTx
        .filter((t) => t.txType === 'income')
        .reduce((acc, t) => acc + t.payload.netAmount, 0);
      const expense = mTx
        .filter((t) => t.txType === 'expense')
        .reduce((acc, t) => acc + t.payload.netAmount, 0);
      const tbsKg = mTx
        .filter((t) => t.txType === 'income')
        .reduce((acc, t) => acc + (t.payload.tbsWeightKg || 0), 0);
      const pendingSync = mTx.filter((t) => t.syncState !== 'synced').length;
      return {
        member: m,
        txCount: mTx.length,
        income,
        expense,
        netProfit: income - expense,
        tbsKg,
        pendingSync,
      };
    });

    if (memberSortBy === 'profit') {
      return stats.sort((a, b) => b.netProfit - a.netProfit);
    }
    if (memberSortBy === 'name') {
      return stats.sort((a, b) => a.member.displayName.localeCompare(b.member.displayName));
    }
    return stats.sort((a, b) => b.tbsKg - a.tbsKg);
  }, [activeMembers, periodTransactions, memberSortBy]);

  const filteredMemberStats = useMemo(() => {
    if (!memberSearch.trim()) return memberStats;
    const q = memberSearch.toLowerCase();
    return memberStats.filter((row) =>
      `${row.member.displayName} ${row.member.memberCode} ${row.member.village ?? ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [memberStats, memberSearch]);

  useEffect(() => {
    setMemberPage(1);
  }, [memberSearch, memberSortBy, periodYear, periodMonth]);

  const paginatedMembers = useMemo(
    () => paginateItems(filteredMemberStats, memberPage, 8),
    [filteredMemberStats, memberPage]
  );

  // Top 8 active farmers/members for clean comparative chart (hide empty pengurus accounts)
  const chartMembers = useMemo(
    () =>
      [...memberStats]
        .filter((s) => s.txCount > 0 || s.member.role === 'anggota')
        .sort((a, b) => b.income - a.income)
        .slice(0, 8),
    [memberStats]
  );

  const chartMax = Math.max(
    1,
    ...chartMembers.flatMap((s) => [s.income, s.expense])
  );

  const visibleTx = useMemo(() => {
    return periodTransactions.filter((t) => {
      if (selectedMemberFilter !== 'all' && t.memberId !== selectedMemberFilter) return false;
      if (txTypeFilter !== 'all' && t.txType !== txTypeFilter) return false;
      if (txSyncFilter === 'pending_sync' && t.syncState === 'synced') return false;
      if (txSearch.trim()) {
        const q = txSearch.toLowerCase();
        const lineNames = (t.payload.lineItems || []).map((i) => i.productName).join(' ');
        const hay = `${t.payload.category} ${t.payload.productName || ''} ${t.payload.itemQuantity || ''} ${lineNames} ${t.memberName} ${t.payload.blockName} ${t.payload.counterparty}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [periodTransactions, selectedMemberFilter, txTypeFilter, txSyncFilter, txSearch]);

  useEffect(() => {
    setTxPage(1);
  }, [selectedMemberFilter, periodYear, periodMonth, txTypeFilter, txSyncFilter, txSearch]);

  const paginatedTx = useMemo(
    () => paginateItems(visibleTx, txPage, 10),
    [visibleTx, txPage]
  );

  if (viewerRole !== 'pengurus') {
    return (
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-8 text-center max-w-lg mx-auto">
        <div className="w-12 h-12 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center mx-auto mb-4">
          <ShieldAlert className="w-6 h-6 text-[#C2410C]" />
        </div>
        <h2 className="text-lg font-semibold text-[#11221B]">
          Akses Dibatasi untuk Privasi Anggota
        </h2>
        <p className="text-sm text-slate-600 mt-2 leading-relaxed">
          Untuk menjaga kerahasiaan keuangan sesama petani, hanya akun Pengurus
          Koperasi yang berwenang memantau transaksi seluruh anggota.
        </p>
      </div>
    );
  }

  const totalCoopIncome = memberStats.reduce((acc, s) => acc + s.income, 0);
  const totalCoopExpense = memberStats.reduce((acc, s) => acc + s.expense, 0);
  const totalCoopNet = totalCoopIncome - totalCoopExpense;
  const totalCoopTbs = memberStats.reduce((acc, s) => acc + s.tbsKg, 0);
  const totalCoopHa = activeMembers.reduce((acc, m) => acc + m.totalHectares, 0);

  const cloudActionBlocked = isCloudUser && !isOnline;
  const canDeleteMember = (m: CoopMemberSummary) =>
    Boolean(onDeleteMember) && m.role === 'anggota' && m.uid !== viewerUid;

  const handleApproveClick = async (uid: string) => {
    if (!onApproveMember) return;
    setApprovalError(null);
    setMemberActionError(null);
    setConfirmDeleteUid(null);
    setProcessingUid(uid);
    try {
      await onApproveMember(uid);
    } catch (err) {
      setApprovalError(
        formatFriendlyErrorMessage(err, 'Gagal menyetujui permintaan akun.')
      );
    } finally {
      setProcessingUid(null);
    }
  };

  const handleRejectClick = async (uid: string) => {
    if (!onRejectMember) return;
    setApprovalError(null);
    setMemberActionError(null);
    setConfirmDeleteUid(null);
    setProcessingUid(uid);
    try {
      await onRejectMember(uid);
    } catch (err) {
      setApprovalError(
        formatFriendlyErrorMessage(err, 'Gagal menolak permintaan akun.')
      );
    } finally {
      setProcessingUid(null);
    }
  };

  const handleConfirmDelete = async (member: CoopMemberSummary) => {
    if (!onDeleteMember) return;
    setMemberActionError(null);
    setApprovalError(null);
    setDeletingUid(member.uid);
    try {
      await onDeleteMember(member);
      setConfirmDeleteUid(null);
    } catch (err) {
      setMemberActionError(
        formatFriendlyErrorMessage(err, 'Gagal menghapus akun anggota.')
      );
    } finally {
      setDeletingUid(null);
    }
  };

  const periodLabel =
    periodMonth !== 'all'
      ? formatMonthLabel(periodMonth)
      : periodYear !== 'all'
        ? `Tahun ${periodYear}`
        : 'Semua Periode';

  const handleExportCoopXlsx = async () => {
    setExportError(null);
    setExportingXlsx(true);
    try {
      await exportCoopOversightXlsx({
        periodLabel,
        members,
        transactions: periodTransactions,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal mengunduh rekap Excel (.xlsx).')
      );
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleExportCoopPdf = () => {
    setExportError(null);
    try {
      exportCoopOversightPdf({
        periodLabel,
        members,
        transactions: periodTransactions,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal membuat laporan PDF pengurus.')
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Pending New Account Approval Queue */}
      {pendingMembers.length > 0 && (
        <section className="bg-amber-50/70 border border-amber-200 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-[#11221B] flex items-center gap-2">
                <Clock className="w-5 h-5 text-[#C2410C]" />
                Permintaan Persetujuan Akun Baru ({pendingMembers.length})
              </h2>
              <p className="text-sm text-slate-700 mt-0.5">
                Setujui akun petani baru agar perangkat mereka langsung tersinkron dan dapat masuk ke Buku Kas secara real-time
              </p>
            </div>
          </div>

          {!isOnline && (
            <p className="text-sm font-medium text-amber-950 bg-amber-100/70 border border-amber-300 rounded-xl px-4 py-2.5">
              HP/Komputer sedang offline. Sambungkan internet terlebih dahulu untuk menyetujui, menolak, atau menghapus akun baru.
            </p>
          )}

          {(approvalError || memberActionError) && (
            <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
              {approvalError ?? memberActionError}
            </p>
          )}

          <div className="divide-y divide-amber-200/70 bg-white border border-amber-200 rounded-xl overflow-hidden">
            {pendingMembers.map((m) => {
              const isBusy = processingUid === m.uid || deletingUid === m.uid;
              const isConfirmingDelete = confirmDeleteUid === m.uid;
              return (
                <div key={m.uid} className="p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <p className="text-base font-bold text-[#11221B]">
                        {m.displayName}{' '}
                        <span className="font-mono font-normal text-sm text-slate-600">
                          ({m.memberCode})
                        </span>
                      </p>
                      <p className="text-sm text-slate-700 mt-0.5">
                        {m.totalHectares} Ha
                        {m.village ? ` · ${m.village}` : ''}
                        {m.phone ? ` · ${m.phone}` : ''}
                        {m.requestedAtIso
                          ? ` · Diajukan ${new Date(m.requestedAtIso).toLocaleString('id-ID', {
                              day: '2-digit',
                              month: 'short',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy || cloudActionBlocked}
                        onClick={() => handleRejectClick(m.uid)}
                        className="h-11 px-4 rounded-xl border border-red-200 bg-white hover:bg-red-50 disabled:opacity-50 text-red-800 text-sm font-semibold inline-flex items-center gap-1.5"
                      >
                        <XCircle className="w-4 h-4" />
                        Tolak
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || cloudActionBlocked}
                        onClick={() => handleApproveClick(m.uid)}
                        className="h-11 px-4 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        {processingUid === m.uid ? 'Memproses...' : 'Setujui Akun'}
                      </button>
                      {canDeleteMember(m) && (
                        <button
                          type="button"
                          disabled={isBusy || cloudActionBlocked}
                          onClick={() => {
                            setMemberActionError(null);
                            setConfirmDeleteUid((prev) => (prev === m.uid ? null : m.uid));
                          }}
                          aria-label={`Hapus akun ${m.displayName}`}
                          className="h-11 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-red-50 hover:text-red-800 hover:border-red-200 disabled:opacity-50 text-slate-700 text-sm font-semibold inline-flex items-center gap-1.5"
                        >
                          <Trash2 className="w-4 h-4" />
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>

                  {isConfirmingDelete && (
                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <span className="text-sm font-semibold text-red-900">
                        Hapus permanen pendaftaran {m.displayName} ({m.memberCode}) beserta data blok kebunnya?
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={deletingUid === m.uid}
                          onClick={() => setConfirmDeleteUid(null)}
                          className="h-10 px-4 rounded-xl bg-white border border-[#E2E6DF] text-sm font-semibold text-[#11221B]"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={deletingUid === m.uid}
                          onClick={() => handleConfirmDelete(m)}
                          className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-sm font-bold"
                        >
                          {deletingUid === m.uid ? 'Menghapus...' : 'Ya, Hapus'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Rejected Accounts Cleanup List */}
      {rejectedMembers.length > 0 && (
        <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-3">
          <div>
            <h2 className="text-base font-bold text-[#11221B]">
              Pendaftaran Akun Ditolak ({rejectedMembers.length})
            </h2>
            <p className="text-sm text-slate-700 mt-0.5">
              Akun yang ditolak dapat dihapus permanen bila salah mendaftar atau tidak lagi bergabung.
            </p>
          </div>

          {memberActionError && pendingMembers.length === 0 && (
            <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
              {memberActionError}
            </p>
          )}

          <div className="divide-y divide-[#E2E6DF] border border-[#E2E6DF] rounded-xl overflow-hidden">
            {rejectedMembers.map((m) => {
              const isBusy = deletingUid === m.uid || processingUid === m.uid;
              const isConfirmingDelete = confirmDeleteUid === m.uid;
              return (
                <div key={m.uid} className="p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#11221B]">
                        {m.displayName}{' '}
                        <span className="font-mono font-normal text-slate-600">
                          ({m.memberCode})
                        </span>
                      </p>
                      <p className="text-xs sm:text-sm text-slate-700 mt-0.5">
                        {m.totalHectares} Ha
                        {m.village ? ` · ${m.village}` : ''}
                        {m.rejectionReason ? ` · ${m.rejectionReason}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
                      {onApproveMember && (
                        <button
                          type="button"
                          disabled={isBusy || cloudActionBlocked}
                          onClick={() => handleApproveClick(m.uid)}
                          className="h-10 px-3.5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          {processingUid === m.uid ? 'Memproses...' : 'Setujui Akun'}
                        </button>
                      )}
                      {canDeleteMember(m) && (
                        <button
                          type="button"
                          disabled={isBusy || cloudActionBlocked}
                          onClick={() => {
                            setMemberActionError(null);
                            setConfirmDeleteUid((prev) => (prev === m.uid ? null : m.uid));
                          }}
                          className="h-10 px-3.5 rounded-xl border border-red-200 bg-white hover:bg-red-50 disabled:opacity-50 text-red-800 text-sm font-semibold inline-flex items-center gap-1.5"
                        >
                          <Trash2 className="w-4 h-4" />
                          Hapus Permanen
                        </button>
                      )}
                    </div>
                  </div>

                  {isConfirmingDelete && (
                    <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <span className="text-sm font-semibold text-red-900">
                        Yakin hapus permanen akun {m.displayName} ({m.memberCode}) beserta data kebunnya?
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={deletingUid === m.uid}
                          onClick={() => setConfirmDeleteUid(null)}
                          className="h-10 px-4 rounded-xl bg-white border border-[#E2E6DF] text-sm font-semibold text-[#11221B]"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={deletingUid === m.uid}
                          onClick={() => handleConfirmDelete(m)}
                          className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-sm font-bold"
                        >
                          {deletingUid === m.uid ? 'Menghapus...' : 'Ya, Hapus Akun'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Admin Top Filter Bar */}
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-[#11221B]">
            Panel Pengurus &amp; Pemantauan Koperasi
          </h2>
          <p className="text-sm text-slate-700 mt-0.5">
            Saring laporan tahun &amp; bulan agar data koperasi rapi dan mudah diperiksa
          </p>
        </div>
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 shrink-0">
          <label htmlFor="admin-year-filter" className="sr-only">
            Filter Tahun Koperasi
          </label>
          <select
            id="admin-year-filter"
            value={periodYear}
            onChange={(e) => {
              setPeriodYear(e.target.value);
              setPeriodMonth('all');
            }}
            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            <option value="all">Semua Tahun</option>
            {availableYears.map((yr) => (
              <option key={yr} value={yr}>
                Tahun {yr}
              </option>
            ))}
          </select>

          <label htmlFor="admin-month-filter" className="sr-only">
            Filter Bulan Koperasi
          </label>
          <select
            id="admin-month-filter"
            value={periodMonth}
            onChange={(e) => setPeriodMonth(e.target.value)}
            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            <option value="all">Semua Bulan</option>
            {availableMonthsInYear.map((mk) => (
              <option key={mk} value={mk}>
                {formatMonthLabel(mk)}
              </option>
            ))}
          </select>

          {(periodYear !== 'all' || periodMonth !== 'all' || selectedMemberFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setPeriodYear('all');
                setPeriodMonth('all');
                onSelectMemberFilter('all');
              }}
              className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5] hover:bg-slate-100 text-sm font-semibold text-[#11221B] whitespace-nowrap"
            >
              Reset Filter
            </button>
          )}

          <button
            type="button"
            disabled={exportingXlsx}
            onClick={handleExportCoopXlsx}
            className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-4 h-4 text-[#15803D]" />
            {exportingXlsx ? 'Menyiapkan...' : 'Unduh XLSX'}
          </button>

          <button
            type="button"
            onClick={handleExportCoopPdf}
            className="h-10 px-3.5 rounded-xl bg-[#11221B] hover:bg-[#1D352B] text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <FileText className="w-4 h-4" />
            Cetak PDF
          </button>
        </div>
      </div>

      {exportError && (
        <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
          {exportError}
        </p>
      )}

      {/* 4-Card Compact KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Anggota Terpantau</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {activeMembers.length} Petani
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            Total luas {totalCoopHa.toFixed(1)} Ha
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Total Panen Koperasi</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#15803D]">
            {formatNumber(totalCoopTbs / 1000, 2)} Ton
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {formatNumber(totalCoopTbs)} kg TBS
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Total Uang Masuk</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#15803D]">
            {formatIdr(totalCoopIncome)}
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            Biaya: {formatIdr(totalCoopExpense)}
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Sisa Untung Bersih</p>
          <p
            className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${
              totalCoopNet >= 0 ? 'text-[#11221B]' : 'text-red-700'
            }`}
          >
            {formatIdr(totalCoopNet)}
          </p>
          <p className="mt-1 text-sm text-slate-700">
            {periodTransactions.length} catatan pada periode ini
          </p>
        </div>
      </div>

      {/* Comparative Member Performance Chart */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[#11221B]">
              Grafik Perbandingan Hasil & Biaya per Anggota
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Menampilkan hingga {chartMembers.length} anggota teratas — ketuk nama petani untuk menyaring catatan
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs sm:text-sm text-slate-700 font-medium">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-[#15803D]" />
              Uang Masuk
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-xs bg-[#C2410C]" />
              Biaya Kebun
            </span>
          </div>
        </div>

        {chartMembers.length === 0 || chartMembers.every((m) => m.income === 0 && m.expense === 0) ? (
          <p className="py-6 text-center text-sm text-slate-600">
            Belum ada transaksi pada periode yang dipilih.
          </p>
        ) : (
          <div className="divide-y divide-[#E2E6DF] border-t border-[#E2E6DF]">
            {chartMembers.map((row) => {
              const incPct = row.income > 0 ? Math.max(3, Math.round((row.income / chartMax) * 100)) : 0;
              const expPct = row.expense > 0 ? Math.max(3, Math.round((row.expense / chartMax) * 100)) : 0;
              const isSelected = selectedMemberFilter === row.member.uid;
              return (
                <button
                  key={row.member.uid}
                  type="button"
                  onClick={() =>
                    onSelectMemberFilter(isSelected ? 'all' : row.member.uid)
                  }
                  className={`w-full text-left py-3.5 px-3 transition ${
                    isSelected
                      ? 'bg-emerald-50/60'
                      : 'hover:bg-[#F7F8F5]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm mb-2">
                    <span className="font-bold text-[#11221B]">
                      {row.member.displayName}{' '}
                      <span className="font-mono font-normal text-slate-600">
                        ({row.member.memberCode})
                      </span>
                    </span>
                    <span className="font-mono tabular-nums text-xs sm:text-sm text-slate-700">
                      Masuk {formatIdr(row.income)} · Untung{' '}
                      <strong className="text-[#11221B]">{formatIdr(row.netProfit)}</strong>
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                      {incPct > 0 && (
                        <div className="h-full rounded-full bg-[#15803D]" style={{ width: `${incPct}%` }} />
                      )}
                    </div>
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      {expPct > 0 && (
                        <div className="h-full rounded-full bg-[#C2410C]" style={{ width: `${expPct}%` }} />
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Per-Member Summary Table (Searchable, Sortable & Paginated) */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[#11221B] flex items-center gap-2">
              <Users className="w-5 h-5 text-[#15803D]" />
              Rekap Catatan per Anggota Koperasi
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              {filteredMemberStats.length === 0
                ? 'Tidak ada anggota sesuai pencarian'
                : `${paginatedMembers.startIndex}–${paginatedMembers.endIndex} dari ${paginatedMembers.totalItems} anggota`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Cari anggota koperasi"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Cari nama atau kode..."
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
            />
            <select
              aria-label="Urutkan anggota"
              value={memberSortBy}
              onChange={(e) => setMemberSortBy(e.target.value as MemberSortBy)}
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
            >
              <option value="tbs">Urutkan: TBS Terbanyak</option>
              <option value="profit">Urutkan: Untung Tertinggi</option>
              <option value="name">Urutkan: Nama A–Z</option>
            </select>
            <button
              type="button"
              onClick={() => onSelectMemberFilter('all')}
              className={`h-10 px-3.5 rounded-xl text-sm font-semibold border ${
                selectedMemberFilter === 'all'
                  ? 'bg-[#11221B] text-white border-[#11221B]'
                  : 'bg-white text-slate-700 border-[#E2E6DF]'
              }`}
            >
              Semua Anggota
            </button>
          </div>
        </div>

        {memberActionError && pendingMembers.length === 0 && rejectedMembers.length === 0 && (
          <p role="alert" className="mt-4 text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
            {memberActionError}
          </p>
        )}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E2E6DF] text-sm text-slate-700">
                <th className="py-2.5 pr-3 font-semibold">Kode · Nama Petani</th>
                <th className="py-2.5 pr-3 font-semibold text-right">Luas</th>
                <th className="py-2.5 pr-3 font-semibold text-right">Total TBS</th>
                <th className="py-2.5 pr-3 font-semibold text-right">Uang Masuk</th>
                <th className="py-2.5 pr-3 font-semibold text-right">Biaya Kebun</th>
                <th className="py-2.5 pr-3 font-semibold text-right">Untung Bersih</th>
                <th className="py-2.5 font-semibold text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E6DF] text-sm">
              {paginatedMembers.items.map((row) => {
                const deletable = canDeleteMember(row.member);
                const isConfirmingDelete = confirmDeleteUid === row.member.uid;
                const isDeletingThis = deletingUid === row.member.uid;
                return (
                  <React.Fragment key={row.member.uid}>
                    <tr
                      className={
                        selectedMemberFilter === row.member.uid
                          ? 'bg-emerald-50/40'
                          : 'hover:bg-[#F7F8F5]/70'
                      }
                    >
                      <td className="py-3 pr-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="font-semibold text-[#11221B]">{row.member.displayName}</p>
                          <span className="px-2 py-0.5 rounded-md bg-[#F2F4EF] text-[11px] font-semibold text-[#11221B]">
                            {resolveCommitteeRole(row.member)}
                          </span>
                          {row.member.accessFrozen && (
                            <span className="px-2 py-0.5 rounded-md bg-red-100 text-red-800 text-[11px] font-bold">
                              Dibekukan
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-700 font-mono">
                          {row.member.memberCode} · {row.txCount} catatan
                        </p>
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-sm text-slate-700">
                        {Math.round((Number(row.member.totalHectares) || 0) * 100) / 100} Ha
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums">
                        {formatNumber(row.tbsKg)} kg
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-[#15803D]">
                        {formatIdr(row.income)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-[#C2410C]">
                        {formatIdr(row.expense)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono font-bold tabular-nums text-[#11221B]">
                        {formatIdr(row.netProfit)}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectMemberFilter(row.member.uid)}
                            className="inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-[#11221B] hover:bg-white"
                          >
                            <Eye className="w-4 h-4" />
                            Pantau
                          </button>
                          {deletable && (
                            <button
                              type="button"
                              disabled={deletingUid !== null || processingUid !== null || cloudActionBlocked}
                              onClick={() => {
                                setMemberActionError(null);
                                setConfirmDeleteUid((prev) =>
                                  prev === row.member.uid ? null : row.member.uid
                                );
                              }}
                              aria-label={`Hapus akun ${row.member.displayName}`}
                              className="inline-flex items-center gap-1.5 h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-slate-700 hover:bg-red-50 hover:text-red-800 hover:border-red-200 disabled:opacity-50"
                            >
                              <Trash2 className="w-4 h-4" />
                              Hapus
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isConfirmingDelete && (
                      <tr className="bg-red-50/70">
                        <td colSpan={7} className="p-3.5">
                          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                            <span className="text-sm font-semibold text-red-900">
                              Yakin hapus permanen akun {row.member.displayName} ({row.member.memberCode}) beserta seluruh data kebun &amp; transaksinya?
                            </span>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={isDeletingThis}
                                onClick={() => setConfirmDeleteUid(null)}
                                className="h-10 px-4 rounded-xl bg-white border border-[#E2E6DF] text-sm font-semibold text-[#11221B]"
                              >
                                Batal
                              </button>
                              <button
                                type="button"
                                disabled={isDeletingThis}
                                onClick={() => handleConfirmDelete(row.member)}
                                className="h-10 px-4 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-sm font-bold"
                              >
                                {isDeletingThis ? 'Menghapus...' : 'Ya, Hapus Akun'}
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
          <div className="mt-4 pt-4 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
            <span className="text-sm text-slate-700 font-mono tabular-nums">
              Halaman {paginatedMembers.currentPage} dari {paginatedMembers.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={paginatedMembers.currentPage <= 1}
                onClick={() => setMemberPage((p) => Math.max(1, p - 1))}
                className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
              >
                Sebelumnya
              </button>
              <button
                type="button"
                disabled={paginatedMembers.currentPage >= paginatedMembers.totalPages}
                onClick={() =>
                  setMemberPage((p) => Math.min(paginatedMembers.totalPages, p + 1))
                }
                className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Audited Transactions Feed (Filterable & Paginated) */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 mb-4">
          <div>
            <h3 className="text-base font-bold text-[#11221B]">
              Daftar Catatan Anggota Koperasi
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              {visibleTx.length === 0
                ? '0 catatan ditemukan'
                : `Menampilkan ${paginatedTx.startIndex}–${paginatedTx.endIndex} dari ${paginatedTx.totalItems} catatan `}
              {selectedMemberFilter === 'all'
                ? 'seluruh anggota koperasi'
                : `milik ${members.find((m) => m.uid === selectedMemberFilter)?.displayName ?? ''}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter jenis transaksi anggota"
              value={txTypeFilter}
              onChange={(e) => setTxTypeFilter(e.target.value as 'all' | 'income' | 'expense')}
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
            >
              <option value="all">Semua Jenis</option>
              <option value="income">Panen TBS</option>
              <option value="expense">Biaya Kebun</option>
            </select>
            <select
              aria-label="Filter status kirim"
              value={txSyncFilter}
              onChange={(e) => setTxSyncFilter(e.target.value as 'all' | 'pending_sync')}
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
            >
              <option value="all">Semua Status</option>
              <option value="pending_sync">Menunggu Sinyal</option>
            </select>
            <input
              type="search"
              aria-label="Cari catatan anggota"
              value={txSearch}
              onChange={(e) => setTxSearch(e.target.value)}
              placeholder="Cari petani, blok, PKS..."
              className="h-10 px-3 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
            />
          </div>
        </div>

        {visibleTx.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-600">
            Tidak ada catatan anggota yang sesuai dengan filter ini.
          </p>
        ) : (
          <>
            <div className="divide-y divide-[#E2E6DF]">
              {paginatedTx.items.map((tx) => (
                <div
                  key={tx.txId}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                >
                  <div>
                    <p className="text-base font-semibold text-[#11221B]">
                      {tx.payload.category}
                      {tx.payload.productName ? ` · ${tx.payload.productName}` : ''}
                      {' · '}
                      {tx.memberName}
                    </p>
                    <p className="text-sm text-slate-700">
                      {tx.payload.dateIso} · {tx.payload.blockName} · {tx.payload.counterparty}
                      {tx.payload.tbsWeightKg ? ` · ${formatNumber(tx.payload.tbsWeightKg)} kg` : ''}
                      {tx.payload.itemQuantity ? ` · ${tx.payload.itemQuantity}` : ''}
                    </p>
                    {tx.updatedAtIso && (
                      <p className="text-xs text-slate-600 mt-0.5">
                        Diubah{' '}
                        {(() => {
                          const d = new Date(tx.updatedAtIso);
                          return Number.isNaN(d.getTime())
                            ? tx.updatedAtIso.slice(0, 10)
                            : d.toLocaleString('id-ID', {
                                day: '2-digit',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              });
                        })()}
                        {tx.editCount && tx.editCount > 1 ? ` (${tx.editCount}×)` : ''}
                      </p>
                    )}
                  </div>
                  <div className="text-left sm:text-right">
                    <p
                      className={`text-base font-mono font-bold tabular-nums ${
                        tx.txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                      }`}
                    >
                      {tx.txType === 'income' ? '+' : '-'}
                      {formatIdr(tx.payload.netAmount)}
                    </p>
                    <p className="text-xs text-slate-700 font-medium">
                      {tx.syncState === 'synced' ? 'Tersimpan di Koperasi' : 'Menunggu Sinyal'}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            {paginatedTx.totalPages > 1 && (
              <div className="mt-4 pt-4 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
                <span className="text-sm text-slate-700 font-mono tabular-nums">
                  Halaman {paginatedTx.currentPage} dari {paginatedTx.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={paginatedTx.currentPage <= 1}
                    onClick={() => setTxPage((p) => Math.max(1, p - 1))}
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    disabled={paginatedTx.currentPage >= paginatedTx.totalPages}
                    onClick={() => setTxPage((p) => Math.min(paginatedTx.totalPages, p + 1))}
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Berikutnya
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
