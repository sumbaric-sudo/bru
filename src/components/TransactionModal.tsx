import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  Check,
  Delete,
  History,
  Lock,
  Plus,
  Receipt,
  Scale,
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
  TransactionLineItem,
  TransactionType,
} from '../types/plantation';
import {
  calculateHarvestNet,
  checkTransactionSanityWarnings,
  formatIdr,
  formatNumber,
  validateTransactionInput,
} from '../utils/calculations';
import {
  applyCalculatorKey,
  calculateBjr,
  calculateBrutoNetto,
  calculateExpenseBreakdown,
  calculateTransportTotal,
  evaluateCalculatorExpression,
  extractProductCatalogSuggestions,
  extractSmartHistorySuggestions,
  formatCalculatorExpressionDisplay,
  summarizeExpenseReceiptWithLineItems,
  type ExpenseCalcMode,
  type TransportChargeMode,
} from '../utils/transactionCalculator';
import { formatFriendlyErrorMessage } from '../utils/authValidation';

interface TransactionModalProps {
  isOpen: boolean;
  isOnline: boolean;
  blocks: HarvestBlock[];
  recentTransactions?: DecryptedTransaction[];
  editingTransaction?: DecryptedTransaction | null;
  initialPreset?: {
    txType: TransactionType;
    blockId?: string;
    expenseCategory?: ExpenseCategory;
  } | null;
  onClose: () => void;
  onRequestAddBlock?: (draftType: TransactionType) => void;
  onSubmit: (
    txType: TransactionType,
    payload: PlantationTransactionPayload,
    editingTx?: DecryptedTransaction | null
  ) => Promise<void>;
}

type CalcFieldId =
  | 'bruto'
  | 'tara'
  | 'weight'
  | 'price'
  | 'sortasi'
  | 'transport'
  | 'bunch'
  | 'expQty'
  | 'expUnitPrice'
  | 'expExtra'
  | 'expWorkers'
  | 'expDays'
  | 'expWage'
  | 'expDirect';

interface CalcFieldMeta {
  label: string;
  unitHint: string;
  allowDecimal: boolean;
}

const CALC_FIELD_META: Record<CalcFieldId, CalcFieldMeta> = {
  bruto: { label: 'Timbangan Bruto (Truk + Sawit)', unitHint: 'kg', allowDecimal: false },
  tara: { label: 'Timbangan Tara (Truk Kosong)', unitHint: 'kg', allowDecimal: false },
  weight: { label: 'Berat Timbang TBS Netto', unitHint: 'kg', allowDecimal: false },
  price: { label: 'Harga Beli TBS per kg', unitHint: 'Rp', allowDecimal: false },
  sortasi: { label: 'Potongan Sortasi / Air', unitHint: '%', allowDecimal: true },
  transport: { label: 'Ongkos Angkut', unitHint: 'Rp', allowDecimal: false },
  bunch: { label: 'Jumlah Janjang', unitHint: 'janjang', allowDecimal: false },
  expQty: { label: 'Banyaknya Barang / Volume', unitHint: 'satuan', allowDecimal: true },
  expUnitPrice: { label: 'Harga Satuan', unitHint: 'Rp', allowDecimal: false },
  expExtra: { label: 'Biaya Tambahan / Ongkos', unitHint: 'Rp', allowDecimal: false },
  expWorkers: { label: 'Jumlah Pekerja', unitHint: 'orang', allowDecimal: false },
  expDays: { label: 'Lama Kerja', unitHint: 'hari', allowDecimal: true },
  expWage: { label: 'Upah per Hari / Pekerja', unitHint: 'Rp', allowDecimal: false },
  expDirect: { label: 'Total Uang Keluar', unitHint: 'Rp', allowDecimal: false },
};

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

