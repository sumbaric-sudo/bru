import React, { useCallback, useEffect, useState } from 'react';
import { Delete, Fingerprint, Lock, ShieldCheck, ScanFace } from 'lucide-react';
import type { SecurityLockConfig } from '../types/plantation';
import { verifyBiometricCredential, verifyNumericPin } from '../utils/crypto';

interface LockScreenProps {
  config: SecurityLockConfig;
  userName: string;
  onUnlock: () => void;
  onResetDemoLock?: () => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({
  config,
  userName,
  onUnlock,
  onResetDemoLock,
}) => {
  const hasPin = Boolean(config.pinEnabled && config.pinHashBase64 && config.pinSaltBase64);
  const hasBio = Boolean(config.biometricEnabled && config.biometricCredentialId);
  const targetLength =
    config.pinLength && config.pinLength >= 4 && config.pinLength <= 6
      ? config.pinLength
      : 4;
  const [pinDigits, setPinDigits] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const handleDigit = useCallback(
    async (digit: string) => {
      if (!hasPin || isVerifying || pinDigits.length >= targetLength) return;
      const next = pinDigits + digit;
      setPinDigits(next);
      setErrorMsg(null);

      if (next.length === targetLength) {
        if (!config.pinHashBase64 || !config.pinSaltBase64) {
          setErrorMsg('Data PIN tidak ditemukan di perangkat. Gunakan tombol Ganti Akun / Reset Kunci.');
          setPinDigits('');
          return;
        }
        setIsVerifying(true);
        try {
          const ok = await verifyNumericPin(next, config.pinHashBase64, config.pinSaltBase64);
          if (ok) {
            onUnlock();
          } else {
            setErrorMsg('PIN angka tidak sesuai. Silakan coba lagi.');
            setPinDigits('');
          }
        } catch {
          setErrorMsg('Gagal memeriksa PIN angka.');
          setPinDigits('');
        } finally {
          setIsVerifying(false);
        }
      }
    },
    [hasPin, isVerifying, pinDigits, targetLength, config.pinHashBase64, config.pinSaltBase64, onUnlock]
  );

  useEffect(() => {
    if (!hasPin) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        if (!isVerifying) {
          setErrorMsg(null);
          setPinDigits((p) => p.slice(0, -1));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasPin, handleDigit, isVerifying]);

  const handleBiometricUnlock = async () => {
    if (!config.biometricCredentialId) return;
    setErrorMsg(null);
    setIsVerifying(true);
    try {
      const verified = await verifyBiometricCredential(config.biometricCredentialId);
      if (verified) {
        onUnlock();
      } else {
        setErrorMsg('Verifikasi sidik jari / wajah dibatalkan.');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Sensor sidik jari / wajah belum merespons. Gunakan PIN angka atau masuk ulang.'
      );
    } finally {
      setIsVerifying(false);
    }
  };

  const dotIndices = Array.from({ length: targetLength }, (_, i) => i);

  return (
    <div className="min-h-screen bg-[#11221B] text-[#F7F8F5] flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center text-center mb-7">
          <div className="w-16 h-16 rounded-2xl bg-[#1D352B] border border-emerald-700/40 flex items-center justify-center mb-4">
            <Lock className="w-7 h-7 text-emerald-400" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            Buku Kas Terkunci
          </h1>
          <p className="text-base text-emerald-100/85 mt-1">
            {hasPin
              ? `${userName} · Masukkan ${targetLength} Angka PIN`
              : `${userName} · Buka dengan Sidik Jari / Wajah`}
          </p>
        </div>

        {hasPin && (
          <div
            className="flex items-center justify-center gap-4 mb-5"
            aria-label={`Indikator PIN ${targetLength} angka`}
          >
            {dotIndices.map((idx) => (
              <div
                key={idx}
                className={`w-4 h-4 rounded-full transition-colors ${
                  idx < pinDigits.length
                    ? 'bg-emerald-400'
                    : 'bg-[#1D352B] border-2 border-emerald-700/60'
                }`}
              />
            ))}
          </div>
        )}

        {errorMsg && (
          <p role="alert" className="text-center text-sm font-medium text-amber-300 mb-4 leading-relaxed">
            {errorMsg}
          </p>
        )}

        {hasPin && (
          <div className="grid grid-cols-3 gap-3.5 mb-5">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => handleDigit(digit)}
                className="h-16 rounded-2xl bg-[#1A3027] hover:bg-[#234034] active:scale-95 text-2xl font-mono font-bold text-white border border-emerald-800/40 transition"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              onClick={handleBiometricUnlock}
              disabled={!hasBio || isVerifying}
              aria-label="Buka dengan Sidik Jari atau Pengenalan Wajah"
              className="h-16 rounded-2xl bg-[#1A3027] hover:bg-[#234034] disabled:opacity-35 flex items-center justify-center text-emerald-300 border border-emerald-800/40 transition"
            >
              <Fingerprint className="w-7 h-7" />
            </button>
            <button
              type="button"
              onClick={() => handleDigit('0')}
              className="h-16 rounded-2xl bg-[#1A3027] hover:bg-[#234034] active:scale-95 text-2xl font-mono font-bold text-white border border-emerald-800/40 transition"
            >
              0
            </button>
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setPinDigits((p) => p.slice(0, -1));
              }}
              aria-label="Hapus angka PIN"
              className="h-16 rounded-2xl bg-[#1A3027] hover:bg-[#234034] active:scale-95 flex items-center justify-center text-emerald-100/90 border border-emerald-800/40 transition"
            >
              <Delete className="w-6 h-6" />
            </button>
          </div>
        )}

        <div className="space-y-3">
          {hasBio && (
            <button
              type="button"
              disabled={isVerifying}
              onClick={handleBiometricUnlock}
              className="w-full h-14 rounded-2xl bg-emerald-700/45 hover:bg-emerald-700/65 disabled:opacity-50 border border-emerald-500/40 text-white text-base font-medium flex items-center justify-center gap-2.5 transition"
            >
              <ScanFace className="w-5 h-5" />
              {isVerifying ? 'Memeriksa Sidik Jari...' : 'Buka dengan Sidik Jari / Wajah'}
            </button>
          )}

          {onResetDemoLock && (
            <button
              type="button"
              onClick={onResetDemoLock}
              className="w-full py-2.5 text-sm text-emerald-100/80 hover:text-white transition flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              {hasPin ? 'Lupa PIN? Ganti Akun & Reset Kunci' : 'Ganti Akun / Reset Kunci'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
