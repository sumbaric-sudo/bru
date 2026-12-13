import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  LogOut,
  RefreshCw,
  Shield,
  Sprout,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  ApprovalStatus,
  CloudAuthUser,
  CoopMemberSummary,
  FarmerRegistrationInput,
} from '../types/plantation';
import {
  formatFriendlyErrorMessage,
  validateFarmerIdentityStep,
  validateFarmerRegistrationInput,
} from '../utils/authValidation';
import { PALM_VARIETY_GROUPS } from '../utils/palmVarieties';
import { DEFAULT_COOP_NAME } from '../utils/seedData';
import { loadLocalDemoProfiles } from '../utils/vaultService';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthPortalProps {
  isOnline: boolean;
  authError: string | null;
  cloudAuthUser: CloudAuthUser | null;
  cloudOnboardingNeeded: boolean;
  pendingCloudMember: CoopMemberSummary | null;
  isCheckingPendingCloud?: boolean;
  onGoogleSignIn: () => Promise<void>;
  onGoogleSignOut: () => Promise<void>;
  onCloudFarmerRegister: (input: FarmerRegistrationInput) => Promise<void>;
  onCheckPendingCloud?: () => Promise<ApprovalStatus | 'deleted'>;
  onCancelPendingCloud: () => Promise<void>;
  onResubmitRejectedCloud: () => void;
  onSelectDemoMember: (member: CoopMemberSummary) => Promise<void>;
  onCreateLocalDemoFarmer: (input: FarmerRegistrationInput) => Promise<void>;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({
  isOnline,
  authError,
  cloudAuthUser,
  cloudOnboardingNeeded,
  pendingCloudMember,
  isCheckingPendingCloud = false,
  onGoogleSignIn,
  onGoogleSignOut,
  onCloudFarmerRegister,
  onCheckPendingCloud,
  onCancelPendingCloud,
  onResubmitRejectedCloud,
  onSelectDemoMember,
  onCreateLocalDemoFarmer,
}) => {
  const [isSigningInGoogle, setIsSigningInGoogle] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // 2-step farmer form (used for Cloud onboarding OR optional local offline demo)
  const [formMode, setFormMode] = useState<'none' | 'cloud' | 'local'>('none');
  const [farmerStep, setFarmerStep] = useState<1 | 2>(1);
  const [displayName, setDisplayName] = useState('');
  const [village, setVillage] = useState('');
  const [phone, setPhone] = useState('');
  const [blockName, setBlockName] = useState('');
  const [hectares, setHectares] = useState('');
  const [plantingYear, setPlantingYear] = useState('');
  const [palmCount, setPalmCount] = useState('');
  const [soilType, setSoilType] = useState<'' | 'Mineral' | 'Gambut' | 'Bukit'>('');
  const [variety, setVariety] = useState('');
  const [farmerError, setFarmerError] = useState<string | null>(null);
  const [isSubmittingFarmer, setIsSubmittingFarmer] = useState(false);
  const [isCancellingPending, setIsCancellingPending] = useState(false);
  const [pendingCheckNote, setPendingCheckNote] = useState<string | null>(null);

  // Offline local demo profiles (only shown when not signed in with Google)
  const [showDemoSection, setShowDemoSection] = useState(false);
  const [demoProfiles, setDemoProfiles] = useState<CoopMemberSummary[]>([]);

  const resetFarmerFormFields = () => {
    setDisplayName('');
    setVillage('');
    setPhone('');
    setBlockName('');
    setHectares('');
    setPlantingYear('');
    setPalmCount('');
    setSoilType('');
    setVariety('');
  };

  useEffect(() => {
    if (!cloudAuthUser) {
      loadLocalDemoProfiles()
        .then(setDemoProfiles)
        .catch(() => setDemoProfiles([]));
    }
  }, [cloudAuthUser]);

  // Sync form state when Cloud onboarding becomes active without bouncing Step 2 back to Step 1
  useEffect(() => {
    if (cloudAuthUser && cloudOnboardingNeeded) {
      setFormMode((prev) => {
        if (prev !== 'cloud') {
          resetFarmerFormFields();
          setFarmerStep(1);
          setFarmerError(null);
        }
        return 'cloud';
      });
    } else if (cloudAuthUser && pendingCloudMember) {
      setFormMode('none');
      setFarmerStep(1);
      setFarmerError(null);
    } else if (!cloudAuthUser) {
      setFormMode((prev) => {
        if (prev === 'cloud') {
          setFarmerStep(1);
          setFarmerError(null);
          return 'none';
        }
        return prev;
      });
    }
  }, [cloudAuthUser, cloudOnboardingNeeded, pendingCloudMember]);

  const handleGoogleClick = async () => {
    setLocalError(null);
    setIsSigningInGoogle(true);
    try {
      await onGoogleSignIn();
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Gagal masuk dengan akun Google.'
      );
    } finally {
      setIsSigningInGoogle(false);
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
      blockName: blockName.trim(),
      hectares: Number(hectares),
      plantingYear: Number(plantingYear),
      palmCount: Number(palmCount),
      soilType: soilType as 'Mineral' | 'Gambut' | 'Bukit',
      variety,
    };

    const err = validateFarmerRegistrationInput(payload);
    if (err) {
      setFarmerError(err);
      return;
    }

    setIsSubmittingFarmer(true);
    try {
      if (formMode === 'cloud') {
        await onCloudFarmerRegister(payload);
      } else {
        await onCreateLocalDemoFarmer(payload);
      }
      setFormMode('none');
      setFarmerStep(1);
      resetFarmerFormFields();
    } catch (submitErr) {
      setFarmerError(
        formatFriendlyErrorMessage(submitErr, 'Gagal menyimpan data petani.')
      );
    } finally {
      setIsSubmittingFarmer(false);
    }
  };

  const handleCancelPending = async () => {
    setLocalError(null);
    setPendingCheckNote(null);
    setIsCancellingPending(true);
    try {
      await onCancelPendingCloud();
    } catch (err) {
      setLocalError(
        formatFriendlyErrorMessage(err, 'Gagal membatalkan pendaftaran.')
      );
    } finally {
      setIsCancellingPending(false);
    }
  };

  const handleCheckPendingNow = async () => {
    if (!onCheckPendingCloud) return;
    setLocalError(null);
    setPendingCheckNote(null);
    try {
      const status = await onCheckPendingCloud();
      if (status === 'pending') {
        setPendingCheckNote(
          'Status masih menunggu tinjauan Admin. Layar ini akan masuk otomatis begitu Admin menyetujui.'
        );
      }
    } catch (err) {
      setLocalError(
        formatFriendlyErrorMessage(err, 'Gagal memeriksa status persetujuan dari server.')
      );
    }
  };

  const showTwoStepForm =
    (cloudAuthUser && cloudOnboardingNeeded && formMode === 'cloud') ||
    (!cloudAuthUser && formMode === 'local');

  const combinedError = localError || authError;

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
        {/* VIEW A: Pending Cloud Approval Auto-Sync Card */}
        {cloudAuthUser && pendingCloudMember && !cloudOnboardingNeeded && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm font-semibold text-[#15803D]">
                {DEFAULT_COOP_NAME}
              </span>
              <button
                type="button"
                onClick={onGoogleSignOut}
                className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-slate-700 inline-flex items-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                Ganti Akun Google
              </button>
            </div>

            <div
              role="status"
              aria-live="polite"
              className="p-5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 space-y-4"
            >
              <div className="flex items-start gap-3">
                <Clock className="w-5 h-5 text-[#C2410C] shrink-0 mt-0.5" />
                <div>
                  <h1 className="text-lg font-bold text-[#11221B]">
                    Menunggu Persetujuan Admin / Owner
                  </h1>
                  <p className="text-sm text-slate-800 mt-1 leading-relaxed">
                    Pendaftaran <strong className="text-[#11221B]">{pendingCloudMember.displayName}</strong>{' '}
                    <span className="font-mono">({pendingCloudMember.memberCode})</span>{' '}
                    sedang ditinjau. Jika disetujui, halaman ini otomatis masuk ke halaman utama tanpa perlu refresh. Jika tidak disetujui, Anda akan kembali ke halaman login Google.
                  </p>
                  {cloudAuthUser.email && (
                    <p className="text-xs text-slate-600 mt-2 font-mono">
                      Akun Google: {cloudAuthUser.email}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-amber-200/80">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803D]">
                  {isOnline ? (
                    <>
                      <Wifi className="w-4 h-4" />
                      Auto-sinkron aktif · Langsung masuk saat disetujui
                    </>
                  ) : (
                    <>
                      <WifiOff className="w-4 h-4 text-[#C2410C]" />
                      Menunggu sinyal internet kembali aktif
                    </>
                  )}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {onCheckPendingCloud && (
                    <button
                      type="button"
                      disabled={isCheckingPendingCloud || isCancellingPending || !isOnline}
                      onClick={handleCheckPendingNow}
                      className="h-10 px-3.5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isCheckingPendingCloud ? 'animate-spin' : ''}`} />
                      {isCheckingPendingCloud ? 'Memeriksa...' : 'Periksa Status'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isCancellingPending || isCheckingPendingCloud || !isOnline}
                    onClick={handleCancelPending}
                    className="h-10 px-3.5 rounded-xl bg-white border border-amber-300 hover:bg-amber-100/60 disabled:opacity-50 text-xs sm:text-sm font-semibold text-[#11221B]"
                  >
                    {isCancellingPending ? 'Membatalkan...' : 'Batalkan / Daftar Ulang'}
                  </button>
                </div>
              </div>
              {pendingCheckNote && (
                <p className="text-xs font-medium text-amber-900 bg-white/80 border border-amber-200 rounded-lg px-3 py-2">
                  {pendingCheckNote}
                </p>
              )}
            </div>

            {combinedError && (
              <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                {combinedError}
              </p>
            )}
          </section>
        )}

        {/* VIEW B: 2-Step Farmer Form (Cloud Onboarding or Local Offline Profile) */}
        {showTwoStepForm && farmerStep === 1 && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {formMode === 'cloud' ? (
                <button
                  type="button"
                  onClick={onGoogleSignOut}
                  className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
                >
                  <LogOut className="w-4 h-4" />
                  Ganti Akun Google
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setFormMode('none');
                    setFarmerError(null);
                  }}
                  className="h-10 px-3.5 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Kembali
                </button>
              )}
              <span className="text-sm font-semibold text-[#15803D]">
                Langkah 1 dari 2
              </span>
            </div>

            <div>
              <h1 className="text-2xl font-bold tracking-tight text-[#11221B]">
                1. Identitas Diri Petani
              </h1>
              <p className="text-sm text-slate-700 mt-1">
                {formMode === 'cloud' && cloudAuthUser?.email
                  ? `Terhubung dengan Google (${cloudAuthUser.email}) · ${DEFAULT_COOP_NAME}`
                  : `Profil Offline Lokal Perangkat · ${DEFAULT_COOP_NAME}`}
              </p>
            </div>

            <form onSubmit={handleFarmerSubmit} noValidate className="space-y-4">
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
                    placeholder="Contoh: Hendra Wijaya"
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
          </section>
        )}

        {showTwoStepForm && farmerStep === 2 && (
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

            <form onSubmit={handleFarmerSubmit} noValidate className="space-y-4">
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
                    onChange={(e) => setHectares(e.target.value)}
                    placeholder="Contoh: 3.5"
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
                    placeholder="Contoh: 2017"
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
                    placeholder="Contoh: 476"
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
                    onChange={(e) =>
                      setSoilType(e.target.value as '' | 'Mineral' | 'Gambut' | 'Bukit')
                    }
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
                  >
                    <option value="">-- Pilih Jenis Lahan --</option>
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
                    required
                    className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-base bg-white focus:outline-none focus:border-[#15803D]"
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

              {formMode === 'cloud' && !isOnline && (
                <p className="text-sm font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                  HP sedang offline. Sambungkan internet untuk mengirim permintaan pendaftaran akun baru ke Admin Koperasi.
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
                  disabled={isSubmittingFarmer || (formMode === 'cloud' && !isOnline)}
                  className="flex-1 h-14 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-base font-bold flex items-center justify-center gap-2 transition"
                >
                  <Sprout className="w-5 h-5" />
                  {isSubmittingFarmer
                    ? 'Menyimpan...'
                    : formMode === 'cloud'
                      ? 'Ajukan Pendaftaran ke Admin'
                      : 'Simpan Profil Lokal & Masuk'}
                </button>
              </div>
            </form>
          </section>
        )}

        {/* VIEW C: Initial Welcome & Google Sign-In Card */}
        {!cloudAuthUser && formMode === 'none' && (
          <section className="w-full bg-white border border-[#E2E6DF] rounded-2xl p-6 sm:p-8 space-y-6">
            <div>
              <p className="text-sm font-semibold text-[#15803D] mb-2">
                Buku Kas Perkebunan Kelapa Sawit · Tersinkron Aman
              </p>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#11221B] text-balance leading-[1.2]">
                {DEFAULT_COOP_NAME}
              </h1>
              <p className="text-sm text-slate-700 mt-2 leading-relaxed">
                Masuk dengan akun Google untuk menyinkronkan catatan panen dan biaya kebun Anda antar perangkat secara gratis dan terenkripsi.
              </p>
            </div>

            {!isOnline && (
              <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-sm font-medium">
                <WifiOff className="w-5 h-5 shrink-0" />
                <span>
                  HP sedang tanpa sinyal. Gunakan Mode Offline Lokal di bawah untuk membuka catatan di perangkat, atau sambungkan internet untuk masuk akun Google.
                </span>
              </div>
            )}

            {combinedError && (
              <p role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                {combinedError}
              </p>
            )}

            <div className="space-y-3">
              <button
                type="button"
                disabled={isSigningInGoogle || !isOnline}
                onClick={handleGoogleClick}
                className="w-full h-14 px-5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-base font-bold flex items-center justify-center gap-3 transition"
              >
                <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="currentColor"
                    d="M21.35 11.1H12v3.8h5.35c-.23 1.24-.94 2.3-2 3.01v2.5h3.23c1.89-1.74 2.77-4.3 2.77-7.31 0-.67-.06-1.34-.18-2z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 22c2.7 0 4.96-.89 6.62-2.41l-3.23-2.5c-.9.6-2.05.96-3.39.96-2.61 0-4.82-1.76-5.61-4.13H3.06v2.58A9.99 9.99 0 0 0 12 22z"
                  />
                  <path
                    fill="currentColor"
                    d="M6.39 13.92A6.01 6.01 0 0 1 6.08 12c0-.67.12-1.31.31-1.92V7.5H3.06A9.99 9.99 0 0 0 2 12c0 1.61.39 3.14 1.06 4.5l3.33-2.58z"
                  />
                  <path
                    fill="currentColor"
                    d="M12 5.95c1.47 0 2.79.51 3.83 1.5l2.87-2.87C16.95 2.95 14.7 2 12 2 8.09 2 4.71 4.24 3.06 7.5l3.33 2.58C7.18 7.71 9.39 5.95 12 5.95z"
                  />
                </svg>
                {isSigningInGoogle ? 'Menghubungkan ke Google...' : 'Masuk / Daftar dengan Google'}
              </button>
              <p className="text-xs text-slate-600 text-center">
                Admin / Owner Koperasi dan Petani cukup masuk memakai tombol Google di atas.
              </p>
            </div>

            {/* Collapsible Local / Offline Demo Mode */}
            <div className="pt-4 border-t border-[#E2E6DF] space-y-3">
              <button
                type="button"
                onClick={() => setShowDemoSection((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 text-sm font-semibold text-slate-700 hover:text-[#11221B]"
              >
                <span className="inline-flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-[#15803D]" />
                  Coba Mode Offline / Demo Perangkat (Tanpa Login Google)
                </span>
                {showDemoSection ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>

              {showDemoSection && (
                <div className="p-4 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    Data demo tersimpan hanya di HP/browser ini dan tidak dikirim ke cloud koperasi.
                  </p>
                  {demoProfiles.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {demoProfiles.map((m) => (
                        <button
                          key={m.uid}
                          type="button"
                          onClick={() => onSelectDemoMember(m)}
                          className="text-left px-3.5 py-2.5 rounded-xl border border-[#E2E6DF] bg-white hover:border-[#15803D] hover:bg-emerald-50/40 transition"
                        >
                          <p className="text-sm font-bold text-[#11221B]">{m.displayName}</p>
                          <p className="text-xs text-slate-700 font-mono">
                            {m.memberCode} · {m.totalHectares} Ha · {m.role === 'pengurus' ? 'Pengurus' : 'Petani'}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      resetFarmerFormFields();
                      setFormMode('local');
                      setFarmerStep(1);
                      setFarmerError(null);
                    }}
                    className="w-full h-11 rounded-xl border border-[#E2E6DF] bg-white hover:bg-slate-50 text-sm font-semibold text-[#11221B] inline-flex items-center justify-center gap-2"
                  >
                    <Sprout className="w-4 h-4 text-[#15803D]" />
                    Buat Profil Offline Baru di Perangkat Ini
                  </button>
                </div>
              )}
            </div>

            <div className="pt-2 flex items-center text-sm text-slate-700">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Shield className="w-4 h-4 text-[#15803D]" />
                Data Terkunci Aman · AES-256-GCM
              </span>
            </div>
          </section>
        )}
      </main>
    </div>
  );
};
