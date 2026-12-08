import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Eye,
  EyeOff,
  KeyRound,
  Shield,
  Sprout,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  CoopMemberSummary,
  FarmerRegistrationInput,
  PendingApprovalSession,
} from '../types/plantation';
import {
  validateAdminPasswordInput,
  validateFarmerIdentityStep,
  validateFarmerRecoveryInput,
  validateFarmerRegistrationInput,
} from '../utils/authValidation';
import { PALM_VARIETY_GROUPS } from '../utils/palmVarieties';
import { DEFAULT_COOP_NAME } from '../utils/seedData';
import { loadStoredFarmers, recoverFarmerAccountFromCoop } from '../utils/vaultService';
import { PWAInstallButton } from './PWAInstallButton';

interface AdminServerStatus {
  configuredViaEnv: boolean;
  claimed: boolean;
  isReady: boolean;
}

interface AuthPortalProps {
  isOnline: boolean;
  authError: string | null;
  pendingApproval: PendingApprovalSession | null;
  pendingRejectionNotice: string | null;
  wsConnected: boolean;
  onFarmerRegister: (input: FarmerRegistrationInput) => Promise<void>;
  onSelectSavedFarmer: (member: CoopMemberSummary) => Promise<void>;
  onPendingRecoverySession: (member: CoopMemberSummary, token: string) => Promise<void>;
  onCancelPendingWait: () => void;
  onClearRejectionNotice: () => void;
  onAdminLogin: (token: string) => Promise<void>;
}

type LoginOption = 'farmer' | 'admin';

