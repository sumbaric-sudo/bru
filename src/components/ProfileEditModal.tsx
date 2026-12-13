import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  MapPin,
  Plus,
  Sprout,
  Trash2,
  User,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  BlockProfitabilitySummary,
  CoopMemberSummary,
  FarmerRegistrationInput,
  HarvestBlock,
  HarvestBlockPayload,
} from '../types/plantation';
import {
  formatFriendlyErrorMessage,
  validateFarmerRegistrationInput,
} from '../utils/authValidation';
import { formatIdr, formatNumber } from '../utils/calculations';
import { PALM_VARIETY_GROUPS } from '../utils/palmVarieties';

interface ProfileEditModalProps {
  isOpen: boolean;
  isOnline: boolean;
  isCloudUser: boolean;
  cloudEmail: string | null;
  activeUser: CoopMemberSummary;
  ownBlocks: HarvestBlock[];
  blockSummaries?: BlockProfitabilitySummary[];
  initialMode?: 'edit' | 'add_block';
  onClose: () => void;
  onSave: (
    targetBlockId: string | null,
    input: FarmerRegistrationInput
  ) => Promise<void>;
  onCreateBlock?: (
    payload: HarvestBlockPayload,
    identityUpdates?: { displayName: string; village: string; phone?: string }
  ) => Promise<HarvestBlock | void>;
  onDeleteBlock?: (blockId: string) => Promise<void>;
}

