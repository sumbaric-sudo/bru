import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CoopMemberSummary, EncryptedPayload } from '../src/types/plantation';

export interface SyncedKeyVaultRecord {
  memberId: string;
  cooperativeId: string;
  wrappedDekBase64: string;
  keyIvBase64: string;
  keyVersion: number;
}

export interface SyncedBlockRecord {
  blockId: string;
  memberId: string;
  cooperativeId: string;
  encryptedPayload: EncryptedPayload;
  updatedAtIso: string;
}

export interface SyncedTxRecord {
  txId: string;
  memberId: string;
  memberName: string;
  memberCode: string;
  cooperativeId: string;
  txType: 'income' | 'expense';
  monthKey: string;
  clientCreatedIso: string;
  updatedAtIso?: string;
  editCount?: number;
  syncSource: 'online' | 'offline_queue';
  syncState: 'synced' | 'pending_sync' | 'sync_error';
  encryptedPayload: EncryptedPayload;
}

interface StoredMemberEntry {
  member: CoopMemberSummary;
  pinSaltHex?: string;
  pinHashHex?: string;
  registeredAtIso: string;
  syncProtected?: boolean;
}

interface CoopSyncDatabase {
  members: Record<string, StoredMemberEntry>;
  keyVaults: Record<string, SyncedKeyVaultRecord>;
  blocks: Record<string, SyncedBlockRecord>;
  transactions: Record<string, SyncedTxRecord>;
}

export interface CoopSyncStoreConfig {
  dataFilePath: string;
  tokenSecret?: string;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,100}$/;
const MAX_SYNC_BLOCKS = 100;
const MAX_SYNC_TRANSACTIONS = 500;
const MAX_SYNC_DELETES = 500;
const FARMER_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEMO_UIDS = new Set([
  'member-hendra-01',
  'member-siti-02',
  'member-darmawan-03',
  'pengurus-koperasi-00',
]);

function isSafeId(val: unknown): val is string {
  return typeof val === 'string' && SAFE_ID_REGEX.test(val.trim());
}

function isValidIsoTimestamp(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (trimmed.length < 10 || trimmed.length > 40) return false;
  return !Number.isNaN(Date.parse(trimmed));
}

function createEmptyDb(): CoopSyncDatabase {
  return {
    members: {},
    keyVaults: {},
    blocks: {},
    transactions: {},
  };
}

function isValidEncryptedPayload(value: unknown): value is EncryptedPayload {
  if (!value || typeof value !== 'object') return false;
  const p = value as Partial<EncryptedPayload>;
  return (
    p.alg === 'AES-256-GCM' &&
    typeof p.iv === 'string' &&
    p.iv.length >= 8 &&
    p.iv.length <= 128 &&
    typeof p.ciphertext === 'string' &&
    p.ciphertext.length >= 8 &&
    p.ciphertext.length <= 64000 &&
    typeof p.keyVersion === 'number' &&
    Number.isFinite(p.keyVersion) &&
    p.keyVersion >= 1
  );
}

function sanitizeMember(input: unknown): CoopMemberSummary | null {
  if (!input || typeof input !== 'object') return null;
  const m = input as Partial<CoopMemberSummary>;
  if (
    !isSafeId(m.uid) ||
    typeof m.displayName !== 'string' ||
    m.displayName.trim().length < 2 ||
    m.displayName.trim().length > 100 ||
    typeof m.memberCode !== 'string' ||
    m.memberCode.trim().length < 2 ||
    m.memberCode.trim().length > 32 ||
    !isSafeId(m.cooperativeId) ||
    typeof m.totalHectares !== 'number' ||
    !Number.isFinite(m.totalHectares) ||
    m.totalHectares <= 0 ||
    m.totalHectares > 5000
  ) {
    return null;
  }

  return {
    uid: m.uid.trim(),
    displayName: m.displayName.trim(),
    memberCode: m.memberCode.trim().toUpperCase(),
    cooperativeId: m.cooperativeId.trim(),
    // Never accept privileged role escalation from unauthenticated client sync payloads
    role: 'anggota',
    totalHectares: Number(m.totalHectares),
    village: typeof m.village === 'string' && m.village.trim() ? m.village.trim().slice(0, 140) : undefined,
    phone: typeof m.phone === 'string' && m.phone.trim() ? m.phone.trim().slice(0, 32) : undefined,
  };
}

