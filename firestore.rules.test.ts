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

const COOP_TREASURERS = new Set<string>(['bendahara-uid-1']);
const isBendahara = (ctx: RequestContext): boolean =>
  isVerifiedUser(ctx) && ctx.auth !== null && COOP_TREASURERS.has(ctx.auth.uid);
const isAdminOrTreasurer = (ctx: RequestContext): boolean =>
  isPengurus(ctx) || isBendahara(ctx);

function canBendaharaUpdateUserDues(
  ctx: RequestContext,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>
): boolean {
  if (!isBendahara(ctx)) return false;
  if (incoming.uid !== existing.uid || incoming.role !== existing.role) return false;
  if (incoming.committeeRole !== existing.committeeRole) return false;
  const allowedDiff = new Set([
    'monthlyDuesAmount',
    'unpaidDuesMonths',
    'lastDuesPaidMonth',
    'accessFrozen',
    'frozenReason',
    'frozenAtIso',
    'updatedAt',
  ]);
  const changedKeys = Object.keys(incoming).filter((k) => incoming[k] !== existing[k]);
  return changedKeys.every((k) => allowedDiff.has(k));
}

function canWriteWhileMaybeFrozen(
  ctx: RequestContext,
  userProfile: { approvalStatus?: string; accessFrozen?: boolean }
): boolean {
  if (isPengurus(ctx)) return true;
  if (!isVerifiedUser(ctx)) return false;
  const approved = !userProfile.approvalStatus || userProfile.approvalStatus === 'approved';
  const notFrozen = userProfile.accessFrozen !== true;
  return approved && notFrozen;
}

test('Dirty Dozen: enforces Bendahara scoped permissions, frozen write lock, and coopAssets RBAC', () => {
  const farmerCtx: RequestContext = { auth: { uid: 'farmer-a', email: 'a@coop.id', email_verified: true }, time: 1000 };
  const bendaharaCtx: RequestContext = { auth: { uid: 'bendahara-uid-1', email: 'b@coop.id', email_verified: true }, time: 2000 };
  const pengurusCtx: RequestContext = { auth: { uid: 'manager-uid-1', email: 'm@coop.id', email_verified: true }, time: 2000 };

  assert.equal(isAdminOrTreasurer(farmerCtx), false);
  assert.equal(isAdminOrTreasurer(bendaharaCtx), true);
  assert.equal(isAdminOrTreasurer(pengurusCtx), true);

  const existingMember = {
    uid: 'farmer-a',
    role: 'anggota',
    committeeRole: 'Anggota',
    monthlyDuesAmount: 50000,
    unpaidDuesMonths: 2,
    accessFrozen: false,
    updatedAt: 1000,
  };

  assert.equal(
    canBendaharaUpdateUserDues(bendaharaCtx, existingMember, {
      ...existingMember,
      accessFrozen: true,
      frozenReason: 'Menunggak iuran 2 bulan',
      updatedAt: 2000,
    }),
    true
  );

  // Bendahara cannot self-promote or alter committeeRole/role
  assert.equal(
    canBendaharaUpdateUserDues(bendaharaCtx, existingMember, {
      ...existingMember,
      role: 'pengurus',
      updatedAt: 2000,
    }),
    false
  );
  assert.equal(
    canBendaharaUpdateUserDues(bendaharaCtx, existingMember, {
      ...existingMember,
      committeeRole: 'Ketua',
      updatedAt: 2000,
    }),
    false
  );

  // Frozen member cannot write transactions/blocks; unfrozen member can
  assert.equal(canWriteWhileMaybeFrozen(farmerCtx, { approvalStatus: 'approved', accessFrozen: true }), false);
  assert.equal(canWriteWhileMaybeFrozen(farmerCtx, { approvalStatus: 'approved', accessFrozen: false }), true);
});

function canDeleteMemberRecord(
  ctx: RequestContext,
  existingOwnerUid: string,
  userProfile: { approvalStatus?: string; accessFrozen?: boolean }
): boolean {
  if (!isVerifiedUser(ctx)) return false;
  if (isPengurus(ctx)) return true;
  if (existingOwnerUid !== ctx.auth?.uid) return false;
  const approved = !userProfile.approvalStatus || userProfile.approvalStatus === 'approved';
  const notFrozen = userProfile.accessFrozen !== true;
  return approved && notFrozen;
}

test('Dirty Dozen: blocks frozen or unapproved members from deleting own harvestBlocks/transactions while allowing pengurus', () => {
  const farmerCtx: RequestContext = { auth: { uid: 'farmer-a', email: 'a@coop.id', email_verified: true }, time: 3000 };
  const pengurusCtx: RequestContext = { auth: { uid: 'manager-uid-1', email: 'm@coop.id', email_verified: true }, time: 3000 };

  assert.equal(canDeleteMemberRecord(farmerCtx, 'farmer-a', { approvalStatus: 'approved', accessFrozen: true }), false);
  assert.equal(canDeleteMemberRecord(farmerCtx, 'farmer-a', { approvalStatus: 'pending', accessFrozen: false }), false);
  assert.equal(canDeleteMemberRecord(farmerCtx, 'farmer-a', { approvalStatus: 'rejected', accessFrozen: false }), false);
  assert.equal(canDeleteMemberRecord(farmerCtx, 'farmer-b', { approvalStatus: 'approved', accessFrozen: false }), false);
  assert.equal(canDeleteMemberRecord(farmerCtx, 'farmer-a', { approvalStatus: 'approved', accessFrozen: false }), true);
  assert.equal(canDeleteMemberRecord(pengurusCtx, 'farmer-a', { approvalStatus: 'approved', accessFrozen: true }), true);
});