export const AuthPortal: React.FC<AuthPortalProps> = ({
  isOnline,
  authError,
  pendingApproval,
  pendingRejectionNotice,
  wsConnected,
  onFarmerRegister,
  onSelectSavedFarmer,
  onPendingRecoverySession,
  onCancelPendingWait,
  onClearRejectionNotice,
  onAdminLogin,
}) => {
  const [selectedOption, setSelectedOption] = useState<LoginOption | null>(null);
  const [farmerStep, setFarmerStep] = useState<1 | 2>(1);

  // Farmer registration state (Identitas Diri + Data Kebun)
  const [displayName, setDisplayName] = useState('');
  const [village, setVillage] = useState('');
  const [phone, setPhone] = useState('');
  const [recoveryPin, setRecoveryPin] = useState('');
  const [blockName, setBlockName] = useState('Blok A1 · Kebun Utama');
  const [hectares, setHectares] = useState('3.5');
  const [plantingYear, setPlantingYear] = useState('2017');
  const [palmCount, setPalmCount] = useState('476');
  const [soilType, setSoilType] = useState<'Mineral' | 'Gambut' | 'Bukit'>('Mineral');
  const [variety, setVariety] = useState<string>('DxP PPKS 540');
  const [savedFarmers, setSavedFarmers] = useState<CoopMemberSummary[]>([]);
  const [farmerError, setFarmerError] = useState<string | null>(null);
  const [isSubmittingFarmer, setIsSubmittingFarmer] = useState(false);

  // Cross-device farmer recovery (Kode Anggota + PIN 4 angka)
  const [showRecoverForm, setShowRecoverForm] = useState(false);
  const [recoverMemberCode, setRecoverMemberCode] = useState('');
  const [recoverPin, setRecoverPin] = useState('');
  const [recoverError, setRecoverError] = useState<string | null>(null);
  const [isRecovering, setIsRecovering] = useState(false);

  // Admin / Owner login state
  const [adminStatus, setAdminStatus] = useState<AdminServerStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [isSubmittingAdmin, setIsSubmittingAdmin] = useState(false);

  useEffect(() => {
    loadStoredFarmers()
      .then(setSavedFarmers)
      .catch(() => setSavedFarmers([]));
  }, [pendingApproval]);

  // While waiting for Admin approval, enforce displaying ONLY the initial login screen
  useEffect(() => {
    if (pendingApproval) {
      setSelectedOption(null);
      setFarmerStep(1);
      setFarmerError(null);
      setShowRecoverForm(false);
    }
  }, [pendingApproval]);

  const fetchAdminStatus = async () => {
    setStatusLoading(true);
    setAdminError(null);
    try {
      const res = await fetch('/api/admin/status');
      if (!res.ok) throw new Error('Gagal memeriksa status server Admin.');
      const data = (await res.json()) as AdminServerStatus;
      setAdminStatus(data);
    } catch {
      setAdminStatus(null);
      setAdminError('Tidak dapat terhubung ke server untuk memeriksa akses Admin.');
    } finally {
      setStatusLoading(false);
    }
  };

  useEffect(() => {
    if (selectedOption === 'admin') {
      fetchAdminStatus();
    }
  }, [selectedOption]);

  const handleSelectRole = (role: LoginOption) => {
    setSelectedOption(role);
    setFarmerError(null);
    setAdminError(null);
    if (role === 'farmer') {
      setFarmerStep(1);
    }
  };

  const handleHectaresChange = (val: string) => {
    setHectares(val);
    const parsedHa = Number(val);
    if (Number.isFinite(parsedHa) && parsedHa > 0) {
      setPalmCount(String(Math.round(parsedHa * 136)));
    }
  };

  const handleNextFarmerStep = () => {
    setFarmerError(null);
    const stepErr = validateFarmerIdentityStep({
      displayName: displayName.trim(),
      village: village.trim(),
    });
    if (stepErr) {
      setFarmerError(stepErr);
      return;
    }
    if (recoveryPin.trim() !== '' && !/^\d{4}$/.test(recoveryPin.trim())) {
      setFarmerError('PIN pindah HP harus tepat 4 angka (contoh: 2580), atau kosongkan jika belum perlu.');
      return;
    }
    setFarmerStep(2);
  };

  const handleFarmerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (farmerStep === 1) {
      handleNextFarmerStep();
      return;
    }
    setFarmerError(null);

    const payload: FarmerRegistrationInput = {
      displayName: displayName.trim(),
      village: village.trim(),
      phone: phone.trim() || undefined,
      pin: recoveryPin.trim() || undefined,
      blockName: blockName.trim(),
      hectares: Number(hectares),
      plantingYear: Number(plantingYear),
      palmCount: Number(palmCount),
      soilType,
      variety,
    };

    const err = validateFarmerRegistrationInput(payload);
    if (err) {
      setFarmerError(err);
      return;
    }

    setIsSubmittingFarmer(true);
    try {
      await onFarmerRegister(payload);
      setSelectedOption(null);
      setFarmerStep(1);
      setDisplayName('');
      setVillage('');
      setPhone('');
      setRecoveryPin('');
    } catch (submitErr) {
      setFarmerError(
        submitErr instanceof Error ? submitErr.message : 'Gagal menyimpan data petani.'
      );
    } finally {
      setIsSubmittingFarmer(false);
    }
  };

  const handleRecoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoverError(null);
    const validationErr = validateFarmerRecoveryInput(recoverMemberCode, recoverPin);
    if (validationErr) {
      setRecoverError(validationErr);
      return;
    }
    setIsRecovering(true);
    try {
      const result = await recoverFarmerAccountFromCoop(recoverMemberCode, recoverPin);
      if (result.status === 'pending') {
        await onPendingRecoverySession(result.member, result.farmerToken);
        return;
      }
      await onSelectSavedFarmer(result.member);
    } catch (err) {
      setRecoverError(err instanceof Error ? err.message : 'Gagal membuka akun petani.');
    } finally {
      setIsRecovering(false);
    }
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdminError(null);

    if (!adminStatus) {
      await fetchAdminStatus();
      return;
    }

    const isClaimMode = !adminStatus.isReady;
    const validationErr = validateAdminPasswordInput(
      adminPassword,
      isClaimMode ? adminConfirmPassword : undefined
    );
    if (validationErr) {
      setAdminError(validationErr);
      return;
    }

    setIsSubmittingAdmin(true);
    try {
      const endpoint = isClaimMode ? '/api/admin/claim' : '/api/admin/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SawitKas',
        },
        body: JSON.stringify({ password: adminPassword }),
      });
      const body = (await res.json()) as { token?: string; error?: string };
      if (!res.ok || !body.token) {
        setAdminError(body.error || 'Password Admin / Owner tidak sesuai.');
        return;
      }
      setAdminPassword('');
      setAdminConfirmPassword('');
      await onAdminLogin(body.token);
    } catch {
      setAdminError('Gagal memverifikasi password Admin ke server.');
    } finally {
      setIsSubmittingAdmin(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8F5] text-[#11221B] flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-[#E2E6DF] bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 shrink-0">
            <img
              src="/icon.svg"
              alt="Logo SawitKas"
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg object-cover border border-[#E2E6DF]"
            />
            <span className="text-xl font-bold tracking-tight whitespace-nowrap">
              SawitKas
            </span>
          </div>
          <p className="hidden md:block text-sm font-medium text-slate-700 whitespace-nowrap">
            {DEFAULT_COOP_NAME}
          </p>
          <div className="flex items-center gap-3 shrink-0">
            <PWAInstallButton />
          </div>
        </div>
      </header>

      {/* Main Centered View */}
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 sm:px-6 py-8 lg:py-12 flex items-start justify-center">
        {/* VIEW 0: Initial Role Selection Page */}
        {selectedOption === null && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div>
              <p className="text-sm font-semibold text-[#15803D] mb-2">
                Buku Kas Perkebunan Kelapa Sawit · Tersimpan Aman
              </p>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#11221B] text-balance leading-[1.2]">
                Koperasi Mentari Harapan Sejahtera
              </h1>
            </div>

            {!isOnline && (
              <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm font-medium">
                <WifiOff className="w-5 h-5 shrink-0" />
                <span>
                  HP sedang tanpa sinyal. Akun yang sudah disetujui tetap dapat dibuka, namun pendaftaran akun baru memerlukan internet untuk persetujuan Admin.
                </span>
              </div>
            )}

            {pendingApproval && (
              <div
                role="status"
                aria-live="polite"
                className="p-4 sm:p-5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Clock className="w-5 h-5 text-[#C2410C] shrink-0 mt-0.5" />
                    <div>
                      <p className="text-sm font-bold text-[#11221B]">
                        Menunggu Persetujuan Admin / Owner
                      </p>
                      <p className="text-sm text-slate-800 mt-1">
                        Pendaftaran <strong className="text-[#11221B]">{pendingApproval.displayName}</strong>{' '}
                        <span className="font-mono">({pendingApproval.memberCode})</span> sedang ditinjau. Halaman ini akan otomatis masuk ke Buku Kas begitu Admin menyetujui, tanpa perlu login ulang.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-amber-200/80">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D]">
                    {wsConnected ? (
                      <>
                        <Wifi className="w-4 h-4" />
                        Terhubung real-time · Auto-sinkron aktif
                      </>
                    ) : isOnline ? (
                      'Menyambungkan koneksi real-time...'
                    ) : (
                      'Menunggu sinyal internet kembali aktif'
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={onCancelPendingWait}
                    className="h-10 px-3.5 rounded-xl bg-white border border-amber-300 hover:bg-amber-100/60 text-xs sm:text-sm font-semibold text-[#11221B]"
                  >
                    Batalkan / Daftar Ulang
                  </button>
                </div>
              </div>
            )}

            {!pendingApproval && pendingRejectionNotice && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-900 text-sm"
              >
                <span>{pendingRejectionNotice}</span>
                <button
                  type="button"
                  onClick={onClearRejectionNotice}
                  className="font-bold hover:underline shrink-0"
                >
                  Tutup
                </button>
              </div>
            )}

            {authError && (
              <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                {authError}
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5" role="group" aria-label="Pilihan Masuk Akun">
              <button
                type="button"
                onClick={() => handleSelectRole('farmer')}
                className="text-left p-5 rounded-xl border-2 border-[#E2E6DF] bg-white hover:border-[#15803D] hover:bg-emerald-50/40 transition"
              >
                <div className="flex items-center justify-between">
                  <Sprout className="w-6 h-6 text-[#15803D]" />
                  <ArrowRight className="w-5 h-5 text-slate-500" />
                </div>
                <p className="mt-3 text-base font-bold text-[#11221B]">
                  Masuk sebagai Petani / Anggota
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleSelectRole('admin')}
                className="text-left p-5 rounded-xl border-2 border-[#E2E6DF] bg-white hover:border-[#11221B] hover:bg-slate-50 transition"
              >
                <div className="flex items-center justify-between">
                  <KeyRound className="w-6 h-6 text-[#11221B]" />
                  <ArrowRight className="w-5 h-5 text-slate-500" />
                </div>
                <p className="mt-3 text-base font-bold text-[#11221B]">
                  Masuk sebagai Admin / Owner
                </p>
              </button>
            </div>

            <div className="pt-4 border-t border-[#E2E6DF] flex items-center text-sm text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Shield className="w-4 h-4 text-[#15803D]" />
                Data Terkunci Aman
              </span>
            </div>
          </section>
        )}

        {/* VIEW 1: Dedicated Farmer Step 1 Screen (1. Identitas Diri Petani) */}
        {selectedOption === 'farmer' && farmerStep === 1 && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedOption(null);
                  setFarmerError(null);
                }}
                className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Pilihan Masuk
              </button>
              <span className="text-sm font-semibold text-[#15803D]">
                Langkah 1 dari 2
              </span>
            </div>

            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#11221B]">
                1. Identitas Diri Petani
              </h1>
              <p className="text-sm text-slate-700 mt-1">
                {DEFAULT_COOP_NAME}
              </p>
            </div>

            <form onSubmit={handleFarmerSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="farmer-name" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Nama Lengkap Petani
                  </label>
                  <input
                    id="farmer-name"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Contoh: Bapak Hendra Wijaya"
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-village" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Desa / Lokasi Kebun
                  </label>
                  <input
                    id="farmer-village"
                    type="text"
                    value={village}
                    onChange={(e) => setVillage(e.target.value)}
                    placeholder="Contoh: Desa Sungai Bahar"
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-phone" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Nomor HP / WhatsApp (jika ada)
                  </label>
                  <input
                    id="farmer-phone"
                    type="tel"
                    inputMode="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="Contoh: 081234567890"
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="farmer-recovery-pin" className="block text-sm font-semibold text-[#11221B] mb-1">
                    PIN 4 Angka untuk Pindah HP (disarankan)
                  </label>
                  <input
                    id="farmer-recovery-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={recoveryPin}
                    onChange={(e) => setRecoveryPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="Contoh: 2580 (dipakai jika nanti ganti HP)"
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tracking-widest focus:outline-none focus:border-[#15803D]"
                  />
                </div>
              </div>

              {farmerError && (
                <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                  {farmerError}
                </p>
              )}

              <button
                type="submit"
                className="w-full h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-base font-bold flex items-center justify-center gap-2 transition"
              >
                Selanjutnya
                <ArrowRight className="w-5 h-5" />
              </button>
            </form>

            {/* Cross-device Kode Anggota + PIN recovery option */}
            <div className="pt-4 border-t border-[#E2E6DF] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-[#11221B]">
                  Ganti HP atau sudah punya Kode Anggota?
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setShowRecoverForm((prev) => !prev);
                    setRecoverError(null);
                  }}
                  className="text-sm font-bold text-[#15803D] hover:underline"
                >
                  {showRecoverForm ? 'Tutup Form' : 'Masuk pakai Kode & PIN'}
                </button>
              </div>

              {showRecoverForm && (
                <form onSubmit={handleRecoverSubmit} className="p-4 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="recover-code" className="block text-sm font-semibold text-[#11221B] mb-1">
                        Kode Anggota Koperasi
                      </label>
                      <input
                        id="recover-code"
                        type="text"
                        value={recoverMemberCode}
                        onChange={(e) => setRecoverMemberCode(e.target.value.toUpperCase())}
                        placeholder="Contoh: KSM-019"
                        required
                        className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] bg-white text-base font-mono uppercase focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                    <div>
                      <label htmlFor="recover-pin" className="block text-sm font-semibold text-[#11221B] mb-1">
                        PIN 4 Angka
                      </label>
                      <input
                        id="recover-pin"
                        type="password"
                        inputMode="numeric"
                        maxLength={4}
                        value={recoverPin}
                        onChange={(e) => setRecoverPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                        placeholder="4 digit PIN"
                        required
                        className="w-full h-11 px-3 rounded-xl border border-[#E2E6DF] bg-white text-base font-mono tracking-widest focus:outline-none focus:border-[#15803D]"
                      />
                    </div>
                  </div>
                  {!isOnline && (
                    <p className="text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2">
                      HP sedang offline. Sambungkan internet terlebih dahulu untuk memulihkan akun dengan Kode Anggota & PIN.
                    </p>
                  )}
                  {recoverError && (
                    <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                      {recoverError}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={isRecovering || !isOnline}
                    className="w-full h-12 rounded-xl bg-[#11221B] hover:bg-[#1D352B] disabled:opacity-50 text-white text-sm font-bold"
                  >
                    {isRecovering ? 'Memulihkan Catatan...' : 'Buka Buku Kas Saya'}
                  </button>
                </form>
              )}
            </div>

            {savedFarmers.length > 0 && (
              <div className="pt-4 border-t border-[#E2E6DF] space-y-2.5">
                <p className="text-sm font-semibold text-slate-700 flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-[#15803D]" />
                  Sudah pernah daftar di perangkat ini? Pilih nama Anda:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {savedFarmers.map((m) => (
                    <button
                      key={m.uid}
                      type="button"
                      onClick={() => onSelectSavedFarmer(m)}
                      className="text-left px-3.5 py-2.5 rounded-xl border border-[#E2E6DF] hover:border-[#15803D] hover:bg-emerald-50/40 transition"
                    >
                      <p className="text-sm font-bold text-[#11221B]">{m.displayName}</p>
                      <p className="text-xs text-slate-700 font-mono">
                        {m.memberCode} · {m.totalHectares} Ha{m.village ? ` · ${m.village}` : ''}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* VIEW 2: Dedicated Farmer Step 2 Screen (2. Data Kebun Kelapa Sawit) */}
        {selectedOption === 'farmer' && farmerStep === 2 && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setFarmerError(null);
                  setFarmerStep(1);
                }}
                className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Kembali ke Identitas Diri
              </button>
              <span className="text-sm font-semibold text-[#15803D]">
                Langkah 2 dari 2
              </span>
            </div>

            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#11221B]">
                2. Data Kebun Kelapa Sawit
              </h1>
              <p className="text-sm text-slate-700 mt-1">
                Petani: {displayName} · {village}
              </p>
            </div>

            <form onSubmit={handleFarmerSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="farmer-block-name" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Nama Blok / Lokasi Kebun
                  </label>
                  <input
                    id="farmer-block-name"
                    type="text"
                    value={blockName}
                    onChange={(e) => setBlockName(e.target.value)}
                    placeholder="Contoh: Blok A1 · Kebun Utama"
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-hectares" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Luas Kebun (Hektar)
                  </label>
                  <input
                    id="farmer-hectares"
                    type="number"
                    step="0.1"
                    min="0.1"
                    inputMode="decimal"
                    value={hectares}
                    onChange={(e) => handleHectaresChange(e.target.value)}
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-year" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Tahun Tanam Sawit
                  </label>
                  <input
                    id="farmer-year"
                    type="number"
                    min="1970"
                    max="2035"
                    inputMode="numeric"
                    value={plantingYear}
                    onChange={(e) => setPlantingYear(e.target.value)}
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-palms" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Jumlah Pokok Sawit (Batang)
                  </label>
                  <input
                    id="farmer-palms"
                    type="number"
                    min="1"
                    inputMode="numeric"
                    value={palmCount}
                    onChange={(e) => setPalmCount(e.target.value)}
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono tabular-nums focus:outline-none focus:border-[#15803D]"
                  />
                </div>

                <div>
                  <label htmlFor="farmer-soil" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Jenis Lahan
                  </label>
                  <select
                    id="farmer-soil"
                    value={soilType}
                    onChange={(e) => setSoilType(e.target.value as 'Mineral' | 'Gambut' | 'Bukit')}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
                  >
                    <option value="Mineral">Tanah Mineral</option>
                    <option value="Gambut">Tanah Gambut</option>
                    <option value="Bukit">Lahan Bukit</option>
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="farmer-variety" className="block text-sm font-semibold text-[#11221B] mb-1">
                    Jenis Bibit Sawit (Resmi Kementan / Ditjenbun)
                  </label>
                  <select
                    id="farmer-variety"
                    value={variety}
                    onChange={(e) => setVariety(e.target.value)}
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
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
              </div>

              {!isOnline && (
                <p className="text-sm font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                  HP sedang offline. Sambungkan internet untuk mengirim permintaan persetujuan akun baru ke Admin / Owner Koperasi.
                </p>
              )}

              {farmerError && (
                <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                  {farmerError}
                </p>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setFarmerError(null);
                    setFarmerStep(1);
                  }}
                  className="sm:w-40 h-14 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-[#11221B] text-base font-semibold inline-flex items-center justify-center gap-2 transition"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Kembali
                </button>

                <button
                  type="submit"
                  disabled={isSubmittingFarmer || !isOnline}
                  className="flex-1 h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-base font-bold flex items-center justify-center gap-2 transition"
                >
                  <Sprout className="w-5 h-5" />
                  {isSubmittingFarmer ? 'Mengirim Permintaan...' : 'Ajukan Pendaftaran ke Admin'}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* VIEW 3: Dedicated Admin / Owner Login Screen */}
        {selectedOption === 'admin' && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedOption(null);
                  setAdminError(null);
                }}
                className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" />
                Pilihan Masuk
              </button>
              <span className="text-sm font-medium text-slate-700">
                {DEFAULT_COOP_NAME}
              </span>
            </div>

            {statusLoading ? (
              <p className="text-sm text-slate-700 py-4">
                Memeriksa status akses Admin / Owner...
              </p>
            ) : (
              <form onSubmit={handleAdminSubmit} className="space-y-4">
                <div>
                  <h1 className="text-2xl font-bold text-[#11221B]">
                    {adminStatus && !adminStatus.isReady
                      ? 'Pengaturan Awal Password Admin / Owner'
                      : 'Masuk sebagai Admin / Owner Koperasi'}
                  </h1>
                  {adminStatus && !adminStatus.isReady && (
                    <p className="text-sm text-slate-700 mt-1">
                      Password khusus Admin belum diatur. Masukkan password khusus Admin Anda di bawah untuk mengaktifkannya pertama kali.
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <label htmlFor="admin-password" className="text-sm font-semibold text-[#11221B]">
                    {adminStatus && !adminStatus.isReady
                      ? 'Buat Password Khusus Admin / Owner'
                      : 'Password Khusus Admin / Owner'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowAdminPassword((prev) => !prev)}
                    className="text-sm font-medium text-[#15803D] inline-flex items-center gap-1.5"
                  >
                    {showAdminPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    {showAdminPassword ? 'Sembunyikan' : 'Lihat Password'}
                  </button>
                </div>

                <input
                  id="admin-password"
                  type={showAdminPassword ? 'text' : 'password'}
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Masukkan password Admin / Owner"
                  autoComplete={adminStatus && !adminStatus.isReady ? 'new-password' : 'current-password'}
                  required
                  className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono focus:outline-none focus:border-[#11221B]"
                />

                {adminStatus && !adminStatus.isReady && (
                  <div>
                    <label htmlFor="admin-password-confirm" className="block text-sm font-semibold text-[#11221B] mb-1">
                      Ketik Ulang Password Admin
                    </label>
                    <input
                      id="admin-password-confirm"
                      type={showAdminPassword ? 'text' : 'password'}
                      value={adminConfirmPassword}
                      onChange={(e) => setAdminConfirmPassword(e.target.value)}
                      placeholder="Ketik ulang password"
                      autoComplete="new-password"
                      required
                      className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base font-mono focus:outline-none focus:border-[#11221B]"
                    />
                  </div>
                )}

                {!isOnline && (
                  <p className="text-sm font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                    Perangkat sedang offline. Sambungkan internet untuk memverifikasi akses Admin / Owner.
                  </p>
                )}

                {adminError && (
                  <div role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
                    <span>{adminError}</span>
                    {!adminStatus && isOnline && (
                      <button
                        type="button"
                        onClick={fetchAdminStatus}
                        className="font-bold underline shrink-0"
                      >
                        Coba Lagi
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmittingAdmin || !isOnline}
                  className="w-full h-14 rounded-xl bg-[#11221B] hover:bg-[#1D352B] disabled:opacity-50 text-white text-base font-bold flex items-center justify-center gap-2 transition"
                >
                  <KeyRound className="w-5 h-5" />
                  {isSubmittingAdmin
                    ? 'Memverifikasi Akses...'
                    : adminStatus && !adminStatus.isReady
                      ? 'Aktifkan Password & Masuk Admin'
                      : 'Masuk sebagai Admin / Owner'}
                </button>
              </form>
            )}

            <div className="pt-4 border-t border-[#E2E6DF] flex items-center text-sm text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Shield className="w-4 h-4 text-[#15803D]" />
                Data Terkunci Aman
              </span>
            </div>
          </section>
        )}
      </main>
    </div>
  );
};
