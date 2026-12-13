import type { FarmerRegistrationInput } from '../types/plantation';

export function formatFriendlyErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return fallback;
  }
  return trimmed;
}

export function validateFarmerIdentityStep(input: {
  displayName: string;
  village: string;
}): string | null {
  const name = input.displayName ? input.displayName.trim() : '';
  const village = input.village ? input.village.trim() : '';
  if (name.length < 2) {
    return 'Isi nama lengkap petani terlebih dahulu (minimal 2 huruf).';
  }
  if (name.length > 100) {
    return 'Nama lengkap petani maksimal 100 karakter.';
  }
  if (village.length < 2) {
    return 'Isi nama desa atau lokasi kebun terlebih dahulu.';
  }
  if (village.length > 120) {
    return 'Nama desa atau lokasi kebun maksimal 120 karakter.';
  }
  return null;
}

export function validateHarvestBlockInput(input: {
  name: string;
  hectares: number;
  plantingYear: number;
  palmCount: number;
  soilType: string;
  variety: string;
}): string | null {
  const blockName = input.name ? input.name.trim() : '';
  if (blockName.length < 2) {
    return 'Isi nama blok kebun (misalnya Blok A1).';
  }
  if (blockName.length > 100) {
    return 'Nama blok kebun maksimal 100 karakter.';
  }
  if (!Number.isFinite(input.hectares) || input.hectares <= 0) {
    return 'Luas kebun harus lebih dari 0 hektar.';
  }
  if (input.hectares > 5000) {
    return 'Luas kebun maksimal 5.000 hektar.';
  }
  if (
    !Number.isInteger(input.plantingYear) ||
    input.plantingYear < 1970 ||
    input.plantingYear > 2035
  ) {
    return 'Tahun tanam sawit tidak valid (contoh: 2017).';
  }
  if (
    !Number.isFinite(input.palmCount) ||
    !Number.isInteger(input.palmCount) ||
    input.palmCount < 1 ||
    input.palmCount > 1000000
  ) {
    return 'Jumlah pokok sawit harus bilangan bulat antara 1 hingga 1.000.000 batang.';
  }
  if (!['Mineral', 'Gambut', 'Bukit'].includes(input.soilType)) {
    return 'Pilih jenis lahan kebun terlebih dahulu.';
  }
  if (!input.variety || input.variety.trim().length < 2) {
    return 'Pilih jenis bibit sawit terlebih dahulu.';
  }
  return null;
}

export function validateFarmerRegistrationInput(input: FarmerRegistrationInput): string | null {
  const identityError = validateFarmerIdentityStep(input);
  if (identityError) {
    return identityError;
  }
  if (input.phone && input.phone.trim().length > 32) {
    return 'Nomor HP / WhatsApp maksimal 32 karakter.';
  }
  const blockError = validateHarvestBlockInput({
    name: input.blockName,
    hectares: input.hectares,
    plantingYear: input.plantingYear,
    palmCount: input.palmCount,
    soilType: input.soilType,
    variety: input.variety,
  });
  if (blockError) {
    return blockError;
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
