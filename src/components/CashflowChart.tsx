import React from 'react';
import { formatIdr, formatMonthLabel, formatNumber, type YearlyCashflowDatum } from '../utils/calculations';

export type MonthlyChartDatum = YearlyCashflowDatum;

interface CashflowChartProps {
  data: YearlyCashflowDatum[];
  selectedMonthKey: string;
  onSelectMonth: (monthKey: string) => void;
}

function formatCompactRp(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} M`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} Jt`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)} Rb`;
  return String(Math.round(value));
}

export const CashflowChart: React.FC<CashflowChartProps> = ({
  data,
  selectedMonthKey,
  onSelectMonth,
}) => {
  const hasAnyTransaction = data.some((d) => d.income > 0 || d.expense > 0);

  if (data.length === 0 || !hasAnyTransaction) {
    return (
      <div className="py-10 px-4 text-center rounded-xl bg-[#F7F8F5] border border-[#E2E6DF]">
        <p className="text-base font-semibold text-[#11221B]">
          Belum ada catatan panen atau biaya kebun pada tahun ini
        </p>
        <p className="text-sm text-slate-700 mt-1">
          Tekan tombol &ldquo;+ Catat Transaksi&rdquo; di kanan atas untuk mulai mencatat hasil TBS atau pengeluaran kebun.
        </p>
      </div>
    );
  }

  const maxValue = Math.max(
    1,
    ...data.flatMap((d) => [d.income, d.expense])
  );

  // SVG layout dimensions (responsive viewBox)
  const svgWidth = 760;
  const svgHeight = 250;
  const padLeft = 58;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 34;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;
  const slotWidth = plotWidth / data.length;
  const barWidth = Math.min(18, Math.max(10, Math.floor((slotWidth - 14) / 2)));

  const yTicks = [0, 0.5, 1];
  const selectedDatum =
    data.find((d) => d.monthKey === selectedMonthKey) ??
    [...data].reverse().find((d) => d.txCount > 0) ??
    data[data.length - 1];

  const activeMonths = data.filter((d) => d.txCount > 0 || d.monthKey === selectedMonthKey);

  return (
    <div className="space-y-5">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-5 text-sm text-slate-700">
          <span className="inline-flex items-center gap-2 font-medium">
            <span className="w-3.5 h-3.5 rounded-xs bg-[#15803D]" />
            Uang Masuk Panen
          </span>
          <span className="inline-flex items-center gap-2 font-medium">
            <span className="w-3.5 h-3.5 rounded-xs bg-[#C2410C]" />
            Biaya Kebun
          </span>
          <span className="inline-flex items-center gap-2 font-medium">
            <span className="w-3.5 h-3.5 rounded-xs border-2 border-[#11221B] bg-emerald-100" />
            Bulan Dipilih
          </span>
        </div>
        <span className="text-sm text-slate-700">Ketuk bulan pada grafik untuk rincian</span>
      </div>

      {/* Responsive 12-Month Grouped Bar Chart (SVG) */}
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full min-w-[540px] h-auto select-none"
          role="img"
          aria-label="Grafik arus kas masuk dan keluar perkebunan per bulan"
        >
          {/* Horizontal grid lines + Y axis labels */}
          {yTicks.map((ratio) => {
            const y = padTop + plotHeight * (1 - ratio);
            const labelVal = Math.round(maxValue * ratio);
            return (
              <g key={ratio}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={svgWidth - padRight}
                  y2={y}
                  stroke={ratio === 0 ? '#CBD5E1' : '#E2E6DF'}
                  strokeDasharray={ratio === 0 ? undefined : '4 4'}
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="#475569"
                  fontSize="11"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                >
                  {ratio === 0 ? '0' : formatCompactRp(labelVal)}
                </text>
              </g>
            );
          })}

          {/* Month columns */}
          {data.map((item, idx) => {
            const xCenter = padLeft + slotWidth * idx + slotWidth / 2;
            const isSelected = item.monthKey === selectedMonthKey;
            const incomeHeight =
              item.income > 0 ? Math.max(4, Math.round((item.income / maxValue) * plotHeight)) : 0;
            const expenseHeight =
              item.expense > 0 ? Math.max(4, Math.round((item.expense / maxValue) * plotHeight)) : 0;

            const incomeX = xCenter - barWidth - 2;
            const expenseX = xCenter + 2;
            const incomeY = padTop + plotHeight - incomeHeight;
            const expenseY = padTop + plotHeight - expenseHeight;

            return (
              <g
                key={item.monthKey}
                onClick={() => onSelectMonth(item.monthKey)}
                className="cursor-pointer"
                role="button"
                tabIndex={0}
                aria-label={`${formatMonthLabel(item.monthKey)}: Masuk ${formatIdr(item.income)}, Keluar ${formatIdr(item.expense)}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectMonth(item.monthKey);
                  }
                }}
              >
                {/* Selection highlight backdrop */}
                <rect
                  x={padLeft + slotWidth * idx + 3}
                  y={padTop}
                  width={Math.max(10, slotWidth - 6)}
                  height={plotHeight + 4}
                  rx={8}
                  fill={isSelected ? '#ECFDF5' : 'transparent'}
                  stroke={isSelected ? '#15803D' : 'transparent'}
                  strokeWidth={isSelected ? 1.5 : 0}
                />

                {/* Income bar */}
                {incomeHeight > 0 && (
                  <rect
                    x={incomeX}
                    y={incomeY}
                    width={barWidth}
                    height={incomeHeight}
                    rx={3}
                    fill="#15803D"
                  />
                )}

                {/* Expense bar */}
                {expenseHeight > 0 && (
                  <rect
                    x={expenseX}
                    y={expenseY}
                    width={barWidth}
                    height={expenseHeight}
                    rx={3}
                    fill="#C2410C"
                  />
                )}

                {/* Subtle baseline dot when a month has 0 values */}
                {incomeHeight === 0 && expenseHeight === 0 && (
                  <circle
                    cx={xCenter}
                    cy={padTop + plotHeight - 3}
                    r={2.5}
                    fill="#CBD5E1"
                  />
                )}

                <text
                  x={xCenter}
                  y={svgHeight - 10}
                  textAnchor="middle"
                  fill={isSelected ? '#15803D' : '#334155'}
                  fontWeight={isSelected ? 700 : 500}
                  fontSize="12"
                >
                  {item.shortLabel}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Month Breakdown Strip + Active Month Quick Switcher */}
      <div className="pt-4 border-t border-[#E2E6DF] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 flex-1" data-testid="cashflow-selected-summary">
          <div>
            <p className="text-xs font-medium text-slate-600">Bulan Dipilih</p>
            <p className="text-base font-bold text-[#11221B] mt-0.5">
              {formatMonthLabel(selectedDatum.monthKey)}
            </p>
            <p className="text-xs font-mono tabular-nums text-slate-600 mt-0.5">
              {formatNumber(selectedDatum.tbsKg)} kg ({formatNumber(selectedDatum.tbsKg / 1000, 1)} T)
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-600">Uang Masuk</p>
            <p className="text-base font-bold font-mono tabular-nums text-[#15803D] mt-0.5">
              {formatIdr(selectedDatum.income)}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-600">Biaya Kebun</p>
            <p className="text-base font-bold font-mono tabular-nums text-[#C2410C] mt-0.5">
              {formatIdr(selectedDatum.expense)}
            </p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-600">Untung Bersih</p>
            <p
              className={`text-base font-bold font-mono tabular-nums mt-0.5 ${
                selectedDatum.netProfit >= 0 ? 'text-[#11221B]' : 'text-red-700'
              }`}
            >
              {formatIdr(selectedDatum.netProfit)}
            </p>
          </div>
        </div>

        {activeMonths.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {activeMonths.slice(-4).map((m) => (
              <button
                key={m.monthKey}
                type="button"
                onClick={() => onSelectMonth(m.monthKey)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                  m.monthKey === selectedMonthKey
                    ? 'bg-[#11221B] text-white border-[#11221B]'
                    : 'bg-white text-slate-700 border-[#E2E6DF] hover:bg-slate-50'
                }`}
              >
                {m.shortLabel} ({formatNumber(m.tbsKg / 1000, 1)} T)
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