export const ProfileEditModal: React.FC<ProfileEditModalProps> = ({
  isOpen,
  isOnline,
  isCloudUser,
  cloudEmail,
  activeUser,
  ownBlocks,
  blockSummaries = [],
  initialMode = 'edit',
  onClose,
  onSave,
  onCreateBlock,
  onDeleteBlock,
}) => {
  const [selectedBlockId, setSelectedBlockId] = useState<string>('');
  const [isAddingBlock, setIsAddingBlock] = useState(false);
  const [confirmDeleteBlockId, setConfirmDeleteBlockId] = useState<string | null>(null);
  const [isDeletingBlock, setIsDeletingBlock] = useState(false);

  const [displayName, setDisplayName] = useState('');
  const [village, setVillage] = useState('');
  const [phone, setPhone] = useState('');
  const [blockName, setBlockName] = useState('');
  const [hectares, setHectares] = useState('');
  const [plantingYear, setPlantingYear] = useState('');
  const [palmCount, setPalmCount] = useState('');
  const [soilType, setSoilType] = useState<'' | 'Mineral' | 'Gambut' | 'Bukit'>('');
  const [variety, setVariety] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const applyBlockFields = (blk?: HarvestBlock) => {
    if (blk) {
      setSelectedBlockId(blk.blockId);
      setBlockName(blk.payload.name);
      setHectares(String(blk.payload.hectares));
      setPlantingYear(String(blk.payload.plantingYear));
      setPalmCount(String(blk.payload.palmCount));
      setSoilType(blk.payload.soilType);
      setVariety(blk.payload.variety);
    } else {
      setSelectedBlockId('');
      setBlockName('');
      setHectares('');
      setPlantingYear('');
      setPalmCount('');
      setSoilType('');
      setVariety('');
    }
  };

  const wasOpenRef = useRef(false);
  const lastInitUidRef = useRef('');
  const hydratedBlockRef = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      hydratedBlockRef.current = false;
      setConfirmDeleteBlockId(null);
      return;
    }
    if (!wasOpenRef.current || lastInitUidRef.current !== activeUser.uid) {
      wasOpenRef.current = true;
      lastInitUidRef.current = activeUser.uid;
      const startInAddMode = initialMode === 'add_block' && Boolean(onCreateBlock);
      hydratedBlockRef.current = startInAddMode || ownBlocks.length > 0;
      setErrorMsg(null);
      setConfirmDeleteBlockId(null);
      setDisplayName(activeUser.displayName || '');
      setVillage(activeUser.village || '');
      setPhone(activeUser.phone || '');
      setIsAddingBlock(startInAddMode);
      if (startInAddMode) {
        applyBlockFields(undefined);
      } else {
        applyBlockFields(ownBlocks[0]);
      }
      return;
    }
    if (!isAddingBlock && !hydratedBlockRef.current && ownBlocks.length > 0 && !blockName.trim()) {
      hydratedBlockRef.current = true;
      applyBlockFields(ownBlocks[0]);
    }
  }, [isOpen, activeUser, ownBlocks, blockName, initialMode, onCreateBlock, isAddingBlock]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSubmitting && !isDeletingBlock) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isSubmitting, isDeletingBlock, onClose]);

  const totalHectares = useMemo(() => {
    const sum = ownBlocks.reduce((acc, b) => acc + (Number(b.payload.hectares) || 0), 0);
    return Math.round(sum * 100) / 100;
  }, [ownBlocks]);

  const summaryByBlockId = useMemo(
    () => new Map(blockSummaries.map((s) => [s.blockId, s])),
    [blockSummaries]
  );

  if (!isOpen) return null;

  const handleSelectExistingBlock = (nextBlockId: string) => {
    setErrorMsg(null);
    setConfirmDeleteBlockId(null);
    setIsAddingBlock(false);
    const hit = ownBlocks.find((b) => b.blockId === nextBlockId);
    applyBlockFields(hit);
  };

  const handleEnterAddBlockMode = () => {
    setErrorMsg(null);
    setConfirmDeleteBlockId(null);
    setIsAddingBlock(true);
    applyBlockFields(undefined);
  };

  const handleEstimatePalmsFromHectares = () => {
    const ha = Number(hectares);
    if (!Number.isFinite(ha) || ha <= 0) return;
    setPalmCount(String(Math.max(1, Math.round(ha * 136))));
  };

  const handleConfirmDelete = async (blockId: string) => {
    if (!onDeleteBlock) return;
    setErrorMsg(null);
    setIsDeletingBlock(true);
    try {
      await onDeleteBlock(blockId);
      setConfirmDeleteBlockId(null);
      const nextBlock = ownBlocks.find((b) => b.blockId !== blockId);
      applyBlockFields(nextBlock);
    } catch (err) {
      setErrorMsg(
        formatFriendlyErrorMessage(
          err,
          'Gagal menghapus blok kebun dari akun Anda.'
        )
      );
    } finally {
      setIsDeletingBlock(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const payload: FarmerRegistrationInput = {
      displayName: displayName.trim(),
      village: village.trim(),
      phone: phone.trim() || undefined,
      blockName: blockName.trim(),
      hectares: Number(hectares),
      plantingYear: Number(plantingYear),
      palmCount: Number(palmCount),
      soilType: soilType as 'Mineral' | 'Gambut' | 'Bukit',
      variety,
    };

    const validationError = validateFarmerRegistrationInput(payload);
    if (validationError) {
      setErrorMsg(validationError);
      return;
    }

    setIsSubmitting(true);
    try {
      if (isAddingBlock && onCreateBlock) {
        const blockPayload: HarvestBlockPayload = {
          name: payload.blockName,
          hectares: payload.hectares,
          plantingYear: payload.plantingYear,
          palmCount: payload.palmCount,
          soilType: payload.soilType,
          variety: payload.variety,
        };
        const identityChanged =
          payload.displayName !== (activeUser.displayName || '').trim() ||
          payload.village !== (activeUser.village || '').trim() ||
          (payload.phone || '') !== (activeUser.phone || '');
        await onCreateBlock(
          blockPayload,
          identityChanged
            ? {
                displayName: payload.displayName,
                village: payload.village,
                phone: payload.phone,
              }
            : undefined
        );
      } else {
        await onSave(selectedBlockId || null, payload);
      }
      onClose();
    } catch (err) {
      setErrorMsg(
        formatFriendlyErrorMessage(
          err,
          'Gagal memperbarui profil kebun ke server cloud karena izin akses.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const cloudOfflineBlocked = isCloudUser && !isOnline;
  const activeSummary = selectedBlockId ? summaryByBlockId.get(selectedBlockId) : undefined;
  const hectaresValid = Number.isFinite(Number(hectares)) && Number(hectares) > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B1712]/65 flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
    >
      <div className="w-full sm:max-w-2xl bg-white rounded-t-3xl sm:rounded-2xl border border-[#E2E6DF] max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E2E6DF] flex items-center justify-between gap-4 bg-[#F7F8F5]">
          <div className="min-w-0">
            <h2
              id="profile-modal-title"
              className="text-lg font-bold text-[#11221B] flex items-center gap-2"
            >
              <User className="w-5 h-5 text-[#15803D] shrink-0" />
              Profil &amp; Lokasi Blok Kebun
            </h2>
            <p className="text-sm text-slate-700 mt-0.5 truncate">
              <span className="font-mono">{activeUser.memberCode}</span>
              <span aria-hidden="true"> · </span>
              <span>
                {activeUser.role === 'pengurus'
                  ? 'Admin / Owner Koperasi'
                  : 'Petani / Anggota'}
              </span>
              {isCloudUser && cloudEmail ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono">{cloudEmail}</span>
                </>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || isDeletingBlock}
            aria-label="Tutup profil"
            className="w-11 h-11 rounded-xl border border-[#E2E6DF] bg-white flex items-center justify-center text-slate-700 hover:bg-slate-50 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex-1 overflow-y-auto p-5 space-y-5">
          {cloudOfflineBlocked && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm leading-relaxed">
              <WifiOff className="w-5 h-5 shrink-0 mt-0.5" />
              <span>
                HP sedang offline. Sambungkan internet untuk menyimpan perubahan profil atau blok ke cloud koperasi.
              </span>
            </div>
          )}

          {/* Section 1: Farmer Identity */}
          <div className="space-y-3.5">
            <h3 className="text-sm font-bold text-[#11221B]">
              1. Identitas Diri Petani
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label htmlFor="profile-name" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Nama Lengkap Petani
                </label>
                <input
                  id="profile-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Contoh: Hendra Wijaya"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="profile-village" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Desa / Domisili Utama
                </label>
                <input
                  id="profile-village"
                  type="text"
                  value={village}
                  onChange={(e) => setVillage(e.target.value)}
                  placeholder="Contoh: Desa Sungai Bahar"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="profile-phone" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Nomor HP / WhatsApp (jika ada)
                </label>
                <input
                  id="profile-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Contoh: 081234567890"
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono focus:outline-none focus:border-[#15803D]"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Multi-Block Plantation Hub */}
          <div className="pt-4 border-t border-[#E2E6DF] space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[#11221B] inline-flex items-center gap-1.5">
                  <Sprout className="w-4 h-4 text-[#15803D]" />
                  2. Daftar Blok &amp; Lokasi Kebun ({ownBlocks.length} Blok · {formatNumber(totalHectares, 1)} Ha)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Pisahkan blok kebun untuk setiap lokasi lahan agar hasil panen &amp; biaya lebih jelas.
                </p>
              </div>
              {onCreateBlock && (
                <button
                  type="button"
                  data-testid="profile-add-block-btn"
                  onClick={
                    isAddingBlock && ownBlocks[0]
                      ? () => handleSelectExistingBlock(ownBlocks[0].blockId)
                      : handleEnterAddBlockMode
                  }
                  className={`h-10 px-3.5 rounded-xl border text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition ${
                    isAddingBlock
                      ? 'border-[#E2E6DF] bg-[#F7F8F5] text-slate-700 hover:bg-slate-100'
                      : 'border-[#15803D] bg-emerald-50 text-[#15803D] hover:bg-emerald-100'
                  }`}
                >
                  <Plus className="w-4 h-4" />
                  {isAddingBlock && ownBlocks[0] ? 'Kembali ke Daftar Blok' : 'Tambah Blok Baru'}
                </button>
              )}
            </div>

            {/* Block Selector Cards */}
            {ownBlocks.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {ownBlocks.map((blk) => {
                  const isSelected = !isAddingBlock && selectedBlockId === blk.blockId;
                  const sum = summaryByBlockId.get(blk.blockId);
                  return (
                    <button
                      key={blk.blockId}
                      type="button"
                      onClick={() => handleSelectExistingBlock(blk.blockId)}
                      className={`p-3 rounded-xl border text-left transition ${
                        isSelected
                          ? 'border-[#15803D] bg-emerald-50/70'
                          : 'border-[#E2E6DF] bg-[#F7F8F5]/70 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-[#11221B] truncate inline-flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-[#15803D] shrink-0" />
                          {blk.payload.name}
                        </span>
                        <span className="text-xs font-mono font-bold tabular-nums text-[#11221B] shrink-0">
                          {blk.payload.hectares} Ha
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 mt-1 truncate">
                        {blk.payload.soilType} · Tanam {blk.payload.plantingYear}
                        {sum && (sum.totalRevenue > 0 || sum.totalDirectCost > 0) ? (
                          <>
                            {' · '}
                            <span className="font-mono font-semibold text-[#15803D]">
                              Untung {formatIdr(sum.netProfit)}
                            </span>
                          </>
                        ) : null}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {isAddingBlock ? (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-[#14532D]">
                <p className="font-bold">Menambah Blok / Lokasi Kebun Baru</p>
                <p className="text-xs mt-0.5">
                  Isi data lokasi lahan baru di bawah. Setelah disimpan, blok ini langsung bisa dipilih saat mencatat panen &amp; biaya serta difilter di beranda.
                </p>
              </div>
            ) : activeSummary && (activeSummary.totalRevenue > 0 || activeSummary.totalDirectCost > 0) ? (
              <div className="p-3 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                <span>
                  Ringkasan <strong className="text-[#11221B]">{activeSummary.blockName}</strong>
                </span>
                <span className="font-mono tabular-nums">
                  Masuk {formatIdr(activeSummary.totalRevenue)} · Biaya {formatIdr(activeSummary.totalDirectCost)} ·{' '}
                  <strong className={activeSummary.netProfit >= 0 ? 'text-[#15803D]' : 'text-[#C2410C]'}>
                    Untung {formatIdr(activeSummary.netProfit)}
                  </strong>
                </span>
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label htmlFor="profile-block-name" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Nama Blok / Lokasi Lahan
                </label>
                <input
                  id="profile-block-name"
                  type="text"
                  value={blockName}
                  onChange={(e) => setBlockName(e.target.value)}
                  placeholder="Contoh: Blok C3 · Plasma Utara"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="profile-hectares" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Luas Lahan Blok Ini (Hektar)
                </label>
                <input
                  id="profile-hectares"
                  type="number"
                  step="0.1"
                  min="0.1"
                  inputMode="decimal"
                  value={hectares}
                  onChange={(e) => setHectares(e.target.value)}
                  placeholder="Contoh: 2.5"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="profile-planting-year" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Tahun Tanam Sawit
                </label>
                <input
                  id="profile-planting-year"
                  type="number"
                  min="1970"
                  max="2035"
                  inputMode="numeric"
                  value={plantingYear}
                  onChange={(e) => setPlantingYear(e.target.value)}
                  placeholder="Contoh: 2019"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="profile-palm-count" className="text-sm font-semibold text-[#11221B]">
                    Jumlah Pokok Sawit
                  </label>
                  {hectaresValid && (
                    <button
                      type="button"
                      onClick={handleEstimatePalmsFromHectares}
                      className="text-xs font-semibold text-[#15803D] hover:underline whitespace-nowrap"
                    >
                      Hitung ±{Math.max(1, Math.round(Number(hectares) * 136))} pokok
                    </button>
                  )}
                </div>
                <input
                  id="profile-palm-count"
                  type="number"
                  min="1"
                  inputMode="numeric"
                  value={palmCount}
                  onChange={(e) => setPalmCount(e.target.value)}
                  placeholder="Contoh: 340"
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                />
              </div>

              <div>
                <label htmlFor="profile-soil-type" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Jenis Lahan
                </label>
                <select
                  id="profile-soil-type"
                  value={soilType}
                  onChange={(e) =>
                    setSoilType(e.target.value as '' | 'Mineral' | 'Gambut' | 'Bukit')
                  }
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
                >
                  <option value="">-- Pilih Jenis Lahan --</option>
                  <option value="Mineral">Tanah Mineral</option>
                  <option value="Gambut">Tanah Gambut</option>
                  <option value="Bukit">Lahan Bukit</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="profile-variety" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Jenis Bibit Sawit (Resmi Kementan / Ditjenbun)
                </label>
                <select
                  id="profile-variety"
                  value={variety}
                  onChange={(e) => setVariety(e.target.value)}
                  required
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
                >
                  <option value="">-- Pilih Jenis Bibit Sawit --</option>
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
            </div>

            {/* Safe Delete Option for Extra Blocks */}
            {!isAddingBlock && selectedBlockId && ownBlocks.length > 1 && onDeleteBlock && (
              <div className="pt-2 flex flex-wrap items-center justify-between gap-2">
                {confirmDeleteBlockId === selectedBlockId ? (
                  <div className="w-full flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900">
                    <span>
                      Hapus blok <strong>{blockName || 'terpilih'}</strong>? Riwayat transaksi lama tetap aman tersimpan.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteBlockId(null)}
                        disabled={isDeletingBlock}
                        className="h-8 px-3 rounded-lg border border-red-200 bg-white font-semibold text-slate-700"
                      >
                        Batal
                      </button>
                      <button
                        type="button"
                        onClick={() => handleConfirmDelete(selectedBlockId)}
                        disabled={isDeletingBlock}
                        className="h-8 px-3 rounded-lg bg-red-700 hover:bg-red-800 text-white font-semibold"
                      >
                        {isDeletingBlock ? 'Menghapus...' : 'Ya, Hapus Blok'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteBlockId(selectedBlockId)}
                    className="h-9 px-3 rounded-lg border border-red-200 text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus Blok Ini
                  </button>
                )}
              </div>
            )}
          </div>

          {errorMsg && (
            <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
              {errorMsg}
            </p>
          )}

          <div className="pt-2 flex items-center gap-3">
            <button
              type="button"
              disabled={isSubmitting || isDeletingBlock}
              onClick={onClose}
              className="h-12 px-4 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSubmitting || isDeletingBlock || cloudOfflineBlocked}
              className="flex-1 h-12 sm:h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-base font-bold inline-flex items-center justify-center gap-2 transition"
            >
              <Check className="w-5 h-5" />
              {isSubmitting
                ? isAddingBlock
                  ? 'Menambahkan Blok...'
                  : 'Menyimpan Profil...'
                : isAddingBlock
                  ? 'Simpan Blok Baru'
                  : 'Simpan Perubahan Profil'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
