import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Plus, Scale, TrendingUp } from 'lucide-react';
import type {
  BlockProfitabilitySummary,
  HarvestBlockPayload,
  HarvestProfitabilityItem,
} from '../types/plantation';
import { formatIdr, formatNumber, paginateItems } from '../utils/calculations';
import { PALM_VARIETY_GROUPS } from '../utils/palmVarieties';

interface HarvestProfitabilityViewProps {
  harvestItems: HarvestProfitabilityItem[];
  blockSummaries: BlockProfitabilitySummary[];
  onCreateBlock?: (payload: HarvestBlockPayload) => Promise<void>;
}

function formatCompactRp(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)} M`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)} Jt`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)} Rb`;
  return String(Math.round(value));
}

export const HarvestProfitabilityView: React.FC<HarvestProfitabilityViewProps> = ({
  harvestItems,
  blockSummaries,
  onCreateBlock,
}) => {
  const [showAddBlock, setShowAddBlock] = useState(false);
  const [blockName, setBlockName] = useState('');
  const [hectares, setHectares] = useState('2.0');
  const [plantingYear, setPlantingYear] = useState('2018');
  const [soilType, setSoilType] = useState<'Mineral' | 'Gambut' | 'Bukit'>('Mineral');
  const [variety, setVariety] = useState('DxP PPKS 540');
  const [isSavingBlock, setIsSavingBlock] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);

  // Filters & Pagination for multi-year scalability
  const [selectedYear, setSelectedYear] = useState('all');
  const [selectedBlockFilter, setSelectedBlockFilter] = useState('all');
  const [harvestPage, setHarvestPage] = useState(1);
  const [selectedHarvestId, setSelectedHarvestId] = useState<string | null>(null);

  const availableYears = useMemo(() => {
    const years = new Set<string>();
    harvestItems.forEach((h) => {
      if (h.dateIso && h.dateIso.length >= 4) years.add(h.dateIso.slice(0, 4));
    });
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [harvestItems]);

  const availableBlockNames = useMemo(() => {
    const names = new Set<string>();
    harvestItems.forEach((h) => names.add(h.blockName));
    return Array.from(names).sort();
  }, [harvestItems]);

  const filteredHarvests = useMemo(() => {
    return harvestItems.filter((h) => {
      if (selectedYear !== 'all' && !h.dateIso.startsWith(`${selectedYear}-`)) return false;
      if (selectedBlockFilter !== 'all' && h.blockName !== selectedBlockFilter) return false;
      return true;
    });
  }, [harvestItems, selectedYear, selectedBlockFilter]);

  useEffect(() => {
    setHarvestPage(1);
  }, [selectedYear, selectedBlockFilter]);

  useEffect(() => {
    if (selectedYear !== 'all' && !availableYears.includes(selectedYear)) {
      setSelectedYear('all');
    }
  }, [availableYears, selectedYear]);

  useEffect(() => {
    if (selectedBlockFilter !== 'all' && !availableBlockNames.includes(selectedBlockFilter)) {
      setSelectedBlockFilter('all');
    }
  }, [availableBlockNames, selectedBlockFilter]);

  const paginatedHarvests = useMemo(
    () => paginateItems(filteredHarvests, harvestPage, 10),
    [filteredHarvests, harvestPage]
  );

  const totalTbs = filteredHarvests.reduce((acc, h) => acc + h.tbsWeightKg, 0);
  const totalRev = filteredHarvests.reduce((acc, h) => acc + h.netRevenue, 0);
  const totalCost = filteredHarvests.reduce((acc, h) => acc + h.allocatedCost, 0);
  const totalProfit = totalRev - totalCost;
  const breakEvenPrice = totalTbs > 0 ? Math.round(totalCost / totalTbs) : 0;
  const avgMargin = totalRev > 0 ? ((totalProfit / totalRev) * 100).toFixed(1) : '0.0';

  // Recent 10 harvests (chronological) for chart clarity
  const harvestTrendSeries = useMemo(
    () => [...filteredHarvests].slice(0, 10).reverse(),
    [filteredHarvests]
  );

  const activeHarvestDetail = useMemo(
    () =>
      harvestTrendSeries.find((h) => h.txId === selectedHarvestId) ??
      harvestTrendSeries[harvestTrendSeries.length - 1] ??
      null,
    [harvestTrendSeries, selectedHarvestId]
  );

  const trendMax = Math.max(
    1,
    ...harvestTrendSeries.flatMap((h) => [h.netRevenue, Math.abs(h.estimatedProfit)])
  );

  const blockMax = Math.max(
    1,
    ...blockSummaries.flatMap((b) => [b.totalRevenue, b.totalDirectCost, Math.abs(b.netProfit)])
  );

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateBlock) return;
    setBlockError(null);
    const trimmedName = blockName.trim();
    if (trimmedName.length < 2) {
      setBlockError('Nama blok kebun minimal 2 karakter.');
      return;
    }
    const ha = Number(hectares);
    if (!Number.isFinite(ha) || ha <= 0 || ha > 5000) {
      setBlockError('Luas kebun harus lebih dari 0 dan maksimal 5.000 Ha.');
      return;
    }
    const yearNum = Number(plantingYear);
    if (!Number.isInteger(yearNum) || yearNum < 1970 || yearNum > 2035) {
      setBlockError('Tahun tanam sawit harus antara 1970 hingga 2035.');
      return;
    }
    setIsSavingBlock(true);
    try {
      await onCreateBlock({
        name: trimmedName,
        hectares: ha,
        plantingYear: yearNum,
        palmCount: Math.max(1, Math.round(ha * 136)),
        soilType,
        variety,
      });
      setBlockName('');
      setShowAddBlock(false);
    } catch (err) {
      setBlockError(err instanceof Error ? err.message : 'Gagal menyimpan blok kebun.');
    } finally {
      setIsSavingBlock(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Period & Block Filter Bar */}
      <div className="bg-white border border-[#E2E6DF] rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#11221B]">
            Analisis Hasil & Untung Panen TBS
          </h2>
          <p className="text-sm text-slate-700 mt-0.5">
            Pantau perbandingan hasil tiap blok dan tren keuntungan setiap kali panen
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="harvest-year-filter" className="sr-only">
            Filter Tahun Panen
          </label>
          <select
            id="harvest-year-filter"
            value={selectedYear}
            onChange={(e) => setSelectedYear(e.target.value)}
            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            <option value="all">Semua Tahun</option>
            {availableYears.map((yr) => (
              <option key={yr} value={yr}>
                Tahun {yr}
              </option>
            ))}
          </select>

          <label htmlFor="harvest-block-filter" className="sr-only">
            Filter Blok Panen
          </label>
          <select
            id="harvest-block-filter"
            value={selectedBlockFilter}
            onChange={(e) => setSelectedBlockFilter(e.target.value)}
            className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
          >
            <option value="all">Semua Blok</option>
            {availableBlockNames.map((bn) => (
              <option key={bn} value={bn}>
                {bn}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <div className="flex items-center justify-between text-slate-700 text-sm font-medium">
            <span>Rata-Rata Untung Bersih</span>
            <TrendingUp className="w-5 h-5 text-[#15803D]" />
          </div>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {avgMargin}%
          </p>
          <p className="mt-1 text-sm text-slate-700">
            Total untung panen: {formatIdr(totalProfit)}
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <div className="flex items-center justify-between text-slate-700 text-sm font-medium">
            <span>Harga Balik Modal TBS</span>
            <Scale className="w-5 h-5 text-[#C2410C]" />
          </div>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {formatIdr(breakEvenPrice)} / kg
          </p>
          <p className="mt-1 text-sm text-slate-700">
            Batas minimal harga jual sawit agar tidak rugi
          </p>
        </div>

        <div className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
          <div className="flex items-center justify-between text-slate-700 text-sm font-medium">
            <span>Total Berat Panen Tercatat</span>
            <Layers className="w-5 h-5 text-[#15803D]" />
          </div>
          <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#11221B]">
            {formatNumber(totalTbs / 1000, 2)} Ton
          </p>
          <p className="mt-1 text-sm text-slate-700 font-mono tabular-nums">
            {formatNumber(totalTbs)} kg dari {filteredHarvests.length} kali panen
          </p>
        </div>
      </div>

      {/* Harvest Profit Trend Chart (Latest 10 Filtered Harvests) */}
      {harvestTrendSeries.length > 0 && (
        <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-semibold text-[#11221B]">
                Grafik Untung Bersih per Kali Panen TBS
              </h3>
              <p className="text-sm text-slate-700 mt-0.5">
                Menampilkan {harvestTrendSeries.length} panen terakhir (hijau = hasil jual, gelap = untung bersih)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs sm:text-sm text-slate-700 font-medium">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-[#15803D]" />
                Hasil Jual
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-[#11221B]" />
                Untung Bersih
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <svg
              viewBox="0 0 720 220"
              className="w-full min-w-[520px] h-auto select-none"
              role="img"
              aria-label="Grafik tren untung bersih per kali panen TBS"
            >
              {[0, 0.5, 1].map((ratio) => {
                const y = 18 + 150 * (1 - ratio);
                const val = Math.round(trendMax * ratio);
                return (
                  <g key={ratio}>
                    <line
                      x1={56}
                      y1={y}
                      x2={706}
                      y2={y}
                      stroke={ratio === 0 ? '#CBD5E1' : '#E2E6DF'}
                      strokeDasharray={ratio === 0 ? undefined : '4 4'}
                    />
                    <text
                      x={48}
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

              {harvestTrendSeries.map((h, idx) => {
                const slot = (706 - 56) / harvestTrendSeries.length;
                const xCenter = 56 + slot * idx + slot / 2;
                const barW = Math.min(18, Math.max(9, Math.floor((slot - 12) / 2)));
                const revH = h.netRevenue > 0 ? Math.max(4, Math.round((h.netRevenue / trendMax) * 150)) : 0;
                const profitH = h.estimatedProfit !== 0 ? Math.max(4, Math.round((Math.abs(h.estimatedProfit) / trendMax) * 150)) : 0;
                const isSelected = activeHarvestDetail?.txId === h.txId;
                return (
                  <g
                    key={h.txId}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedHarvestId(h.txId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedHarvestId(h.txId);
                      }
                    }}
                    className="cursor-pointer"
                    aria-label={`Panen ${h.dateIso} ${h.blockName}: Hasil ${formatIdr(h.netRevenue)}, Untung ${formatIdr(h.estimatedProfit)}`}
                  >
                    <rect
                      x={56 + slot * idx + 3}
                      y={14}
                      width={Math.max(12, slot - 6)}
                      height={160}
                      rx={8}
                      fill={isSelected ? '#ECFDF5' : 'transparent'}
                      stroke={isSelected ? '#15803D' : 'transparent'}
                      strokeWidth={isSelected ? 1.5 : 0}
                    />
                    {revH > 0 && (
                      <rect
                        x={xCenter - barW - 2}
                        y={18 + 150 - revH}
                        width={barW}
                        height={revH}
                        rx={3}
                        fill="#15803D"
                      >
                        <title>{`${h.dateIso} · ${h.blockName}: Hasil ${formatIdr(h.netRevenue)}`}</title>
                      </rect>
                    )}
                    {profitH > 0 && (
                      <rect
                        x={xCenter + 2}
                        y={18 + 150 - profitH}
                        width={barW}
                        height={profitH}
                        rx={3}
                        fill={h.estimatedProfit >= 0 ? '#11221B' : '#B91C1C'}
                      >
                        <title>{`${h.dateIso} · Untung Bersih ${formatIdr(h.estimatedProfit)} (${h.marginPct}%)`}</title>
                      </rect>
                    )}
                    <text
                      x={xCenter}
                      y={192}
                      textAnchor="middle"
                      fill={isSelected ? '#15803D' : '#334155'}
                      fontWeight={isSelected ? 700 : 400}
                      fontSize="11"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {h.dateIso.slice(5)}
                    </text>
                    <text
                      x={xCenter}
                      y={208}
                      textAnchor="middle"
                      fill="#15803D"
                      fontSize="10"
                      fontWeight={600}
                    >
                      {h.marginPct}%
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {activeHarvestDetail && (
            <div
              data-testid="harvest-chart-callout"
              className="p-3.5 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] grid grid-cols-2 sm:grid-cols-5 gap-3 text-sm"
            >
              <div>
                <p className="text-xs text-slate-600">Panen Dipilih</p>
                <p className="font-bold text-[#11221B] font-mono tabular-nums">{activeHarvestDetail.dateIso}</p>
                <p className="text-xs text-slate-700 truncate">{activeHarvestDetail.blockName}</p>
              </div>
              <div>
                <p className="text-xs text-slate-600">Berat Timbang</p>
                <p className="font-bold font-mono tabular-nums text-[#11221B]">
                  {formatNumber(activeHarvestDetail.tbsWeightKg)} kg
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-600">Hasil Bersih</p>
                <p className="font-bold font-mono tabular-nums text-[#15803D]">
                  {formatIdr(activeHarvestDetail.netRevenue)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-600">Beban Biaya Blok</p>
                <p className="font-bold font-mono tabular-nums text-[#C2410C]">
                  {formatIdr(activeHarvestDetail.allocatedCost)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-600">Untung Panen</p>
                <p className="font-bold font-mono tabular-nums text-[#11221B]">
                  {formatIdr(activeHarvestDetail.estimatedProfit)} ({activeHarvestDetail.marginPct}%)
                </p>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Block Comparison + Chart */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-[#11221B]">
              Perbandingan Hasil per Blok Kebun
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Berat panen per hektar dan untung bersih masing-masing blok kebun
            </p>
          </div>
          {onCreateBlock && (
            <button
              type="button"
              onClick={() => setShowAddBlock((prev) => !prev)}
              className="h-11 px-4 rounded-xl border border-[#E2E6DF] hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4 text-[#15803D]" />
              {showAddBlock ? 'Tutup Form' : 'Tambah Blok Kebun'}
            </button>
          )}
        </div>

        {showAddBlock && onCreateBlock && (
          <form
            onSubmit={handleAddBlock}
            className="mt-4 pt-4 border-t border-[#E2E6DF] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label htmlFor="new-blk-name" className="block text-sm font-semibold text-[#11221B] mb-1">
                Nama Blok
              </label>
              <input
                id="new-blk-name"
                type="text"
                value={blockName}
                onChange={(e) => setBlockName(e.target.value)}
                placeholder="Blok C3 · Plasma"
                required
                className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm"
              />
            </div>
            <div>
              <label htmlFor="new-blk-ha" className="block text-sm font-semibold text-[#11221B] mb-1">
                Luas (Ha)
              </label>
              <input
                id="new-blk-ha"
                type="number"
                step="0.1"
                min="0.1"
                value={hectares}
                onChange={(e) => setHectares(e.target.value)}
                required
                className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="new-blk-soil" className="block text-sm font-semibold text-[#11221B] mb-1">
                Lahan & Tahun Tanam
              </label>
              <div className="flex gap-2">
                <select
                  id="new-blk-soil"
                  value={soilType}
                  onChange={(e) => setSoilType(e.target.value as 'Mineral' | 'Gambut' | 'Bukit')}
                  className="h-11 px-2.5 rounded-xl border border-[#E2E6DF] text-sm bg-white"
                >
                  <option value="Mineral">Mineral</option>
                  <option value="Gambut">Gambut</option>
                  <option value="Bukit">Bukit</option>
                </select>
                <input
                  type="number"
                  min={1970}
                  max={2035}
                  aria-label="Tahun tanam sawit"
                  value={plantingYear}
                  onChange={(e) => setPlantingYear(e.target.value)}
                  className="w-24 h-11 px-2.5 rounded-xl border border-[#E2E6DF] text-sm font-mono"
                />
              </div>
            </div>
            <div>
              <label htmlFor="new-blk-variety" className="block text-sm font-semibold text-[#11221B] mb-1">
                Jenis Bibit Sawit
              </label>
              <select
                id="new-blk-variety"
                value={variety}
                onChange={(e) => setVariety(e.target.value)}
                className="w-full h-11 px-2.5 rounded-xl border border-[#E2E6DF] text-sm bg-white"
              >
                {PALM_VARIETY_GROUPS.map((group) => (
                  <optgroup key={group.producer} label={group.producer}>
                    {group.varieties.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={isSavingBlock}
              className="h-11 px-4 rounded-xl bg-[#15803D] text-white text-sm font-semibold"
            >
              {isSavingBlock ? 'Menyimpan...' : 'Simpan Blok'}
            </button>
            {blockError && (
              <p role="alert" className="sm:col-span-2 lg:col-span-5 text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                {blockError}
              </p>
            )}
          </form>
        )}

        {blockSummaries.length === 0 ? (
          <p className="py-8 text-center text-base text-slate-600">
            Belum ada data blok kebun.
          </p>
        ) : (
          <div className="mt-4 pt-4 border-t border-[#E2E6DF] grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {blockSummaries.map((blk) => {
              const revPct = blk.totalRevenue > 0 ? Math.max(4, Math.round((blk.totalRevenue / blockMax) * 100)) : 0;
              const costPct = blk.totalDirectCost > 0 ? Math.max(4, Math.round((blk.totalDirectCost / blockMax) * 100)) : 0;
              return (
                <div key={blk.blockId} className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-base font-bold text-[#11221B]">{blk.blockName}</p>
                    <span className="text-sm font-mono tabular-nums text-slate-700">
                      {blk.hectares} Ha
                    </span>
                  </div>

                  {/* Visual Comparison Bars per Block */}
                  <div className="space-y-1.5">
                    <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                      {revPct > 0 && (
                        <div className="h-full rounded-full bg-[#15803D]" style={{ width: `${revPct}%` }} />
                      )}
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                      {costPct > 0 && (
                        <div className="h-full rounded-full bg-[#C2410C]" style={{ width: `${costPct}%` }} />
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5 text-sm">
                    <div className="flex justify-between">
                      <span className="text-slate-700">Hasil Panen</span>
                      <span className="font-mono tabular-nums font-semibold text-[#11221B]">
                        {formatNumber(blk.totalTbsKg)} kg ({blk.yieldTonPerHa} T/Ha)
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-700">Uang Masuk</span>
                      <span className="font-mono tabular-nums text-[#15803D]">
                        {formatIdr(blk.totalRevenue)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-700">Biaya Langsung</span>
                      <span className="font-mono tabular-nums text-[#C2410C]">
                        {formatIdr(blk.totalDirectCost)}
                      </span>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-[#E2E6DF] flex items-center justify-between">
                    <span className="text-sm font-medium text-slate-700">Untung Bersih Blok</span>
                    <span className="text-base font-bold font-mono tabular-nums text-[#11221B]">
                      {formatIdr(blk.netProfit)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Per-Harvest Table (Paginated) */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-lg font-semibold text-[#11221B]">
              Rincian Untung per Kali Panen TBS
            </h3>
            <p className="text-sm text-slate-700 mt-0.5">
              Biaya kebun langsung dibebankan ke blok kebun terkait pada bulan yang sama
            </p>
          </div>
          {filteredHarvests.length > 0 && (
            <span className="text-sm font-mono tabular-nums text-slate-700">
              {paginatedHarvests.startIndex}–{paginatedHarvests.endIndex} dari {paginatedHarvests.totalItems} panen
            </span>
          )}
        </div>

        {filteredHarvests.length === 0 ? (
          <p className="py-8 text-center text-base text-slate-600">
            Belum ada catatan panen TBS yang sesuai filter ini.
          </p>
        ) : (
          <>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E2E6DF] text-sm text-slate-700">
                    <th className="py-2.5 pr-3 font-semibold">Tanggal</th>
                    <th className="py-2.5 pr-3 font-semibold">Blok Kebun</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Berat (kg)</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Harga/kg</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Hasil Bersih</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Bagian Biaya</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Untung Panen</th>
                    <th className="py-2.5 font-semibold text-right">Untung %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E6DF] text-sm">
                  {paginatedHarvests.items.map((h) => (
                    <tr key={h.txId} className="hover:bg-[#F7F8F5]/70">
                      <td className="py-3.5 pr-3 font-mono text-sm tabular-nums text-slate-700 whitespace-nowrap">
                        {h.dateIso}
                      </td>
                      <td className="py-3.5 pr-3 font-semibold text-[#11221B]">{h.blockName}</td>
                      <td className="py-3.5 pr-3 text-right font-mono tabular-nums">
                        {formatNumber(h.tbsWeightKg)}
                      </td>
                      <td className="py-3.5 pr-3 text-right font-mono tabular-nums text-slate-700">
                        {formatIdr(h.pricePerKg)}
                      </td>
                      <td className="py-3.5 pr-3 text-right font-mono tabular-nums text-[#15803D]">
                        {formatIdr(h.netRevenue)}
                      </td>
                      <td className="py-3.5 pr-3 text-right font-mono tabular-nums text-[#C2410C]">
                        {formatIdr(h.allocatedCost)}
                      </td>
                      <td className="py-3.5 pr-3 text-right font-mono font-bold tabular-nums text-[#11221B]">
                        {formatIdr(h.estimatedProfit)}
                      </td>
                      <td className="py-3.5 text-right font-mono text-sm tabular-nums font-bold text-[#15803D]">
                        {h.marginPct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {paginatedHarvests.totalPages > 1 && (
              <div className="mt-4 pt-4 border-t border-[#E2E6DF] flex items-center justify-between gap-3">
                <span className="text-sm text-slate-700 font-mono tabular-nums">
                  Halaman {paginatedHarvests.currentPage} dari {paginatedHarvests.totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={paginatedHarvests.currentPage <= 1}
                    onClick={() => setHarvestPage((p) => Math.max(1, p - 1))}
                    className="h-10 px-4 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 disabled:opacity-40 text-sm font-semibold text-[#11221B]"
                  >
                    Sebelumnya
                  </button>
                  <button
                    type="button"
                    disabled={paginatedHarvests.currentPage >= paginatedHarvests.totalPages}
                    onClick={() =>
                      setHarvestPage((p) => Math.min(paginatedHarvests.totalPages, p + 1))
                    }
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
