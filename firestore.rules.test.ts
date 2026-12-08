import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * Security Rules Logic Verification for Dirty Dozen Attack Vectors
 * Mirrors the exact predicates enforced in firestore.rules.
 */
interface RequestContext {
  auth: { uid: string; email?: string; email_verified?: boolean } | null;
  time: number;
}

const ADMIN_EMAIL = 'pebriprasetia9@gmail.com';
const ADMIN_EMAILS = new Set<string>([ADMIN_EMAIL]);
const COOP_MANAGERS = new Set<string>(['manager-uid-1']);

const isValidId = (id: unknown): id is string =>
  typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);

const isVerifiedUser = (ctx: RequestContext): boolean =>
  ctx.auth !== null && ctx.auth.email_verified === true;

const isAdmin = (ctx: RequestContext): boolean =>
  isVerifiedUser(ctx) && typeof ctx.auth?.email === 'string' && ADMIN_EMAILS.has(ctx.auth.email);

const isPengurus = (ctx: RequestContext): boolean =>
  isAdmin(ctx) || (isVerifiedUser(ctx) && ctx.auth !== null && COOP_MANAGERS.has(ctx.auth.uid));

const hasExactKeys = (obj: Record<string, unknown>, req: string[], allowed: string[]): boolean => {
  const keys = Object.keys(obj);
  return req.every((k) => keys.includes(k)) && keys.every((k) => allowed.includes(k));
};

const isValidEncryptedPayload = (p: unknown): boolean => {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const payload = p as Record<string, unknown>;
  if (!hasExactKeys(payload, ['alg', 'iv', 'ciphertext', 'keyVersion'], ['alg', 'iv', 'ciphertext', 'keyVersion'])) return false;
  return (
    payload.alg === 'AES-256-GCM' &&
    typeof payload.iv === 'string' &&
    payload.iv.length >= 12 &&
    payload.iv.length <= 64 &&
    typeof payload.ciphertext === 'string' &&
    payload.ciphertext.length >= 16 &&
    payload.ciphertext.length <= 16384 &&
    typeof payload.keyVersion === 'number' &&
    Number.isInteger(payload.keyVersion) &&
    payload.keyVersion >= 1 &&
    payload.keyVersion <= 100
  );
};

function canCreateUserProfile(ctx: RequestContext, userId: string, data: Record<string, unknown>): boolean {
  if (!isVerifiedUser(ctx) || !isValidId(userId)) return false;
  const req = ['uid', 'displayName', 'memberCode', 'cooperativeId', 'role', 'totalHectares', 'createdAt', 'updatedAt'];
  const allowed = [...req, 'approvalStatus', 'requestedAtIso', 'approvedAtIso', 'rejectionReason'];
  if (!hasExactKeys(data, req, allowed)) return false;
  if (data.uid !== ctx.auth?.uid || data.uid !== userId) return false;
  if (!isPengurus(ctx)) {
    if (data.role !== 'anggota' || data.approvalStatus !== 'pending') return false;
  }
  if (data.createdAt !== ctx.time || data.updatedAt !== ctx.time) return false;
  return true;
}

function canReadTransaction(ctx: RequestContext, existing: { memberId: string }): boolean {
  if (!ctx.auth) return false;
  return existing.memberId === ctx.auth.uid || isPengurus(ctx);
}

function canCreateTransaction(ctx: RequestContext, txId: string, data: Record<string, unknown>): boolean {
  if (!isVerifiedUser(ctx) || !isValidId(txId)) return false;
  const req = ['txId', 'memberId', 'cooperativeId', 'txType', 'monthKey', 'clientCreatedIso', 'syncSource', 'encryptedPayload', 'createdAt', 'updatedAt'];
  if (!hasExactKeys(data, req, req)) return false;
  if (data.txId !== txId || data.memberId !== ctx.auth?.uid) return false;
  if (!['income', 'expense'].includes(String(data.txType))) return false;
  if (!isValidEncryptedPayload(data.encryptedPayload)) return false;
  if (data.createdAt !== ctx.time || data.updatedAt !== ctx.time) return false;
  return true;
}