const EXPENSE_UNITS = ['Sak', 'Kg', 'Liter', 'Botol', 'Unit', 'Hari'];
const SORTASI_PRESETS = ['0', '3', '3.5', '5'];
const TRANSPORT_FLAT_PRESETS = ['0', '200000', '350000'];
const TRANSPORT_PER_KG_PRESETS = ['100', '120', '150'];
const EXPENSE_AMOUNT_PRESETS = ['500000', '1000000', '1500000', '2500000'];
const DEFAULT_KOPERASI_PARTNER = 'Koperasi Mentari Harapan Sejahtera';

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
  recentTransactions = [],
  editingTransaction,
  initialPreset,
  onClose,
  onRequestAddBlock,
  onSubmit,
}) => {
  const [txType, setTxType] = useState<TransactionType>('income');
  const [dateIso, setDateIso] = useState(() => getLocalTodayIso());
  const [blockId, setBlockId] = useState(blocks[0]?.blockId || '');
  const [incomeCategory, setIncomeCategory] = useState<IncomeCategory>('Penjualan TBS PKS');
  const [expenseCategory, setExpenseCategory] = useState<ExpenseCategory>('Pupuk & Nutrisi');
  const [productName, setProductName] = useState('');
  const [savedLineItems, setSavedLineItems] = useState<TransactionLineItem[]>([]);

  // Active calculator target & mobile keypad drawer toggle
  const [activeField, setActiveField] = useState<CalcFieldId>('weight');
  const [showMobileKeypad, setShowMobileKeypad] = useState(true);

  // Harvest / Income calculator raw expression strings
  const [useBrutoTara, setUseBrutoTara] = useState(false);
  const [brutoExpr, setBrutoExpr] = useState('');
  const [taraExpr, setTaraExpr] = useState('');
  const [weightExpr, setWeightExpr] = useState('');
  const [priceExpr, setPriceExpr] = useState('');
  const [sortasiExpr, setSortasiExpr] = useState('');
  const [transportMode, setTransportMode] = useState<TransportChargeMode>('flat');
  const [transportExpr, setTransportExpr] = useState('');
  const [bunchExpr, setBunchExpr] = useState('');

  // Expense calculator mode & raw expression strings
  const [expenseMode, setExpenseMode] = useState<ExpenseCalcMode>('item');
  const [expQtyExpr, setExpQtyExpr] = useState('');
  const [expUnitLabel, setExpUnitLabel] = useState('Sak');
  const [expUnitPriceExpr, setExpUnitPriceExpr] = useState('');
  const [expExtraExpr, setExpExtraExpr] = useState('');
  const [expWorkersExpr, setExpWorkersExpr] = useState('');
  const [expDaysExpr, setExpDaysExpr] = useState('1');
  const [expWageExpr, setExpWageExpr] = useState('');
  const [expDirectExpr, setExpDirectExpr] = useState('');

  // Common fields
  const [counterparty, setCounterparty] = useState('');
  const [notes, setNotes] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const smartHistory = useMemo(
    () => extractSmartHistorySuggestions(recentTransactions, txType),
    [recentTransactions, txType]
  );

  // Initialize / reset when opening or changing editingTransaction
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setUseBrutoTara(false);
    setBrutoExpr('');
    setTaraExpr('');
    setTransportMode('flat');

    if (editingTransaction) {
      const p = editingTransaction.payload;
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
        setProductName(p.productName || '');
        setSavedLineItems([]);
        setWeightExpr(p.tbsWeightKg ? String(p.tbsWeightKg) : '');
        setPriceExpr(p.pricePerKg ? String(p.pricePerKg) : '');
        setSortasiExpr(p.deductionPct !== undefined ? String(p.deductionPct) : '0');
        setTransportExpr(p.transportDeduction ? String(p.transportDeduction) : '');
        setBunchExpr(p.bunchCount ? String(p.bunchCount) : '');
        setActiveField('weight');
      } else {
        setExpenseCategory((p.category as ExpenseCategory) || 'Pupuk & Nutrisi');
        const items = p.lineItems ?? [];
        if (items.length > 1) {
          setExpenseMode('item');
          setSavedLineItems(items);
          setProductName('');
          setExpQtyExpr('');
          setExpUnitPriceExpr('');
          setExpExtraExpr('');
          setExpDirectExpr('');
          setActiveField('expQty');
        } else if (items.length === 1) {
          const single = items[0];
          const extra = Math.max(
            0,
            Math.round(single.subtotal - single.quantity * single.unitPrice)
          );
          setExpenseMode('item');
          setSavedLineItems([]);
          setProductName(single.productName || p.productName || '');
          setExpQtyExpr(single.quantity ? String(single.quantity) : '');
          setExpUnitLabel(single.unit || 'Sak');
          setExpUnitPriceExpr(single.unitPrice ? String(single.unitPrice) : '');
          setExpExtraExpr(extra > 0 ? String(extra) : '');
          setExpDirectExpr('');
          setActiveField('expQty');
        } else {
          setExpenseMode('direct');
          setSavedLineItems([]);
          setProductName(p.productName || '');
          setExpDirectExpr(p.netAmount ? String(p.netAmount) : '');
          setExpQtyExpr('');
          setExpUnitPriceExpr('');
          setExpExtraExpr('');
          setActiveField('expDirect');
        }
        setExpWorkersExpr(p.workerCount ? String(p.workerCount) : '');
        setExpDaysExpr('1');
        setExpWageExpr('');
      }
      setCounterparty(p.counterparty || '');
      setNotes(p.notes || '');
      return;
    }

    const presetType = initialPreset?.txType ?? 'income';
    const presetBlockId =
      initialPreset?.blockId && blocks.some((b) => b.blockId === initialPreset.blockId)
        ? initialPreset.blockId
        : blocks[0]?.blockId || '';
    const presetExpCat = initialPreset?.expenseCategory ?? 'Pupuk & Nutrisi';

    setTxType(presetType);
    setDateIso(getLocalTodayIso());
    setBlockId(presetBlockId);
    setIncomeCategory('Penjualan TBS PKS');
    setExpenseCategory(presetExpCat);
    setProductName('');
    setSavedLineItems([]);

    setWeightExpr('');
    setPriceExpr('');
    setSortasiExpr('');
    setTransportExpr('');
    setBunchExpr('');

    const defaultExpMode: ExpenseCalcMode =
      presetExpCat === 'Upah Panen & Muat' ? 'labor' : 'item';
    setExpenseMode(defaultExpMode);
    setExpQtyExpr('');
    setExpUnitLabel(presetExpCat === 'Herbisida & Perawatan' || presetExpCat === 'Transport & Solar' ? 'Liter' : 'Sak');
    setExpUnitPriceExpr('');
    setExpExtraExpr('');
    setExpWorkersExpr('');
    setExpDaysExpr('1');
    setExpWageExpr('');
    setExpDirectExpr('');
    setCounterparty('');
    setNotes('');
    setActiveField(
      presetType === 'income'
        ? 'weight'
        : defaultExpMode === 'labor'
          ? 'expWorkers'
          : 'expQty'
    );
  }, [isOpen, editingTransaction, initialPreset]);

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

  // Evaluated numbers from calculator expressions
  const numericBruto = Math.max(0, evaluateCalculatorExpression(brutoExpr) ?? 0);
  const numericTara = Math.max(0, evaluateCalculatorExpression(taraExpr) ?? 0);
  const numericWeight = useBrutoTara
    ? calculateBrutoNetto(numericBruto, numericTara)
    : Math.max(0, evaluateCalculatorExpression(weightExpr) ?? 0);
  const numericPrice = Math.max(0, evaluateCalculatorExpression(priceExpr) ?? 0);
  const numericSortasi = Math.min(
    50,
    Math.max(0, evaluateCalculatorExpression(sortasiExpr, { allowDecimal: true }) ?? 0)
  );
  const numericTransportInput = Math.max(
    0,
    evaluateCalculatorExpression(transportExpr) ?? 0
  );
  const resolvedTransportTotal = calculateTransportTotal(
    transportMode,
    numericTransportInput,
    numericWeight
  );
  const numericBunches = Math.max(0, evaluateCalculatorExpression(bunchExpr) ?? 0);

  const harvestCalc = useMemo(() => {
    return calculateHarvestNet({
      tbsWeightKg: numericWeight,
      pricePerKg: numericPrice,
      deductionPct: numericSortasi,
      transportDeduction: resolvedTransportTotal,
    });
  }, [numericWeight, numericPrice, numericSortasi, resolvedTransportTotal]);

  const bjrKgPerBunch = useMemo(
    () => calculateBjr(numericWeight, numericBunches),
    [numericWeight, numericBunches]
  );

  const numericExpQty = Math.max(
    0,
    evaluateCalculatorExpression(expQtyExpr, { allowDecimal: true }) ?? 0
  );
  const numericExpUnitPrice = Math.max(0, evaluateCalculatorExpression(expUnitPriceExpr) ?? 0);
  const numericExpExtra = Math.max(0, evaluateCalculatorExpression(expExtraExpr) ?? 0);
  const numericExpWorkers = Math.max(0, evaluateCalculatorExpression(expWorkersExpr) ?? 0);
  const numericExpDays = Math.max(
    1,
    evaluateCalculatorExpression(expDaysExpr, { allowDecimal: true }) ?? 1
  );
  const numericExpWage = Math.max(0, evaluateCalculatorExpression(expWageExpr) ?? 0);
  const numericExpDirect = Math.max(0, evaluateCalculatorExpression(expDirectExpr) ?? 0);

  const expenseBreakdown = useMemo(
    () =>
      calculateExpenseBreakdown({
        mode: expenseMode,
        directAmount: numericExpDirect,
        unitQty: numericExpQty,
        unitLabel: expUnitLabel,
        unitPrice: numericExpUnitPrice,
        workerCount: numericExpWorkers,
        workDays: numericExpDays,
        dailyWage: numericExpWage,
        extraFee: numericExpExtra,
      }),
    [
      expenseMode,
      numericExpDirect,
      numericExpQty,
      expUnitLabel,
      numericExpUnitPrice,
      numericExpWorkers,
      numericExpDays,
      numericExpWage,
      numericExpExtra,
    ]
  );

  const activeCategory = txType === 'income' ? incomeCategory : expenseCategory;

  const productCatalog = useMemo(
    () => extractProductCatalogSuggestions(recentTransactions, txType, activeCategory),
    [recentTransactions, txType, activeCategory]
  );

  const matchedRecentProduct = useMemo(() => {
    const q = productName.trim().toLowerCase();
    if (!q) return null;
    return (
      productCatalog.recentProducts.find((item) => item.productName.toLowerCase() === q) ?? null
    );
  }, [productName, productCatalog.recentProducts]);

  const currentDraftItem: TransactionLineItem | null = useMemo(() => {
    if (txType !== 'expense' || expenseMode !== 'item') return null;
    if (numericExpQty > 0 && numericExpUnitPrice > 0) {
      return {
        productName: productName.trim() || `${expenseCategory} (${expUnitLabel})`,
        quantity: numericExpQty,
        unit: expUnitLabel,
        unitPrice: Math.round(numericExpUnitPrice),
        subtotal: Math.round(numericExpQty * numericExpUnitPrice + numericExpExtra),
      };
    }
    if (savedLineItems.length > 0 && numericExpExtra > 0) {
      return {
        productName: productName.trim() || 'Ongkos Tambahan Nota',
        quantity: 1,
        unit: 'Unit',
        unitPrice: Math.round(numericExpExtra),
        subtotal: Math.round(numericExpExtra),
      };
    }
    return null;
  }, [
    txType,
    expenseMode,
    numericExpQty,
    numericExpUnitPrice,
    numericExpExtra,
    productName,
    expenseCategory,
    expUnitLabel,
    savedLineItems.length,
  ]);

  const activeLineItemsSummary = useMemo(
    () =>
      summarizeExpenseReceiptWithLineItems({
        savedItems: expenseMode === 'item' ? savedLineItems : [],
        currentDraftItem,
        fallbackBreakdown: expenseBreakdown,
        currentProductName: productName,
      }),
    [expenseMode, savedLineItems, currentDraftItem, expenseBreakdown, productName]
  );

  const activeNetAmount =
    txType === 'income' ? harvestCalc.netAmount : activeLineItemsSummary.totalNetAmount;

  const sanityWarnings = useMemo(() => {
    return checkTransactionSanityWarnings(txType, {
      tbsWeightKg: numericWeight,
      pricePerKg: numericPrice,
      deductionPct: numericSortasi,
      transportDeduction: resolvedTransportTotal,
      netAmount: activeNetAmount,
    });
  }, [
    txType,
    numericWeight,
    numericPrice,
    numericSortasi,
    resolvedTransportTotal,
    activeNetAmount,
  ]);

  const partnerPresets = useMemo(() => {
    const recentWithoutDefault = smartHistory.recentPartners.filter(
      (p) => p !== DEFAULT_KOPERASI_PARTNER
    );
    return [...recentWithoutDefault.slice(0, 3), DEFAULT_KOPERASI_PARTNER];
  }, [smartHistory.recentPartners]);

  if (!isOpen) return null;

  // Helpers to read/write active calculator field
  const getFieldExpr = (field: CalcFieldId): string => {
    switch (field) {
      case 'bruto':
        return brutoExpr;
      case 'tara':
        return taraExpr;
      case 'weight':
        return weightExpr;
      case 'price':
        return priceExpr;
      case 'sortasi':
        return sortasiExpr;
      case 'transport':
        return transportExpr;
      case 'bunch':
        return bunchExpr;
      case 'expQty':
        return expQtyExpr;
      case 'expUnitPrice':
        return expUnitPriceExpr;
      case 'expExtra':
        return expExtraExpr;
      case 'expWorkers':
        return expWorkersExpr;
      case 'expDays':
        return expDaysExpr;
      case 'expWage':
        return expWageExpr;
      case 'expDirect':
        return expDirectExpr;
    }
  };

  const setFieldExpr = (field: CalcFieldId, next: string) => {
    switch (field) {
      case 'bruto':
        setBrutoExpr(next);
        break;
      case 'tara':
        setTaraExpr(next);
        break;
      case 'weight':
        setWeightExpr(next);
        break;
      case 'price':
        setPriceExpr(next);
        break;
      case 'sortasi':
        setSortasiExpr(next);
        break;
      case 'transport':
        setTransportExpr(next);
        break;
      case 'bunch':
        setBunchExpr(next);
        break;
      case 'expQty':
        setExpQtyExpr(next);
        break;
      case 'expUnitPrice':
        setExpUnitPriceExpr(next);
        break;
      case 'expExtra':
        setExpExtraExpr(next);
        break;
      case 'expWorkers':
        setExpWorkersExpr(next);
        break;
      case 'expDays':
        setExpDaysExpr(next);
        break;
      case 'expWage':
        setExpWageExpr(next);
        break;
      case 'expDirect':
        setExpDirectExpr(next);
        break;
    }
  };

  const getFieldOrder = (): CalcFieldId[] => {
    if (txType === 'income') {
      return useBrutoTara
        ? ['bruto', 'tara', 'price', 'sortasi', 'transport', 'bunch']
        : ['weight', 'price', 'sortasi', 'transport', 'bunch'];
    }
    if (expenseMode === 'item') return ['expQty', 'expUnitPrice', 'expExtra'];
    if (expenseMode === 'labor') return ['expWorkers', 'expDays', 'expWage', 'expExtra'];
    return ['expDirect'];
  };

  const activeFieldMeta = CALC_FIELD_META[activeField];
  const activeFieldExpr = getFieldExpr(activeField);
  const activeFieldEvaluated = evaluateCalculatorExpression(activeFieldExpr, {
    allowDecimal: activeFieldMeta.allowDecimal,
  });

  const handleKeypadPress = (key: string) => {
    setErrorMsg(null);
    const updated = applyCalculatorKey(activeFieldExpr, key, {
      allowDecimal: activeFieldMeta.allowDecimal,
    });
    setFieldExpr(activeField, updated);
  };

  const handleMoveNextField = () => {
    // Auto-evaluate current expression before hopping to next field
    if (/[+\-*/×÷]/.test(activeFieldExpr)) {
      const evaluated = applyCalculatorKey(activeFieldExpr, '=', {
        allowDecimal: activeFieldMeta.allowDecimal,
      });
      setFieldExpr(activeField, evaluated);
    }
    const order = getFieldOrder();
    const idx = order.indexOf(activeField);
    const nextField = order[(idx + 1) % order.length];
    setActiveField(nextField);
  };

  const handleFieldInputChange = (field: CalcFieldId, rawVal: string) => {
    setErrorMsg(null);
    // Strip formatting dots when integer field is typed via OS keyboard unless user typed a math expression
    const allowDecimal = CALC_FIELD_META[field].allowDecimal;
    if (allowDecimal) {
      const sanitized = rawVal.replace(/[^0-9.,+\-*/×÷\s]/g, '');
      setFieldExpr(field, sanitized);
      return;
    }
    const sanitized = rawVal.replace(/[^0-9.+\-*/×÷\s]/g, '');
    // If single chunk with dots (user typing 2500 -> 2.500), keep plain digits so expressions work cleanly
    if (!/[+\-*/×÷]/.test(sanitized)) {
      setFieldExpr(field, sanitized.replace(/\./g, ''));
    } else {
      setFieldExpr(field, sanitized);
    }
  };

  const handleFieldInputBlur = (field: CalcFieldId) => {
    const raw = getFieldExpr(field);
    if (!raw || !/[+\-*/×÷]/.test(raw)) return;
    const evaluated = applyCalculatorKey(raw, '=', {
      allowDecimal: CALC_FIELD_META[field].allowDecimal,
    });
    setFieldExpr(field, evaluated);
  };

  const handleFieldKeyDown = (field: CalcFieldId, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === '=' || (e.key === 'Enter' && /[+\-*/×÷]/.test(getFieldExpr(field)))) {
      e.preventDefault();
      const evaluated = applyCalculatorKey(getFieldExpr(field), '=', {
        allowDecimal: CALC_FIELD_META[field].allowDecimal,
      });
      setFieldExpr(field, evaluated);
    }
  };

  const getInputDisplayValue = (field: CalcFieldId): string => {
    const raw = getFieldExpr(field);
    if (!raw) return '';
    return formatCalculatorExpressionDisplay(raw, {
      allowDecimal: CALC_FIELD_META[field].allowDecimal,
    });
  };

  const handleSwitchType = (nextType: TransactionType) => {
    setErrorMsg(null);
    setTxType(nextType);
    setProductName('');
    setSavedLineItems([]);
    if (nextType === 'income') {
      setActiveField(useBrutoTara ? 'bruto' : 'weight');
    } else {
      setActiveField(
        expenseMode === 'item'
          ? 'expQty'
          : expenseMode === 'labor'
            ? 'expWorkers'
            : 'expDirect'
      );
    }
  };

  const handleSelectExpenseCategory = (cat: ExpenseCategory) => {
    setExpenseCategory(cat);
    if (cat === 'Upah Panen & Muat') {
      setExpenseMode('labor');
      setActiveField('expWorkers');
    } else if (!editingTransaction) {
      setExpenseMode('item');
      if (cat === 'Pupuk & Nutrisi') setExpUnitLabel('Sak');
      else if (cat === 'Herbisida & Perawatan' || cat === 'Transport & Solar') setExpUnitLabel('Liter');
      else setExpUnitLabel('Unit');
      setActiveField('expQty');
    }
  };

  const handleSelectProductPreset = (presetName: string) => {
    setErrorMsg(null);
    setProductName(presetName);
    const match = productCatalog.recentProducts.find(
      (item) => item.productName.toLowerCase() === presetName.toLowerCase()
    );
    if (match?.lastUnitPrice) {
      if (txType === 'income' && !priceExpr) {
        setPriceExpr(String(match.lastUnitPrice));
      } else if (txType === 'expense' && expenseMode === 'item' && !expUnitPriceExpr) {
        if (match.lastUnit) setExpUnitLabel(match.lastUnit);
        setExpUnitPriceExpr(String(match.lastUnitPrice));
      }
    }
  };

  const handleApplyLastProductPrice = () => {
    if (!matchedRecentProduct?.lastUnitPrice) return;
    if (txType === 'income') {
      setPriceExpr(String(matchedRecentProduct.lastUnitPrice));
      setActiveField('price');
    } else if (expenseMode === 'item') {
      if (matchedRecentProduct.lastUnit) setExpUnitLabel(matchedRecentProduct.lastUnit);
      setExpUnitPriceExpr(String(matchedRecentProduct.lastUnitPrice));
      setActiveField('expUnitPrice');
    }
  };

  const handleAddLineItemToReceipt = () => {
    if (numericExpQty <= 0 || numericExpUnitPrice <= 0) {
      setErrorMsg('Isi banyaknya barang dan harga satuan sebelum menambah item ke nota.');
      return;
    }
    setErrorMsg(null);
    const newItem: TransactionLineItem = {
      productName: productName.trim() || `${expenseCategory} (${expUnitLabel})`,
      quantity: numericExpQty,
      unit: expUnitLabel,
      unitPrice: Math.round(numericExpUnitPrice),
      subtotal: Math.round(numericExpQty * numericExpUnitPrice + numericExpExtra),
    };
    setSavedLineItems((prev) => [...prev, newItem]);
    setProductName('');
    setExpQtyExpr('');
    setExpUnitPriceExpr('');
    setExpExtraExpr('');
    setActiveField('expQty');
  };

  const handleRemoveSavedLineItem = (idx: number) => {
    setSavedLineItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleApplyTemplate = (tx: DecryptedTransaction) => {
    setErrorMsg(null);
    const p = tx.payload;
    if (p.blockId && blocks.some((b) => b.blockId === p.blockId)) {
      setBlockId(p.blockId);
    }
    setCounterparty(p.counterparty || '');
    if (tx.txType === 'income') {
      setTxType('income');
      setUseBrutoTara(false);
      setIncomeCategory(
        (p.category as string) === 'Bonus Koperasi'
          ? 'Koperasi MHS'
          : (p.category as IncomeCategory)
      );
      setProductName(p.productName || '');
      setSavedLineItems([]);
      setPriceExpr(p.pricePerKg ? String(p.pricePerKg) : '');
      setSortasiExpr(p.deductionPct !== undefined ? String(p.deductionPct) : '');
      setTransportMode('flat');
      setTransportExpr(p.transportDeduction ? String(p.transportDeduction) : '');
      setWeightExpr(p.tbsWeightKg ? String(p.tbsWeightKg) : '');
      setBunchExpr(p.bunchCount ? String(p.bunchCount) : '');
      setActiveField('weight');
    } else {
      setTxType('expense');
      setExpenseCategory(p.category as ExpenseCategory);
      const items = p.lineItems ?? [];
      if (items.length > 1) {
        setExpenseMode('item');
        setSavedLineItems(items);
        setProductName('');
        setExpQtyExpr('');
        setExpUnitPriceExpr('');
        setExpExtraExpr('');
        setExpDirectExpr('');
        setActiveField('expQty');
      } else if (items.length === 1) {
        const single = items[0];
        setExpenseMode('item');
        setSavedLineItems([]);
        setProductName(single.productName || p.productName || '');
        setExpQtyExpr(single.quantity ? String(single.quantity) : '');
        setExpUnitLabel(single.unit || 'Sak');
        setExpUnitPriceExpr(single.unitPrice ? String(single.unitPrice) : '');
        setExpExtraExpr('');
        setExpDirectExpr('');
        setActiveField('expQty');
      } else {
        setExpenseMode('direct');
        setSavedLineItems([]);
        setProductName(p.productName || '');
        setExpDirectExpr(p.netAmount ? String(p.netAmount) : '');
        setActiveField('expDirect');
      }
    }
  };

  const buildPayload = (): PlantationTransactionPayload => {
    const activeBlock = selectedBlock;
    const resolvedBlockId =
      activeBlock?.blockId ||
      (editingTransaction && blockId === editingTransaction.payload.blockId
        ? editingTransaction.payload.blockId
        : 'blk-default');
    const finalBlockName = activeBlock?.payload.name || resolvedBlockName;
    const trimmedProductName = productName.trim() || undefined;

    if (txType === 'income') {
      return {
        dateIso,
        category: incomeCategory,
        productName: trimmedProductName,
        blockId: resolvedBlockId,
        blockName: finalBlockName,
        tbsWeightKg: numericWeight,
        bunchCount: numericBunches,
        pricePerKg: numericPrice,
        deductionPct: numericSortasi,
        transportDeduction: resolvedTransportTotal,
        grossAmount: harvestCalc.grossAmount,
        netAmount: harvestCalc.netAmount,
        counterparty: counterparty.trim(),
        notes: notes.trim(),
      };
    }

    if (expenseMode === 'item') {
      return {
        dateIso,
        category: expenseCategory,
        productName: activeLineItemsSummary.combinedProductName ?? trimmedProductName,
        blockId: resolvedBlockId,
        blockName: finalBlockName,
        itemQuantity:
          activeLineItemsSummary.combinedItemQuantity ||
          (editingTransaction?.payload.itemQuantity ?? undefined),
        lineItems: activeLineItemsSummary.combinedLineItems,
        workerCount:
          expenseBreakdown.workerCount ??
          (editingTransaction?.payload.workerCount ?? undefined),
        netAmount: activeLineItemsSummary.totalNetAmount,
        counterparty: counterparty.trim(),
        notes: notes.trim(),
      };
    }

    return {
      dateIso,
      category: expenseCategory,
      productName: trimmedProductName,
      blockId: resolvedBlockId,
      blockName: finalBlockName,
      itemQuantity:
        expenseBreakdown.itemQuantity ||
        (editingTransaction?.payload.itemQuantity ?? undefined),
      workerCount:
        expenseBreakdown.workerCount ??
        (editingTransaction?.payload.workerCount ?? undefined),
      netAmount: expenseBreakdown.netAmount,
      counterparty: counterparty.trim(),
      notes: notes.trim(),
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      setErrorMsg(
        formatFriendlyErrorMessage(
          err,
          'Gagal menyimpan catatan ke server cloud karena izin akses.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const inputSlotClass = (field: CalcFieldId) =>
    `w-full h-11 px-3 rounded-xl border text-base font-mono font-bold tabular-nums transition focus:outline-none ${
      activeField === field
        ? 'border-[#15803D] ring-2 ring-[#15803D]/25 bg-emerald-50/40 text-[#11221B]'
        : 'border-[#E2E6DF] bg-white text-[#11221B] hover:border-slate-300'
    }`;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B1712]/65 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-modal-title"
    >
      <div className="w-full sm:max-w-5xl bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E6DF] max-h-[95vh] flex flex-col overflow-hidden">
        {/* Top Header */}
        <div className="px-5 py-3.5 border-b border-[#E2E6DF] flex flex-wrap items-center justify-between gap-3 bg-[#F7F8F5]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#11221B] text-white flex items-center justify-center shrink-0">
              <Calculator className="w-5 h-5" />
            </div>
            <div>
              <h2 id="tx-modal-title" className="text-base sm:text-lg font-bold text-[#11221B]">
                {editingTransaction ? 'Ubah Catatan Kebun' : 'Kalkulator Catat Kebun'}
              </h2>
              <p className="text-xs sm:text-sm text-slate-700 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#15803D]" />
                <span>Hitung otomatis seperti kalkulator · Tersimpan aman</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Segmented Mode Switch: Panen vs Biaya */}
            <div className="flex items-center gap-1 p-1 bg-white border border-[#E2E6DF] rounded-xl">
              <button
                type="button"
                onClick={() => handleSwitchType('income')}
                className={`h-9 px-3 rounded-lg text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition ${
                  txType === 'income'
                    ? 'bg-[#15803D] text-white'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sprout className="w-4 h-4" />
                Panen Sawit
              </button>
              <button
                type="button"
                onClick={() => handleSwitchType('expense')}
                className={`h-9 px-3 rounded-lg text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition ${
                  txType === 'expense'
                    ? 'bg-[#C2410C] text-white'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Receipt className="w-4 h-4" />
                Biaya Kebun
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup kalkulator catatan"
              className="w-11 h-11 rounded-xl border border-[#E2E6DF] bg-white flex items-center justify-center text-slate-700 hover:bg-slate-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} noValidate className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {!isOnline && (
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm">
                <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  HP sedang tanpa sinyal: Catatan tetap tersimpan aman di HP dan otomatis terkirim saat sinyal kembali.
                </span>
              </div>
            )}

            {/* Quick Smart History Strip (One-Tap Repeat for Farmers) */}
            {!editingTransaction && smartHistory.quickTemplates.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                <span className="text-xs font-semibold text-slate-600 inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                  <History className="w-3.5 h-3.5 text-[#15803D]" />
                  Ulangi Cepat:
                </span>
                {smartHistory.quickTemplates.map((tpl) => (
                  <button
                    key={tpl.txId}
                    type="button"
                    onClick={() => handleApplyTemplate(tpl.tx)}
                    className="h-8 px-2.5 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5] hover:border-[#15803D] hover:bg-emerald-50/50 text-xs font-semibold text-[#11221B] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition"
                  >
                    <span className="truncate max-w-[160px]">{tpl.label}</span>
                    <span aria-hidden="true" className="text-slate-400">·</span>
                    <span className="font-mono tabular-nums text-[#15803D]">{tpl.sublabel}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Main 2-Column Calculator Layout */}
            <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_0.8fr] gap-4 items-start">
              {/* LEFT COLUMN: Structured Farmer Inputs */}
              <div className="space-y-3">
                {/* Date + Block Row */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="tx-date" className="block text-xs font-semibold text-slate-700 mb-1">
                      Tanggal
                    </label>
                    <input
                      id="tx-date"
                      type="date"
                      value={dateIso}
                      onChange={(e) => setDateIso(e.target.value)}
                      required
                      className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-mono focus:outline-none focus:border-[#15803D]"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label htmlFor="tx-block" className="block text-xs font-semibold text-slate-700">
                        Blok Kebun
                      </label>
                      {!editingTransaction && onRequestAddBlock && (
                        <button
                          type="button"
                          onClick={() => onRequestAddBlock(txType)}
                          className="text-xs font-semibold text-[#15803D] hover:underline inline-flex items-center gap-0.5 whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Blok Baru
                        </button>
                      )}
                    </div>
                    <select
                      id="tx-block"
                      value={
                        selectedBlock?.blockId ||
                        (missingEditingBlock ? missingEditingBlock.blockId : '') ||
                        (blocks.length === 0 ? 'blk-default' : '')
                      }
                      onChange={(e) => setBlockId(e.target.value)}
                      className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-semibold bg-white focus:outline-none focus:border-[#15803D]"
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

                {txType === 'income' ? (
                  <>
                    {/* Income Category */}
                    <div>
                      <p className="text-xs font-semibold text-slate-700 mb-1.5">
                        Jual kemana?
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {INCOME_CATEGORIES.map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setIncomeCategory(cat)}
                            className={`min-h-[44px] px-2.5 py-1.5 rounded-xl border text-xs font-bold text-center transition ${
                              incomeCategory === cat
                                ? 'border-[#15803D] bg-emerald-50 text-[#11221B]'
                                : 'border-[#E2E6DF] bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Product Name & Presets (Income / TBS Grade) */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <label htmlFor="tx-product-name" className="text-xs font-semibold text-slate-700">
                          Nama Produk / Mutu Buah (opsional)
                        </label>
                        {matchedRecentProduct?.lastUnitPrice && (
                          <button
                            type="button"
                            onClick={handleApplyLastProductPrice}
                            className="text-xs font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                          >
                            Pakai harga terakhir: {formatIdr(matchedRecentProduct.lastUnitPrice)}/kg
                          </button>
                        )}
                      </div>
                      <input
                        id="tx-product-name"
                        type="text"
                        maxLength={120}
                        value={productName}
                        onChange={(e) => setProductName(e.target.value)}
                        placeholder="Contoh: TBS Buah Besar (Grade A), TBS Restan, Brondolan"
                        className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-medium text-[#11221B] bg-white focus:outline-none focus:border-[#15803D]"
                      />
                      {productCatalog.presets.length > 0 && (
                        <div className="flex items-center gap-1.5 mt-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                          {productCatalog.presets.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => handleSelectProductPreset(preset)}
                              className={`h-8 px-2.5 rounded-lg border text-xs font-semibold shrink-0 whitespace-nowrap transition ${
                                productName.trim().toLowerCase() === preset.toLowerCase()
                                  ? 'bg-[#11221B] text-white border-[#11221B]'
                                  : 'bg-white text-slate-700 border-[#E2E6DF] hover:bg-slate-50'
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Weight + Bruto/Tara toggle */}
                    <div className="p-3.5 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#11221B] inline-flex items-center gap-1.5">
                          <Scale className="w-4 h-4 text-[#15803D]" />
                          Timbangan TBS
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = !useBrutoTara;
                            setUseBrutoTara(next);
                            if (next) {
                              setActiveField('bruto');
                            } else {
                              if (numericWeight > 0 && !weightExpr) {
                                setWeightExpr(String(numericWeight));
                              }
                              setActiveField('weight');
                            }
                          }}
                          className={`h-8 px-3 rounded-lg border text-xs font-semibold transition ${
                            useBrutoTara
                              ? 'bg-[#11221B] text-white border-[#11221B]'
                              : 'bg-white text-slate-700 border-[#E2E6DF] hover:border-[#15803D]'
                          }`}
                        >
                          {useBrutoTara ? 'Mode Timbang Langsung' : 'Hitung Bruto − Tara'}
                        </button>
                      </div>

                      {useBrutoTara ? (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                          <div>
                            <label htmlFor="tbs-bruto" className="block text-xs font-semibold text-slate-700 mb-1">
                              Bruto (kg)
                            </label>
                            <input
                              id="tbs-bruto"
                              type="text"
                              inputMode="numeric"
                              value={getInputDisplayValue('bruto')}
                              onFocus={() => setActiveField('bruto')}
                              onChange={(e) => handleFieldInputChange('bruto', e.target.value)}
                              onBlur={() => handleFieldInputBlur('bruto')}
                              onKeyDown={(e) => handleFieldKeyDown('bruto', e)}
                              placeholder="Contoh: 7.850"
                              className={inputSlotClass('bruto')}
                            />
                          </div>
                          <div>
                            <label htmlFor="tbs-tara" className="block text-xs font-semibold text-slate-700 mb-1">
                              Tara Truk (kg)
                            </label>
                            <input
                              id="tbs-tara"
                              type="text"
                              inputMode="numeric"
                              value={getInputDisplayValue('tara')}
                              onFocus={() => setActiveField('tara')}
                              onChange={(e) => handleFieldInputChange('tara', e.target.value)}
                              onBlur={() => handleFieldInputBlur('tara')}
                              onKeyDown={(e) => handleFieldKeyDown('tara', e)}
                              placeholder="Contoh: 5.200"
                              className={inputSlotClass('tara')}
                            />
                          </div>
                          <div className="h-11 px-3 rounded-xl bg-white border border-[#E2E6DF] flex items-center justify-between">
                            <span className="text-xs font-semibold text-slate-600">Netto</span>
                            <span className="font-mono font-bold tabular-nums text-base text-[#15803D]">
                              {formatNumber(numericWeight)} kg
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label htmlFor="tbs-weight" className="text-xs font-semibold text-slate-700">
                              Berat Timbang TBS (kg) — bisa tambah trip pakai + di keypad
                            </label>
                          </div>
                          <input
                            id="tbs-weight"
                            type="text"
                            inputMode="numeric"
                            value={getInputDisplayValue('weight')}
                            onFocus={() => setActiveField('weight')}
                            onChange={(e) => handleFieldInputChange('weight', e.target.value)}
                            onBlur={() => handleFieldInputBlur('weight')}
                            onKeyDown={(e) => handleFieldKeyDown('weight', e)}
                            placeholder="Contoh: 2.500 atau 1.200 + 1.300"
                            required
                            className={inputSlotClass('weight')}
                          />
                        </div>
                      )}
                    </div>

                    {/* Price per kg & Janjang */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="tbs-price" className="text-xs font-semibold text-slate-700">
                            Harga per kg (Rp)
                          </label>
                          {smartHistory.lastPricePerKg && (
                            <button
                              type="button"
                              onClick={() => setPriceExpr(String(smartHistory.lastPricePerKg))}
                              className="text-xs font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                            >
                              Pakai {formatIdr(smartHistory.lastPricePerKg)}
                            </button>
                          )}
                        </div>
                        <input
                          id="tbs-price"
                          type="text"
                          inputMode="numeric"
                          value={getInputDisplayValue('price')}
                          onFocus={() => setActiveField('price')}
                          onChange={(e) => handleFieldInputChange('price', e.target.value)}
                          onBlur={() => handleFieldInputBlur('price')}
                          onKeyDown={(e) => handleFieldKeyDown('price', e)}
                          placeholder="Contoh: 2.850"
                          required
                          className={inputSlotClass('price')}
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="tbs-bunch" className="text-xs font-semibold text-slate-700">
                            Jumlah Janjang (opsional)
                          </label>
                          {bjrKgPerBunch !== null && (
                            <span className="text-xs font-mono font-semibold text-[#15803D]">
                              BJR {formatNumber(bjrKgPerBunch, 1)} kg
                            </span>
                          )}
                        </div>
                        <input
                          id="tbs-bunch"
                          type="text"
                          inputMode="numeric"
                          value={getInputDisplayValue('bunch')}
                          onFocus={() => setActiveField('bunch')}
                          onChange={(e) => handleFieldInputChange('bunch', e.target.value)}
                          onBlur={() => handleFieldInputBlur('bunch')}
                          onKeyDown={(e) => handleFieldKeyDown('bunch', e)}
                          placeholder="Contoh: 130"
                          className={inputSlotClass('bunch')}
                        />
                      </div>
                    </div>

                    {/* Sortasi & Ongkos Angkut */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="tbs-sortasi" className="text-xs font-semibold text-slate-700">
                            Potongan Sortasi (%)
                          </label>
                          <span className="text-xs font-mono font-semibold text-[#C2410C]">
                            -{formatIdr(harvestCalc.sortasiDeduction)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            id="tbs-sortasi"
                            type="text"
                            inputMode="decimal"
                            value={getInputDisplayValue('sortasi')}
                            onFocus={() => setActiveField('sortasi')}
                            onChange={(e) => handleFieldInputChange('sortasi', e.target.value)}
                            onBlur={() => handleFieldInputBlur('sortasi')}
                            onKeyDown={(e) => handleFieldKeyDown('sortasi', e)}
                            placeholder="0"
                            className={inputSlotClass('sortasi')}
                          />
                        </div>
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {SORTASI_PRESETS.map((pct) => (
                            <button
                              key={pct}
                              type="button"
                              onClick={() => setSortasiExpr(pct)}
                              className={`h-8 px-2.5 rounded-lg border text-xs font-mono font-semibold transition ${
                                sortasiExpr === pct
                                  ? 'bg-[#11221B] text-white border-[#11221B]'
                                  : 'bg-white text-slate-700 border-[#E2E6DF]'
                              }`}
                            >
                              {pct}%
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label htmlFor="tbs-transport" className="text-xs font-semibold text-slate-700">
                            Ongkos Angkut
                          </label>
                          <div className="flex items-center gap-1 bg-[#F2F4EF] p-0.5 rounded-lg">
                            <button
                              type="button"
                              onClick={() => setTransportMode('flat')}
                              className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                transportMode === 'flat'
                                  ? 'bg-white text-[#11221B] shadow-xs'
                                  : 'text-slate-600'
                              }`}
                            >
                              Flat Rp
                            </button>
                            <button
                              type="button"
                              onClick={() => setTransportMode('per_kg')}
                              className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                transportMode === 'per_kg'
                                  ? 'bg-white text-[#11221B] shadow-xs'
                                  : 'text-slate-600'
                              }`}
                            >
                              Rp/kg
                            </button>
                          </div>
                        </div>
                        <input
                          id="tbs-transport"
                          type="text"
                          inputMode="numeric"
                          value={getInputDisplayValue('transport')}
                          onFocus={() => setActiveField('transport')}
                          onChange={(e) => handleFieldInputChange('transport', e.target.value)}
                          onBlur={() => handleFieldInputBlur('transport')}
                          onKeyDown={(e) => handleFieldKeyDown('transport', e)}
                          placeholder={transportMode === 'per_kg' ? 'Contoh: 120 (/kg)' : 'Contoh: 200.000'}
                          className={inputSlotClass('transport')}
                        />
                        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                          {(transportMode === 'per_kg'
                            ? TRANSPORT_PER_KG_PRESETS
                            : TRANSPORT_FLAT_PRESETS
                          ).map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setTransportExpr(val)}
                              className="h-8 px-2.5 rounded-lg border border-[#E2E6DF] text-xs font-mono font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              {transportMode === 'per_kg'
                                ? `Rp ${val}/kg`
                                : val === '0'
                                  ? 'Gratis'
                                  : formatIdr(Number(val))}
                            </button>
                          ))}
                          {transportMode === 'per_kg' && resolvedTransportTotal > 0 && (
                            <span className="text-xs font-mono font-semibold text-[#C2410C]">
                              = -{formatIdr(resolvedTransportTotal)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Expense Category */}
                    <div>
                      <p className="text-xs font-semibold text-slate-700 mb-1.5">
                        Untuk keperluan apa?
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {EXPENSE_CATEGORIES.map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => handleSelectExpenseCategory(cat)}
                            className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-bold transition ${
                              expenseCategory === cat
                                ? 'border-[#C2410C] bg-amber-50 text-[#11221B]'
                                : 'border-[#E2E6DF] bg-white text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Product Name & Smart Category Catalog (Expense) */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                        <label htmlFor="tx-product-name" className="text-xs font-semibold text-slate-700">
                          Nama Produk / Barang / Kegiatan
                        </label>
                        {expenseMode === 'item' && matchedRecentProduct?.lastUnitPrice && (
                          <button
                            type="button"
                            onClick={handleApplyLastProductPrice}
                            className="text-xs font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                          >
                            Pakai harga terakhir: {formatIdr(matchedRecentProduct.lastUnitPrice)}
                            {matchedRecentProduct.lastUnit ? `/${matchedRecentProduct.lastUnit}` : ''}
                          </button>
                        )}
                      </div>
                      <input
                        id="tx-product-name"
                        type="text"
                        maxLength={120}
                        value={productName}
                        onChange={(e) => setProductName(e.target.value)}
                        placeholder={
                          expenseCategory === 'Upah Panen & Muat'
                            ? 'Contoh: Upah Panen Dodos & Lansir Angkong'
                            : 'Contoh: NPK 13-6-27-4+0.65B, NPK 12-12-17+TE, Dolomit'
                        }
                        className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-medium text-[#11221B] bg-white focus:outline-none focus:border-[#15803D]"
                      />
                      {productCatalog.presets.length > 0 && (
                        <div className="flex items-center gap-1.5 mt-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
                          {productCatalog.presets.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => handleSelectProductPreset(preset)}
                              className={`h-8 px-2.5 rounded-lg border text-xs font-semibold shrink-0 whitespace-nowrap transition ${
                                productName.trim().toLowerCase() === preset.toLowerCase()
                                  ? 'bg-[#11221B] text-white border-[#11221B]'
                                  : 'bg-white text-slate-700 border-[#E2E6DF] hover:bg-slate-50'
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* 3 Expense Calculator Sub-Modes */}
                    <div className="p-3.5 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#11221B]">
                          Cara Hitung Biaya:
                        </span>
                        <div className="flex items-center gap-1 p-1 bg-white border border-[#E2E6DF] rounded-xl">
                          {[
                            { id: 'item' as const, label: 'Jumlah × Harga' },
                            { id: 'labor' as const, label: 'Upah Pekerja' },
                            { id: 'direct' as const, label: 'Total Langsung' },
                          ].map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setExpenseMode(m.id);
                                setActiveField(
                                  m.id === 'item'
                                    ? 'expQty'
                                    : m.id === 'labor'
                                      ? 'expWorkers'
                                      : 'expDirect'
                                );
                              }}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                                expenseMode === m.id
                                  ? 'bg-[#11221B] text-white'
                                  : 'text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {m.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {expenseMode === 'item' && (
                        <div className="space-y-3">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <label htmlFor="exp-qty" className="text-xs font-semibold text-slate-700">
                                  Banyaknya ({expUnitLabel})
                                </label>
                                {expenseCategory === 'Upah Panen & Muat' && smartHistory.lastTbsWeightKg && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setExpUnitLabel('Kg');
                                      setExpQtyExpr(String(smartHistory.lastTbsWeightKg));
                                      setActiveField('expUnitPrice');
                                    }}
                                    className="text-xs font-semibold text-[#15803D] hover:underline"
                                  >
                                    Pakai {formatNumber(smartHistory.lastTbsWeightKg)} kg
                                  </button>
                                )}
                              </div>
                              <input
                                id="exp-qty"
                                type="text"
                                inputMode="decimal"
                                value={getInputDisplayValue('expQty')}
                                onFocus={() => setActiveField('expQty')}
                                onChange={(e) => handleFieldInputChange('expQty', e.target.value)}
                                onBlur={() => handleFieldInputBlur('expQty')}
                                onKeyDown={(e) => handleFieldKeyDown('expQty', e)}
                                placeholder="Contoh: 10"
                                className={inputSlotClass('expQty')}
                              />
                            </div>
                            <div>
                              <label htmlFor="exp-unit-price" className="block text-xs font-semibold text-slate-700 mb-1">
                                Harga per {expUnitLabel} (Rp)
                              </label>
                              <input
                                id="exp-unit-price"
                                type="text"
                                inputMode="numeric"
                                value={getInputDisplayValue('expUnitPrice')}
                                onFocus={() => setActiveField('expUnitPrice')}
                                onChange={(e) => handleFieldInputChange('expUnitPrice', e.target.value)}
                                onBlur={() => handleFieldInputBlur('expUnitPrice')}
                                onKeyDown={(e) => handleFieldKeyDown('expUnitPrice', e)}
                                placeholder="Contoh: 320.000"
                                className={inputSlotClass('expUnitPrice')}
                              />
                            </div>
                            <div>
                              <label htmlFor="exp-extra" className="block text-xs font-semibold text-slate-700 mb-1">
                                Ongkos Tambahan (Rp)
                              </label>
                              <input
                                id="exp-extra"
                                type="text"
                                inputMode="numeric"
                                value={getInputDisplayValue('expExtra')}
                                onFocus={() => setActiveField('expExtra')}
                                onChange={(e) => handleFieldInputChange('expExtra', e.target.value)}
                                onBlur={() => handleFieldInputBlur('expExtra')}
                                onKeyDown={(e) => handleFieldKeyDown('expExtra', e)}
                                placeholder="0"
                                className={inputSlotClass('expExtra')}
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-slate-600 mr-1">Satuan:</span>
                              {EXPENSE_UNITS.map((unit) => (
                                <button
                                  key={unit}
                                  type="button"
                                  onClick={() => setExpUnitLabel(unit)}
                                  className={`h-8 px-2.5 rounded-lg border text-xs font-semibold transition ${
                                    expUnitLabel === unit
                                      ? 'bg-[#11221B] text-white border-[#11221B]'
                                      : 'bg-white text-slate-700 border-[#E2E6DF]'
                                  }`}
                                >
                                  {unit}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              onClick={handleAddLineItemToReceipt}
                              disabled={numericExpQty <= 0 || numericExpUnitPrice <= 0}
                              className="h-9 px-3 rounded-xl border border-[#15803D] bg-white hover:bg-emerald-50 disabled:opacity-40 text-xs font-bold text-[#15803D] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Tambah Item Lain di Nota
                            </button>
                          </div>
                        </div>
                      )}

                      {expenseMode === 'labor' && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div>
                            <label htmlFor="exp-workers" className="block text-xs font-semibold text-slate-700 mb-1">
                              Pekerja (Org)
                            </label>
                            <input
                              id="exp-workers"
                              type="text"
                              inputMode="numeric"
                              value={getInputDisplayValue('expWorkers')}
                              onFocus={() => setActiveField('expWorkers')}
                              onChange={(e) => handleFieldInputChange('expWorkers', e.target.value)}
                              onBlur={() => handleFieldInputBlur('expWorkers')}
                              onKeyDown={(e) => handleFieldKeyDown('expWorkers', e)}
                              placeholder="Contoh: 3"
                              className={inputSlotClass('expWorkers')}
                            />
                          </div>
                          <div>
                            <label htmlFor="exp-days" className="block text-xs font-semibold text-slate-700 mb-1">
                              Lama (Hari)
                            </label>
                            <input
                              id="exp-days"
                              type="text"
                              inputMode="decimal"
                              value={getInputDisplayValue('expDays')}
                              onFocus={() => setActiveField('expDays')}
                              onChange={(e) => handleFieldInputChange('expDays', e.target.value)}
                              onBlur={() => handleFieldInputBlur('expDays')}
                              onKeyDown={(e) => handleFieldKeyDown('expDays', e)}
                              placeholder="1"
                              className={inputSlotClass('expDays')}
                            />
                          </div>
                          <div>
                            <label htmlFor="exp-wage" className="block text-xs font-semibold text-slate-700 mb-1">
                              Upah / Hari (Rp)
                            </label>
                            <input
                              id="exp-wage"
                              type="text"
                              inputMode="numeric"
                              value={getInputDisplayValue('expWage')}
                              onFocus={() => setActiveField('expWage')}
                              onChange={(e) => handleFieldInputChange('expWage', e.target.value)}
                              onBlur={() => handleFieldInputBlur('expWage')}
                              onKeyDown={(e) => handleFieldKeyDown('expWage', e)}
                              placeholder="180.000"
                              className={inputSlotClass('expWage')}
                            />
                          </div>
                          <div>
                            <label htmlFor="exp-labor-extra" className="block text-xs font-semibold text-slate-700 mb-1">
                              Uang Makan (Rp)
                            </label>
                            <input
                              id="exp-labor-extra"
                              type="text"
                              inputMode="numeric"
                              value={getInputDisplayValue('expExtra')}
                              onFocus={() => setActiveField('expExtra')}
                              onChange={(e) => handleFieldInputChange('expExtra', e.target.value)}
                              onBlur={() => handleFieldInputBlur('expExtra')}
                              onKeyDown={(e) => handleFieldKeyDown('expExtra', e)}
                              placeholder="0"
                              className={inputSlotClass('expExtra')}
                            />
                          </div>
                        </div>
                      )}

                      {expenseMode === 'direct' && (
                        <div>
                          <label htmlFor="expense-amount" className="block text-xs font-semibold text-slate-700 mb-1">
                            Total Uang Keluar (Rp) — bisa pakai + − × di keypad
                          </label>
                          <input
                            id="expense-amount"
                            type="text"
                            inputMode="numeric"
                            value={getInputDisplayValue('expDirect')}
                            onFocus={() => setActiveField('expDirect')}
                            onChange={(e) => handleFieldInputChange('expDirect', e.target.value)}
                            onBlur={() => handleFieldInputBlur('expDirect')}
                            onKeyDown={(e) => handleFieldKeyDown('expDirect', e)}
                            placeholder="Contoh: 1.500.000"
                            className={inputSlotClass('expDirect')}
                          />
                          <div className="flex flex-wrap gap-1.5 mt-2">
                            {EXPENSE_AMOUNT_PRESETS.map((amt) => (
                              <button
                                key={amt}
                                type="button"
                                onClick={() => setExpDirectExpr(amt)}
                                className="h-8 px-2.5 rounded-lg border border-[#E2E6DF] bg-white text-xs font-mono font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                {formatIdr(Number(amt))}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )}

                {/* Partner & Notes */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="tx-partner" className="block text-xs font-semibold text-slate-700 mb-1">
                      {txType === 'income'
                        ? 'Nama Pabrik / Pengepul'
                        : 'Nama Toko Tani / Mandor'}
                    </label>
                    <input
                      id="tx-partner"
                      type="text"
                      value={counterparty}
                      onChange={(e) => setCounterparty(e.target.value)}
                      placeholder={
                        txType === 'income'
                          ? 'Ketik nama atau pilih tombol di bawah'
                          : 'Ketik nama toko / mandor atau pilih'
                      }
                      required
                      className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] text-sm font-medium focus:outline-none focus:border-[#15803D]"
                    />
                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                      {partnerPresets.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setCounterparty(preset)}
                          className={`h-8 px-2.5 rounded-lg border text-xs font-semibold transition ${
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

                  <div>
                    <label htmlFor="tx-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                      Catatan Tambahan (opsional)
                    </label>
                    <textarea
                      id="tx-notes"
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Contoh: Buah matang bagus, pemupukan putaran 2..."
                      className="w-full px-3 py-2 rounded-xl border border-[#E2E6DF] text-sm focus:outline-none focus:border-[#15803D]"
                    />
                  </div>
                </div>
              </div>

              {/* RIGHT COLUMN: Live Digital Calculator Screen & Tactile Keypad */}
              <div className="space-y-3 lg:sticky lg:top-0">
                {/* Digital Receipt / LCD Calculator Screen */}
                <div
                  data-testid="calculator-lcd"
                  className="p-4 rounded-2xl bg-[#11221B] text-white space-y-3"
                >
                  <div className="flex items-start justify-between gap-2 border-b border-white/15 pb-2.5">
                    <div className="min-w-0">
                      <p className="text-xs text-emerald-300 font-semibold">
                        Mengisi: {activeFieldMeta.label}
                      </p>
                      <p
                        data-testid="calculator-active-expr"
                        className="text-lg font-mono font-bold tabular-nums text-white truncate mt-0.5"
                      >
                        {activeFieldExpr
                          ? formatCalculatorExpressionDisplay(activeFieldExpr, {
                              allowDecimal: activeFieldMeta.allowDecimal,
                            })
                          : '0'}
                        {/[+\-*/×÷]/.test(activeFieldExpr) && activeFieldEvaluated !== null
                          ? ` = ${formatNumber(
                              activeFieldEvaluated,
                              activeFieldMeta.allowDecimal && activeFieldEvaluated % 1 !== 0 ? 1 : 0
                            )}`
                          : ''}
                      </p>
                    </div>
                    <span className="text-xs font-mono text-white/75 shrink-0 pt-0.5">
                      {activeFieldMeta.unitHint}
                    </span>
                  </div>

                  {txType === 'income' ? (
                    <div className="space-y-1.5 text-xs sm:text-sm font-mono tabular-nums">
                      {productName.trim() && (
                        <div className="flex justify-between gap-2 text-emerald-200 font-sans">
                          <span className="text-white/75">Produk / Mutu</span>
                          <span className="font-semibold text-right truncate max-w-[200px]">
                            {productName.trim()}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between text-white/80">
                        <span>
                          Kotor ({formatNumber(numericWeight)} kg × {formatIdr(numericPrice)})
                        </span>
                        <span>{formatIdr(harvestCalc.grossAmount)}</span>
                      </div>
                      <div className="flex justify-between text-amber-200">
                        <span>Sortasi ({numericSortasi}%)</span>
                        <span>-{formatIdr(harvestCalc.sortasiDeduction)}</span>
                      </div>
                      <div className="flex justify-between text-amber-200">
                        <span>
                          Ongkos Angkut
                          {transportMode === 'per_kg' && numericTransportInput > 0
                            ? ` (${formatIdr(numericTransportInput)}/kg)`
                            : ''}
                        </span>
                        <span>-{formatIdr(harvestCalc.transportDeduction)}</span>
                      </div>
                      {(harvestCalc.effectivePricePerKg > 0 || bjrKgPerBunch !== null) && (
                        <div className="flex justify-between text-emerald-200 pt-1">
                          <span>
                            Efektif: {formatIdr(harvestCalc.effectivePricePerKg)}/kg
                          </span>
                          {bjrKgPerBunch !== null && (
                            <span>BJR: {formatNumber(bjrKgPerBunch, 1)} kg/jjg</span>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5 text-xs sm:text-sm font-mono tabular-nums">
                      {expenseMode === 'item' && (savedLineItems.length > 0 || currentDraftItem) ? (
                        <div className="space-y-1.5">
                          <div className="flex justify-between text-white/75 font-sans text-xs">
                            <span>Daftar Item Nota</span>
                            <span>
                              {(savedLineItems.length + (currentDraftItem ? 1 : 0))} item
                            </span>
                          </div>
                          <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                            {savedLineItems.map((item, idx) => (
                              <div
                                key={`${item.productName}-${idx}`}
                                className="flex items-center justify-between gap-2 text-xs bg-white/10 rounded-lg px-2 py-1"
                              >
                                <div className="min-w-0 font-sans">
                                  <p className="font-semibold text-white truncate">
                                    {item.productName}
                                  </p>
                                  <p className="font-mono text-white/75 text-[11px]">
                                    {formatNumber(item.quantity, item.quantity % 1 !== 0 ? 1 : 0)}{' '}
                                    {item.unit} × {formatIdr(item.unitPrice)}
                                  </p>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-amber-200 font-semibold">
                                    {formatIdr(item.subtotal)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSavedLineItem(idx)}
                                    aria-label={`Hapus item ${item.productName}`}
                                    className="w-5 h-5 rounded bg-white/15 hover:bg-red-500/80 text-white flex items-center justify-center transition"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                            {currentDraftItem && (
                              <div className="flex items-center justify-between gap-2 text-xs border border-dashed border-white/25 rounded-lg px-2 py-1">
                                <div className="min-w-0 font-sans">
                                  <p className="font-semibold text-emerald-200 truncate">
                                    {currentDraftItem.productName}
                                    {savedLineItems.length > 0 ? ' (sedang diisi)' : ''}
                                  </p>
                                  <p className="font-mono text-white/75 text-[11px]">
                                    {formatNumber(
                                      currentDraftItem.quantity,
                                      currentDraftItem.quantity % 1 !== 0 ? 1 : 0
                                    )}{' '}
                                    {currentDraftItem.unit} × {formatIdr(currentDraftItem.unitPrice)}
                                  </p>
                                </div>
                                <span className="text-amber-200 font-semibold shrink-0">
                                  {formatIdr(currentDraftItem.subtotal)}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <>
                          {productName.trim() && (
                            <div className="flex justify-between gap-2 text-emerald-200 font-sans">
                              <span className="text-white/75">Produk / Barang</span>
                              <span className="font-semibold text-right truncate max-w-[200px]">
                                {productName.trim()}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-between gap-2 text-white/85">
                            <span>Rincian Hitung</span>
                            <span className="text-right">{activeLineItemsSummary.formulaSummary}</span>
                          </div>
                        </>
                      )}
                      {expenseBreakdown.workerCount ? (
                        <div className="flex justify-between text-emerald-200">
                          <span>Tenaga Kerja</span>
                          <span>{expenseBreakdown.workerCount} orang</span>
                        </div>
                      ) : null}
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-white/15 flex items-baseline justify-between gap-3">
                    <span className="text-xs sm:text-sm font-semibold text-white/85">
                      {txType === 'income' ? 'Uang Bersih Masuk' : 'Total Uang Keluar'}
                    </span>
                    <span
                      data-testid="calculator-net-total"
                      className={`text-2xl font-bold font-mono tabular-nums ${
                        txType === 'income' ? 'text-emerald-300' : 'text-amber-300'
                      }`}
                    >
                      {formatIdr(activeNetAmount)}
                    </span>
                  </div>
                </div>

                {/* Mobile toggle for keypad */}
                <div className="flex lg:hidden items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    Keypad Kalkulator Cepat
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowMobileKeypad((prev) => !prev)}
                    className="h-9 px-3 rounded-lg border border-[#E2E6DF] bg-[#F7F8F5] text-xs font-bold text-[#11221B]"
                  >
                    {showMobileKeypad ? 'Sembunyikan Keypad' : 'Tampilkan Keypad'}
                  </button>
                </div>

                {/* Tactile 4-Column Pocket Calculator Keypad */}
                <div
                  data-testid="calculator-keypad"
                  className={`${
                    showMobileKeypad ? 'grid' : 'hidden lg:grid'
                  } grid-cols-4 gap-2 p-3 rounded-2xl bg-[#F7F8F5] border border-[#E2E6DF]`}
                >
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('C')}
                    aria-label="Hapus seluruh angka kolom aktif"
                    className="h-12 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-800 font-bold text-base transition"
                  >
                    C
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('BACKSPACE')}
                    aria-label="Hapus satu angka"
                    className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-bold flex items-center justify-center transition"
                  >
                    <Delete className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('÷')}
                    aria-label="Bagi"
                    className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    ÷
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('×')}
                    aria-label="Kali"
                    className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    ×
                  </button>

                  {['7', '8', '9'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleKeypadPress(digit)}
                      className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-lg transition"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('-')}
                    aria-label="Kurang"
                    className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    −
                  </button>

                  {['4', '5', '6'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleKeypadPress(digit)}
                      className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-lg transition"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('+')}
                    aria-label="Tambah"
                    className="h-12 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    +
                  </button>

                  {['1', '2', '3'].map((digit) => (
                    <button
                      key={digit}
                      type="button"
                      onClick={() => handleKeypadPress(digit)}
                      className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-lg transition"
                    >
                      {digit}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('=')}
                    aria-label="Hitung hasil kolom aktif"
                    className="h-12 rounded-xl bg-[#11221B] hover:bg-[#1D352B] text-white font-mono font-bold text-lg transition"
                  >
                    =
                  </button>

                  <button
                    type="button"
                    onClick={() => handleKeypadPress('0')}
                    className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    0
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('000')}
                    aria-label="Tambah tiga nol (ribuan)"
                    className="h-12 rounded-xl bg-white hover:bg-slate-50 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-base transition"
                  >
                    000
                  </button>
                  <button
                    type="button"
                    onClick={() => handleKeypadPress('.')}
                    disabled={!activeFieldMeta.allowDecimal}
                    aria-label="Titik desimal"
                    className="h-12 rounded-xl bg-white hover:bg-slate-50 disabled:opacity-40 border border-[#E2E6DF] text-[#11221B] font-mono font-bold text-lg transition"
                  >
                    .
                  </button>
                  <button
                    type="button"
                    onClick={handleMoveNextField}
                    aria-label="Pindah ke kolom angka berikutnya"
                    className="h-12 px-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#15803D] font-bold text-xs inline-flex items-center justify-center gap-1 transition"
                  >
                    Kolom
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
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
              <p
                role="alert"
                className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5"
              >
                {errorMsg}
              </p>
            )}
          </div>

          {/* Sticky Bottom Save Bar */}
          <div className="px-5 py-3.5 border-t border-[#E2E6DF] bg-white flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs sm:text-sm text-slate-700">
              <span>{dateIso}</span>
              <span aria-hidden="true"> · </span>
              <span className="font-semibold text-[#11221B]">{resolvedBlockName}</span>
              <span aria-hidden="true"> · </span>
              <span
                className={`font-mono font-bold tabular-nums ${
                  txType === 'income' ? 'text-[#15803D]' : 'text-[#C2410C]'
                }`}
              >
                {formatIdr(activeNetAmount)}
              </span>
            </div>

            <div className="flex items-center gap-2.5 w-full sm:w-auto">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="h-12 px-4 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className={`flex-1 sm:flex-initial h-12 px-6 rounded-xl text-white text-sm sm:text-base font-bold inline-flex items-center justify-center gap-2 transition ${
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
        </form>
      </div>
    </div>
  );
};
