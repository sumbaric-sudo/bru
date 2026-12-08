import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Lock,
  Receipt,
  Sprout,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  DecryptedTransaction,
  ExpenseCategory,
  HarvestBlock,
  IncomeCategory,
  PlantationTransactionPayload,
  TransactionType,
} from '../types/plantation';
import {
  calculateHarvestNet,
  checkTransactionSanityWarnings,
  formatDigitsWithDots,
  formatIdr,
  parseDigitsOnly,
  validateTransactionInput,
} from '../utils/calculations';

interface TransactionModalProps {
  isOpen: boolean;
  isOnline: boolean;
  blocks: HarvestBlock[];
  editingTransaction?: DecryptedTransaction | null;
  onClose: () => void;
  onSubmit: (
    txType: TransactionType,
    payload: PlantationTransactionPayload,
    editingTx?: DecryptedTransaction | null
  ) => Promise<void>;
}

const INCOME_CATEGORIES: IncomeCategory[] = [
  'Penjualan TBS PKS',
  'Penjualan TBS Pengepul',
  'Brondolan',
  'Koperasi MHS',
];

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Pupuk & Nutrisi',
  'Upah Panen & Muat',
  'Herbisida & Perawatan',
  'Transport & Solar',
  'Peralatan & Lainnya',
];

const PARTNER_PRESETS = ['Koperasi Mentari Harapan Sejahtera'];

