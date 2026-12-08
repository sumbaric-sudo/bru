import type { EncryptedPayload } from '../types/plantation';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = bytes.buffer;
  if (
    buf instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buf.byteLength
  ) {
    return buf;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function getSubtle(): SubtleCrypto {
  if (typeof globalThis.crypto?.subtle !== 'undefined') {
    return globalThis.crypto.subtle;
  }
  throw new Error('Web Crypto API tidak tersedia di lingkungan ini.');
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export async function generateMemberDataKey(): Promise<CryptoKey> {
  return getSubtle().generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function exportKeyBase64(key: CryptoKey): Promise<string> {
  const raw = await getSubtle().exportKey('raw', key);
  return bytesToBase64(new Uint8Array(raw));
}

export async function importKeyBase64(base64: string): Promise<CryptoKey> {
  const raw = base64ToBytes(base64);
  return getSubtle().importKey(
    'raw',
    toArrayBuffer(raw),
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

/**
 * Derives a cooperative key-wrapping key for a given cooperative + member pair
 * so encrypted documents remain opaque at rest while authorized cooperative
 * managers (verified by Firestore RBAC) can decrypt for transparent audits.
 */
export async function deriveCooperativeWrappingKey(
  cooperativeId: string,
  memberId: string
): Promise<CryptoKey> {
  const material = encoder.encode(`sawitkas-e2ee-v1:${cooperativeId}:${memberId}`);
  const digest = await getSubtle().digest('SHA-256', toArrayBuffer(material));
  return getSubtle().importKey(
    'raw',
    digest,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapMemberDek(
  dek: CryptoKey,
  cooperativeId: string,
  memberId: string
): Promise<{ wrappedDekBase64: string; keyIvBase64: string }> {
  const wrappingKey = await deriveCooperativeWrappingKey(cooperativeId, memberId);
  const rawDek = new Uint8Array(await getSubtle().exportKey('raw', dek));
  const iv = getRandomBytes(12);
  const ciphertext = await getSubtle().encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(rawDek)
  );
  return {
    wrappedDekBase64: bytesToBase64(new Uint8Array(ciphertext)),
    keyIvBase64: bytesToBase64(iv),
  };
}

export async function unwrapMemberDek(
  wrappedDekBase64: string,
  keyIvBase64: string,
  cooperativeId: string,
  memberId: string
): Promise<CryptoKey> {
  const wrappingKey = await deriveCooperativeWrappingKey(cooperativeId, memberId);
  const iv = base64ToBytes(keyIvBase64);
  const wrappedBytes = base64ToBytes(wrappedDekBase64);
  const rawDek = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    wrappingKey,
    toArrayBuffer(wrappedBytes)
  );
  return getSubtle().importKey(
    'raw',
    rawDek,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function encryptPayload<T>(
  data: T,
  dek: CryptoKey,
  keyVersion = 1
): Promise<EncryptedPayload> {
  const iv = getRandomBytes(12);
  const plaintext = encoder.encode(JSON.stringify(data));
  const encrypted = await getSubtle().encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    dek,
    toArrayBuffer(plaintext)
  );
  return {
    alg: 'AES-256-GCM',
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    keyVersion,
  };
}

export async function decryptPayload<T>(
  payload: EncryptedPayload,
  dek: CryptoKey
): Promise<T> {
  const iv = base64ToBytes(payload.iv);
  const ciphertext = base64ToBytes(payload.ciphertext);
  const decrypted = await getSubtle().decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(iv) },
    dek,
    toArrayBuffer(ciphertext)
  );
  return JSON.parse(decoder.decode(decrypted)) as T;
}

export async function hashNumericPin(
  pin: string,
  existingSaltBase64?: string
): Promise<{ hashBase64: string; saltBase64: string }> {
  if (!/^\d{4,6}$/.test(pin)) {
    throw new Error('PIN harus berupa 4 hingga 6 digit angka.');
  }
  const salt = existingSaltBase64 ? base64ToBytes(existingSaltBase64) : getRandomBytes(16);
  const keyMaterial = await getSubtle().importKey(
    'raw',
    toArrayBuffer(encoder.encode(pin)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await getSubtle().deriveBits(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return {
    hashBase64: bytesToBase64(new Uint8Array(derivedBits)),
    saltBase64: bytesToBase64(salt),
  };
}

export async function verifyNumericPin(
  pin: string,
  storedHashBase64: string,
  storedSaltBase64: string
): Promise<boolean> {
  if (!/^\d{4,6}$/.test(pin)) return false;
  const { hashBase64 } = await hashNumericPin(pin, storedSaltBase64);
  if (hashBase64.length !== storedHashBase64.length) return false;
  let diff = 0;
  for (let i = 0; i < hashBase64.length; i += 1) {
    diff |= hashBase64.charCodeAt(i) ^ storedHashBase64.charCodeAt(i);
  }
  return diff === 0;
}

export async function isBiometricSupported(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function registerBiometricCredential(userLabel: string): Promise<string> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    throw new Error('Perangkat ini belum mendukung autentikasi biometrik WebAuthn.');
  }
  const challenge = getRandomBytes(32);
  const userId = getRandomBytes(16);
  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge: toArrayBuffer(challenge),
      rp: { name: 'SawitKas Koperasi' },
      user: {
        id: toArrayBuffer(userId),
        name: userLabel,
        displayName: userLabel,
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' },
        { alg: -257, type: 'public-key' },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
      },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Pendaftaran biometrik dibatalkan.');
  }
  return bytesToBase64(new Uint8Array(credential.rawId));
}

export async function verifyBiometricCredential(credentialIdBase64: string): Promise<boolean> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential) {
    return false;
  }
  const challenge = getRandomBytes(32);
  const credId = base64ToBytes(credentialIdBase64);
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge: toArrayBuffer(challenge),
      allowCredentials: [
        {
          id: toArrayBuffer(credId),
          type: 'public-key',
          transports: ['internal'],
        },
      ],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  return !!assertion;
}