function sanitizeKeyVault(input: unknown): SyncedKeyVaultRecord | null {
  if (!input || typeof input !== 'object') return null;
  const k = input as Partial<SyncedKeyVaultRecord>;
  if (
    !isSafeId(k.memberId) ||
    !isSafeId(k.cooperativeId) ||
    typeof k.wrappedDekBase64 !== 'string' ||
    k.wrappedDekBase64.length < 16 ||
    k.wrappedDekBase64.length > 1024 ||
    typeof k.keyIvBase64 !== 'string' ||
    k.keyIvBase64.length < 8 ||
    k.keyIvBase64.length > 256
  ) {
    return null;
  }
  return {
    memberId: k.memberId.trim(),
    cooperativeId: k.cooperativeId.trim(),
    wrappedDekBase64: k.wrappedDekBase64,
    keyIvBase64: k.keyIvBase64,
    keyVersion: typeof k.keyVersion === 'number' && Number.isFinite(k.keyVersion) ? Math.max(1, Math.floor(k.keyVersion)) : 1,
  };
}

function sanitizeBlock(input: unknown, expectedMemberId: string): SyncedBlockRecord | null {
  if (!input || typeof input !== 'object') return null;
  const b = input as Partial<SyncedBlockRecord>;
  if (
    !isSafeId(b.blockId) ||
    b.memberId !== expectedMemberId ||
    !isSafeId(b.cooperativeId) ||
    !isValidEncryptedPayload(b.encryptedPayload)
  ) {
    return null;
  }
  return {
    blockId: b.blockId.trim(),
    memberId: expectedMemberId,
    cooperativeId: b.cooperativeId.trim(),
    encryptedPayload: b.encryptedPayload,
    updatedAtIso: isValidIsoTimestamp(b.updatedAtIso) ? b.updatedAtIso.trim() : new Date().toISOString(),
  };
}

function sanitizeTx(input: unknown, expectedMemberId: string): SyncedTxRecord | null {
  if (!input || typeof input !== 'object') return null;
  const t = input as Partial<SyncedTxRecord>;
  if (
    !isSafeId(t.txId) ||
    t.memberId !== expectedMemberId ||
    typeof t.memberName !== 'string' ||
    !t.memberName.trim() ||
    typeof t.memberCode !== 'string' ||
    !t.memberCode.trim() ||
    !isSafeId(t.cooperativeId) ||
    (t.txType !== 'income' && t.txType !== 'expense') ||
    typeof t.monthKey !== 'string' ||
    !/^\d{4}-\d{2}$/.test(t.monthKey) ||
    !isValidIsoTimestamp(t.clientCreatedIso) ||
    !isValidEncryptedPayload(t.encryptedPayload)
  ) {
    return null;
  }
  return {
    txId: t.txId.trim(),
    memberId: expectedMemberId,
    memberName: t.memberName.trim().slice(0, 120),
    memberCode: t.memberCode.trim().slice(0, 32),
    cooperativeId: t.cooperativeId.trim(),
    txType: t.txType,
    monthKey: t.monthKey,
    clientCreatedIso: t.clientCreatedIso.trim(),
    updatedAtIso: isValidIsoTimestamp(t.updatedAtIso) ? t.updatedAtIso.trim() : undefined,
    editCount:
      typeof t.editCount === 'number' && Number.isFinite(t.editCount)
        ? Math.max(0, Math.floor(t.editCount))
        : undefined,
    syncSource: t.syncSource === 'offline_queue' ? 'offline_queue' : 'online',
    syncState: 'synced',
    encryptedPayload: t.encryptedPayload,
  };
}

