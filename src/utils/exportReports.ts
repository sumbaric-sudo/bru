import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import writeXlsxFile, { type Row, type Sheet } from 'write-excel-file/browser';
import type {
  CoopAssetItem,
  CoopMemberSummary,
  DecryptedTransaction,
  MonthlyFinancialReport,
} from '../types/plantation';
import { formatIdr, formatNumber } from './calculations';
import {
  resolveCommitteeRole,
  sortMembersByCommitteeAndName,
  summarizeAssetConditions,
  summarizeCommitteeStructure,
  summarizeCoopAssets,
} from './coopAssets';
import { DEFAULT_COOP_NAME, DEFAULT_MONTHLY_DUES_IDR } from './seedData';

export interface CommitteeSignatories {
  ketuaName: string;
  bendaharaName: string;
}

export function triggerSafeBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function safeSpreadsheetText(value: string | number | undefined | null): string {
  const raw = String(value ?? '');
  return /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
}

function xlsxHeaderCell(label: string) {
  return {
    value: label,
    type: String,
    fontWeight: 'bold' as const,
    backgroundColor: '#11221B',
    textColor: '#FFFFFF',
    align: 'left' as const,
  };
}

function xlsxTextCell(value: string | number | undefined | null, bold = false) {
  return {
    value: safeSpreadsheetText(value),
    type: String,
    ...(bold ? { fontWeight: 'bold' as const } : {}),
  };
}

function xlsxIntCell(value: number, bold = false) {
  const num = Number.isFinite(value) ? Math.round(value) : 0;
  return {
    value: num,
    type: Number,
    format: '#,##0',
    ...(bold ? { fontWeight: 'bold' as const } : {}),
  };
}

function xlsxCurrencyCell(value: number, bold = false) {
  const num = Number.isFinite(value) ? Math.round(value) : 0;
  return {
    value: num,
    type: Number,
    format: '"Rp "#,##0',
    ...(bold ? { fontWeight: 'bold' as const } : {}),
  };
}

function sanitizeFileSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'laporan';
}

