import type { FarmerRegistrationInput } from '../types/plantation';

export function validateFarmerIdentityStep(input: {
  displayName: string;
  village: string;
}): string | null {
  if (!input.displayName || input.displayName.trim().length < 2) {
    return 'Isi nama lengkap petani terlebih dahulu (minimal 2 huruf).';
  }
  if (!input.village || input.village.trim().length < 2) {
    return 'Isi nama desa atau lokasi kebun terlebih dahulu.';
  }
  return null;
}

export function validateFarmerRegistrationInput(input: FarmerRegistrationInput): string | null {
  const identityError = validateFarmerIdentityStep(input);
  if (identityError) {
    return identityError;
  }
  if (!input.blockName || input.blockName.trim().length < 2) {
    return 'Isi nama blok kebun (misalnya Blok A1).';
  }
  if (!Number.isFinite(input.hectares) || input.hectares <= 0) {
    return 'Luas kebun harus lebih dari 0 hektar.';
  }
  if (input.hectares > 5000) {
    return 'Luas kebun maksimal 5.000 hektar.';
  }
  if (!Number.isInteger(input.plantingYear) || input.plantingYear < 1970 || input.plantingYear > 2035) {
    return 'Tahun tanam sawit tidak valid (contoh: 2017).';
  }
  if (!Number.isFinite(input.palmCount) || input.palmCount < 1) {
    return 'Jumlah pokok sawit minimal 1 batang.';
  }
  if (input.pin !== undefined && input.pin.trim() !== '' && !/^\d{4}$/.test(input.pin.trim())) {
    return 'PIN pemulihan harus terdiri dari tepat 4 angka (contoh: 2580).';
  }
  return null;
}

export function validateFarmerRecoveryInput(memberCode: string, pin: string): string | null {
  if (!memberCode || memberCode.trim().length < 4) {
    return 'Masukkan Kode Anggota koperasi Anda (contoh: KSM-019).';
  }
  if (!/^\d{4}$/.test(pin.trim())) {
    return 'Masukkan PIN 4 angka yang dibuat saat mendaftar.';
  }
  return null;
}

export function validateAdminPasswordInput(password: string, confirmPassword?: string): string | null {
  const trimmed = password.trim();
  if (trimmed.length < 6 || trimmed.length > 64) {
    return 'Password Admin minimal 6 karakter.';
  }
  if (confirmPassword !== undefined && trimmed !== confirmPassword.trim()) {
    return 'Ketik ulang password belum sama.';
  }
  return null;
}