test('Dirty Dozen: blocks self-role escalation to pengurus', () => {
  const ctx: RequestContext = { auth: { uid: 'farmer-1', email: 'f1@coop.id', email_verified: true }, time: 1000 };
  const allowed = canCreateUserProfile(ctx, 'farmer-1', {
    uid: 'farmer-1',
    displayName: 'Pak Hendra',
    memberCode: 'KOP-01',
    cooperativeId: 'coop-sawit',
    role: 'pengurus',
    totalHectares: 4,
    createdAt: 1000,
    updatedAt: 1000,
  });
  assert.equal(allowed, false);
});

test('Dirty Dozen: blocks shadow fields, ID poisoning, and unverified email spoofing', () => {
  const ctx: RequestContext = { auth: { uid: 'farmer-1', email: ADMIN_EMAIL, email_verified: false }, time: 1000 };
  assert.equal(isAdmin(ctx), false);

  const verifiedCtx: RequestContext = { auth: { uid: 'farmer-1', email: 'f1@coop.id', email_verified: true }, time: 1000 };
  const shadowAllowed = canCreateTransaction(verifiedCtx, 'tx-1', {
    txId: 'tx-1',
    memberId: 'farmer-1',
    cooperativeId: 'coop-sawit',
    txType: 'income',
    monthKey: '2026-12',
    clientCreatedIso: '2026-12-08T00:00:00Z',
    syncSource: 'online',
    encryptedPayload: { alg: 'AES-256-GCM', iv: 'iv123456789012', ciphertext: 'cipher123456789012', keyVersion: 1 },
    isApprovedByAdmin: true,
    createdAt: 1000,
    updatedAt: 1000,
  });
  assert.equal(shadowAllowed, false);

  const badIdAllowed = canCreateTransaction(verifiedCtx, 'tx$bad!', {
    txId: 'tx$bad!',
    memberId: 'farmer-1',
    cooperativeId: 'coop-sawit',
    txType: 'income',
    monthKey: '2026-12',
    clientCreatedIso: '2026-12-08T00:00:00Z',
    syncSource: 'online',
    encryptedPayload: { alg: 'AES-256-GCM', iv: 'iv123456789012', ciphertext: 'cipher123456789012', keyVersion: 1 },
    createdAt: 1000,
    updatedAt: 1000,
  });
  assert.equal(badIdAllowed, false);
});

test('Dirty Dozen: enforces member-to-member privacy while allowing pengurus audit', () => {
  const farmerA: RequestContext = { auth: { uid: 'farmer-a', email: 'a@coop.id', email_verified: true }, time: 1000 };
  const pengurus: RequestContext = { auth: { uid: 'manager-uid-1', email: 'm@coop.id', email_verified: true }, time: 1000 };
  assert.equal(canReadTransaction(farmerA, { memberId: 'farmer-b' }), false);
  assert.equal(canReadTransaction(farmerA, { memberId: 'farmer-a' }), true);
  assert.equal(canReadTransaction(pengurus, { memberId: 'farmer-b' }), true);
});

test('Dirty Dozen: blocks farmer self-approval on profile creation while allowing pending registration', () => {
  const farmerCtx: RequestContext = { auth: { uid: 'farmer-new', email: 'new@coop.id', email_verified: true }, time: 1000 };
  assert.equal(
    canCreateUserProfile(farmerCtx, 'farmer-new', {
      uid: 'farmer-new',
      displayName: 'Pak Baru',
      memberCode: 'KSM-NEW1',
      cooperativeId: 'coop-sawit-makmur',
      role: 'anggota',
      totalHectares: 3,
      approvalStatus: 'approved',
      createdAt: 1000,
      updatedAt: 1000,
    }),
    false
  );
  assert.equal(
    canCreateUserProfile(farmerCtx, 'farmer-new', {
      uid: 'farmer-new',
      displayName: 'Pak Baru',
      memberCode: 'KSM-NEW1',
      cooperativeId: 'coop-sawit-makmur',
      role: 'anggota',
      totalHectares: 3,
      approvalStatus: 'pending',
      createdAt: 1000,
      updatedAt: 1000,
    }),
    true
  );
});