function drawPdfHeader(params: {
  doc: jsPDF;
  subtitle: string;
  title: string;
  metaLines: string[];
}): number {
  const { doc, subtitle, title, metaLines } = params;
  const pageW = doc.internal.pageSize.getWidth();
  const printedDate = new Date().toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(21, 128, 61);
  doc.text(subtitle.toUpperCase(), 14, 15);

  doc.setFontSize(15);
  doc.setTextColor(17, 34, 27);
  doc.text(DEFAULT_COOP_NAME.toUpperCase(), 14, 22);

  doc.setFontSize(11);
  doc.text(title, 14, 28.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Dicetak: ${printedDate}`, pageW - 14, 15, { align: 'right' });
  doc.text('Dokumen Resmi · SawitKas', pageW - 14, 20, { align: 'right' });

  let y = 34;
  for (const line of metaLines) {
    doc.text(line, 14, y);
    y += 4.6;
  }

  doc.setDrawColor(17, 34, 27);
  doc.setLineWidth(0.5);
  doc.line(14, y + 1, pageW - 14, y + 1);
  return y + 6;
}

function drawPdfSignatures(params: {
  doc: jsPDF;
  startY: number;
  signatories: CommitteeSignatories;
  farmerName?: string;
}): void {
  const { doc, signatories, farmerName } = params;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  let y = params.startY + 10;
  if (y > pageH - 52) {
    doc.addPage();
    y = 24;
  }

  const cityDate = `Torgamba, ${new Date().toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  })}`;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 34, 27);
  doc.text(cityDate, pageW - 14, y, { align: 'right' });
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('Mengetahui,', pageW / 2, y, { align: 'center' });
  y += 7;

  const columns: Array<{ title: string; subtitle: string; name: string; x: number }> = farmerName
    ? [
        {
          title: 'Petani / Anggota Kebun,',
          subtitle: 'Pemilik Catatan',
          name: farmerName,
          x: 42,
        },
        {
          title: 'Bendahara Koperasi,',
          subtitle: DEFAULT_COOP_NAME,
          name: signatories.bendaharaName,
          x: pageW / 2,
        },
        {
          title: 'Ketua Koperasi,',
          subtitle: DEFAULT_COOP_NAME,
          name: signatories.ketuaName,
          x: pageW - 42,
        },
      ]
    : [
        {
          title: 'Bendahara Koperasi,',
          subtitle: DEFAULT_COOP_NAME,
          name: signatories.bendaharaName,
          x: pageW * 0.28,
        },
        {
          title: 'Ketua Koperasi,',
          subtitle: DEFAULT_COOP_NAME,
          name: signatories.ketuaName,
          x: pageW * 0.72,
        },
      ];

  for (const col of columns) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(17, 34, 27);
    doc.text(col.title, col.x, y, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(col.subtitle, col.x, y + 4.3, { align: 'center' });

    const lineY = y + 23;
    doc.setDrawColor(17, 34, 27);
    doc.setLineWidth(0.35);
    doc.line(col.x - 24, lineY, col.x + 24, lineY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(17, 34, 27);
    doc.text(col.name, col.x, lineY + 4.8, { align: 'center' });
  }
}

export async function exportFarmerReportXlsx(params: {
  report: MonthlyFinancialReport;
  transactions: DecryptedTransaction[];
  viewerDisplayName: string;
  signatories: CommitteeSignatories;
}): Promise<void> {
  const { report, transactions, viewerDisplayName, signatories } = params;
  const monthTxs = transactions
    .filter((t) => t.monthKey === report.monthKey)
    .sort((a, b) => a.payload.dateIso.localeCompare(b.payload.dateIso));

  const summaryData: Row[] = [
    [xlsxTextCell(`Laporan Keuangan Bulanan Kebun Sawit — ${DEFAULT_COOP_NAME}`, true)],
    [xlsxTextCell('Petani / Penanggung Jawab'), xlsxTextCell(viewerDisplayName, true)],
    [xlsxTextCell('Periode Laporan'), xlsxTextCell(report.monthLabel, true)],
    [xlsxTextCell('Diketahui Bendahara'), xlsxTextCell(signatories.bendaharaName)],
    [xlsxTextCell('Diketahui Ketua Koperasi'), xlsxTextCell(signatories.ketuaName)],
    [],
    [xlsxHeaderCell('Indikator Keuangan'), xlsxHeaderCell('Nilai')],
    [xlsxTextCell('Total Uang Masuk Panen TBS'), xlsxCurrencyCell(report.totalIncome, true)],
    [xlsxTextCell('Total Biaya Kebun'), xlsxCurrencyCell(report.totalExpense, true)],
    [xlsxTextCell('Sisa Untung Bersih'), xlsxCurrencyCell(report.netProfit, true)],
    [xlsxTextCell('Total Berat Panen TBS (kg)'), xlsxIntCell(report.totalTbsKg)],
    [xlsxTextCell('Harga Rata-rata TBS (Rp/kg)'), xlsxCurrencyCell(report.avgPricePerKg)],
    [xlsxTextCell('Biaya Modal Produksi (Rp/kg)'), xlsxCurrencyCell(report.costPerKgTbs)],
    [xlsxTextCell('Margin Keuntungan (%)'), xlsxTextCell(`${report.profitMarginPct}%`)],
    [],
    [
      xlsxHeaderCell('Kategori Pengeluaran'),
      xlsxHeaderCell('Total Biaya (Rp)'),
      xlsxHeaderCell('Porsi (%)'),
    ],
    ...report.expenseBreakdown.map((item) => [
      xlsxTextCell(item.category),
      xlsxCurrencyCell(item.amount),
      xlsxTextCell(`${item.percentage}%`),
    ]),
  ];

  const ledgerData: Row[] = [
    [
      xlsxHeaderCell('Tanggal'),
      xlsxHeaderCell('Jenis'),
      xlsxHeaderCell('Kategori'),
      xlsxHeaderCell('Produk / Barang'),
      xlsxHeaderCell('Blok Kebun'),
      xlsxHeaderCell('Berat TBS (kg)'),
      xlsxHeaderCell('Harga/kg (Rp)'),
      xlsxHeaderCell('Nominal Bersih (Rp)'),
      xlsxHeaderCell('Mitra / Penerima'),
      xlsxHeaderCell('Status Sinkronisasi'),
      xlsxHeaderCell('Catatan'),
    ],
    ...(monthTxs.length > 0
      ? monthTxs.map((tx) => [
          xlsxTextCell(tx.payload.dateIso),
          xlsxTextCell(tx.txType === 'income' ? 'Pemasukan Panen' : 'Pengeluaran Kebun'),
          xlsxTextCell(tx.payload.category),
          xlsxTextCell(tx.payload.productName || ''),
          xlsxTextCell(tx.payload.blockName),
          xlsxIntCell(tx.payload.tbsWeightKg ?? 0),
          xlsxCurrencyCell(tx.payload.pricePerKg ?? 0),
          xlsxCurrencyCell(tx.payload.netAmount),
          xlsxTextCell(tx.payload.counterparty || ''),
          xlsxTextCell(
            tx.syncState === 'synced' ? 'Tersimpan di Koperasi' : 'Menunggu Sinyal'
          ),
          xlsxTextCell(tx.payload.notes || ''),
        ])
      : [[xlsxTextCell('Belum ada transaksi tercatat pada periode ini.')]]),
  ];

  const sheets: Sheet<never>[] = [
    {
      sheet: 'Ringkasan Bulanan',
      data: summaryData,
      columns: [{ width: 34 }, { width: 24 }, { width: 16 }],
    },
    {
      sheet: 'Daftar Transaksi',
      data: ledgerData,
      columns: [
        { width: 13 },
        { width: 20 },
        { width: 24 },
        { width: 28 },
        { width: 24 },
        { width: 15 },
        { width: 16 },
        { width: 19 },
        { width: 26 },
        { width: 22 },
        { width: 32 },
      ],
    },
  ];

  const blob = await writeXlsxFile(sheets).toBlob();
  triggerSafeBlobDownload(blob, `laporan-sawitkas-${report.monthKey}.xlsx`);
}

export function exportFarmerReportPdf(params: {
  report: MonthlyFinancialReport;
  transactions: DecryptedTransaction[];
  viewerDisplayName: string;
  signatories: CommitteeSignatories;
}): void {
  const { report, transactions, viewerDisplayName, signatories } = params;
  const monthTxs = transactions
    .filter((t) => t.monthKey === report.monthKey)
    .sort((a, b) => a.payload.dateIso.localeCompare(b.payload.dateIso));

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const headerBottomY = drawPdfHeader({
    doc,
    subtitle: 'Laporan Keuangan Bulanan Kebun Kelapa Sawit',
    title: `Periode: ${report.monthLabel}`,
    metaLines: [
      `Petani / Penanggung Jawab: ${viewerDisplayName}`,
      `Total Panen: ${formatNumber(report.totalTbsKg)} kg TBS (${report.harvestCount} kali panen) · Rata-rata ${formatIdr(report.avgPricePerKg)}/kg`,
    ],
  });

  autoTable(doc, {
    startY: headerBottomY,
    head: [['Ringkasan Kinerja Bulan Ini', 'Nilai']],
    body: [
      ['Total Uang Masuk (TBS)', formatIdr(report.totalIncome)],
      ['Total Biaya Kebun', formatIdr(report.totalExpense)],
      ['Sisa Untung Bersih', `${formatIdr(report.netProfit)} (Margin ${report.profitMarginPct}%)`],
      ['Hasil & Biaya Modal', `${formatNumber(report.yieldKgPerHa)} kg/Ha · Modal ${formatIdr(report.costPerKgTbs)}/kg`],
    ],
    theme: 'grid',
    headStyles: { fillColor: [17, 34, 27], textColor: 255, fontStyle: 'bold', fontSize: 9 },
    bodyStyles: { fontSize: 9, textColor: [17, 34, 27] },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
  });

  const afterSummaryY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? headerBottomY + 34;

  autoTable(doc, {
    startY: afterSummaryY + 6,
    head: [['Tanggal', 'Jenis & Kategori', 'Blok & Mitra', 'Berat (kg)', 'Nominal Bersih']],
    body:
      monthTxs.length > 0
        ? monthTxs.map((tx) => [
            tx.payload.dateIso,
            `${tx.txType === 'income' ? 'Masuk' : 'Biaya'} · ${tx.payload.category}${
              tx.payload.productName ? ` (${tx.payload.productName})` : ''
            }`,
            `${tx.payload.blockName} (${tx.payload.counterparty || 'Umum'})`,
            tx.payload.tbsWeightKg ? formatNumber(tx.payload.tbsWeightKg) : '0',
            `${tx.txType === 'income' ? '+' : '-'}${formatIdr(tx.payload.netAmount)}`,
          ])
        : [['Belum ada transaksi pada bulan ini.', '', '', '', 'Rp 0']],
    theme: 'striped',
    headStyles: { fillColor: [21, 128, 61], textColor: 255, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.2, textColor: [17, 34, 27] },
    columnStyles: {
      3: { halign: 'right' },
      4: { halign: 'right', fontStyle: 'bold' },
    },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? afterSummaryY + 40;
  drawPdfSignatures({
    doc,
    startY: finalY,
    signatories,
    farmerName: viewerDisplayName,
  });

  const blob = doc.output('blob');
  triggerSafeBlobDownload(blob, `laporan-resmi-sawitkas-${report.monthKey}.pdf`);
}

export async function exportCoopOversightXlsx(params: {
  periodLabel: string;
  members: CoopMemberSummary[];
  transactions: DecryptedTransaction[];
  signatories: CommitteeSignatories;
}): Promise<void> {
  const { periodLabel, members, transactions, signatories } = params;
  const activeMembers = sortMembersByCommitteeAndName(
    members.filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
  );

  const memberSheetData: Row[] = [
    [xlsxTextCell(`Rekap Keuangan Anggota Koperasi — ${DEFAULT_COOP_NAME}`, true)],
    [xlsxTextCell('Periode Filter'), xlsxTextCell(periodLabel, true)],
    [xlsxTextCell('Diketahui Bendahara'), xlsxTextCell(signatories.bendaharaName)],
    [xlsxTextCell('Diketahui Ketua Koperasi'), xlsxTextCell(signatories.ketuaName)],
    [],
    [
      xlsxHeaderCell('Kode'),
      xlsxHeaderCell('Nama Petani'),
      xlsxHeaderCell('Jabatan'),
      xlsxHeaderCell('Status Akses'),
      xlsxHeaderCell('Luas (Ha)'),
      xlsxHeaderCell('Total TBS (kg)'),
      xlsxHeaderCell('Uang Masuk (Rp)'),
      xlsxHeaderCell('Biaya Kebun (Rp)'),
      xlsxHeaderCell('Untung Bersih (Rp)'),
    ],
    ...activeMembers.map((m) => {
      const mTx = transactions.filter((t) => t.memberId === m.uid);
      const income = mTx
        .filter((t) => t.txType === 'income')
        .reduce((s, t) => s + t.payload.netAmount, 0);
      const expense = mTx
        .filter((t) => t.txType === 'expense')
        .reduce((s, t) => s + t.payload.netAmount, 0);
      const tbsKg = mTx
        .filter((t) => t.txType === 'income')
        .reduce((s, t) => s + (t.payload.tbsWeightKg || 0), 0);
      return [
        xlsxTextCell(m.memberCode),
        xlsxTextCell(m.displayName),
        xlsxTextCell(resolveCommitteeRole(m)),
        xlsxTextCell(m.accessFrozen ? 'Dibekukan' : 'Aktif'),
        { value: Math.round((Number(m.totalHectares) || 0) * 100) / 100, type: Number },
        xlsxIntCell(tbsKg),
        xlsxCurrencyCell(income),
        xlsxCurrencyCell(expense),
        xlsxCurrencyCell(income - expense, true),
      ];
    }),
  ];

  const txSheetData: Row[] = [
    [
      xlsxHeaderCell('Tanggal'),
      xlsxHeaderCell('Petani'),
      xlsxHeaderCell('Kode'),
      xlsxHeaderCell('Jenis'),
      xlsxHeaderCell('Kategori'),
      xlsxHeaderCell('Produk / Barang'),
      xlsxHeaderCell('Blok Kebun'),
      xlsxHeaderCell('Berat TBS (kg)'),
      xlsxHeaderCell('Nominal Bersih (Rp)'),
      xlsxHeaderCell('Mitra'),
    ],
    ...[...transactions]
      .sort((a, b) => b.payload.dateIso.localeCompare(a.payload.dateIso))
      .map((tx) => [
        xlsxTextCell(tx.payload.dateIso),
        xlsxTextCell(tx.memberName),
        xlsxTextCell(tx.memberCode),
        xlsxTextCell(tx.txType === 'income' ? 'Pemasukan TBS' : 'Biaya Kebun'),
        xlsxTextCell(tx.payload.category),
        xlsxTextCell(tx.payload.productName || ''),
        xlsxTextCell(tx.payload.blockName),
        xlsxIntCell(tx.payload.tbsWeightKg ?? 0),
        xlsxCurrencyCell(tx.payload.netAmount),
        xlsxTextCell(tx.payload.counterparty || ''),
      ]),
  ];

  const sheets: Sheet<never>[] = [
    {
      sheet: 'Rekap Anggota',
      data: memberSheetData,
      columns: [
        { width: 12 },
        { width: 28 },
        { width: 16 },
        { width: 14 },
        { width: 12 },
        { width: 15 },
        { width: 18 },
        { width: 18 },
        { width: 19 },
      ],
    },
    {
      sheet: 'Semua Transaksi',
      data: txSheetData,
      columns: [
        { width: 13 },
        { width: 24 },
        { width: 12 },
        { width: 16 },
        { width: 22 },
        { width: 28 },
        { width: 22 },
        { width: 14 },
        { width: 18 },
        { width: 24 },
      ],
    },
  ];

  const blob = await writeXlsxFile(sheets).toBlob();
  triggerSafeBlobDownload(blob, `rekap-koperasi-${sanitizeFileSlug(periodLabel)}.xlsx`);
}

export function exportCoopOversightPdf(params: {
  periodLabel: string;
  members: CoopMemberSummary[];
  transactions: DecryptedTransaction[];
  signatories: CommitteeSignatories;
}): void {
  const { periodLabel, members, transactions, signatories } = params;
  const activeMembers = sortMembersByCommitteeAndName(
    members.filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
  );

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const totalIncome = transactions
    .filter((t) => t.txType === 'income')
    .reduce((s, t) => s + t.payload.netAmount, 0);
  const totalExpense = transactions
    .filter((t) => t.txType === 'expense')
    .reduce((s, t) => s + t.payload.netAmount, 0);
  const totalTbs = transactions
    .filter((t) => t.txType === 'income')
    .reduce((s, t) => s + (t.payload.tbsWeightKg || 0), 0);

  const headerBottomY = drawPdfHeader({
    doc,
    subtitle: 'Laporan Rekapitulasi Pengurus Koperasi',
    title: `Periode: ${periodLabel}`,
    metaLines: [
      `Anggota Aktif: ${activeMembers.length} petani · Total TBS: ${formatNumber(totalTbs)} kg`,
      `Uang Masuk: ${formatIdr(totalIncome)} · Biaya Kebun: ${formatIdr(totalExpense)} · Untung Bersih: ${formatIdr(totalIncome - totalExpense)}`,
    ],
  });

  autoTable(doc, {
    startY: headerBottomY,
    head: [['Kode · Nama', 'Jabatan', 'Status', 'TBS (kg)', 'Masuk (Rp)', 'Untung (Rp)']],
    body: activeMembers.map((m) => {
      const mTx = transactions.filter((t) => t.memberId === m.uid);
      const income = mTx
        .filter((t) => t.txType === 'income')
        .reduce((s, t) => s + t.payload.netAmount, 0);
      const expense = mTx
        .filter((t) => t.txType === 'expense')
        .reduce((s, t) => s + t.payload.netAmount, 0);
      const tbs = mTx
        .filter((t) => t.txType === 'income')
        .reduce((s, t) => s + (t.payload.tbsWeightKg || 0), 0);
      return [
        `${m.memberCode} · ${m.displayName}`,
        resolveCommitteeRole(m),
        m.accessFrozen ? 'Dibekukan' : 'Aktif',
        formatNumber(tbs),
        formatIdr(income),
        formatIdr(income - expense),
      ];
    }),
    theme: 'striped',
    headStyles: { fillColor: [17, 34, 27], textColor: 255, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.2, textColor: [17, 34, 27] },
    columnStyles: {
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right', fontStyle: 'bold' },
    },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? headerBottomY + 40;
  drawPdfSignatures({ doc, startY: finalY, signatories });

  const blob = doc.output('blob');
  triggerSafeBlobDownload(blob, `laporan-pengurus-sawitkas-${sanitizeFileSlug(periodLabel)}.pdf`);
}

export async function exportCoopAssetsXlsx(params: {
  members: CoopMemberSummary[];
  assets: CoopAssetItem[];
  signatories: CommitteeSignatories;
}): Promise<void> {
  const { members, assets, signatories } = params;
  const sortedMembers = sortMembersByCommitteeAndName(
    members.filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
  );
  const summary = summarizeCoopAssets(assets, sortedMembers);

  const memberDuesSheet: Row[] = [
    [xlsxTextCell(`Daftar Anggota, Pengurus & Iuran Bulanan — ${DEFAULT_COOP_NAME}`, true)],
    [xlsxTextCell('Bendahara Koperasi'), xlsxTextCell(signatories.bendaharaName, true)],
    [xlsxTextCell('Ketua Koperasi'), xlsxTextCell(signatories.ketuaName, true)],
    [
      xlsxTextCell('Total Nilai Aset Koperasi'),
      xlsxCurrencyCell(summary.totalAssetValue, true),
    ],
    [
      xlsxTextCell('Anggota Dibekukan (AD/ART)'),
      xlsxIntCell(summary.frozenMemberCount, true),
    ],
    [],
    [
      xlsxHeaderCell('Kode'),
      xlsxHeaderCell('Nama Lengkap'),
      xlsxHeaderCell('Jabatan Pengurus'),
      xlsxHeaderCell('Iuran/Bulan (Rp)'),
      xlsxHeaderCell('Tunggakan (Bln)'),
      xlsxHeaderCell('Total Tunggakan (Rp)'),
      xlsxHeaderCell('Terakhir Bayar'),
      xlsxHeaderCell('Status Akses Aplikasi'),
    ],
    ...sortedMembers.map((m) => {
      const dues = Number(m.monthlyDuesAmount ?? DEFAULT_MONTHLY_DUES_IDR) || 0;
      const unpaid = Math.max(0, Number(m.unpaidDuesMonths) || 0);
      return [
        xlsxTextCell(m.memberCode),
        xlsxTextCell(m.displayName),
        xlsxTextCell(resolveCommitteeRole(m)),
        xlsxCurrencyCell(dues),
        xlsxIntCell(unpaid),
        xlsxCurrencyCell(dues * unpaid),
        xlsxTextCell(m.lastDuesPaidMonth || 'Belum tercatat'),
        xlsxTextCell(m.accessFrozen ? 'Dibekukan' : 'Aktif'),
      ];
    }),
  ];

  const assetsSheet: Row[] = [
    [
      xlsxHeaderCell('Kategori Aset'),
      xlsxHeaderCell('Nama Aset'),
      xlsxHeaderCell('Sumber / Hibah'),
      xlsxHeaderCell('Jumlah'),
      xlsxHeaderCell('Satuan'),
      xlsxHeaderCell('Tahun'),
      xlsxHeaderCell('Kondisi'),
      xlsxHeaderCell('Nilai Estimasi (Rp)'),
      xlsxHeaderCell('Catatan'),
    ],
    ...(assets.length > 0
      ? assets.map((a) => [
          xlsxTextCell(a.category),
          xlsxTextCell(a.name),
          xlsxTextCell(a.source),
          xlsxIntCell(a.quantity),
          xlsxTextCell(a.unit),
          xlsxIntCell(a.acquiredYear),
          xlsxTextCell(a.condition),
          xlsxCurrencyCell(a.estimatedValue),
          xlsxTextCell(a.notes || ''),
        ])
      : [[xlsxTextCell('Belum ada aset hibah atau aset koperasi yang tercatat.')]]),
  ];

  const committeeSummary = summarizeCommitteeStructure(sortedMembers);
  const conditionSummary = summarizeAssetConditions(assets);

  const governanceAndConditionSheet: Row[] = [
    [xlsxTextCell(`Ringkasan Pengurus & Kesehatan Inventaris — ${DEFAULT_COOP_NAME}`, true)],
    [xlsxTextCell('Potensi Iuran Kas / Bulan'), xlsxCurrencyCell(summary.totalMonthlyDuesExpected, true)],
    [xlsxTextCell('Total Tunggakan Saat Ini'), xlsxCurrencyCell(summary.totalUnpaidDuesAmount, true)],
    [xlsxTextCell('Tingkat Kepatuhan Iuran'), xlsxTextCell(`${summary.duesComplianceRatePct}% (${summary.compliantMemberCount}/${summary.activeMemberCount} anggota)`)],
    [],
    [xlsxHeaderCell('Jabatan Pengurus'), xlsxHeaderCell('Pemegang Amanah'), xlsxHeaderCell('Kode Anggota')],
    ...committeeSummary.offices.map((office) => [
      xlsxTextCell(office.roleTitle, true),
      xlsxTextCell(
        office.holders.length > 0
          ? office.holders.map((h) => h.displayName).join(', ')
          : 'Belum ditunjuk'
      ),
      xlsxTextCell(
        office.holders.length > 0
          ? office.holders.map((h) => h.memberCode).join(', ')
          : '-'
      ),
    ]),
    [],
    [xlsxHeaderCell('Kondisi Inventaris'), xlsxHeaderCell('Jumlah Item'), xlsxHeaderCell('Total Nilai (Rp)'), xlsxHeaderCell('Porsi Nilai')],
    ...conditionSummary.groups.map((grp) => [
      xlsxTextCell(grp.condition, true),
      xlsxIntCell(grp.count),
      xlsxCurrencyCell(grp.value),
      xlsxTextCell(`${grp.valueSharePct}%`),
    ]),
  ];

  const sheets: Sheet<never>[] = [
    {
      sheet: 'Anggota & Iuran',
      data: memberDuesSheet,
      columns: [
        { width: 12 },
        { width: 28 },
        { width: 18 },
        { width: 18 },
        { width: 16 },
        { width: 20 },
        { width: 16 },
        { width: 22 },
      ],
    },
    {
      sheet: 'Aset Hibah & Lainnya',
      data: assetsSheet,
      columns: [
        { width: 16 },
        { width: 32 },
        { width: 28 },
        { width: 10 },
        { width: 12 },
        { width: 10 },
        { width: 16 },
        { width: 20 },
        { width: 32 },
      ],
    },
    {
      sheet: 'Pengurus & Kondisi Aset',
      data: governanceAndConditionSheet,
      columns: [
        { width: 28 },
        { width: 32 },
        { width: 20 },
        { width: 16 },
      ],
    },
  ];

  const blob = await writeXlsxFile(sheets).toBlob();
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerSafeBlobDownload(blob, `aset-iuran-koperasi-${dateTag}.xlsx`);
}

export function exportCoopAssetsPdf(params: {
  members: CoopMemberSummary[];
  assets: CoopAssetItem[];
  signatories: CommitteeSignatories;
}): void {
  const { members, assets, signatories } = params;
  const sortedMembers = sortMembersByCommitteeAndName(
    members.filter((m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected')
  );
  const summary = summarizeCoopAssets(assets, sortedMembers);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const headerBottomY = drawPdfHeader({
    doc,
    subtitle: 'Laporan Aset Koperasi & Iuran Anggota',
    title: 'Daftar Pengurus, Iuran Bulanan, Aset Hibah & Aset Lainnya',
    metaLines: [
      `Total Nilai Aset: ${formatIdr(summary.totalAssetValue)} (Hibah: ${formatIdr(summary.grantAssetValue)} · Lainnya: ${formatIdr(summary.otherAssetValue)})`,
      `Anggota Aktif: ${summary.activeMemberCount} · Akses Dibekukan: ${summary.frozenMemberCount} · Total Tunggakan Iuran: ${formatIdr(summary.totalUnpaidDuesAmount)}`,
    ],
  });

  autoTable(doc, {
    startY: headerBottomY,
    head: [['Kode · Nama', 'Jabatan', 'Iuran/Bln', 'Tunggakan', 'Status Akses']],
    body: sortedMembers.map((m) => {
      const dues = Number(m.monthlyDuesAmount ?? DEFAULT_MONTHLY_DUES_IDR) || 0;
      const unpaid = Math.max(0, Number(m.unpaidDuesMonths) || 0);
      return [
        `${m.memberCode} · ${m.displayName}`,
        resolveCommitteeRole(m),
        formatIdr(dues),
        `${unpaid} bln (${formatIdr(dues * unpaid)})`,
        m.accessFrozen ? 'Dibekukan' : 'Aktif',
      ];
    }),
    theme: 'striped',
    headStyles: { fillColor: [17, 34, 27], textColor: 255, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.2, textColor: [17, 34, 27] },
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right' },
    },
  });

  const afterMembersY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? headerBottomY + 40;

  autoTable(doc, {
    startY: afterMembersY + 7,
    head: [['Kategori', 'Nama Aset', 'Sumber / Hibah', 'Jml', 'Kondisi', 'Nilai Estimasi']],
    body:
      assets.length > 0
        ? assets.map((a) => [
            a.category,
            a.name,
            a.source,
            `${a.quantity} ${a.unit}`,
            a.condition,
            formatIdr(a.estimatedValue),
          ])
        : [['Belum ada data aset hibah atau aset koperasi tercatat.', '', '', '', '', 'Rp 0']],
    theme: 'grid',
    headStyles: { fillColor: [21, 128, 61], textColor: 255, fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8.2, textColor: [17, 34, 27] },
    columnStyles: {
      5: { halign: 'right', fontStyle: 'bold' },
    },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? afterMembersY + 40;
  drawPdfSignatures({ doc, startY: finalY, signatories });

  const blob = doc.output('blob');
  const dateTag = new Date().toISOString().slice(0, 10);
  triggerSafeBlobDownload(blob, `laporan-aset-koperasi-${dateTag}.pdf`);
}