const SORTASI_PRESETS = ['0', '3', '3.5', '5'];
const TRANSPORT_PRESETS = ['0', '200000', '350000'];
const EXPENSE_AMOUNT_PRESETS = ['500000', '1000000', '1500000', '2500000'];

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const TransactionModal: React.FC<TransactionModalProps> = ({
  isOpen,
  isOnline,
  blocks,
  editingTransaction,
  onClose,
  onSubmit,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [txType, setTxType] = useState<TransactionType>('income');
  const [dateIso, setDateIso] = useState(() => getLocalTodayIso());
  const [blockId, setBlockId] = useState(blocks[0]?.blockId || '');
  const [incomeCategory, setIncomeCategory] = useState<IncomeCategory>('Penjualan TBS PKS');
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('Pupuk & Nutrisi');

  // Harvest specific inputs (start empty on new transactions to prevent accidental submission of sample numbers)
  const [tbsWeightFormatted, setTbsWeightFormatted] = useState('');
  const [bunchFormatted, setBunchFormatted] = useState('');
  const [priceFormatted, setPriceFormatted] = useState('');
  const [deductionPct, setDeductionPct] = useState('');
  const [transportFormatted, setTransportFormatted] = useState('');

  // Expense specific inputs
  const [expenseFormatted, setExpenseFormatted] = useState('');
  const [itemQuantity, setItemQuantity] = useState('');
  const [workerCount, setWorkerCount] = useState('');

  // Common
  const [counterparty, setCounterparty] = useState('');
  const [notes, setNotes] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Sync state when opening or switching editingTransaction
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    if (editingTransaction) {
      const p = editingTransaction.payload;
      setStep(2);
      setTxType(editingTransaction.txType);
      setDateIso(p.dateIso);
      setBlockId(p.blockId || blocks[0]?.blockId || '');
      if (editingTransaction.txType === 'income') {
        const rawCat = p.category as string;
        setIncomeCategory(
          rawCat === 'Bonus Koperasi'
            ? 'Koperasi MHS'
            : ((p.category as IncomeCategory) || 'Penjualan TBS PKS')
        );
        setTbsWeightFormatted(formatDigitsWithDots(String(p.tbsWeightKg || 0)));
        setBunchFormatted(formatDigitsWithDots(String(p.bunchCount || 0)));
        setPriceFormatted(formatDigitsWithDots(String(p.pricePerKg || 0)));
        setDeductionPct(String(p.deductionPct ?? 0));
        setTransportFormatted(formatDigitsWithDots(String(p.transportDeduction || 0)));
      } else {
        setExpenseCategory((p.category as ExpenseCategory) || 'Pupuk & Nutrisi');
        setExpenseFormatted(formatDigitsWithDots(String(p.netAmount || 0)));
        setItemQuantity(p.itemQuantity || '');
        setWorkerCount(p.workerCount ? String(p.workerCount) : '');
      }
      setCounterparty(p.counterparty || '');
      setNotes(p.notes || '');
    } else {
      setStep(1);
      setTxType('income');
      setDateIso(getLocalTodayIso());
      setBlockId(blocks[0]?.blockId || '');
      setIncomeCategory('Penjualan TBS PKS');
      setExpenseCategory('Pupuk & Nutrisi');
      setTbsWeightFormatted('');
      setBunchFormatted('');
      setPriceFormatted('');
      setDeductionPct('');
      setTransportFormatted('');
      setExpenseFormatted('');
      setItemQuantity('');
      setWorkerCount('');
      setCounterparty('');
      setNotes('');
    }
  }, [isOpen, editingTransaction]);

  useEffect(() => {
    if (!blockId && blocks[0]?.blockId) {
      setBlockId(blocks[0].blockId);
    }
  }, [blockId, blocks]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const selectedBlock = useMemo(
    () =>
      blocks.find((b) => b.blockId === blockId) ??
      (editingTransaction ? undefined : blocks[0]),
    [blocks, blockId, editingTransaction]
  );

  const missingEditingBlock = useMemo(() => {
    if (!editingTransaction?.payload.blockId) return null;
    if (blocks.some((b) => b.blockId === editingTransaction.payload.blockId)) return null;
    return {
      blockId: editingTransaction.payload.blockId,
      name: editingTransaction.payload.blockName || 'Kebun Utama',
    };
  }, [editingTransaction, blocks]);

  const resolvedBlockName =
    selectedBlock?.payload.name ||
    (editingTransaction && blockId === editingTransaction.payload.blockId
      ? editingTransaction.payload.blockName
      : 'Kebun Utama');

  const numericWeight = parseDigitsOnly(tbsWeightFormatted);
  const numericBunches = parseDigitsOnly(bunchFormatted);
  const numericPrice = parseDigitsOnly(priceFormatted);
  const numericTransport = parseDigitsOnly(transportFormatted);
  const numericExpense = parseDigitsOnly(expenseFormatted);

  const harvestCalc = useMemo(() => {
    return calculateHarvestNet({
      tbsWeightKg: numericWeight,
      pricePerKg: numericPrice,
      deductionPct: Number(deductionPct) || 0,
      transportDeduction: numericTransport,
    });
  }, [numericWeight, numericPrice, deductionPct, numericTransport]);

  const sanityWarnings = useMemo(() => {
    return checkTransactionSanityWarnings(txType, {
      tbsWeightKg: numericWeight,
      pricePerKg: numericPrice,
      deductionPct: Number(deductionPct) || 0,
      netAmount: txType === 'income' ? harvestCalc.netAmount : numericExpense,
    });
  }, [txType, numericWeight, numericPrice, deductionPct, harvestCalc.netAmount, numericExpense]);

  if (!isOpen) return null;

  const buildPayload = (): PlantationTransactionPayload => {
    const activeBlock = selectedBlock;
    const resolvedBlockId =
      activeBlock?.blockId ||
      (editingTransaction && blockId === editingTransaction.payload.blockId
        ? editingTransaction.payload.blockId
        : 'blk-default');
    const finalBlockName = activeBlock?.payload.name || resolvedBlockName;
    if (txType === 'income') {
      return {
        dateIso,
        category: incomeCategory,
        blockId: resolvedBlockId,
        blockName: finalBlockName,
        tbsWeightKg: numericWeight,
        bunchCount: numericBunches,
        pricePerKg: numericPrice,
        deductionPct: Number(deductionPct) || 0,
        transportDeduction: numericTransport,
        grossAmount: harvestCalc.grossAmount,
        netAmount: harvestCalc.netAmount,
        counterparty: counterparty.trim(),
        notes: notes.trim(),
      };
    }
    return {
      dateIso,
      category: expenseCategory,
      blockId: resolvedBlockId,
      blockName: finalBlockName,
      itemQuantity: itemQuantity.trim() || undefined,
      workerCount: workerCount ? Number(workerCount) : undefined,
      netAmount: numericExpense,
      counterparty: counterparty.trim(),
      notes: notes.trim(),
    };
  };

  const handleNextFromStep2 = () => {
    setErrorMsg(null);
    const payload = buildPayload();
    const validationError = validateTransactionInput(txType, payload);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }
    setStep(3);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (step === 1) {
      setErrorMsg(null);
      setStep(2);
      return;
    }
    if (step === 2) {
      handleNextFromStep2();
      return;
    }
    setErrorMsg(null);
    const payload = buildPayload();
    const validationError = validateTransactionInput(txType, payload);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit(txType, payload, editingTransaction);
      onClose();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const cleanMsg = rawMsg.trim().startsWith('{')
        ? 'Gagal menyimpan catatan ke server cloud karena izin akses.'
        : rawMsg || 'Gagal menyimpan catatan.';
      setErrorMsg(cleanMsg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
    >
      <div className="w-full sm:max-w-xl bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E6DF] max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E2E6DF] flex items-center justify-between gap-4">
          <div>
            <h2 id="tx-modal-title" className="text-lg font-bold text-[#11221B]">
              {editingTransaction ? 'Ubah Catatan Kebun' : 'Catat Aktivitas Kebun'}
            </h2>
            <p className="text-sm text-slate-700 mt-0.5 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-[#15803D]" />
              <span>Langkah {step} dari 3 · Tersimpan aman & terkunci</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup formulir catatan"
            className="w-11 h-11 rounded-xl border border-[#E2E6DF] flex items-center justify-center text-slate-700 hover:bg-slate-50"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Step Progress Strip */}
        <div className="grid grid-cols-3 gap-2 px-5 pt-3">
          {[
            { num: 1, label: '1. Jenis & Kebun' },
            { num: 2, label: '2. Isi Angka' },
            { num: 3, label: '3. Cek & Simpan' },
          ].map((s) => (
            <button
              key={s.num}
              type="button"
              onClick={() => {
                if (s.num < step) {
                  setErrorMsg(null);
                  setStep(s.num as 1 | 2 | 3);
                } else if (editingTransaction) {
                  if (s.num === 2) {
                    setErrorMsg(null);
                    setStep(2);
                  } else if (s.num === 3) {
                    handleNextFromStep2();
                  }
                }
              }}
              className={`py-2 px-2 rounded-lg text-xs sm:text-sm font-semibold text-center transition ${
                step === s.num
                  ? 'bg-[#11221B] text-white'
                  : step > s.num
                    ? 'bg-emerald-50 text-[#15803D]'
                    : 'bg-[#F2F4EF] text-slate-600'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
          {!isOnline && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm leading-relaxed">
              <WifiOff className="w-5 h-5 shrink-0 mt-0.5" />
              <span>
                HP sedang tanpa sinyal: Catatan tetap tersimpan aman di HP dan
                otomatis terkirim ke koperasi saat sinyal ada kembali.
              </span>
            </div>
          )}

          {/* STEP 1: Choose Type, Date, Block */}
          {step === 1 && (
            <div className="space-y-5">
              <div>
                <p className="text-sm font-semibold text-[#11221B] mb-2.5">
                  Pilih jenis catatan hari ini:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setTxType('income')}
                    className={`p-4 rounded-2xl border-2 text-left transition flex items-start gap-3 ${
                      txType === 'income'
                        ? 'border-[#15803D] bg-emerald-50/60'
                        : 'border-[#E2E6DF] bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="w-11 h-11 rounded-xl bg-[#15803D] text-white flex items-center justify-center shrink-0">
                      <Sprout className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-[#11221B]">
                        Panen Sawit
                      </p>
                      <p className="text-sm text-slate-700 mt-0.5">
                        Uang masuk dari jual buah TBS atau brondolan
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTxType('expense')}
                    className={`p-4 rounded-2xl border-2 text-left transition flex items-start gap-3 ${
                      txType === 'expense'
                        ? 'border-[#C2410C] bg-amber-50/50'
                        : 'border-[#E2E6DF] bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="w-11 h-11 rounded-xl bg-[#C2410C] text-white flex items-center justify-center shrink-0">
                      <Receipt className="w-6 h-6" />
                    </div>
                    <div>
                      <p className="text-base font-bold text-[#11221B]">
                        Biaya Kebun
                      </p>
                      <p className="text-sm text-slate-700 mt-0.5">
                        Uang keluar untuk pupuk, upah panen, racun, solar
                      </p>
                    </div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="tx-date" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Tanggal
                  </label>
                  <input
                    id="tx-date"
                    type="date"
                    value={dateIso}
                    onChange={(e) => setDateIso(e.target.value)}
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="tx-block" className="block text-sm font-semibold text-[#11221B] mb-1.5">
                    Pilih Blok Kebun
                  </label>
                  <select
                    id="tx-block"
                    value={
                      selectedBlock?.blockId ||
                      (missingEditingBlock ? missingEditingBlock.blockId : '') ||
                      (blocks.length === 0 ? 'blk-default' : '')
                    }
                    onChange={(e) => setBlockId(e.target.value)}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
                  >
                    {missingEditingBlock && (
                      <option value={missingEditingBlock.blockId}>
                        {missingEditingBlock.name}
                      </option>
                    )}
                    {blocks.length === 0 && !missingEditingBlock ? (
                      <option value="blk-default">Kebun Utama (Default)</option>
                    ) : (
                      blocks.map((blk) => (
                        <option key={blk.blockId} value={blk.blockId}>
                          {blk.payload.name} ({blk.payload.hectares} Ha)
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                className="w-full h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-base font-bold flex items-center justify-center gap-2 transition"
              >
                Lanjut Isi Angka
                <ArrowRight className="w-5 h-5" />
              </button>
            </div>
          )}

          {/* STEP 2: Enter Numbers with Dot Formatting & Quick Presets */}
          {step === 2 && (
            <div className="space-y-4">
              {txType === 'income' ? (
                <>
                  <div>
                    <p className="text-sm font-semibold text-[#11221B] mb-2">
                      Jual kemana?
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {INCOME_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setIncomeCategory(cat)}
                          className={`min-h-[48px] px-3 py-2 rounded-xl border text-sm font-semibold text-left transition ${
                            incomeCategory === cat
                              ? 'border-[#15803D] bg-emerald-50 text-[#11221B]'
                              : 'border-[#E2E6DF] bg-white text-slate-700'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="tbs-weight" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Berat Timbang TBS (kg)
                      </label>
                      <input
                        id="tbs-weight"
                        type="text"
                        inputMode="numeric"
                        value={tbsWeightFormatted}
                        onChange={(e) => setTbsWeightFormatted(formatDigitsWithDots(e.target.value))}
                        placeholder="Contoh: 2.500"
                        required
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-lg font-mono font-bold tabular-nums focus:outline-none focus:border-[#15803D]"
                      />
                    </div>

                    <div>
                      <label htmlFor="tbs-price" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Harga per kg (Rp)
                      </label>
                      <input
                        id="tbs-price"
                        type="text"
                        inputMode="numeric"
                        value={priceFormatted}
                        onChange={(e) => setPriceFormatted(formatDigitsWithDots(e.target.value))}
                        placeholder="Contoh: 2.850"
                        required
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-lg font-mono font-bold tabular-nums focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                  </div>

                  {/* Quick Sortasi Presets */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="tbs-sortasi" className="text-sm font-semibold text-[#11221B]">
                        Potongan Sortasi / Air (%)
                      </label>
                      <span className="text-sm font-mono font-semibold text-[#C2410C]">
                        -{formatIdr(harvestCalc.sortasiDeduction)}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 mb-2">
                      {SORTASI_PRESETS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => setDeductionPct(pct)}
                          className={`h-10 px-3.5 rounded-xl border text-sm font-mono font-semibold transition ${
                            deductionPct === pct
                              ? 'bg-[#11221B] text-white border-[#11221B]'
                              : 'bg-white text-slate-700 border-[#E2E6DF]'
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                      <input
                        id="tbs-sortasi"
                        type="number"
                        min="0"
                        max="50"
                        step="0.5"
                        inputMode="decimal"
                        value={deductionPct}
                        onChange={(e) => setDeductionPct(e.target.value)}
                        placeholder="0"
                        aria-label="Persen potongan sortasi"
                        className="w-24 h-10 px-3 rounded-xl border border-[#E2E6DF] text-sm font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Quick Transport Deduction & Bunch count */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="tbs-transport" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Potongan Ongkos Angkut (Rp)
                      </label>
                      <input
                        id="tbs-transport"
                        type="text"
                        inputMode="numeric"
                        value={transportFormatted}
                        onChange={(e) => setTransportFormatted(formatDigitsWithDots(e.target.value))}
                        placeholder="Contoh: 250.000 (atau 0)"
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                      />
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {TRANSPORT_PRESETS.map((val) => (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setTransportFormatted(formatDigitsWithDots(val))}
                            className="px-2.5 py-1.5 rounded-lg border border-[#E2E6DF] text-xs font-mono font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            {val === '0' ? 'Gratis' : formatIdr(Number(val))}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label htmlFor="tbs-bunch" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Jumlah Janjang (jika ada)
                      </label>
                      <input
                        id="tbs-bunch"
                        type="text"
                        inputMode="numeric"
                        value={bunchFormatted}
                        onChange={(e) => setBunchFormatted(formatDigitsWithDots(e.target.value))}
                        placeholder="Contoh: 130"
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                  </div>

                  {/* Live Big Net Preview */}
                  <div className="p-4 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] flex items-center justify-between">
                    <span className="text-sm font-semibold text-[#11221B]">
                      Perkiraan Uang Bersih Diterima:
                    </span>
                    <span className="text-xl font-bold font-mono tabular-nums text-[#15803D]">
                      {formatIdr(harvestCalc.netAmount)}
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <p className="text-sm font-semibold text-[#11221B] mb-2">
                      Untuk keperluan apa?
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {EXPENSE_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setExpenseCategory(cat)}
                          className={`min-h-[48px] px-3.5 py-2 rounded-xl border text-sm font-semibold text-left transition ${
                            expenseCategory === cat
                              ? 'border-[#C2410C] bg-amber-50 text-[#11221B]'
                              : 'border-[#E2E6DF] bg-white text-slate-700'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="expense-amount" className="block text-sm font-semibold text-[#11221B] mb-1">
                      Total Uang Keluar (Rp)
                    </label>
                    <input
                      id="expense-amount"
                      type="text"
                      inputMode="numeric"
                      value={expenseFormatted}
                      onChange={(e) => setExpenseFormatted(formatDigitsWithDots(e.target.value))}
                      placeholder="Contoh: 1.500.000"
                      required
                      className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-lg font-mono font-bold tabular-nums focus:outline-none focus:border-[#15803D]"
                    />
                    <div className="flex flex-wrap gap-2 mt-2">
                      {EXPENSE_AMOUNT_PRESETS.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => setExpenseFormatted(formatDigitsWithDots(amt))}
                          className="h-9 px-3 rounded-lg border border-[#E2E6DF] text-xs font-mono font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          {formatIdr(Number(amt))}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label htmlFor="expense-qty" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Banyaknya Barang atau Lama Kerja (jika ada)
                      </label>
                      <input
                        id="expense-qty"
                        type="text"
                        value={itemQuantity}
                        onChange={(e) => setItemQuantity(e.target.value)}
                        placeholder="Contoh: 5 karung pupuk atau 2 hari"
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                    <div>
                      <label htmlFor="worker-count" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Jumlah Pekerja (jika ada)
                      </label>
                      <input
                        id="worker-count"
                        type="number"
                        min="0"
                        inputMode="numeric"
                        value={workerCount}
                        onChange={(e) => setWorkerCount(e.target.value)}
                        placeholder="Contoh: 3"
                        className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Counterparty with single Koperasi preset + manual typing */}
              <div>
                <label htmlFor="tx-partner" className="block text-sm font-semibold text-[#11221B] mb-1">
                  {txType === 'income'
                    ? 'Nama Pabrik / Pengepul Pembeli'
                    : 'Nama Toko Tani / Mandor / Penerima'}
                </label>
                <input
                  id="tx-partner"
                  type="text"
                  value={counterparty}
                  onChange={(e) => setCounterparty(e.target.value)}
                  placeholder={
                    txType === 'income'
                      ? 'Ketik nama pembeli atau pilih tombol di bawah'
                      : 'Ketik nama toko / mandor atau pilih tombol di bawah'
                  }
                  required
                  className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                />
                <div className="flex flex-wrap gap-2 mt-2">
                  {PARTNER_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCounterparty(preset)}
                      className={`h-9 px-3 rounded-lg border text-xs font-semibold ${
                        counterparty === preset
                          ? 'bg-[#11221B] text-white border-[#11221B]'
                          : 'bg-white text-slate-700 border-[#E2E6DF] hover:bg-slate-50'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {sanityWarnings.length > 0 && (
                <div
                  role="status"
                  className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-sm space-y-1"
                >
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-[#C2410C] shrink-0" />
                    Periksa Kembali Angka Berikut:
                  </p>
                  {sanityWarnings.map((w) => (
                    <p key={w} className="leading-snug">
                      {w}
                    </p>
                  ))}
                </div>
              )}

              {errorMsg && (
                <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {errorMsg}
                </p>
              )}

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="h-12 px-4 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Kembali
                </button>
                <button
                  type="submit"
                  className="flex-1 h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-base font-bold inline-flex items-center justify-center gap-2"
                >
                  Periksa Ringkasan
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: Final Big Confirmation & Optional Notes */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="p-5 rounded-2xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3">
                <p className="text-sm font-semibold text-slate-700">
                  Periksa kembali sebelum disimpan:
                </p>
                <div className="space-y-2 text-base">
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-600">Jenis</span>
                    <span className="font-bold text-[#11221B]">
                      {txType === 'income' ? incomeCategory : expenseCategory}
                    </span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-600">Tanggal & Blok</span>
                    <span className="font-medium text-[#11221B] text-right">
                      {dateIso} · {resolvedBlockName}
                    </span>
                  </div>
                  {txType === 'income' && (
                    <div className="flex justify-between gap-4">
                      <span className="text-slate-600">Timbangan</span>
                      <span className="font-mono font-semibold text-[#11221B]">
                        {tbsWeightFormatted} kg @ Rp {priceFormatted}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-4">
                    <span className="text-slate-600">Mitra</span>
                    <span className="font-medium text-[#11221B] text-right">{counterparty}</span>
                  </div>
                  <div className="pt-2.5 border-t border-[#E2E6DF] flex justify-between items-center gap-4">
                    <span className="font-bold text-[#11221B]">
                      {txType === 'income' ? 'Uang Bersih Masuk' : 'Total Uang Keluar'}
                    </span>
                    <span
                      className={`text-2xl font-bold font-mono tabular-nums ${
                        txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                      }`}
                    >
                      {formatIdr(txType === 'income' ? harvestCalc.netAmount : numericExpense)}
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="tx-notes" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Catatan Tambahan (jika perlu)
                </label>
                <textarea
                  id="tx-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Buah matang bagus, jalan blok kering..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                />
              </div>

              {sanityWarnings.length > 0 && (
                <div
                  role="status"
                  className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-sm space-y-1"
                >
                  <p className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-[#C2410C] shrink-0" />
                    Perhatian Sebelum Simpan:
                  </p>
                  {sanityWarnings.map((w) => (
                    <p key={w} className="leading-snug">
                      {w}
                    </p>
                  ))}
                </div>
              )}

              {errorMsg && (
                <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                  {errorMsg}
                </p>
              )}

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="h-12 px-4 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Ubah Angka
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`flex-1 h-14 rounded-xl text-white text-base font-bold inline-flex items-center justify-center gap-2 transition ${
                    txType === 'income'
                      ? 'bg-[#15803D] hover:bg-[#166534]'
                      : 'bg-[#11221B] hover:bg-[#1D352B]'
                  } disabled:opacity-50`}
                >
                  <Check className="w-5 h-5" />
                  {isSubmitting
                    ? 'Menyimpan Catatan...'
                    : editingTransaction
                      ? 'Simpan Perubahan'
                      : isOnline
                        ? 'Simpan & Kirim ke Koperasi'
                        : 'Simpan di HP (Tanpa Sinyal)'}
                </button>
              </div>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
