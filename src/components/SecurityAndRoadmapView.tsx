import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Type,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { OfflineSyncStats, SecurityLockConfig } from '../types/plantation';
import {
  hashNumericPin,
  isBiometricSupported,
  isInEmbeddedFrame,
  isSecurityLockEnabled,
  registerBiometricCredential,
} from '../utils/crypto';

interface SecurityAndRoadmapViewProps {
  securityConfig: SecurityLockConfig;
  userLabel: string;
  isOnline: boolean;
  simulatedOffline: boolean;
  largeTextMode: boolean;
  syncStats: OfflineSyncStats;
  onToggleLargeTextMode: () => void;
  onToggleSimulatedOffline: () => void;
  onSyncNow: () => Promise<void>;
  onUpdateSecurityConfig: (next: SecurityLockConfig) => Promise<void>;
  onLockNow: () => void;
}

export const SecurityAndRoadmapView: React.FC<SecurityAndRoadmapViewProps> = ({
  securityConfig,
  userLabel,
  isOnline,
  simulatedOffline,
  largeTextMode,
  syncStats,
  onToggleLargeTextMode,
  onToggleSimulatedOffline,
  onSyncNow,
  onUpdateSecurityConfig,
  onLockNow,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [showPinDigits, setShowPinDigits] = useState(false);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [inEmbeddedFrame] = useState(() => isInEmbeddedFrame());
  const [isUpdatingBio, setIsUpdatingBio] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    isBiometricSupported().then(setBiometricAvailable);
  }, []);

  const hasPinEnabled = Boolean(
    securityConfig.pinEnabled &&
      securityConfig.pinHashBase64 &&
      securityConfig.pinSaltBase64
  );
  const hasAnyLock = isSecurityLockEnabled(securityConfig);

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMessage(null);
    setErrorMessage(null);

    if (!/^\d{4,6}$/.test(pinInput)) {
      setErrorMessage('PIN harus berisi 4 angka (atau hingga 6 angka).');
      return;
    }
    if (pinInput !== pinConfirm) {
      setErrorMessage('PIN ulangan belum sama dengan PIN baru.');
      return;
    }

    try {
      const { hashBase64, saltBase64 } = await hashNumericPin(pinInput);
      await onUpdateSecurityConfig({
        ...securityConfig,
        pinEnabled: true,
        pinLength: pinInput.length,
        pinHashBase64: hashBase64,
        pinSaltBase64: saltBase64,
      });
      setPinInput('');
      setPinConfirm('');
      setStatusMessage(
        `PIN ${pinInput.length} angka berhasil disimpan dan diaktifkan. Tekan "Uji Kunci Layar" untuk mencoba membuka kunci sekarang.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menyimpan PIN keamanan.');
    }
  };

  const handleDisablePin = async () => {
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await onUpdateSecurityConfig({
        ...securityConfig,
        pinEnabled: false,
        pinLength: undefined,
        pinHashBase64: undefined,
        pinSaltBase64: undefined,
      });
      setStatusMessage('Kunci PIN angka telah dimatikan.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Gagal menonaktifkan kunci PIN.');
    }
  };

  const handleAutoLockChange = async (minutes: number) => {
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await onUpdateSecurityConfig({
        ...securityConfig,
        autoLockMinutes: minutes,
      });
      setStatusMessage(
        minutes > 0
          ? `Kunci otomatis diatur setelah ${minutes} menit tanpa aktivitas.`
          : 'Kunci otomatis saat idle dimatikan (mengunci saat aplikasi dibuka atau tekan Kunci).'
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Gagal memperbarui waktu kunci otomatis.'
      );
    }
  };

  const handleToggleBiometric = async () => {
    setStatusMessage(null);
    setErrorMessage(null);
    if (securityConfig.biometricEnabled) {
      try {
        await onUpdateSecurityConfig({
          ...securityConfig,
          biometricEnabled: false,
          biometricCredentialId: undefined,
        });
        setStatusMessage('Kunci sidik jari / pengenalan wajah dimatikan.');
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Gagal mematikan kunci sidik jari / pengenalan wajah.'
        );
      }
      return;
    }
    setIsUpdatingBio(true);
    try {
      const credentialId = await registerBiometricCredential(userLabel);
      await onUpdateSecurityConfig({
        ...securityConfig,
        biometricEnabled: true,
        biometricCredentialId: credentialId,
      });
      setStatusMessage('Sidik jari / pengenalan wajah berhasil diaktifkan di perangkat ini.');
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Gagal mengaktifkan sidik jari / wajah. Pastikan kunci layar HP sudah aktif atau gunakan PIN 4 angka.'
      );
    } finally {
      setIsUpdatingBio(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Large Text Mode Banner */}
      <section className="bg-white border border-[#E2E6DF] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
            <Type className="w-5 h-5 text-[#15803D]" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#11221B]">
              Ukuran Huruf Tampilan (Ramah Mata di Kebun)
            </h2>
            <p className="text-sm text-slate-700 mt-0.5">
              Perbesar ukuran huruf di seluruh aplikasi agar lebih nyaman dibaca tanpa kacamata.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleLargeTextMode}
          className={`h-12 px-5 rounded-xl text-sm font-bold whitespace-nowrap shrink-0 transition ${
            largeTextMode
              ? 'bg-[#15803D] text-white'
              : 'bg-[#F2F4EF] text-[#11221B] hover:bg-slate-200'
          }`}
        >
          {largeTextMode ? 'Huruf Ekstra Besar: Aktif' : 'Aktifkan Huruf Ekstra Besar'}
        </button>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* PIN & Biometric Access Card */}
        <section className="lg:col-span-6 bg-white border border-[#E2E6DF] rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-[#11221B]">
                Kunci Layar Cepat (PIN 4 Angka &amp; Sidik Jari)
              </h2>
              <p className="text-sm text-slate-700 mt-1">
                Buat PIN 4 angka yang mudah diingat untuk menjaga catatan keuangan Anda tetap rahasia.
              </p>
              <p className="text-xs font-semibold text-[#15803D] mt-1.5">
                {hasPinEnabled && securityConfig.biometricEnabled
                  ? `Status: PIN ${securityConfig.pinLength ?? 4} Angka & Sidik Jari Aktif`
                  : hasPinEnabled
                    ? `Status: PIN ${securityConfig.pinLength ?? 4} Angka Aktif`
                    : securityConfig.biometricEnabled
                      ? 'Status: Sidik Jari / Wajah Aktif'
                      : 'Status: Kunci Layar Belum Aktif'}
              </p>
            </div>
            {hasAnyLock && (
              <button
                type="button"
                onClick={onLockNow}
                className="h-11 px-4 rounded-xl bg-[#11221B] hover:bg-[#1B3329] text-white text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition"
              >
                <Lock className="w-4 h-4" />
                Kunci Sekarang
              </button>
            )}
          </div>

          <form
            onSubmit={handleSavePin}
            noValidate
            className="space-y-4 pt-3 border-t border-[#E2E6DF]"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-[#11221B]">
                Setel PIN Angka (disarankan 4 angka)
              </span>
              <button
                type="button"
                onClick={() => setShowPinDigits((prev) => !prev)}
                className="text-sm font-medium text-[#15803D] inline-flex items-center gap-1.5"
              >
                {showPinDigits ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                {showPinDigits ? 'Sembunyikan Angka' : 'Lihat Angka PIN'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="pin-new" className="block text-sm font-semibold text-[#11221B] mb-1">
                  PIN Baru (4–6 angka)
                </label>
                <input
                  id="pin-new"
                  name="sawitkas-pin-new"
                  type={showPinDigits ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                  placeholder="Contoh: 2580"
                  className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-lg font-mono tracking-widest focus:outline-none focus:border-[#15803D]"
                />
              </div>
              <div>
                <label htmlFor="pin-confirm" className="block text-sm font-semibold text-[#11221B] mb-1">
                  Ketik Ulang PIN
                </label>
                <input
                  id="pin-confirm"
                  name="sawitkas-pin-confirm"
                  type={showPinDigits ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={pinConfirm}
                  onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ''))}
                  placeholder="Ketik ulang PIN"
                  className="w-full h-12 px-3.5 rounded-xl border border-[#E2E6DF] text-lg font-mono tracking-widest focus:outline-none focus:border-[#15803D]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                className="h-12 px-5 rounded-xl bg-[#15803D] hover:bg-[#166534] text-white text-sm font-bold inline-flex items-center gap-2 transition"
              >
                <KeyRound className="w-4 h-4" />
                {hasPinEnabled ? 'Ganti PIN Angka' : 'Aktifkan PIN Angka'}
              </button>
              {hasPinEnabled && (
                <button
                  type="button"
                  onClick={handleDisablePin}
                  className="h-12 px-4 rounded-xl border border-[#E2E6DF] text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Matikan PIN
                </button>
              )}
              {hasAnyLock && (
                <button
                  type="button"
                  onClick={onLockNow}
                  className="h-12 px-4 rounded-xl border border-[#E2E6DF] bg-[#F7F8F5] hover:bg-slate-100 text-sm font-semibold text-[#11221B] inline-flex items-center gap-1.5"
                >
                  <Lock className="w-4 h-4 text-[#15803D]" />
                  Uji Kunci Layar
                </button>
              )}
            </div>
          </form>

          {hasAnyLock && (
            <div className="pt-3 border-t border-[#E2E6DF] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <label
                htmlFor="auto-lock-minutes"
                className="text-sm font-semibold text-[#11221B]"
              >
                Kunci Otomatis Jika Tidak Dipakai
              </label>
              <select
                id="auto-lock-minutes"
                value={String(securityConfig.autoLockMinutes ?? 5)}
                onChange={(e) => handleAutoLockChange(Number(e.target.value))}
                className="h-10 px-3 rounded-xl border border-[#E2E6DF] bg-white text-sm font-semibold text-[#11221B]"
              >
                <option value="1">Setelah 1 menit</option>
                <option value="5">Setelah 5 menit</option>
                <option value="15">Setelah 15 menit</option>
                <option value="0">Hanya saat dibuka / klik Kunci</option>
              </select>
            </div>
          )}

          <div className="pt-4 border-t border-[#E2E6DF] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Fingerprint className="w-6 h-6 text-[#15803D] mt-0.5 shrink-0" />
              <div>
                <p className="text-sm font-bold text-[#11221B]">
                  Masuk Pakai Sidik Jari / Wajah
                </p>
                <p className="text-sm text-slate-700 mt-0.5">
                  {inEmbeddedFrame
                    ? 'Saat dibuka di jendela pratinjau, browser membatasi sensor sidik jari. Buka di tab browser utama / aplikasi terpasang HP untuk mengaktifkan.'
                    : biometricAvailable
                      ? 'HP/laptop Anda mendukung sidik jari atau pengenalan wajah.'
                      : 'Sensor sidik jari / wajah belum terdeteksi otomatis. Anda tetap bisa menekan Aktifkan untuk mencoba atau pakai PIN 4 angka.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleBiometric}
              disabled={isUpdatingBio}
              className={`h-11 px-4 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition self-start sm:self-auto ${
                securityConfig.biometricEnabled
                  ? 'bg-emerald-50 text-[#15803D] border border-emerald-200'
                  : 'bg-[#11221B] hover:bg-[#1B3329] text-white disabled:opacity-50'
              }`}
            >
              {isUpdatingBio
                ? 'Memeriksa...'
                : securityConfig.biometricEnabled
                  ? 'Aktif (Matikan)'
                  : 'Aktifkan'}
            </button>
          </div>

          {statusMessage && (
            <p className="text-sm font-medium text-[#15803D] bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMessage}</span>
            </p>
          )}
          {errorMessage && (
            <p role="alert" className="text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
              {errorMessage}
            </p>
          )}
        </section>

        {/* Offline Sync Engine & Security Overview */}
        <section className="lg:col-span-6 bg-white border border-[#E2E6DF] rounded-2xl p-6 space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#11221B]">
              Mode Sinyal Offline & Kirim Data
            </h2>
          </div>

          <div className="p-4 rounded-xl bg-[#F7F8F5] border border-[#E2E6DF] space-y-3.5 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-700">Kondisi Sinyal Saat Ini</span>
              <span
                className={`font-bold inline-flex items-center gap-1.5 ${
                  isOnline ? 'text-[#15803D]' : 'text-[#C2410C]'
                }`}
              >
                {isOnline ? <Wifi className="w-4 h-4" /> : <WifiOff className="w-4 h-4" />}
                {isOnline
                  ? 'Ada Sinyal (Kirim Otomatis Aktif)'
                  : simulatedOffline
                    ? 'Simulasi Tanpa Sinyal (Offline)'
                    : 'Tidak Ada Sinyal (Offline)'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-700">Catatan Menunggu Sinyal</span>
              <span className="text-base font-mono font-bold tabular-nums text-[#11221B]">
                {syncStats.pendingCount} catatan di HP
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-700">Perlindungan Data</span>
              <span className="font-semibold text-[#11221B] inline-flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#15803D]" />
                Terkunci Sandi Otomatis
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onToggleSimulatedOffline}
              className={`h-12 px-4 rounded-xl border text-sm font-semibold transition ${
                simulatedOffline
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-white border-[#E2E6DF] text-[#11221B] hover:bg-slate-50'
              }`}
            >
              {simulatedOffline ? 'Kembalikan Sinyal Internet' : 'Uji Mode Tanpa Sinyal (Offline)'}
            </button>

            <button
              type="button"
              onClick={onSyncNow}
              disabled={!isOnline || syncStats.isSyncing}
              className="h-12 px-5 rounded-xl bg-[#15803D] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-2"
            >
              <RefreshCw className={`w-4 h-4 ${syncStats.isSyncing ? 'animate-spin' : ''}`} />
              {syncStats.isSyncing ? 'Sedang Mengirim...' : 'Kirim Data Sekarang'}
            </button>
          </div>

          <div className="pt-2 border-t border-[#E2E6DF]">
            <button
              type="button"
              onClick={() => setShowTechDetails((prev) => !prev)}
              className="text-xs font-medium text-slate-600 hover:text-[#11221B] underline"
            >
              {showTechDetails ? 'Sembunyikan info teknis keamanan' : 'Lihat info teknis keamanan sistem'}
            </button>
            {showTechDetails && (
              <p className="mt-2 text-xs text-slate-600 font-mono leading-relaxed">
                Payload dienkripsi di perangkat menggunakan AES-256-GCM sebelum disimpan ke IndexedDB & Firestore. PIN angka diverifikasi dengan PBKDF2-SHA256 (100.000 iterasi). Biometrik menggunakan standar WebAuthn perangkat.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
