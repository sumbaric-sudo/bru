import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Download, FileText, PieChart } from 'lucide-react';
import type { DecryptedTransaction, MonthlyFinancialReport } from '../types/plantation';
import {
  formatIdr,
  formatMonthLabel,
  formatNumber,
  getAvailableYears,
  paginateItems,
} from '../utils/calculations';
import { formatFriendlyErrorMessage } from '../utils/authValidation';
import {
  exportFarmerReportPdf,
  exportFarmerReportXlsx,
  type CommitteeSignatories,
} from '../utils/exportReports';

interface MonthlyReportViewProps {
  report: MonthlyFinancialReport;
  availableMonths: string[];
  selectedMonthKey: string;
  onSelectMonth: (monthKey: string) => void;
  transactions: DecryptedTransaction[];
  viewerDisplayName: string;
  signatories?: CommitteeSignatories;
}

const EXPENSE_BAR_COLORS = [
  '#C2410C',
  '#0F766E',
  '#D97706',
  '#1D4ED8',
  '#475569',
];

function formatCompactRp(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} M`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} Jt`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)} Rb`;
  return String(Math.round(value));
}

export const MonthlyReportView: React.FC<MonthlyReportViewProps> = ({
  report,
  availableMonths,
  selectedMonthKey,
  onSelectMonth,
  transactions,
  viewerDisplayName,
  signatories = {
    ketuaName: 'Ketua Koperasi',
    bendaharaName: 'Bendahara Koperasi',
  },
}) => {
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState<'all' | 'income' | 'expense'>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [page, setPage] = useState(1);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportingXlsx, setExportingXlsx] = useState(false);

  // Visual chart view mode toggles & mobile tap callout states
  const [summaryVisualMode, setSummaryVisualMode] = useState<'ringkas' | 'grafik'>('ringkas');
  const [expenseVisualMode, setExpenseVisualMode] = useState<'daftar' | 'lingkaran'>('daftar');
  const [selectedSummaryLabel, setSelectedSummaryLabel] = useState<string | null>(null);
  const [selectedExpenseCategory, setSelectedExpenseCategory] = useState<string | null>(null);

  const availableYears = useMemo(
    () => getAvailableYears(transactions, selectedMonthKey.slice(0, 4) || '2026'),
    [transactions, selectedMonthKey]
  );

  const selectedYear = selectedMonthKey.slice(0, 4);
  const monthsInSelectedYear = useMemo(() => {
    const set = new Set<string>(
      availableMonths.filter((mk) => mk.startsWith(`${selectedYear}-`))
    );
    if (selectedMonthKey.startsWith(`${selectedYear}-`)) {
      set.add(selectedMonthKey);
    }
    const list = Array.from(set).sort((a, b) => b.localeCompare(a));
    return list.length > 0 ? list : availableMonths;
  }, [availableMonths, selectedYear, selectedMonthKey]);

  const monthTransactions = useMemo(
    () => transactions.filter((t) => t.monthKey === selectedMonthKey),
    [transactions, selectedMonthKey]
  );

  const filteredMonthTransactions = useMemo(() => {
    return monthTransactions.filter((tx) => {
      if (ledgerTypeFilter !== 'all' && tx.txType !== ledgerTypeFilter) return false;
      if (ledgerSearch.trim()) {
        const q = ledgerSearch.toLowerCase();
        const lineNames = (tx.payload.lineItems || []).map((i) => i.productName).join(' ');
        const hay = `${tx.payload.category} ${tx.payload.productName || ''} ${tx.payload.itemQuantity || ''} ${lineNames} ${tx.payload.blockName} ${tx.payload.counterparty} ${tx.payload.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [monthTransactions, ledgerTypeFilter, ledgerSearch]);

  useEffect(() => {
    setPage(1);
  }, [selectedMonthKey, ledgerTypeFilter, ledgerSearch]);

  const paginatedRows = useMemo(
    () => paginateItems(filteredMonthTransactions, page, 10),
    [filteredMonthTransactions, page]
  );

  const handleDownloadXlsx = async () => {
    setExportError(null);
    setExportingXlsx(true);
    try {
      await exportFarmerReportXlsx({
        report,
        transactions,
        viewerDisplayName,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal mengunduh laporan Excel (.xlsx).')
      );
    } finally {
      setExportingXlsx(false);
    }
  };

  const handleDownloadPdf = () => {
    setExportError(null);
    try {
      exportFarmerReportPdf({
        report,
        transactions,
        viewerDisplayName,
        signatories,
      });
    } catch (err) {
      setExportError(
        formatFriendlyErrorMessage(err, 'Gagal membuat laporan PDF resmi.')
      );
    }
  };

  // Visual chart scale
  const summaryChartMax = Math.max(
    1,
    report.totalIncome,
    report.totalExpense,
    Math.abs(report.netProfit)
  );
  const summaryBars = [
    {
      label: 'Uang Masuk (TBS)',
      shortLabel: 'Uang Masuk',
      value: report.totalIncome,
      color: '#15803D',
      textColor: 'text-[#15803D]',
    },
    {
      label: 'Total Biaya Kebun',
      shortLabel: 'Biaya Kebun',
      value: report.totalExpense,
      color: '#C2410C',
      textColor: 'text-[#C2410C]',
    },
    {
      label: report.netProfit >= 0 ? 'Sisa Untung Bersih' : 'Selisih Rugi Bulan Ini',
      shortLabel: report.netProfit >= 0 ? 'Untung Bersih' : 'Rugi Bersih',
      value: report.netProfit,
      color: report.netProfit >= 0 ? '#11221B' : '#B91C1C',
      textColor: report.netProfit >= 0 ? 'text-[#11221B]' : 'text-red-700',
    },
  ];

  // Donut chart geometry for expense categories
  const donutRadius = 62;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const nonZeroExpenses = useMemo(() => {
    const total = report.totalExpense > 0 ? report.totalExpense : 1;
    let accumulatedFraction = 0;
    return report.expenseBreakdown
      .map((row, idx) => ({
        ...row,
        color: EXPENSE_BAR_COLORS[idx % EXPENSE_BAR_COLORS.length],
      }))
      .filter((r) => r.amount > 0)
      .map((row) => {
        const fraction = row.amount / total;
        const startOffset = -accumulatedFraction * donutCircumference;
        const dashLength = fraction * donutCircumference;
        accumulatedFraction += fraction;
        return {
          ...row,
          startOffset,
          dashLength,
        };
      });
  }, [report.expenseBreakdown, report.totalExpense, donutCircumference]);

  const activeSummaryBar =
    summaryBars.find((b) => b.shortLabel === selectedSummaryLabel) ?? summaryBars[0];

  const activeExpenseSegment =
    nonZeroExpenses.find((s) => s.category === selectedExpenseCategory) ??
    nonZeroExpenses[0] ??
    null;

  return (
    <div className="space-y-6">
      {/* A4 Print-only Official Cooperative Letterhead */}
      <div className="hidden print:block border-b-2 border-[#11221B] pb-4 mb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#15803D]">
              Laporan Resmi Perkebunan Kelapa Sawit
            </p>
            <h1 className="text-2xl font-bold text-[#11221B] mt-0.5">
              Koperasi Mentari Harapan Sejahtera
            </h1>
            <p className="text-sm text-slate-700 mt-1">
              Periode Laporan: {report.monthLabel} · Pemilik / Penanggung Jawab: {viewerDisplayName}
            </p>
          </div>
          <div className="text-right text-xs text-slate-700 font-mono">
            <p>Dicetak: {new Date().toLocaleDateString('id-ID')}</p>
            <p>Format A4 · SawitKas</p>
          </div>
        </div>
      </div>

      {/* Header & Controls */}
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4 print:hidden">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-[#11221B]">
            Laporan Keuangan Bulanan · {report.monthLabel}
          </h2>
          <p className="text-sm text-slate-700 mt-0.5">
            Petani: {viewerDisplayName} · Dihitung otomatis dari catatan panen dan biaya kebun
          </p>
        </div>
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0 print:hidden">
          <label htmlFor="report-year-select" className="sr-only">
            Pilih Tahun Laporan
          </label>
          <select
            id="report-year-select"
            value={selectedYear}
            onChange={(e) => {
              const yr = e.target.value;
              const match = availableMonths.find((mk) => mk.startsWith(`${yr}-`));
              if (match) onSelectMonth(match);
            }}
            className="h-11 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            {availableYears.map((yr) => (
              <option key={yr} value={yr}>
                Tahun {yr}
              </option>
            ))}
          </select>

          <label htmlFor="report-month-select" className="sr-only">
            Pilih Bulan Laporan
          </label>
          <select
            id="report-month-select"
            value={selectedMonthKey}
            onChange={(e) => onSelectMonth(e.target.value)}
            className="h-11 px-3.5 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            {monthsInSelectedYear.map((mk) => (
              <option key={mk} value={mk}>
                {formatMonthLabel(mk)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={exportingXlsx}
            onClick={handleDownloadXlsx}
            className="h-11 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 text-[#15803D]" />
            {exportingXlsx ? 'Menyiapkan XLSX...' : 'Unduh XLSX'}
          </button>
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="h-11 px-4 rounded-xl bg-[#11221B] hover:bg-[#1D352B] text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap"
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

      {/* Executive Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Total Uang Masuk (TBS)</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#15803D]">
            {formatIdr(report.totalIncome)}
          </p>
          <p className="mt-1.5 text-sm text-slate-700 font-mono tabular-nums">
            {formatNumber(report.totalTbsKg)} kg · {report.harvestCount} kali panen
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Total Biaya Kebun</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#C2410C]">
            {formatIdr(report.totalExpense)}
          </p>
          <p className="mt-1.5 text-sm text-slate-700 font-mono tabular-nums">
            Biaya modal {formatIdr(report.costPerKgTbs)}/kg
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Sisa Untung Bersih</p>
          <p
            className={`mt-1.5 text-2xl font-bold font-mono tabular-nums ${
              report.netProfit >= 0 ? 'text-[#11221B]' : 'text-red-700'
            }`}
          >
            {formatIdr(report.netProfit)}
          </p>
          <p className="mt-1.5 text-sm text-slate-700 font-mono tabular-nums">
            Untung bersih {report.profitMarginPct}%
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <p className="text-sm font-medium text-slate-700">Hasil & Untung per Hektar</p>
          <p className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {formatIdr(report.profitPerHa)}
          </p>
          <p className="mt-1.5 text-sm text-slate-700 font-mono tabular-nums truncate">
            {formatNumber(report.yieldKgPerHa)} kg/Ha · {formatIdr(report.avgPricePerKg)}/kg
          </p>
        </div>
      </div>

      {/* Visual Cashflow Comparison Chart with Toggle Button */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-[#11221B]">
              Grafik Perbandingan Hasil, Biaya & Untung ({report.monthLabel})
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Gambaran cepat rasio uang masuk terhadap biaya kebun dan sisa keuntungan bulan ini
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              setSummaryVisualMode((prev) => (prev === 'ringkas' ? 'grafik' : 'ringkas'))
            }
            className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5] hover:bg-emerald-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-2 self-start sm:self-auto shrink-0 print:hidden"
          >
            <BarChart3 className="w-4 h-4 text-[#15803D]" />
            {summaryVisualMode === 'ringkas' ? 'Tampilkan Grafik Gambar' : 'Tampilkan Ringkasan Baris'}
          </button>
        </div>

        {report.totalIncome === 0 && report.totalExpense === 0 ? (
          <p className="py-6 text-center text-sm text-slate-600">
            Belum ada pemasukan atau pengeluaran untuk digambarkan pada bulan ini.
          </p>
        ) : summaryVisualMode === 'ringkas' ? (
          <div className="space-y-3.5">
            {summaryBars.map((bar) => {
              const absVal = Math.abs(bar.value);
              const pct = absVal > 0 ? Math.max(2, Math.round((absVal / summaryChartMax) * 100)) : 0;
              return (
                <div key={bar.label}>
                  <div className="flex items-center justify-between text-sm mb-1.5">
                    <span className="font-semibold text-[#11221B]">{bar.label}</span>
                    <span className={`font-mono tabular-nums font-bold ${bar.textColor}`}>
                      {formatIdr(bar.value)}
                    </span>
                  </div>
                  <div className="h-4 rounded-lg bg-[#F2F4EF] overflow-hidden">
                    {pct > 0 && (
                      <div
                        className="h-full rounded-lg transition-all"
                        style={{ width: `${pct}%`, backgroundColor: bar.color }}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-4 pt-2">
            <div className="overflow-x-auto">
              <svg
                viewBox="0 0 640 245"
                className="w-full max-w-2xl mx-auto h-auto select-none"
                role="img"
                aria-label={`Diagram batang perbandingan uang masuk, biaya kebun, dan untung bersih ${report.monthLabel}`}
              >
                {[0, 0.5, 1].map((ratio) => {
                  const y = 32 + 160 * (1 - ratio);
                  const val = Math.round(summaryChartMax * ratio);
                  return (
                    <g key={ratio}>
                      <line
                        x1={64}
                        y1={y}
                        x2={610}
                        y2={y}
                        stroke={ratio === 0 ? '#CBD5E1' : '#E2E6DF'}
                        strokeDasharray={ratio === 0 ? undefined : '4 4'}
                      />
                      <text
                        x={54}
                        y={y + 4}
                        textAnchor="end"
                        fill="#475569"
                        fontSize="11"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {ratio === 0 ? '0' : formatCompactRp(val)}
                      </text>
                    </g>
                  );
                })}

                {summaryBars.map((bar, idx) => {
                  const slot = (610 - 64) / summaryBars.length;
                  const xCenter = 64 + slot * idx + slot / 2;
                  const barW = 72;
                  const absVal = Math.abs(bar.value);
                  const barH = absVal > 0 ? Math.max(6, Math.round((absVal / summaryChartMax) * 160)) : 0;
                  const yTop = 32 + 160 - barH;
                  const isSelected = activeSummaryBar.shortLabel === bar.shortLabel;
                  return (
                    <g
                      key={bar.label}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedSummaryLabel(bar.shortLabel)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedSummaryLabel(bar.shortLabel);
                        }
                      }}
                      className="cursor-pointer"
                      aria-label={`${bar.label}: ${formatIdr(bar.value)}`}
                    >
                      <rect
                        x={xCenter - barW / 2 - 10}
                        y={18}
                        width={barW + 20}
                        height={180}
                        rx={10}
                        fill={isSelected ? '#F2F4EF' : 'transparent'}
                      />
                      {barH > 0 && (
                        <rect
                          x={xCenter - barW / 2}
                          y={yTop}
                          width={barW}
                          height={barH}
                          rx={6}
                          fill={bar.color}
                        />
                      )}
                      <text
                        x={xCenter}
                        y={Math.max(16, yTop - 8)}
                        textAnchor="middle"
                        fill={bar.color}
                        fontSize="12"
                        fontWeight={700}
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      >
                        {formatIdr(bar.value)}
                      </text>
                      <text
                        x={xCenter}
                        y={216}
                        textAnchor="middle"
                        fill="#11221B"
                        fontSize="13"
                        fontWeight={isSelected ? 700 : 600}
                      >
                        {bar.shortLabel}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Mobile Tap Detail Strip */}
            <div
              data-testid="report-summary-callout"
              className="p-3.5 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] flex flex-wrap items-center justify-between gap-2 text-sm print:hidden"
            >
              <span className="font-semibold text-[#11221B]">{activeSummaryBar.label}</span>
              <span className={`font-mono font-bold text-base tabular-nums ${activeSummaryBar.textColor}`}>
                {formatIdr(activeSummaryBar.value)}
              </span>
            </div>
          </div>
        )}
      </section>

      {/* Expense Breakdown & Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-5 bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
            <div className="min-w-0">
              <h3 className="text-lg font-semibold text-[#11221B]">
                Grafik &amp; Rincian Pengeluaran Kebun
              </h3>
              <p className="text-sm text-slate-700 mt-0.5">
                Pembagian porsi biaya pupuk, upah panen, dan perawatan
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                setExpenseVisualMode((prev) => (prev === 'daftar' ? 'lingkaran' : 'daftar'))
              }
              className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5] hover:bg-emerald-50 text-xs sm:text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5 self-start shrink-0 whitespace-nowrap print:hidden"
            >
              <PieChart className="w-4 h-4 text-[#C2410C]" />
              {expenseVisualMode === 'daftar' ? 'Grafik Lingkaran' : 'Tampilan Daftar'}
            </button>
          </div>

          {expenseVisualMode === 'lingkaran' ? (
            report.totalExpense <= 0 ? (
              <p className="py-8 text-center text-sm text-slate-600">
                Belum ada catatan pengeluaran pada bulan ini untuk digambarkan.
              </p>
            ) : (
              <div className="space-y-4 pt-1">
                <div className="flex justify-center">
                  <svg
                    viewBox="0 0 180 180"
                    className="w-48 h-48 select-none"
                    role="img"
                    aria-label="Grafik lingkaran rincian pengeluaran kebun"
                  >
                    <g transform="rotate(-90 90 90)">
                      <circle
                        cx={90}
                        cy={90}
                        r={donutRadius}
                        fill="none"
                        stroke="#F2F4EF"
                        strokeWidth={24}
                      />
                      {nonZeroExpenses.map((seg) => {
                        const isSelected = activeExpenseSegment?.category === seg.category;
                        return (
                          <circle
                            key={seg.category}
                            cx={90}
                            cy={90}
                            r={donutRadius}
                            fill="none"
                            stroke={seg.color}
                            strokeWidth={isSelected ? 28 : 24}
                            strokeDasharray={`${seg.dashLength} ${donutCircumference}`}
                            strokeDashoffset={seg.startOffset}
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedExpenseCategory(seg.category)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedExpenseCategory(seg.category);
                              }
                            }}
                            className="cursor-pointer transition-all"
                            aria-label={`${seg.category}: ${formatIdr(seg.amount)} (${seg.percentage}%)`}
                          >
                            <title>{`${seg.category}: ${formatIdr(seg.amount)} (${seg.percentage}%)`}</title>
                          </circle>
                        );
                      })}
                    </g>
                    <text
                      x={90}
                      y={84}
                      textAnchor="middle"
                      fill="#475569"
                      fontSize="11"
                      fontWeight={600}
                    >
                      Total Biaya
                    </text>
                    <text
                      x={90}
                      y={102}
                      textAnchor="middle"
                      fill="#11221B"
                      fontSize="13"
                      fontWeight={700}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {formatCompactRp(report.totalExpense)}
                    </text>
                  </svg>
                </div>

                {activeExpenseSegment && (
                  <div
                    data-testid="expense-donut-callout"
                    className="p-3 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] flex items-center justify-between gap-2 text-sm print:hidden"
                  >
                    <span className="font-bold text-[#11221B]">{activeExpenseSegment.category}</span>
                    <span className="font-mono font-bold tabular-nums text-[#C2410C]">
                      {formatIdr(activeExpenseSegment.amount)} ({activeExpenseSegment.percentage}%)
                    </span>
                  </div>
                )}

                <div className="space-y-2.5 pt-2 border-t border-[#E2E6DF]">
                  {nonZeroExpenses.map((row) => (
                    <button
                      key={row.category}
                      type="button"
                      onClick={() => setSelectedExpenseCategory(row.category)}
                      className={`w-full flex items-center justify-between gap-2 text-sm px-2.5 py-1.5 rounded-lg text-left transition ${
                        activeExpenseSegment?.category === row.category
                          ? 'bg-[#F7F8F5] font-bold'
                          : 'hover:bg-slate-50'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 font-semibold text-[#11221B] min-w-0">
                        <span
                          className="w-3 h-3 rounded-xs shrink-0"
                          style={{ backgroundColor: row.color }}
                        />
                        <span className="truncate">{row.category}</span>
                      </span>
                      <span className="font-mono tabular-nums text-[#11221B] whitespace-nowrap shrink-0">
                        {row.percentage}% ({formatIdr(row.amount)})
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : (
            <>
              {report.totalExpense > 0 && (
                <div className="space-y-2">
                  <div
                    className="h-5 rounded-lg overflow-hidden flex bg-[#F2F4EF]"
                    role="img"
                    aria-label="Grafik proporsi kategori pengeluaran kebun"
                  >
                    {report.expenseBreakdown
                      .filter((r) => r.amount > 0)
                      .map((row, idx) => (
                        <div
                          key={row.category}
                          title={`${row.category}: ${row.percentage}%`}
                          style={{
                            width: `${row.percentage}%`,
                            backgroundColor: EXPENSE_BAR_COLORS[idx % EXPENSE_BAR_COLORS.length],
                          }}
                        />
                      ))}
                  </div>
                </div>
              )}

              <div className="space-y-4">
                {report.expenseBreakdown.map((row, idx) => (
                  <div key={row.category}>
                    <div className="flex items-center justify-between text-sm mb-1.5">
                      <span className="font-semibold text-[#11221B] inline-flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{
                            backgroundColor: EXPENSE_BAR_COLORS[idx % EXPENSE_BAR_COLORS.length],
                          }}
                        />
                        {row.category}
                      </span>
                      <span className="font-mono tabular-nums text-[#11221B]">
                        {formatIdr(row.amount)} · {row.percentage}%
                      </span>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                      {row.percentage > 0 && (
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${row.percentage}%`,
                            backgroundColor: EXPENSE_BAR_COLORS[idx % EXPENSE_BAR_COLORS.length],
                          }}
                        />
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="lg:col-span-7 bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold text-[#11221B]">
                Daftar Catatan {report.monthLabel}
              </h3>
              <p className="text-sm text-slate-700 mt-0.5">
                {filteredMonthTransactions.length === 0
                  ? 'Total 0 catatan'
                  : `Menampilkan ${paginatedRows.startIndex}–${paginatedRows.endIndex} dari ${paginatedRows.totalItems} catatan`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <select
                aria-label="Filter jenis catatan laporan"
                value={ledgerTypeFilter}
                onChange={(e) => setLedgerTypeFilter(e.target.value as 'all' | 'income' | 'expense')}
                className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
              >
                <option value="all">Semua</option>
                <option value="income">Panen TBS</option>
                <option value="expense">Biaya Kebun</option>
              </select>
              <input
                type="search"
                aria-label="Cari catatan bulan ini"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="Cari blok / mitra..."
                className="h-10 px-3 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
              />
            </div>
          </div>

          {filteredMonthTransactions.length === 0 ? (
            <p className="py-10 text-center text-base text-slate-600">
              Belum ada catatan yang sesuai pada bulan ini.
            </p>
          ) : (
            <>
              {/* Mobile stacked cards: full rupiah amounts always visible without horizontal scroll */}
              <div className="mt-4 space-y-2.5 sm:hidden print:hidden">
                {paginatedRows.items.map((tx) => (
                  <div
                    key={tx.txId}
                    className="p-3.5 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5]/60 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#11221B]">
                          {tx.payload.category}
                          {tx.payload.productName ? ` · ${tx.payload.productName}` : ''}
                        </p>
                        <p className="text-xs font-mono text-slate-600">{tx.payload.dateIso}</p>
                      </div>
                      <span
                        className={`font-mono font-bold text-sm tabular-nums whitespace-nowrap shrink-0 ${
                          tx.txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                        }`}
                      >
                        {tx.txType === 'income' ? '+' : '-'}
                        {formatIdr(tx.payload.netAmount)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-700">
                      {tx.payload.blockName} · {tx.payload.counterparty}
                      {tx.payload.tbsWeightKg ? ` · ${formatNumber(tx.payload.tbsWeightKg)} kg` : ''}
                      {tx.payload.itemQuantity ? ` · ${tx.payload.itemQuantity}` : ''}
                    </p>
                  </div>
                ))}
              </div>

              <div className="mt-4 overflow-x-auto hidden sm:block print:block">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E2E6DF] text-sm text-slate-700">
                      <th className="py-2.5 pr-3 font-semibold">Tanggal</th>
                      <th className="py-2.5 pr-3 font-semibold">Kegiatan & Kebun</th>
                      <th className="py-2.5 pr-3 font-semibold text-right">Berat (kg)</th>
                      <th className="py-2.5 font-semibold text-right">Jumlah Uang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E6DF] text-sm">
                    {paginatedRows.items.map((tx) => (
                      <tr key={tx.txId} className="hover:bg-[#F7F8F5]/70">
                        <td className="py-3.5 pr-3 font-mono text-sm tabular-nums text-slate-700 whitespace-nowrap">
                          {tx.payload.dateIso}
                        </td>
                        <td className="py-3.5 pr-3">
                          <p className="font-semibold text-[#11221B]">
                            {tx.payload.category}
                            {tx.payload.productName ? ` · ${tx.payload.productName}` : ''}
                          </p>
                          <p className="text-sm text-slate-700">
                            {tx.payload.blockName} · {tx.payload.counterparty}
                            {tx.payload.itemQuantity ? ` · ${tx.payload.itemQuantity}` : ''}
                          </p>
                        </td>
                        <td className="py-3.5 pr-3 text-right font-mono text-sm tabular-nums text-slate-700">
                          {tx.payload.tbsWeightKg ? formatNumber(tx.payload.tbsWeightKg) : '-'}
                        </td>
                        <td
                          className={`py-3.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                            tx.txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                          }`}
                        >
                          {tx.txType === 'income' ? '+' : '-'}
                          {formatIdr(tx.payload.netAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {paginatedRows.totalPages > 1 && (
                <div className="mt-4 pt-4 border-t border-[#E2E6DF] flex items-center justify-between gap-3 print:hidden">
                  <span className="text-sm text-slate-700 font-mono tabular-nums">
                    Halaman {paginatedRows.currentPage} dari {paginatedRows.totalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={paginatedRows.currentPage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                    >
                      Sebelumnya
                    </button>
                    <button
                      type="button"
                      disabled={paginatedRows.currentPage >= paginatedRows.totalPages}
                      onClick={() => setPage((p) => Math.min(paginatedRows.totalPages, p + 1))}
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

      {/* A4 Print-only Cooperative Signature Block */}
      <div className="hidden print:grid grid-cols-2 gap-12 pt-10 mt-6 border-t border-[#E2E6DF] print-avoid-break">
        <div className="text-center space-y-16">
          <div>
            <p className="text-sm font-semibold text-[#11221B]">Petani / Anggota Koperasi,</p>
            <p className="text-xs text-slate-600 mt-0.5">Koperasi Mentari Harapan Sejahtera</p>
          </div>
          <div>
            <div className="border-b border-[#11221B] w-52 mx-auto" />
            <p className="text-sm font-bold text-[#11221B] mt-1.5">{viewerDisplayName}</p>
          </div>
        </div>

        <div className="text-center space-y-16">
          <div>
            <p className="text-sm font-semibold text-[#11221B]">Mengetahui, Pengurus Koperasi,</p>
            <p className="text-xs text-slate-600 mt-0.5">Bendahara / Admin Koperasi MHS</p>
          </div>
          <div>
            <div className="border-b border-[#11221B] w-52 mx-auto" />
            <p className="text-sm font-bold text-[#11221B] mt-1.5">( ........................................ )</p>
          </div>
        </div>
      </div>
    </div>
  );
};