function resolveSigningSecret(dataFilePath: string, explicitSecret?: string): Buffer {
  if (explicitSecret && explicitSecret.trim().length >= 16) {
    return Buffer.from(explicitSecret.trim(), 'utf8');
  }
  const secretPath = path.join(path.dirname(dataFilePath), 'coop-token-secret.key');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        return Buffer.from(existing, 'hex');
      }
    }
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(secretPath, generated.toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return generated;
  } catch {
    try {
      const retry = fs.readFileSync(secretPath, 'utf8').trim();
      if (retry.length >= 32) return Buffer.from(retry, 'hex');
    } catch {
      // Fallback to process-local random secret if disk write fails
    }
    return crypto.randomBytes(32);
  }
}

export function createCoopSyncStore(config: CoopSyncStoreConfig) {
  const failedRecoverAttempts = new Map<string, { count: number; resetAt: number }>();
  const signingSecret = resolveSigningSecret(config.dataFilePath, config.tokenSecret);

  const pruneRecoverAttempts = (now = Date.now()) => {
    for (const [key, entry] of failedRecoverAttempts.entries()) {
      if (now >= entry.resetAt) {
        failedRecoverAttempts.delete(key);
      }
    }
  };

  const issueFarmerToken = (uid: string): string => {
    const payloadObj = {
      role: 'anggota',
      uid,
      jti: crypto.randomUUID(),
      exp: Date.now() + FARMER_TOKEN_TTL_MS,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', signingSecret)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sigB64}`;
  };

  const verifyFarmerToken = (token: string | undefined, expectedUid: string): boolean => {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return false;

    const expectedSig = crypto
      .createHmac('sha256', signingSecret)
      .update(payloadB64)
      .digest('base64url');
    const actualBuf = Buffer.from(sigB64, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        role?: string;
        uid?: string;
        exp?: number;
      };
      return (
        parsed.role === 'anggota' &&
        parsed.uid === expectedUid &&
        typeof parsed.exp === 'number' &&
        Date.now() < parsed.exp
      );
    } catch {
      return false;
    }
  };

  const readDb = (): CoopSyncDatabase => {
    try {
      if (!fs.existsSync(config.dataFilePath)) return createEmptyDb();
      const raw = fs.readFileSync(config.dataFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CoopSyncDatabase>;
      return {
        members: parsed.members ?? {},
        keyVaults: parsed.keyVaults ?? {},
        blocks: parsed.blocks ?? {},
        transactions: parsed.transactions ?? {},
      };
    } catch {
      return createEmptyDb();
    }
  };

  const writeDb = (db: CoopSyncDatabase) => {
    const dir = path.dirname(config.dataFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${config.dataFilePath}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmpPath, config.dataFilePath);
  };

  const allocateUniqueMemberCode = (db: CoopSyncDatabase, preferredCode: string): string => {
    const existingCodes = new Set([
      'KSM-008',
      'KSM-014',
      'KSM-021',
      'PGR-001',
      ...Object.values(db.members).map((entry) => entry.member.memberCode.toUpperCase()),
    ]);
    const normalizedPreferred = preferredCode.trim().toUpperCase();
    if (normalizedPreferred && !existingCodes.has(normalizedPreferred)) {
      return normalizedPreferred;
    }
    let idx = 16;
    while (idx < 9999) {
      const candidate = `KSM-${String(idx).padStart(3, '0')}`;
      if (!existingCodes.has(candidate)) return candidate;
      idx += 1;
    }
    return `KSM-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  };

  const registerFarmer = (input: {
    member: unknown;
    pin?: string;
    keyVault: unknown;
    initialBlock?: unknown;
  }):
    | { ok: true; member: CoopMemberSummary; farmerToken: string }
    | { ok: false; status: number; error: string } => {
    const sanitizedMember = sanitizeMember(input.member);
    if (!sanitizedMember) {
      return { ok: false, status: 400, error: 'Data profil petani tidak valid.' };
    }
    const keyVault = sanitizeKeyVault(input.keyVault);
    if (!keyVault || keyVault.memberId !== sanitizedMember.uid) {
      return { ok: false, status: 400, error: 'Data kunci enkripsi petani tidak valid.' };
    }

    const db = readDb();
    if (db.members[sanitizedMember.uid]) {
      return { ok: false, status: 409, error: 'Akun anggota sudah terdaftar.' };
    }

    const nowIso = new Date().toISOString();
    const assignedCode = allocateUniqueMemberCode(db, sanitizedMember.memberCode);
    const finalMember: CoopMemberSummary = {
      ...sanitizedMember,
      role: 'anggota',
      memberCode: assignedCode,
      approvalStatus: 'pending',
      requestedAtIso: nowIso,
    };

    const rawPin = typeof input.pin === 'string' ? input.pin.trim() : '';
    let pinSaltHex: string | undefined;
    let pinHashHex: string | undefined;
    if (rawPin) {
      if (!/^\d{4}$/.test(rawPin)) {
        return { ok: false, status: 400, error: 'PIN pemulihan harus 4 digit angka.' };
      }
      pinSaltHex = crypto.randomBytes(16).toString('hex');
      pinHashHex = crypto.scryptSync(rawPin, Buffer.from(pinSaltHex, 'hex'), 64).toString('hex');
    }

    if (input.initialBlock !== undefined && input.initialBlock !== null) {
      const block = sanitizeBlock(input.initialBlock, finalMember.uid);
      if (!block) {
        return { ok: false, status: 400, error: 'Data blok kebun awal tidak valid.' };
      }
      db.blocks[block.blockId] = block;
    }

    db.members[finalMember.uid] = {
      member: finalMember,
      pinSaltHex,
      pinHashHex,
      registeredAtIso: nowIso,
      syncProtected: true,
    };
    db.keyVaults[finalMember.uid] = keyVault;

    writeDb(db);
    return {
      ok: true,
      member: finalMember,
      farmerToken: issueFarmerToken(finalMember.uid),
    };
  };

  const syncMemberRecords = (input: {
    member?: unknown;
    keyVault?: unknown;
    blocks?: unknown[];
    transactions?: unknown[];
    deletedTxIds?: unknown[];
    auth?: {
      adminVerified?: boolean;
      farmerToken?: string;
    };
  }):
    | { ok: true; syncedTxCount: number; syncedBlockCount: number; farmerToken?: string }
    | { ok: false; status: number; error: string } => {
    const member = sanitizeMember(input.member);
    if (!member) {
      return { ok: false, status: 400, error: 'Identitas anggota untuk sinkronisasi tidak valid.' };
    }

    if (
      (Array.isArray(input.blocks) && input.blocks.length > MAX_SYNC_BLOCKS) ||
      (Array.isArray(input.transactions) && input.transactions.length > MAX_SYNC_TRANSACTIONS) ||
      (Array.isArray(input.deletedTxIds) && input.deletedTxIds.length > MAX_SYNC_DELETES)
    ) {
      return { ok: false, status: 400, error: 'Jumlah data sinkronisasi melebihi batas per permintaan.' };
    }

    const db = readDb();
    const existing = db.members[member.uid];
    const isAdminVerified = input.auth?.adminVerified === true;
    const hasValidFarmerToken = verifyFarmerToken(input.auth?.farmerToken, member.uid);

    if (existing && (existing.syncProtected || existing.pinHashHex)) {
      if (!isAdminVerified && !hasValidFarmerToken) {
        return {
          ok: false,
          status: 401,
          error: 'Sesi anggota tidak valid atau kedaluwarsa. Masuk ulang menggunakan Kode Anggota & PIN.',
        };
      }
    }

    if (existing) {
      const approvalStatus = existing.member.approvalStatus ?? 'approved';
      if (approvalStatus !== 'approved' && !isAdminVerified) {
        return {
          ok: false,
          status: 403,
          error:
            approvalStatus === 'rejected'
              ? existing.member.rejectionReason || 'Pendaftaran akun Anda ditolak oleh Admin / Owner Koperasi.'
              : 'Akun Anda masih menunggu persetujuan Admin / Owner Koperasi.',
        };
      }
    }

    let issuedToken: string | undefined;
    if (!existing) {
      if (!isAdminVerified && !DEMO_UIDS.has(member.uid)) {
        return {
          ok: false,
          status: 403,
          error: 'Akun baru harus didaftarkan dan disetujui Admin / Owner Koperasi terlebih dahulu.',
        };
      }
      db.members[member.uid] = {
        member: { ...member, role: 'anggota', approvalStatus: 'approved' },
        registeredAtIso: new Date().toISOString(),
        syncProtected: true,
      };
      if (!isAdminVerified && !hasValidFarmerToken) {
        issuedToken = issueFarmerToken(member.uid);
      }
    } else {
      // Preserve assigned server memberCode, role, approval metadata, and PIN hash while updating profile
      db.members[member.uid] = {
        ...existing,
        syncProtected: true,
        member: {
          ...member,
          role: existing.member.role,
          memberCode: existing.member.memberCode,
          approvalStatus: existing.member.approvalStatus ?? 'approved',
          requestedAtIso: existing.member.requestedAtIso,
          approvedAtIso: existing.member.approvedAtIso,
          rejectionReason: existing.member.rejectionReason,
        },
      };
      if (!existing.syncProtected && !isAdminVerified && !hasValidFarmerToken) {
        issuedToken = issueFarmerToken(member.uid);
      }
    }

    if (input.keyVault) {
      const keyVault = sanitizeKeyVault(input.keyVault);
      if (keyVault && keyVault.memberId === member.uid && (!db.keyVaults[member.uid] || isAdminVerified || hasValidFarmerToken)) {
        db.keyVaults[member.uid] = keyVault;
      }
    }

    let syncedBlockCount = 0;
    if (Array.isArray(input.blocks)) {
      for (const rawBlk of input.blocks) {
        const blk = sanitizeBlock(rawBlk, member.uid);
        if (blk) {
          const existingBlk = db.blocks[blk.blockId];
          if (existingBlk && existingBlk.memberId !== member.uid) continue;
          db.blocks[blk.blockId] = blk;
          syncedBlockCount += 1;
        }
      }
    }

    let syncedTxCount = 0;
    if (Array.isArray(input.transactions)) {
      for (const rawTx of input.transactions) {
        const tx = sanitizeTx(rawTx, member.uid);
        if (tx) {
          const existingTx = db.transactions[tx.txId];
          if (existingTx && existingTx.memberId !== member.uid) continue;
          db.transactions[tx.txId] = tx;
          syncedTxCount += 1;
        }
      }
    }

    if (Array.isArray(input.deletedTxIds)) {
      for (const rawId of input.deletedTxIds) {
        if (isSafeId(rawId) && db.transactions[rawId]?.memberId === member.uid) {
          delete db.transactions[rawId];
        }
      }
    }

    writeDb(db);
    return { ok: true, syncedTxCount, syncedBlockCount, farmerToken: issuedToken };
  };

  const recoverFarmer = (
    memberCode: string,
    pin: string,
    clientKey = 'default'
  ):
    | {
        ok: true;
        member: CoopMemberSummary;
        farmerToken: string;
        keyVault: SyncedKeyVaultRecord | null;
        blocks: SyncedBlockRecord[];
        transactions: SyncedTxRecord[];
      }
    | {
        ok: false;
        status: number;
        error: string;
        approvalStatus?: 'pending' | 'rejected';
        member?: CoopMemberSummary;
        farmerToken?: string;
      } => {
    const normalizedCode = typeof memberCode === 'string' ? memberCode.trim().toUpperCase() : '';
    const trimmedPin = typeof pin === 'string' ? pin.trim() : '';
    const rateKey = `${clientKey}::${normalizedCode}`;

    const now = Date.now();
    pruneRecoverAttempts(now);
    const rateEntry = failedRecoverAttempts.get(rateKey);
    if (rateEntry && now < rateEntry.resetAt && rateEntry.count >= 8) {
      return {
        ok: false,
        status: 429,
        error: 'Terlalu banyak percobaan PIN salah. Tunggu 5 menit lagi.',
      };
    }

    if (!normalizedCode || !/^\d{4}$/.test(trimmedPin)) {
      return { ok: false, status: 400, error: 'Masukkan Kode Anggota dan 4 angka PIN pemulihan.' };
    }

    const db = readDb();
    const hit = Object.values(db.members).find(
      (entry) => entry.member.memberCode.toUpperCase() === normalizedCode
    );

    if (!hit || !hit.pinHashHex || !hit.pinSaltHex) {
      const prev = failedRecoverAttempts.get(rateKey);
      failedRecoverAttempts.set(
        rateKey,
        !prev || now >= prev.resetAt
          ? { count: 1, resetAt: now + 5 * 60 * 1000 }
          : { count: prev.count + 1, resetAt: prev.resetAt }
      );
      return {
        ok: false,
        status: 401,
        error: 'Kode Anggota atau PIN 4 angka tidak cocok.',
      };
    }

    const expectedBuf = Buffer.from(hit.pinHashHex, 'hex');
    const actualBuf = crypto.scryptSync(
      trimmedPin,
      Buffer.from(hit.pinSaltHex, 'hex'),
      expectedBuf.length
    );

    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      const prev = failedRecoverAttempts.get(rateKey);
      failedRecoverAttempts.set(
        rateKey,
        !prev || now >= prev.resetAt
          ? { count: 1, resetAt: now + 5 * 60 * 1000 }
          : { count: prev.count + 1, resetAt: prev.resetAt }
      );
      return {
        ok: false,
        status: 401,
        error: 'Kode Anggota atau PIN 4 angka tidak cocok.',
      };
    }

    failedRecoverAttempts.delete(rateKey);
    const uid = hit.member.uid;
    const approvalStatus = hit.member.approvalStatus ?? 'approved';
    if (approvalStatus === 'pending') {
      return {
        ok: false,
        status: 403,
        approvalStatus: 'pending',
        member: hit.member,
        farmerToken: issueFarmerToken(uid),
        error: 'Akun Anda sedang menunggu persetujuan Admin / Owner Koperasi.',
      };
    }
    if (approvalStatus === 'rejected') {
      return {
        ok: false,
        status: 403,
        approvalStatus: 'rejected',
        error: hit.member.rejectionReason || 'Pendaftaran akun Anda ditolak oleh Admin / Owner Koperasi.',
      };
    }

    return {
      ok: true,
      member: hit.member,
      farmerToken: issueFarmerToken(uid),
      keyVault: db.keyVaults[uid] ?? null,
      blocks: Object.values(db.blocks).filter((b) => b.memberId === uid),
      transactions: Object.values(db.transactions).filter((t) => t.memberId === uid),
    };
  };

  const getApprovalStatus = (
    uid: string,
    farmerToken: string | undefined
  ):
    | {
        ok: true;
        approvalStatus: 'pending' | 'approved' | 'rejected';
        member: CoopMemberSummary;
        keyVault?: SyncedKeyVaultRecord | null;
        blocks?: SyncedBlockRecord[];
        transactions?: SyncedTxRecord[];
      }
    | { ok: false; status: number; error: string } => {
    if (!isSafeId(uid) || !verifyFarmerToken(farmerToken, uid)) {
      return { ok: false, status: 401, error: 'Sesi verifikasi persetujuan tidak valid.' };
    }
    const db = readDb();
    const entry = db.members[uid];
    if (!entry) {
      return { ok: false, status: 404, error: 'Permintaan akun tidak ditemukan.' };
    }
    const status = entry.member.approvalStatus ?? 'approved';
    if (status === 'approved') {
      return {
        ok: true,
        approvalStatus: 'approved',
        member: { ...entry.member, approvalStatus: 'approved' },
        keyVault: db.keyVaults[uid] ?? null,
        blocks: Object.values(db.blocks).filter((b) => b.memberId === uid),
        transactions: Object.values(db.transactions).filter((t) => t.memberId === uid),
      };
    }
    return {
      ok: true,
      approvalStatus: status,
      member: entry.member,
    };
  };

  const approveMember = (
    uid: string
  ):
    | {
        ok: true;
        member: CoopMemberSummary;
        keyVault: SyncedKeyVaultRecord | null;
        blocks: SyncedBlockRecord[];
        transactions: SyncedTxRecord[];
      }
    | { ok: false; status: number; error: string } => {
    if (!isSafeId(uid)) {
      return { ok: false, status: 400, error: 'ID anggota tidak valid.' };
    }
    const db = readDb();
    const entry = db.members[uid];
    if (!entry) {
      return { ok: false, status: 404, error: 'Data pendaftaran anggota tidak ditemukan.' };
    }
    const approvedMember: CoopMemberSummary = {
      ...entry.member,
      approvalStatus: 'approved',
      approvedAtIso: entry.member.approvedAtIso || new Date().toISOString(),
    };
    delete approvedMember.rejectionReason;
    db.members[uid] = {
      ...entry,
      member: approvedMember,
    };
    writeDb(db);
    return {
      ok: true,
      member: approvedMember,
      keyVault: db.keyVaults[uid] ?? null,
      blocks: Object.values(db.blocks).filter((b) => b.memberId === uid),
      transactions: Object.values(db.transactions).filter((t) => t.memberId === uid),
    };
  };

  const rejectMember = (
    uid: string,
    reason?: string
  ):
    | { ok: true; member: CoopMemberSummary }
    | { ok: false; status: number; error: string } => {
    if (!isSafeId(uid)) {
      return { ok: false, status: 400, error: 'ID anggota tidak valid.' };
    }
    const db = readDb();
    const entry = db.members[uid];
    if (!entry) {
      return { ok: false, status: 404, error: 'Data pendaftaran anggota tidak ditemukan.' };
    }
    const cleanReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim().slice(0, 160)
        : 'Permintaan pendaftaran akun ditolak oleh Admin / Owner Koperasi.';
    const rejectedMember: CoopMemberSummary = {
      ...entry.member,
      approvalStatus: 'rejected',
      rejectionReason: cleanReason,
    };
    db.members[uid] = {
      ...entry,
      member: rejectedMember,
    };
    writeDb(db);
    return {
      ok: true,
      member: rejectedMember,
    };
  };

  const cancelPendingFarmer = (
    uid: string,
    farmerToken: string | undefined
  ): { ok: true; uid: string } | { ok: false; status: number; error: string } => {
    if (!isSafeId(uid) || !verifyFarmerToken(farmerToken, uid)) {
      return { ok: false, status: 401, error: 'Sesi pembatalan pendaftaran tidak valid.' };
    }
    const db = readDb();
    const entry = db.members[uid];
    if (!entry) {
      return { ok: true, uid };
    }
    if ((entry.member.approvalStatus ?? 'approved') !== 'pending') {
      return {
        ok: false,
        status: 409,
        error: 'Pendaftaran sudah diproses oleh Admin dan tidak dapat dibatalkan.',
      };
    }

    delete db.members[uid];
    delete db.keyVaults[uid];
    for (const [blockId, blk] of Object.entries(db.blocks)) {
      if (blk.memberId === uid) {
        delete db.blocks[blockId];
      }
    }
    writeDb(db);
    return { ok: true, uid };
  };

  const getAdminVault = () => {
    const db = readDb();
    return {
      members: Object.values(db.members).map((entry) => entry.member),
      keyVaults: Object.values(db.keyVaults),
      blocks: Object.values(db.blocks),
      transactions: Object.values(db.transactions),
    };
  };

  return {
    registerFarmer,
    cancelPendingFarmer,
    syncMemberRecords,
    recoverFarmer,
    getApprovalStatus,
    approveMember,
    rejectMember,
    getAdminVault,
    verifyFarmerToken,
  };
}
