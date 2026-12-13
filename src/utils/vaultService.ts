import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  ApprovalStatus,
  CommitteeRole,
  CoopAssetCategory,
  CoopAssetCondition,
  CoopAssetItem,
  CoopMemberSummary,
  DecryptedTransaction,
  EncryptedPayload,
  FarmerRegistrationInput,
  HarvestBlock,
  HarvestBlockPayload,
  PlantationTransactionPayload,
  TransactionType,
} from '../types/plantation';
import {
  decryptPayload,
  encryptPayload,
  generateMemberDataKey,
  unwrapMemberDek,
  wrapMemberDek,
} from './crypto';
import {
  deleteEncryptedBlock,
  deleteEncryptedTransaction,
  loadAllEncryptedTransactions,
  loadAllStoredBlocks,
  loadKeyVaultEntries,
  loadMeta,
  loadSavedCoopAssets,
  loadSavedMembers,
  purgeMemberLocalVaultData,
  saveCoopAssetsList,
  saveEncryptedBlock,
  saveEncryptedTransaction,
  saveKeyVaultEntry,
  saveMembersList,
  saveMeta,
  type StoredEncryptedTxRecord,
} from './offlineDb';
import {
  validateFarmerIdentityStep,
  validateFarmerRegistrationInput,
  validateHarvestBlockInput,
} from './authValidation';
import { findStaleSyncedBlockIds } from './calculations';
import {
  COMMITTEE_ROLES,
  canAccessCoopAssets,
  validateCoopAssetInput,
  validateMemberDuesUpdate,
  type CoopAssetFormInput,
  type MemberDuesUpdateInput,
} from './coopAssets';
import {
  getLocalTodayIso,
  validateBlockScheduleInput,
  type BlockScheduleUpdateInput,
} from './schedules';
import {
  DEFAULT_COOP_ASSETS,
  DEFAULT_COOP_ID,
  DEFAULT_MONTHLY_DUES_IDR,
  DEMO_MEMBERS,
  ensureEncryptedSeedVault,
} from './seedData';

const dekMemoryCache = new Map<string, CryptoKey>();
const PENDING_DELETED_KEY = 'pending_deleted_tx_ids';
const PENDING_BLOCKS_KEY = 'pending_block_ids';
const DEMO_UID_SET = new Set(DEMO_MEMBERS.map((m) => m.uid));
const PRIMARY_ADMIN_EMAIL = 'pebriprasetia9@gmail.com';

interface PendingDeleteEntry {
  txId: string;
  memberId: string;
}

async function loadPendingDeletes(): Promise<PendingDeleteEntry[]> {
  const raw = await loadMeta<Array<string | PendingDeleteEntry>>(PENDING_DELETED_KEY);
  if (!Array.isArray(raw)) return [];
  const normalized: PendingDeleteEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      normalized.push({ txId: item.trim(), memberId: '' });
    } else if (
      item &&
      typeof item === 'object' &&
      typeof item.txId === 'string' &&
      item.txId.trim()
    ) {
      normalized.push({
        txId: item.txId.trim(),
        memberId: typeof item.memberId === 'string' ? item.memberId.trim() : '',
      });
    }
  }
  return normalized;
}

async function savePendingDeletes(entries: PendingDeleteEntry[]): Promise<void> {
  await saveMeta(PENDING_DELETED_KEY, entries);
}

export async function countPendingDeletes(): Promise<number> {
  const entries = await loadPendingDeletes();
  return entries.length;
}

async function queuePendingDelete(txId: string, memberId = ''): Promise<void> {
  const existing = await loadPendingDeletes();
  const idx = existing.findIndex((item) => item.txId === txId);
  if (idx === -1) {
    await savePendingDeletes([...existing, { txId, memberId }]);
  } else if (memberId && !existing[idx].memberId) {
    const next = [...existing];
    next[idx] = { txId, memberId };
    await savePendingDeletes(next);
  }
}

async function loadPendingBlockIds(): Promise<string[]> {
  const raw = await loadMeta<string[]>(PENDING_BLOCKS_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.filter((id) => typeof id === 'string' && id.trim().length > 0);
}

async function savePendingBlockIds(ids: string[]): Promise<void> {
  await saveMeta(PENDING_BLOCKS_KEY, Array.from(new Set(ids)));
}

export async function countPendingBlocks(): Promise<number> {
  const ids = await loadPendingBlockIds();
  return ids.length;
}

async function queuePendingBlock(blockId: string): Promise<void> {
  const existing = await loadPendingBlockIds();
  if (!existing.includes(blockId)) {
    await savePendingBlockIds([...existing, blockId]);
  }
}

function isFirestorePermissionError(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  if (code === 'permission-denied') return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /Missing or insufficient permissions|permission-denied/i.test(msg);
}

function mapUserDocToSummary(d: Record<string, unknown>): CoopMemberSummary {
  const rawStatus = d.approvalStatus;
  const approvalStatus: ApprovalStatus =
    rawStatus === 'pending' || rawStatus === 'rejected' || rawStatus === 'approved'
      ? rawStatus
      : 'approved';
  const role = d.role === 'pengurus' ? 'pengurus' : 'anggota';
  const rawCommittee = d.committeeRole;
  const committeeRole: CommitteeRole =
    typeof rawCommittee === 'string' && COMMITTEE_ROLES.includes(rawCommittee as CommitteeRole)
      ? (rawCommittee as CommitteeRole)
      : role === 'pengurus'
        ? 'Ketua'
        : 'Anggota';

  return {
    uid: String(d.uid ?? ''),
    displayName: String(d.displayName ?? ''),
    memberCode: String(d.memberCode ?? ''),
    cooperativeId: String(d.cooperativeId ?? DEFAULT_COOP_ID),
    role,
    committeeRole,
    monthlyDuesAmount:
      typeof d.monthlyDuesAmount === 'number'
        ? d.monthlyDuesAmount
        : DEFAULT_MONTHLY_DUES_IDR,
    unpaidDuesMonths:
      typeof d.unpaidDuesMonths === 'number' ? Math.max(0, Math.round(d.unpaidDuesMonths)) : 0,
    lastDuesPaidMonth:
      typeof d.lastDuesPaidMonth === 'string' && d.lastDuesPaidMonth
        ? d.lastDuesPaidMonth
        : undefined,
    accessFrozen: d.accessFrozen === true,
    frozenReason:
      typeof d.frozenReason === 'string' && d.frozenReason ? d.frozenReason : undefined,
    frozenAtIso:
      typeof d.frozenAtIso === 'string' && d.frozenAtIso ? d.frozenAtIso : undefined,
    totalHectares: typeof d.totalHectares === 'number' ? d.totalHectares : 0,
    approvalStatus,
    requestedAtIso: typeof d.requestedAtIso === 'string' ? d.requestedAtIso : undefined,
    approvedAtIso: typeof d.approvedAtIso === 'string' ? d.approvedAtIso : undefined,
    rejectionReason: typeof d.rejectionReason === 'string' ? d.rejectionReason : undefined,
  };
}

async function getOrCreateMemberDek(
  memberId: string,
  cooperativeId: string,
  isCloudUser: boolean
): Promise<CryptoKey> {
  const cached = dekMemoryCache.get(memberId);
  if (cached) return cached;

  const localVaults = await loadKeyVaultEntries();
  const localEntry = localVaults.find((v) => v.memberId === memberId);
  if (localEntry) {
    const key = await unwrapMemberDek(
      localEntry.wrappedDekBase64,
      localEntry.keyIvBase64,
      localEntry.cooperativeId,
      memberId
    );
    dekMemoryCache.set(memberId, key);
    return key;
  }

  if (isCloudUser) {
    const path = `keyVaults/${memberId}`;
    try {
      const snap = await getDoc(doc(db, 'keyVaults', memberId));
      if (snap.exists()) {
        const data = snap.data() as {
          memberId: string;
          cooperativeId: string;
          wrappedDekBase64: string;
          keyIvBase64: string;
          keyVersion: number;
        };
        await saveKeyVaultEntry(data);
        const key = await unwrapMemberDek(
          data.wrappedDekBase64,
          data.keyIvBase64,
          data.cooperativeId,
          memberId
        );
        dekMemoryCache.set(memberId, key);
        return key;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  const freshDek = await generateMemberDataKey();
  const wrapped = await wrapMemberDek(freshDek, cooperativeId, memberId);
  const entry = {
    memberId,
    cooperativeId,
    wrappedDekBase64: wrapped.wrappedDekBase64,
    keyIvBase64: wrapped.keyIvBase64,
    keyVersion: 1,
  };
  await saveKeyVaultEntry(entry);

  if (isCloudUser) {
    const path = `keyVaults/${memberId}`;
    try {
      await setDoc(doc(db, 'keyVaults', memberId), {
        ...entry,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  dekMemoryCache.set(memberId, freshDek);
  return freshDek;
}

async function isAuthorizedCloudManager(uid: string, email: string | null): Promise<boolean> {
  if (email && email.toLowerCase() === PRIMARY_ADMIN_EMAIL) {
    return true;
  }
  try {
    const mgrSnap = await getDoc(doc(db, 'coopManagers', uid));
    return mgrSnap.exists();
  } catch {
    return false;
  }
}

async function enrichProfileWithPrivateInfo(
  uid: string,
  profile: CoopMemberSummary
): Promise<CoopMemberSummary> {
  const enriched = { ...profile };
  try {
    const pvtSnap = await getDoc(doc(db, 'users', uid, 'private', 'info'));
    if (pvtSnap.exists()) {
      const pvt = pvtSnap.data();
      if (typeof pvt.village === 'string' && pvt.village) {
        enriched.village = pvt.village;
      }
      if (typeof pvt.phone === 'string' && pvt.phone) {
        enriched.phone = pvt.phone;
      }
    }
  } catch {
    // Optional private PII enrichment
  }
  return enriched;
}

/**
 * Reads the signed-in user's Firestore approval status directly from the server
 * (bypassing stale local IndexedDB cache) so live approvals or rejections sync immediately.
 */
export async function fetchCloudUserProfileFresh(
  uid: string
): Promise<CoopMemberSummary | null> {
  const userPath = `users/${uid}`;
  const userRef = doc(db, 'users', uid);
  let snap;
  try {
    snap = await getDocFromServer(userRef);
  } catch (err) {
    if (isFirestorePermissionError(err)) {
      handleFirestoreError(err, OperationType.GET, userPath);
    }
    snap = await getDoc(userRef);
  }
  if (!snap.exists()) {
    return null;
  }
  const summary = mapUserDocToSummary(snap.data() as Record<string, unknown>);
  return enrichProfileWithPrivateInfo(uid, summary);
}

/**
 * Fetches the signed-in user's Firestore profile.
 * - For Admin/Owner/Pengurus (`isAuthorizedCloudManager`), auto-provisions the profile on first sign-in.
 * - For regular farmers without a profile yet, returns `null` so AuthPortal shows the 2-step onboarding form.
 */
export async function ensureCloudUserProfile(
  uid: string,
  displayName: string,
  email: string | null
): Promise<CoopMemberSummary | null> {
  const userPath = `users/${uid}`;
  let existingProfile: CoopMemberSummary | null = null;
  try {
    const userRef = doc(db, 'users', uid);
    let snap;
    try {
      snap = await getDocFromServer(userRef);
    } catch (serverErr) {
      if (isFirestorePermissionError(serverErr)) {
        throw serverErr;
      }
      snap = await getDoc(userRef);
    }
    if (snap.exists()) {
      existingProfile = mapUserDocToSummary(snap.data() as Record<string, unknown>);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const isManager = await isAuthorizedCloudManager(uid, email);

  if (existingProfile) {
    const enriched = await enrichProfileWithPrivateInfo(uid, existingProfile);
    if (isManager && enriched.role !== 'pengurus') {
      return { ...enriched, role: 'pengurus', approvalStatus: 'approved' };
    }
    return enriched;
  }

  // Regular farmers fill out the 2-step plantation registration form before creating their profile
  if (!isManager) {
    return null;
  }

  const shortSuffix = uid.slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, 'X') || '001';
  const safeDisplayName = (displayName || '').trim().slice(0, 100) || 'Admin / Owner Koperasi';
  const nowIso = new Date().toISOString();
  const newProfile: CoopMemberSummary = {
    uid,
    displayName: safeDisplayName,
    memberCode: `PGR-${shortSuffix}`,
    cooperativeId: DEFAULT_COOP_ID,
    role: 'pengurus',
    committeeRole: 'Ketua',
    monthlyDuesAmount: DEFAULT_MONTHLY_DUES_IDR,
    unpaidDuesMonths: 0,
    accessFrozen: false,
    totalHectares: 4.0,
    approvalStatus: 'approved',
    approvedAtIso: nowIso,
  };

  try {
    await setDoc(doc(db, 'users', uid), {
      ...newProfile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'private', 'info'), {
      uid,
      email: (email ?? '').slice(0, 160),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }

  const dek = await getOrCreateMemberDek(uid, DEFAULT_COOP_ID, true);
  const blockId = `blk-${uid.slice(0, 12)}-a1`;
  const blockPayload: HarvestBlockPayload = {
    name: 'Blok A1 · Kebun Koperasi',
    hectares: 4.0,
    plantingYear: 2017,
    palmCount: 544,
    soilType: 'Mineral',
    variety: 'DxP PPKS 540',
  };
  const encryptedPayload = await encryptPayload(blockPayload, dek, 1);
  try {
    await setDoc(doc(db, 'harvestBlocks', blockId), {
      blockId,
      memberId: uid,
      cooperativeId: DEFAULT_COOP_ID,
      encryptedPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `harvestBlocks/${blockId}`);
  }

  await saveEncryptedBlock({
    blockId,
    memberId: uid,
    cooperativeId: DEFAULT_COOP_ID,
    encryptedPayload,
    updatedAtIso: nowIso,
  });

  return newProfile;
}

/**
 * Registers or resubmits a cloud farmer profile using Firebase Auth UID + Firestore.
 */
export async function registerCloudFarmerAccount(params: {
  uid: string;
  email: string | null;
  input: FarmerRegistrationInput;
}): Promise<CoopMemberSummary> {
  const { uid, email, input } = params;
  const validationErr = validateFarmerRegistrationInput(input);
  if (validationErr) {
    throw new Error(validationErr);
  }
  const userPath = `users/${uid}`;
  const shortSuffix = uid.slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, 'X') || 'FARM';
  const nowIso = new Date().toISOString();
  const safeName = input.displayName.trim().slice(0, 100);
  const totalHectares = Number(input.hectares);

  let existingSnapExists = false;
  let existingData: Record<string, unknown> | null = null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      existingSnapExists = true;
      existingData = snap.data() as Record<string, unknown>;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (existingSnapExists && existingData) {
    const existingMember = mapUserDocToSummary(existingData);
    if (existingMember.approvalStatus === 'approved' || existingMember.approvalStatus === 'pending') {
      return existingMember;
    }
    // Resubmit rejected registration (updating both identity and plantation block payload)
    try {
      await updateDoc(doc(db, 'users', uid), {
        displayName: safeName,
        totalHectares,
        approvalStatus: 'pending',
        requestedAtIso: nowIso,
        updatedAt: serverTimestamp(),
      });
      await setDoc(
        doc(db, 'users', uid, 'private', 'info'),
        {
          uid,
          email: (email ?? '').slice(0, 160),
          phone: (input.phone?.trim() ?? '').slice(0, 32),
          village: input.village.trim().slice(0, 120),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, userPath);
    }

    const dek = await getOrCreateMemberDek(uid, DEFAULT_COOP_ID, true);
    const resubmittedBlockPayload: HarvestBlockPayload = {
      name: input.blockName.trim(),
      hectares: totalHectares,
      plantingYear: Number(input.plantingYear),
      palmCount: Math.round(Number(input.palmCount)),
      soilType: input.soilType,
      variety: input.variety,
    };
    const encryptedResubmittedBlock = await encryptPayload(resubmittedBlockPayload, dek, 1);

    let targetBlockId = `blk-${uid.slice(0, 12)}-1`;
    try {
      const blkSnap = await getDocs(
        query(collection(db, 'harvestBlocks'), where('memberId', '==', uid), limit(1))
      );
      if (!blkSnap.empty) {
        const firstDoc = blkSnap.docs[0];
        targetBlockId = firstDoc.id;
        await updateDoc(firstDoc.ref, {
          encryptedPayload: encryptedResubmittedBlock,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'harvestBlocks', targetBlockId), {
          blockId: targetBlockId,
          memberId: uid,
          cooperativeId: DEFAULT_COOP_ID,
          encryptedPayload: encryptedResubmittedBlock,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `harvestBlocks/${targetBlockId}`);
    }

    await saveEncryptedBlock({
      blockId: targetBlockId,
      memberId: uid,
      cooperativeId: DEFAULT_COOP_ID,
      encryptedPayload: encryptedResubmittedBlock,
      updatedAtIso: nowIso,
    });

    return {
      ...existingMember,
      displayName: safeName,
      totalHectares,
      approvalStatus: 'pending',
      requestedAtIso: nowIso,
      village: input.village.trim(),
      phone: input.phone?.trim() || undefined,
    };
  }

  const profile: CoopMemberSummary = {
    uid,
    displayName: safeName,
    memberCode: `KSM-${shortSuffix}`,
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    committeeRole: 'Anggota',
    monthlyDuesAmount: DEFAULT_MONTHLY_DUES_IDR,
    unpaidDuesMonths: 0,
    accessFrozen: false,
    totalHectares,
    approvalStatus: 'pending',
    requestedAtIso: nowIso,
  };

  try {
    await setDoc(doc(db, 'users', uid), {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'private', 'info'), {
      uid,
      email: (email ?? '').slice(0, 160),
      phone: (input.phone?.trim() ?? '').slice(0, 32),
      village: input.village.trim().slice(0, 120),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }

  const dek = await getOrCreateMemberDek(uid, DEFAULT_COOP_ID, true);
  const blockPayload: HarvestBlockPayload = {
    name: input.blockName.trim(),
    hectares: totalHectares,
    plantingYear: Number(input.plantingYear),
    palmCount: Math.round(Number(input.palmCount)),
    soilType: input.soilType,
    variety: input.variety,
  };
  const encryptedPayload = await encryptPayload(blockPayload, dek, 1);
  const blockId = `blk-${uid.slice(0, 12)}-1`;

  try {
    await setDoc(doc(db, 'harvestBlocks', blockId), {
      blockId,
      memberId: uid,
      cooperativeId: DEFAULT_COOP_ID,
      encryptedPayload,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `harvestBlocks/${blockId}`);
  }

  await saveEncryptedBlock({
    blockId,
    memberId: uid,
    cooperativeId: DEFAULT_COOP_ID,
    encryptedPayload,
    updatedAtIso: nowIso,
  });

  return {
    ...profile,
    village: input.village.trim(),
    phone: input.phone?.trim() || undefined,
  };
}

/**
 * Cancels a pending or rejected registration in Firestore so the farmer can re-enter details.
 */
export async function cancelPendingCloudRegistration(uid: string): Promise<void> {
  if (!uid) return;
  try {
    const blkSnap = await getDocs(
      query(collection(db, 'harvestBlocks'), where('memberId', '==', uid), limit(20))
    );
    for (const d of blkSnap.docs) {
      await deleteDoc(d.ref);
    }
  } catch {
    // Continue cleanup best-effort
  }

  try {
    await deleteDoc(doc(db, 'users', uid, 'private', 'info'));
  } catch {
    // Ignore if absent
  }

  try {
    await deleteDoc(doc(db, 'keyVaults', uid));
  } catch {
    // Ignore if absent
  }

  try {
    await deleteDoc(doc(db, 'users', uid));
  } catch (error) {
    if (isFirestorePermissionError(error)) {
      handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
    }
  }
}

export function subscribeCloudUserApproval(
  uid: string,
  onUpdate: (profile: CoopMemberSummary | null) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) {
        if (snap.metadata.fromCache) return;
        onUpdate(null);
        return;
      }
      onUpdate(mapUserDocToSummary(snap.data() as Record<string, unknown>));
    },
    (error) => {
      if (isFirestorePermissionError(error)) {
        try {
          handleFirestoreError(error, OperationType.GET, path);
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
          return;
        }
      }
      onError?.(error);
    }
  );
}

export function subscribeAdminPendingMembers(
  onPendingChange: (pendingCount: number, signatureKey: string) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const q = query(
    collection(db, 'users'),
    where('approvalStatus', '==', 'pending'),
    limit(25)
  );
  return onSnapshot(
    q,
    (snap) => {
      const signatureKey = snap.docs
        .map((d) => `${d.id}:${String(d.data()?.requestedAtIso ?? '')}`)
        .sort()
        .join('|');
      onPendingChange(snap.size, signatureKey);
    },
    (error) => {
      if (isFirestorePermissionError(error)) {
        try {
          handleFirestoreError(error, OperationType.LIST, 'users');
        } catch (wrapped) {
          onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
          return;
        }
      }
      onError?.(error);
    }
  );
}

export async function approveCoopMember(uid: string): Promise<CoopMemberSummary> {
  const path = `users/${uid}`;
  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'users', uid), {
      approvalStatus: 'approved',
      approvedAtIso: nowIso,
      rejectionReason: deleteField(),
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      throw new Error('Data anggota tidak ditemukan setelah persetujuan.');
    }
    return mapUserDocToSummary(snap.data() as Record<string, unknown>);
  } catch (error) {
    if (isFirestorePermissionError(error)) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
    throw error;
  }
}

export async function rejectCoopMember(
  uid: string,
  reason?: string
): Promise<CoopMemberSummary> {
  const path = `users/${uid}`;
  const cleanReason =
    typeof reason === 'string' && reason.trim()
      ? reason.trim().slice(0, 200)
      : 'Permintaan pendaftaran akun ditolak oleh Admin / Owner Koperasi.';
  try {
    await updateDoc(doc(db, 'users', uid), {
      approvalStatus: 'rejected',
      rejectionReason: cleanReason,
      updatedAt: serverTimestamp(),
    });
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      throw new Error('Data anggota tidak ditemukan.');
    }
    return mapUserDocToSummary(snap.data() as Record<string, unknown>);
  } catch (error) {
    if (isFirestorePermissionError(error)) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
    throw error;
  }
}

async function deleteFirestoreDocsByMember(
  collectionName: 'transactions' | 'harvestBlocks',
  memberId: string
): Promise<void> {
  while (true) {
    const snap = await getDocs(
      query(collection(db, collectionName), where('memberId', '==', memberId), limit(100))
    );
    if (snap.empty) break;
    for (const docSnap of snap.docs) {
      await deleteDoc(docSnap.ref);
    }
    if (snap.size < 100) break;
  }
}

export async function deleteCoopMember(params: {
  uid: string;
  actorUid: string;
  isCloudUser: boolean;
}): Promise<void> {
  const { uid, actorUid, isCloudUser } = params;
  if (!uid) {
    throw new Error('ID anggota tidak valid.');
  }
  if (uid === actorUid) {
    throw new Error('Akun Admin yang sedang aktif tidak dapat dihapus.');
  }

  if (isCloudUser) {
    const userPath = `users/${uid}`;
    let targetRole: string | null = null;
    try {
      const userSnap = await getDoc(doc(db, 'users', uid));
      if (userSnap.exists()) {
        targetRole = String(userSnap.data()?.role ?? 'anggota');
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.GET, userPath);
      }
      throw error;
    }

    if (targetRole === 'pengurus') {
      throw new Error('Akun Pengurus / Admin tidak dapat dihapus melalui daftar anggota.');
    }

    try {
      await deleteFirestoreDocsByMember('transactions', uid);
      await deleteFirestoreDocsByMember('harvestBlocks', uid);
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, `transactions/member/${uid}`);
      }
      throw error;
    }

    try {
      await deleteDoc(doc(db, 'users', uid, 'private', 'info'));
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, `users/${uid}/private/info`);
      }
    }

    try {
      await deleteDoc(doc(db, 'coopTreasurers', uid));
    } catch {
      // Ignore if absent
    }

    try {
      await deleteDoc(doc(db, 'keyVaults', uid));
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, `keyVaults/${uid}`);
      }
    }

    try {
      await deleteDoc(doc(db, 'users', uid));
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, userPath);
      }
      throw error;
    }
  }

  // Also clear any pending offline deletes/blocks queued locally for this member
  const pendingDeletes = await loadPendingDeletes();
  const filteredDeletes = pendingDeletes.filter((d) => d.memberId !== uid);
  if (filteredDeletes.length !== pendingDeletes.length) {
    await savePendingDeletes(filteredDeletes);
  }

  const allLocalBlocks = await loadAllStoredBlocks();
  const deletedBlockIds = new Set(
    allLocalBlocks.filter((b) => b.memberId === uid).map((b) => b.blockId)
  );
  if (deletedBlockIds.size > 0) {
    const pendingBlocks = await loadPendingBlockIds();
    const filteredBlocks = pendingBlocks.filter((id) => !deletedBlockIds.has(id));
    if (filteredBlocks.length !== pendingBlocks.length) {
      await savePendingBlockIds(filteredBlocks);
    }
  }

  dekMemoryCache.delete(uid);
  await purgeMemberLocalVaultData(uid, isCloudUser);
}

export async function loadVaultData(
  activeUser: CoopMemberSummary,
  isCloudUser: boolean,
  isOnline: boolean
): Promise<{
  transactions: DecryptedTransaction[];
  blocks: HarvestBlock[];
  members: CoopMemberSummary[];
}> {
  if (!isCloudUser) {
    await ensureEncryptedSeedVault();
  }

  const hasCoopDirectoryAccess = canAccessCoopAssets(activeUser);
  let members: CoopMemberSummary[];
  if (isCloudUser) {
    if (!hasCoopDirectoryAccess) {
      members = [activeUser];
    } else {
      const cachedCloud = (await loadSavedMembers(true)).filter(
        (m) => !DEMO_UID_SET.has(m.uid)
      );
      members = cachedCloud.length > 0 ? cachedCloud : [activeUser];
    }
  } else {
    const localSaved = await loadSavedMembers(false);
    members = localSaved.length > 0 ? localSaved : DEMO_MEMBERS;
  }

  // Protect unsynced local edits and pending offline deletes from being clobbered by remote pulls
  const existingLocalTxs = await loadAllEncryptedTransactions();
  const localPendingIds = new Set(
    existingLocalTxs.filter((r) => r.syncState !== 'synced').map((r) => r.txId)
  );
  const pendingDeletes = await loadPendingDeletes();
  const pendingDeleteIds = new Set(pendingDeletes.map((d) => d.txId));
  const existingLocalBlocks = await loadAllStoredBlocks();
  const pendingBlockIdSet = new Set(await loadPendingBlockIds());

  // If online and authenticated with Firebase, pull authorized cloud records
  if (isCloudUser && isOnline) {
    if (hasCoopDirectoryAccess) {
      try {
        const usrSnap = await getDocs(query(collection(db, 'users'), limit(100)));
        const cloudMembers: CoopMemberSummary[] = await Promise.all(
          usrSnap.docs.map(async (docSnap) => {
            const summary = mapUserDocToSummary(docSnap.data() as Record<string, unknown>);
            if (activeUser.role === 'pengurus' || summary.uid === activeUser.uid) {
              try {
                const pvtSnap = await getDoc(doc(db, 'users', summary.uid, 'private', 'info'));
                if (pvtSnap.exists()) {
                  const pvt = pvtSnap.data();
                  if (typeof pvt.village === 'string' && pvt.village) summary.village = pvt.village;
                  if (typeof pvt.phone === 'string' && pvt.phone) summary.phone = pvt.phone;
                }
              } catch {
                // Optional PII enrichment
              }
            }
            return summary;
          })
        );
        const cleanCloudMembers = cloudMembers.filter((m) => !DEMO_UID_SET.has(m.uid));
        if (cleanCloudMembers.length > 0) {
          members = cleanCloudMembers;
          await saveMembersList(cleanCloudMembers, true);
        }
      } catch (error) {
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, 'users');
        }
      }
    }

    const existingLocalMap = new Map(existingLocalTxs.map((r) => [r.txId, r]));
    const txPath = 'transactions';
    try {
      const txQuery =
        activeUser.role === 'pengurus'
          ? query(collection(db, txPath), limit(200))
          : query(collection(db, txPath), where('memberId', '==', activeUser.uid), limit(200));
      const snap = await getDocs(txQuery);
      const cloudTxIds = new Set<string>();
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        cloudTxIds.add(d.txId);
        if (pendingDeleteIds.has(d.txId) || localPendingIds.has(d.txId)) {
          continue;
        }
        const existingLocal = existingLocalMap.get(d.txId);
        const owner =
          members.find((m) => m.uid === d.memberId) ??
          (d.memberId === activeUser.uid ? activeUser : null);
        const createdMs = typeof d.createdAt?.toMillis === 'function' ? d.createdAt.toMillis() : null;
        const updatedMs = typeof d.updatedAt?.toMillis === 'function' ? d.updatedAt.toMillis() : null;
        const cloudUpdatedIso =
          updatedMs && (!createdMs || Math.abs(updatedMs - createdMs) > 1500)
            ? new Date(updatedMs).toISOString()
            : undefined;
        const resolvedUpdatedIso =
          cloudUpdatedIso &&
          (!existingLocal?.updatedAtIso || cloudUpdatedIso > existingLocal.updatedAtIso)
            ? cloudUpdatedIso
            : existingLocal?.updatedAtIso;
        await saveEncryptedTransaction({
          txId: d.txId,
          memberId: d.memberId,
          memberName: owner?.displayName ?? existingLocal?.memberName ?? activeUser.displayName,
          memberCode: owner?.memberCode ?? existingLocal?.memberCode ?? activeUser.memberCode,
          cooperativeId: d.cooperativeId,
          txType: d.txType,
          monthKey: d.monthKey,
          clientCreatedIso: d.clientCreatedIso,
          updatedAtIso: resolvedUpdatedIso,
          editCount: existingLocal?.editCount ?? (resolvedUpdatedIso ? 1 : undefined),
          syncSource: d.syncSource,
          syncState: 'synced',
          encryptedPayload: d.encryptedPayload as EncryptedPayload,
        });
      }
      if (snap.docs.length < 200) {
        for (const localTx of existingLocalTxs) {
          const inScope =
            activeUser.role === 'pengurus' || localTx.memberId === activeUser.uid;
          if (
            inScope &&
            !DEMO_UID_SET.has(localTx.memberId) &&
            localTx.syncState === 'synced' &&
            !localPendingIds.has(localTx.txId) &&
            !cloudTxIds.has(localTx.txId)
          ) {
            await deleteEncryptedTransaction(localTx.txId);
          }
        }
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.LIST, txPath);
      }
    }

    const blkPath = 'harvestBlocks';
    try {
      const blkQuery =
        activeUser.role === 'pengurus'
          ? query(collection(db, blkPath), limit(100))
          : query(collection(db, blkPath), where('memberId', '==', activeUser.uid), limit(100));
      const snap = await getDocs(blkQuery);
      const cloudBlockIds = new Set<string>();
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        cloudBlockIds.add(d.blockId);
        if (pendingBlockIdSet.has(d.blockId)) {
          continue;
        }
        await saveEncryptedBlock({
          blockId: d.blockId,
          memberId: d.memberId,
          cooperativeId: d.cooperativeId,
          encryptedPayload: d.encryptedPayload as EncryptedPayload,
          updatedAtIso: d.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
        });
      }
      if (snap.docs.length < 100) {
        const staleBlockIds = findStaleSyncedBlockIds({
          localBlocks: existingLocalBlocks,
          cloudBlockIds,
          pendingBlockIds: pendingBlockIdSet,
          viewerUid: activeUser.uid,
          viewerRole: activeUser.role,
          demoUidSet: DEMO_UID_SET,
        });
        for (const staleId of staleBlockIds) {
          await deleteEncryptedBlock(staleId);
        }
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.LIST, blkPath);
      }
    }
  }

  // Decrypt accessible records locally
  const rawTxs = await loadAllEncryptedTransactions();
  const accessibleTxs = rawTxs.filter((r) => {
    if (isCloudUser && DEMO_UID_SET.has(r.memberId)) return false;
    if (activeUser.role === 'pengurus') return true;
    return r.memberId === activeUser.uid;
  });

  const decryptedTxs: DecryptedTransaction[] = [];
  for (const rec of accessibleTxs) {
    if (pendingDeleteIds.has(rec.txId)) continue;
    try {
      const dek = await getOrCreateMemberDek(rec.memberId, rec.cooperativeId, isCloudUser);
      const payload = await decryptPayload<PlantationTransactionPayload>(rec.encryptedPayload, dek);
      decryptedTxs.push({
        ...rec,
        payload,
      });
    } catch {
      // Skip undecryptable record gracefully
    }
  }

  decryptedTxs.sort((a, b) => b.payload.dateIso.localeCompare(a.payload.dateIso));

  const rawBlocks = await loadAllStoredBlocks();
  const accessibleBlocks = rawBlocks.filter((b) => {
    if (isCloudUser && DEMO_UID_SET.has(b.memberId)) return false;
    if (activeUser.role === 'pengurus') return true;
    return b.memberId === activeUser.uid;
  });

  const decryptedBlocks: HarvestBlock[] = [];
  for (const blk of accessibleBlocks) {
    try {
      const dek = await getOrCreateMemberDek(blk.memberId, blk.cooperativeId, isCloudUser);
      const payload = await decryptPayload<HarvestBlockPayload>(blk.encryptedPayload, dek);
      decryptedBlocks.push({
        blockId: blk.blockId,
        memberId: blk.memberId,
        cooperativeId: blk.cooperativeId,
        payload,
        encryptedPayload: blk.encryptedPayload,
        updatedAtIso: blk.updatedAtIso,
      });
    } catch {
      // Skip undecryptable block
    }
  }

  return {
    transactions: decryptedTxs,
    blocks: decryptedBlocks,
    members: hasCoopDirectoryAccess ? members : [activeUser],
  };
}

export async function createEncryptedTransaction(params: {
  activeUser: CoopMemberSummary;
  txType: TransactionType;
  payload: PlantationTransactionPayload;
  isOnline: boolean;
  isCloudUser: boolean;
}): Promise<DecryptedTransaction> {
  const { activeUser, txType, payload, isOnline, isCloudUser } = params;
  const dek = await getOrCreateMemberDek(activeUser.uid, activeUser.cooperativeId, isCloudUser);
  const encryptedPayload = await encryptPayload(payload, dek, 1);

  const txId = `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const nowIso = new Date().toISOString();
  const monthKey = payload.dateIso.slice(0, 7);

  const record: StoredEncryptedTxRecord = {
    txId,
    memberId: activeUser.uid,
    memberName: activeUser.displayName,
    memberCode: activeUser.memberCode,
    cooperativeId: activeUser.cooperativeId,
    txType,
    monthKey,
    clientCreatedIso: nowIso,
    syncSource: isOnline ? 'online' : 'offline_queue',
    syncState: isCloudUser ? (isOnline ? 'synced' : 'pending_sync') : 'synced',
    encryptedPayload,
  };

  if (isOnline && isCloudUser) {
    const path = `transactions/${txId}`;
    try {
      await setDoc(doc(db, 'transactions', txId), {
        txId: record.txId,
        memberId: record.memberId,
        cooperativeId: record.cooperativeId,
        txType: record.txType,
        monthKey: record.monthKey,
        clientCreatedIso: record.clientCreatedIso,
        syncSource: record.syncSource,
        encryptedPayload: record.encryptedPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      record.syncState = 'pending_sync';
      record.syncSource = 'offline_queue';
      await saveEncryptedTransaction(record);
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    }
  }

  await saveEncryptedTransaction(record);

  return {
    ...record,
    payload,
  };
}

async function writeFirestoreTransactionWithFallback(record: StoredEncryptedTxRecord): Promise<void> {
  if (
    record.encryptedPayload.ciphertext.length > 16384 ||
    record.encryptedPayload.iv.length > 64
  ) {
    throw new Error('Ukuran payload terenkripsi melebihi batas Firestore (16 KB).');
  }
  const ref = doc(db, 'transactions', record.txId);
  try {
    await updateDoc(ref, {
      txType: record.txType,
      monthKey: record.monthKey,
      syncSource: record.syncSource,
      encryptedPayload: record.encryptedPayload,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'not-found') {
      await setDoc(ref, {
        txId: record.txId,
        memberId: record.memberId,
        cooperativeId: record.cooperativeId,
        txType: record.txType,
        monthKey: record.monthKey,
        clientCreatedIso: record.clientCreatedIso,
        syncSource: record.syncSource,
        encryptedPayload: record.encryptedPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      throw err;
    }
  }
}

export async function updateEncryptedTransaction(params: {
  existingTx: DecryptedTransaction;
  activeUser: CoopMemberSummary;
  txType: TransactionType;
  payload: PlantationTransactionPayload;
  isOnline: boolean;
  isCloudUser: boolean;
}): Promise<DecryptedTransaction> {
  const { existingTx, activeUser, txType, payload, isOnline, isCloudUser } = params;
  const dek = await getOrCreateMemberDek(existingTx.memberId, existingTx.cooperativeId, isCloudUser);
  const encryptedPayload = await encryptPayload(payload, dek, 1);
  const monthKey = payload.dateIso.slice(0, 7);
  const nowIso = new Date().toISOString();
  const nextEditCount = (existingTx.editCount ?? 0) + 1;

  const updatedRecord: StoredEncryptedTxRecord = {
    txId: existingTx.txId,
    memberId: existingTx.memberId,
    memberName: existingTx.memberName || activeUser.displayName,
    memberCode: existingTx.memberCode || activeUser.memberCode,
    cooperativeId: existingTx.cooperativeId,
    txType,
    monthKey,
    clientCreatedIso: existingTx.clientCreatedIso,
    updatedAtIso: nowIso,
    editCount: nextEditCount,
    syncSource: isOnline ? 'online' : 'offline_queue',
    syncState: isCloudUser ? (isOnline ? 'synced' : 'pending_sync') : 'synced',
    encryptedPayload,
  };

  if (isOnline && isCloudUser) {
    const path = `transactions/${existingTx.txId}`;
    try {
      await writeFirestoreTransactionWithFallback(updatedRecord);
    } catch (error) {
      updatedRecord.syncState = 'pending_sync';
      updatedRecord.syncSource = 'offline_queue';
      await saveEncryptedTransaction(updatedRecord);
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }
  }

  await saveEncryptedTransaction(updatedRecord);

  return {
    ...updatedRecord,
    payload,
  };
}

export async function removeEncryptedTransaction(
  txId: string,
  isOnline: boolean,
  isCloudUser: boolean,
  ownerMember?: CoopMemberSummary | null
): Promise<{ synced: boolean }> {
  const existingAll = await loadAllEncryptedTransactions();
  const localRecord = existingAll.find((r) => r.txId === txId);
  const resolvedMemberId = ownerMember?.uid || localRecord?.memberId || '';

  await deleteEncryptedTransaction(txId);

  if (isCloudUser) {
    if (isOnline) {
      const path = `transactions/${txId}`;
      try {
        await deleteDoc(doc(db, 'transactions', txId));
        return { synced: true };
      } catch (error) {
        await queuePendingDelete(txId, resolvedMemberId);
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.DELETE, path);
        }
        return { synced: false };
      }
    } else {
      await queuePendingDelete(txId, resolvedMemberId);
      return { synced: false };
    }
  }

  return { synced: true };
}

export async function syncPendingTransactions(
  isCloudUser: boolean,
  activeUser?: CoopMemberSummary | null
): Promise<{ syncedCount: number; failedCount: number }> {
  if (!isCloudUser) {
    return { syncedCount: 0, failedCount: 0 };
  }

  const all = await loadAllEncryptedTransactions();
  const pending = all.filter(
    (r) =>
      (r.syncState === 'pending_sync' || r.syncState === 'sync_error') &&
      (!activeUser || activeUser.role === 'pengurus' || r.memberId === activeUser.uid) &&
      !DEMO_UID_SET.has(r.memberId)
  );
  const pendingDeletes = await loadPendingDeletes();
  const pendingBlockIds = await loadPendingBlockIds();

  if (pending.length === 0 && pendingDeletes.length === 0 && pendingBlockIds.length === 0) {
    return { syncedCount: 0, failedCount: 0 };
  }

  let syncedCount = 0;
  let failedCount = 0;
  const allBlocks = pendingBlockIds.length > 0 ? await loadAllStoredBlocks() : [];

  let firstPermFailure: { error: unknown; op: OperationType; path: string } | null = null;
  for (const record of pending) {
    const path = `transactions/${record.txId}`;
    try {
      const queuedRecord: StoredEncryptedTxRecord = {
        ...record,
        syncSource: 'offline_queue',
      };
      if ((record.editCount ?? 0) > 0) {
        await writeFirestoreTransactionWithFallback(queuedRecord);
      } else {
        await setDoc(doc(db, 'transactions', record.txId), {
          txId: record.txId,
          memberId: record.memberId,
          cooperativeId: record.cooperativeId,
          txType: record.txType,
          monthKey: record.monthKey,
          clientCreatedIso: record.clientCreatedIso,
          syncSource: 'offline_queue',
          encryptedPayload: record.encryptedPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await saveEncryptedTransaction({ ...record, syncState: 'synced' });
      syncedCount += 1;
    } catch (error) {
      failedCount += 1;
      await saveEncryptedTransaction({ ...record, syncState: 'sync_error' });
      if (isFirestorePermissionError(error) && !firstPermFailure) {
        firstPermFailure = { error, op: OperationType.WRITE, path };
      }
    }
  }

  const remainingBlockIds: string[] = [];
  const syncedMemberIds = new Set<string>();
  for (const blkId of pendingBlockIds) {
    const blk = allBlocks.find((b) => b.blockId === blkId);
    if (!blk) continue;
    const path = `harvestBlocks/${blk.blockId}`;
    try {
      const blkRef = doc(db, 'harvestBlocks', blk.blockId);
      const blkSnap = await getDoc(blkRef);
      if (blkSnap.exists()) {
        await updateDoc(blkRef, {
          encryptedPayload: blk.encryptedPayload,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(blkRef, {
          blockId: blk.blockId,
          memberId: blk.memberId,
          cooperativeId: blk.cooperativeId,
          encryptedPayload: blk.encryptedPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      syncedCount += 1;
      syncedMemberIds.add(blk.memberId);
    } catch (error) {
      remainingBlockIds.push(blkId);
      failedCount += 1;
      if (isFirestorePermissionError(error) && !firstPermFailure) {
        firstPermFailure = { error, op: OperationType.WRITE, path };
      }
    }
  }
  await savePendingBlockIds(remainingBlockIds);

  if (syncedMemberIds.size > 0) {
    for (const memberId of syncedMemberIds) {
      try {
        const ownStored = allBlocks.filter((b) => b.memberId === memberId);
        if (ownStored.length === 0) continue;
        const dek = await getOrCreateMemberDek(
          memberId,
          ownStored[0].cooperativeId,
          true
        );
        let sumHa = 0;
        for (const blk of ownStored) {
          const decoded = await decryptPayload<HarvestBlockPayload>(blk.encryptedPayload, dek);
          sumHa += Number(decoded.hectares) || 0;
        }
        const totalHa = Math.round(sumHa * 100) / 100;
        if (totalHa > 0) {
          await updateDoc(doc(db, 'users', memberId), {
            totalHectares: totalHa,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // Non-fatal member hectare summary sync
      }
    }
  }

  const remainingDeletes: PendingDeleteEntry[] = [];
  for (const del of pendingDeletes) {
    const path = `transactions/${del.txId}`;
    try {
      await deleteDoc(doc(db, 'transactions', del.txId));
      syncedCount += 1;
    } catch (error) {
      remainingDeletes.push(del);
      failedCount += 1;
      if (isFirestorePermissionError(error) && !firstPermFailure) {
        firstPermFailure = { error, op: OperationType.DELETE, path };
      }
    }
  }
  await savePendingDeletes(remainingDeletes);
  if (firstPermFailure) {
    handleFirestoreError(firstPermFailure.error, firstPermFailure.op, firstPermFailure.path);
  }
  return { syncedCount, failedCount };
}

export async function createEncryptedBlock(params: {
  activeUser: CoopMemberSummary;
  payload: HarvestBlockPayload;
  isOnline: boolean;
  isCloudUser: boolean;
}): Promise<HarvestBlock> {
  const { activeUser, payload, isOnline, isCloudUser } = params;
  const blockErr = validateHarvestBlockInput(payload);
  if (blockErr) {
    throw new Error(blockErr);
  }
  const dek = await getOrCreateMemberDek(activeUser.uid, activeUser.cooperativeId, isCloudUser);

  // Recompute member totalHectares from all owned blocks and enforce schema limit (<= 5,000 Ha)
  let nextTotalHectares = Math.round(Number(payload.hectares) * 100) / 100;
  try {
    const allStored = await loadAllStoredBlocks();
    const ownStored = allStored.filter((b) => b.memberId === activeUser.uid);
    let total = Number(payload.hectares) || 0;
    for (const blk of ownStored) {
      const decoded = await decryptPayload<HarvestBlockPayload>(blk.encryptedPayload, dek);
      total += Number(decoded.hectares) || 0;
    }
    nextTotalHectares = Math.round(total * 100) / 100;
  } catch {
    nextTotalHectares = Math.round((activeUser.totalHectares + payload.hectares) * 100) / 100;
  }

  if (nextTotalHectares > 5000) {
    throw new Error('Total luas seluruh blok kebun Anda maksimal 5.000 hektar.');
  }

  const encryptedPayload = await encryptPayload(payload, dek, 1);
  const blockId = `blk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();

  const blockRecord = {
    blockId,
    memberId: activeUser.uid,
    cooperativeId: activeUser.cooperativeId,
    encryptedPayload,
    updatedAtIso: nowIso,
  };
  await saveEncryptedBlock(blockRecord);

  if (isCloudUser) {
    if (isOnline) {
      const path = `harvestBlocks/${blockId}`;
      try {
        await setDoc(doc(db, 'harvestBlocks', blockId), {
          blockId,
          memberId: activeUser.uid,
          cooperativeId: activeUser.cooperativeId,
          encryptedPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await updateDoc(doc(db, 'users', activeUser.uid), {
          totalHectares: nextTotalHectares,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      } catch (error) {
        await queuePendingBlock(blockId);
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.CREATE, path);
        }
      }
    } else {
      await queuePendingBlock(blockId);
    }
  } else {
    const savedMembers = await loadSavedMembers();
    const baseMembers = savedMembers.length > 0 ? [...savedMembers] : [...DEMO_MEMBERS];
    const idx = baseMembers.findIndex((m) => m.uid === activeUser.uid);
    if (idx >= 0) {
      baseMembers[idx] = { ...baseMembers[idx], totalHectares: nextTotalHectares };
      await saveMembersList(baseMembers);
    }
  }

  return {
    blockId,
    memberId: activeUser.uid,
    cooperativeId: activeUser.cooperativeId,
    payload,
    encryptedPayload,
    updatedAtIso: nowIso,
  };
}

export async function loadLocalDemoProfiles(): Promise<CoopMemberSummary[]> {
  await ensureEncryptedSeedVault();
  const saved = await loadSavedMembers();
  const base = saved.length > 0 ? saved : DEMO_MEMBERS;
  return base.filter(
    (m) => m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
  );
}

export async function saveLocalFarmerProfile(
  input: FarmerRegistrationInput
): Promise<CoopMemberSummary> {
  await ensureEncryptedSeedVault();
  const saved = await loadSavedMembers();
  const members = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
  const uid = `farmer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const existingCodes = new Set(members.map((m) => m.memberCode.toUpperCase()));
  let idx = 16;
  let memberCode = 'KSM-016';
  while (idx < 9999) {
    const candidate = `KSM-${String(idx).padStart(3, '0')}`;
    if (!existingCodes.has(candidate)) {
      memberCode = candidate;
      break;
    }
    idx += 1;
  }

  const newMember: CoopMemberSummary = {
    uid,
    displayName: input.displayName.trim(),
    memberCode,
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    committeeRole: 'Anggota',
    monthlyDuesAmount: DEFAULT_MONTHLY_DUES_IDR,
    unpaidDuesMonths: 0,
    lastDuesPaidMonth: getLocalTodayIso().slice(0, 7),
    accessFrozen: false,
    totalHectares: Number(input.hectares),
    village: input.village.trim(),
    phone: input.phone?.trim() || undefined,
    approvalStatus: 'approved',
  };

  const dek = await getOrCreateMemberDek(uid, DEFAULT_COOP_ID, false);
  const blockPayload: HarvestBlockPayload = {
    name: input.blockName.trim(),
    hectares: Number(input.hectares),
    plantingYear: Number(input.plantingYear),
    palmCount: Math.round(Number(input.palmCount)),
    soilType: input.soilType,
    variety: input.variety,
  };
  const encryptedPayload = await encryptPayload(blockPayload, dek, 1);
  await saveEncryptedBlock({
    blockId: `blk-${uid.slice(-8)}-1`,
    memberId: uid,
    cooperativeId: DEFAULT_COOP_ID,
    encryptedPayload,
    updatedAtIso: new Date().toISOString(),
  });
  members.push(newMember);
  await saveMembersList(members);
  return newMember;
}

export async function updateFarmerProfileAndBlock(params: {
  activeUser: CoopMemberSummary;
  cloudEmail: string | null;
  isCloudUser: boolean;
  isOnline: boolean;
  existingBlocks: HarvestBlock[];
  targetBlockId: string | null;
  input: FarmerRegistrationInput;
}): Promise<CoopMemberSummary> {
  const {
    activeUser,
    cloudEmail,
    isCloudUser,
    isOnline,
    existingBlocks,
    targetBlockId,
    input,
  } = params;

  const validationError = validateFarmerRegistrationInput(input);
  if (validationError) {
    throw new Error(validationError);
  }

  if (isCloudUser && !isOnline) {
    throw new Error(
      'HP sedang offline. Sambungkan internet untuk memperbarui profil kebun di cloud koperasi.'
    );
  }

  const safeName = input.displayName.trim().slice(0, 100);
  const safeVillage = input.village.trim().slice(0, 120);
  const safePhone = input.phone?.trim().slice(0, 32) ?? '';
  const blockHectares = Number(input.hectares);

  const ownBlocks = existingBlocks.filter((b) => b.memberId === activeUser.uid);
  const targetBlock =
    (targetBlockId ? ownBlocks.find((b) => b.blockId === targetBlockId) : undefined) ??
    ownBlocks[0];

  const blockId =
    targetBlock?.blockId ??
    (isCloudUser
      ? `blk-${activeUser.uid.slice(0, 12)}-1`
      : `blk-${activeUser.uid.slice(-8)}-1`);

  const rawTotalHa =
    ownBlocks.length > 0
      ? ownBlocks.reduce(
          (sum, b) => sum + (b.blockId === blockId ? blockHectares : b.payload.hectares),
          0
        ) + (targetBlock ? 0 : blockHectares)
      : blockHectares;
  const nextTotalHectares = Math.round(rawTotalHa * 100) / 100;
  if (nextTotalHectares > 5000) {
    throw new Error('Total luas seluruh blok kebun Anda maksimal 5.000 hektar.');
  }

  const blockPayload: HarvestBlockPayload = {
    name: input.blockName.trim(),
    hectares: blockHectares,
    plantingYear: Number(input.plantingYear),
    palmCount: Math.round(Number(input.palmCount)),
    soilType: input.soilType,
    variety: input.variety.trim(),
    ...(targetBlock?.payload.harvestScheduleMode
      ? { harvestScheduleMode: targetBlock.payload.harvestScheduleMode }
      : {}),
    ...(targetBlock?.payload.harvestIntervalDays !== undefined
      ? { harvestIntervalDays: targetBlock.payload.harvestIntervalDays }
      : {}),
    ...(targetBlock?.payload.fertilizerScheduleMode
      ? { fertilizerScheduleMode: targetBlock.payload.fertilizerScheduleMode }
      : {}),
    ...(targetBlock?.payload.fertilizerIntervalDays !== undefined
      ? { fertilizerIntervalDays: targetBlock.payload.fertilizerIntervalDays }
      : {}),
  };

  const dek = await getOrCreateMemberDek(
    activeUser.uid,
    activeUser.cooperativeId,
    isCloudUser
  );
  const encryptedPayload = await encryptPayload(blockPayload, dek, 1);
  const nowIso = new Date().toISOString();

  if (isCloudUser) {
    const userPath = `users/${activeUser.uid}`;
    try {
      await updateDoc(doc(db, 'users', activeUser.uid), {
        displayName: safeName,
        totalHectares: nextTotalHectares,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
      throw error;
    }

    const pvtPath = `users/${activeUser.uid}/private/info`;
    try {
      const pvtRef = doc(db, 'users', activeUser.uid, 'private', 'info');
      const pvtSnap = await getDoc(pvtRef);
      if (pvtSnap.exists()) {
        const existingEmail =
          typeof pvtSnap.data()?.email === 'string' ? pvtSnap.data().email : '';
        await updateDoc(pvtRef, {
          email: (cloudEmail ?? existingEmail).slice(0, 160),
          phone: safePhone,
          village: safeVillage,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(pvtRef, {
          uid: activeUser.uid,
          email: (cloudEmail ?? '').slice(0, 160),
          phone: safePhone,
          village: safeVillage,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, pvtPath);
      }
      throw error;
    }

    const blkPath = `harvestBlocks/${blockId}`;
    try {
      const blkRef = doc(db, 'harvestBlocks', blockId);
      const blkSnap = await getDoc(blkRef);
      if (blkSnap.exists()) {
        await updateDoc(blkRef, {
          encryptedPayload,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(blkRef, {
          blockId,
          memberId: activeUser.uid,
          cooperativeId: activeUser.cooperativeId,
          encryptedPayload,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, blkPath);
      }
      throw error;
    }
  }

  await saveEncryptedBlock({
    blockId,
    memberId: activeUser.uid,
    cooperativeId: activeUser.cooperativeId,
    encryptedPayload,
    updatedAtIso: nowIso,
  });

  const updatedMember: CoopMemberSummary = {
    ...activeUser,
    displayName: safeName,
    totalHectares: nextTotalHectares,
    village: safeVillage,
    phone: safePhone || undefined,
  };

  if (!isCloudUser) {
    const saved = await loadSavedMembers();
    const base = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
    const idx = base.findIndex((m) => m.uid === activeUser.uid);
    if (idx >= 0) {
      base[idx] = updatedMember;
    } else {
      base.push(updatedMember);
    }
    await saveMembersList(base);
  }

  return updatedMember;
}

export async function updateFarmerIdentityOnly(params: {
  activeUser: CoopMemberSummary;
  cloudEmail: string | null;
  isCloudUser: boolean;
  isOnline: boolean;
  displayName: string;
  village: string;
  phone?: string;
}): Promise<CoopMemberSummary> {
  const { activeUser, cloudEmail, isCloudUser, isOnline, displayName, village, phone } = params;
  const identityErr = validateFarmerIdentityStep({ displayName, village });
  if (identityErr) {
    throw new Error(identityErr);
  }
  if (phone && phone.trim().length > 32) {
    throw new Error('Nomor HP / WhatsApp maksimal 32 karakter.');
  }
  if (isCloudUser && !isOnline) {
    throw new Error(
      'HP sedang offline. Sambungkan internet untuk memperbarui profil di cloud koperasi.'
    );
  }

  const safeName = displayName.trim().slice(0, 100);
  const safeVillage = village.trim().slice(0, 120);
  const safePhone = phone?.trim().slice(0, 32) ?? '';

  if (isCloudUser) {
    const userPath = `users/${activeUser.uid}`;
    try {
      await updateDoc(doc(db, 'users', activeUser.uid), {
        displayName: safeName,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
      throw error;
    }

    const pvtPath = `users/${activeUser.uid}/private/info`;
    try {
      const pvtRef = doc(db, 'users', activeUser.uid, 'private', 'info');
      const pvtSnap = await getDoc(pvtRef);
      if (pvtSnap.exists()) {
        const existingEmail =
          typeof pvtSnap.data()?.email === 'string' ? pvtSnap.data().email : '';
        await updateDoc(pvtRef, {
          email: (cloudEmail ?? existingEmail).slice(0, 160),
          phone: safePhone,
          village: safeVillage,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(pvtRef, {
          uid: activeUser.uid,
          email: (cloudEmail ?? '').slice(0, 160),
          phone: safePhone,
          village: safeVillage,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, pvtPath);
      }
      throw error;
    }
  }

  const updatedMember: CoopMemberSummary = {
    ...activeUser,
    displayName: safeName,
    village: safeVillage,
    phone: safePhone || undefined,
  };

  if (!isCloudUser) {
    const saved = await loadSavedMembers();
    const base = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
    const idx = base.findIndex((m) => m.uid === activeUser.uid);
    if (idx >= 0) {
      base[idx] = updatedMember;
    } else {
      base.push(updatedMember);
    }
    await saveMembersList(base);
  }

  return updatedMember;
}

export async function deleteEncryptedBlockRecord(params: {
  activeUser: CoopMemberSummary;
  blockId: string;
  existingBlocks: HarvestBlock[];
  isOnline: boolean;
  isCloudUser: boolean;
}): Promise<CoopMemberSummary> {
  const { activeUser, blockId, existingBlocks, isOnline, isCloudUser } = params;
  const ownBlocks = existingBlocks.filter((b) => b.memberId === activeUser.uid);
  const target = ownBlocks.find((b) => b.blockId === blockId);
  if (!target) {
    throw new Error('Blok kebun yang ingin dihapus tidak ditemukan.');
  }
  if (ownBlocks.length <= 1) {
    throw new Error('Minimal harus menyisakan 1 blok kebun pada akun Anda.');
  }
  if (isCloudUser && !isOnline) {
    throw new Error(
      'HP sedang offline. Sambungkan internet terlebih dahulu untuk menghapus blok kebun dari cloud.'
    );
  }

  const remainingBlocks = ownBlocks.filter((b) => b.blockId !== blockId);
  const nextTotalHectares =
    Math.round(remainingBlocks.reduce((sum, b) => sum + (Number(b.payload.hectares) || 0), 0) * 100) /
    100;

  if (isCloudUser) {
    const blkPath = `harvestBlocks/${blockId}`;
    try {
      await deleteDoc(doc(db, 'harvestBlocks', blockId));
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, blkPath);
      }
      throw error;
    }
    const userPath = `users/${activeUser.uid}`;
    try {
      await updateDoc(doc(db, 'users', activeUser.uid), {
        totalHectares: nextTotalHectares,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
    }
  }

  await deleteEncryptedBlock(blockId);
  const pendingIds = await loadPendingBlockIds();
  if (pendingIds.includes(blockId)) {
    await savePendingBlockIds(pendingIds.filter((id) => id !== blockId));
  }

  const updatedMember: CoopMemberSummary = {
    ...activeUser,
    totalHectares: nextTotalHectares,
  };

  if (!isCloudUser) {
    const saved = await loadSavedMembers();
    const base = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
    const idx = base.findIndex((m) => m.uid === activeUser.uid);
    if (idx >= 0) {
      base[idx] = { ...base[idx], totalHectares: nextTotalHectares };
      await saveMembersList(base);
    }
  }

  return updatedMember;
}

export async function updateBlockSchedule(params: {
  activeUser: CoopMemberSummary;
  block: HarvestBlock;
  schedule: BlockScheduleUpdateInput;
  isOnline: boolean;
  isCloudUser: boolean;
}): Promise<HarvestBlock> {
  const { activeUser, block, schedule, isOnline, isCloudUser } = params;
  const validationErr = validateBlockScheduleInput(schedule);
  if (validationErr) {
    throw new Error(validationErr);
  }

  const nextPayload: HarvestBlockPayload = {
    name: block.payload.name,
    hectares: block.payload.hectares,
    plantingYear: block.payload.plantingYear,
    palmCount: block.payload.palmCount,
    soilType: block.payload.soilType,
    variety: block.payload.variety,
    harvestScheduleMode: schedule.harvestScheduleMode,
    ...(schedule.harvestScheduleMode === 'custom' && schedule.harvestIntervalDays
      ? { harvestIntervalDays: Math.round(schedule.harvestIntervalDays) }
      : {}),
    fertilizerScheduleMode: schedule.fertilizerScheduleMode,
    ...(schedule.fertilizerScheduleMode === 'custom' && schedule.fertilizerIntervalDays
      ? { fertilizerIntervalDays: Math.round(schedule.fertilizerIntervalDays) }
      : {}),
  };

  const dek = await getOrCreateMemberDek(
    block.memberId || activeUser.uid,
    block.cooperativeId || activeUser.cooperativeId,
    isCloudUser
  );
  const encryptedPayload = await encryptPayload(nextPayload, dek, 1);
  const nowIso = new Date().toISOString();

  await saveEncryptedBlock({
    blockId: block.blockId,
    memberId: block.memberId,
    cooperativeId: block.cooperativeId,
    encryptedPayload,
    updatedAtIso: nowIso,
  });

  if (isCloudUser) {
    if (isOnline) {
      const path = `harvestBlocks/${block.blockId}`;
      try {
        const blkRef = doc(db, 'harvestBlocks', block.blockId);
        const blkSnap = await getDoc(blkRef);
        if (blkSnap.exists()) {
          await updateDoc(blkRef, {
            encryptedPayload,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(blkRef, {
            blockId: block.blockId,
            memberId: block.memberId,
            cooperativeId: block.cooperativeId,
            encryptedPayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } catch (error) {
        await queuePendingBlock(block.blockId);
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
      }
    } else {
      await queuePendingBlock(block.blockId);
    }
  }

  return {
    ...block,
    payload: nextPayload,
    encryptedPayload,
    updatedAtIso: nowIso,
  };
}

function mapAssetDocToItem(d: Record<string, unknown>): CoopAssetItem {
  const category: CoopAssetCategory =
    d.category === 'Aset Hibah' ? 'Aset Hibah' : 'Aset Lainnya';
  const condition: CoopAssetCondition =
    d.condition === 'Perlu Perawatan' || d.condition === 'Rusak' ? d.condition : 'Baik';
  return {
    assetId: String(d.assetId ?? ''),
    cooperativeId: String(d.cooperativeId ?? DEFAULT_COOP_ID),
    name: String(d.name ?? ''),
    category,
    source: String(d.source ?? ''),
    estimatedValue: typeof d.estimatedValue === 'number' ? d.estimatedValue : 0,
    quantity: typeof d.quantity === 'number' ? Math.max(1, Math.round(d.quantity)) : 1,
    unit: String(d.unit ?? 'Unit'),
    acquiredYear: typeof d.acquiredYear === 'number' ? Math.round(d.acquiredYear) : 2025,
    condition,
    notes: String(d.notes ?? ''),
    recordedByUid: String(d.recordedByUid ?? ''),
    recordedByName: String(d.recordedByName ?? ''),
    updatedAtIso: d.updatedAt && typeof (d.updatedAt as { toDate?: () => Date }).toDate === 'function'
      ? (d.updatedAt as { toDate: () => Date }).toDate().toISOString()
      : typeof d.updatedAtIso === 'string'
        ? d.updatedAtIso
        : new Date().toISOString(),
  };
}

export async function loadCoopAssets(
  isCloudUser: boolean,
  isOnline: boolean
): Promise<CoopAssetItem[]> {
  if (!isCloudUser) {
    await ensureEncryptedSeedVault();
    const localAssets = await loadSavedCoopAssets(false);
    return localAssets.length > 0 ? localAssets : DEFAULT_COOP_ASSETS;
  }

  if (isOnline) {
    try {
      const snap = await getDocs(query(collection(db, 'coopAssets'), limit(200)));
      const cloudAssets = snap.docs
        .map((d) => mapAssetDocToItem(d.data() as Record<string, unknown>))
        .filter((a) => Boolean(a.assetId))
        .sort((a, b) => b.updatedAtIso.localeCompare(a.updatedAtIso));
      await saveCoopAssetsList(cloudAssets, true);
      return cloudAssets;
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.LIST, 'coopAssets');
      }
    }
  }

  return loadSavedCoopAssets(true);
}

export async function saveCoopAsset(params: {
  existingAssetId?: string | null;
  input: CoopAssetFormInput;
  actor: CoopMemberSummary;
  isCloudUser: boolean;
  isOnline: boolean;
}): Promise<CoopAssetItem> {
  const { existingAssetId, input, actor, isCloudUser, isOnline } = params;
  if (!canAccessCoopAssets(actor)) {
    throw new Error('Hanya Admin / Owner atau Bendahara Koperasi yang dapat mengelola aset.');
  }
  const validationErr = validateCoopAssetInput(input);
  if (validationErr) {
    throw new Error(validationErr);
  }
  if (isCloudUser && !isOnline) {
    throw new Error('Sambungkan internet untuk menyimpan data aset ke cloud koperasi.');
  }

  const assetId =
    existingAssetId && existingAssetId.trim()
      ? existingAssetId.trim()
      : `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const nextItem: CoopAssetItem = {
    assetId,
    cooperativeId: actor.cooperativeId || DEFAULT_COOP_ID,
    name: input.name.trim().slice(0, 120),
    category: input.category,
    source: input.source.trim().slice(0, 120),
    estimatedValue: Math.round(Number(input.estimatedValue)),
    quantity: Math.round(Number(input.quantity)),
    unit: input.unit.trim().slice(0, 32),
    acquiredYear: Math.round(Number(input.acquiredYear)),
    condition: input.condition,
    notes: input.notes.trim().slice(0, 400),
    recordedByUid: actor.uid,
    recordedByName: actor.displayName.slice(0, 100) || 'Pengurus Koperasi',
    updatedAtIso: nowIso,
  };

  if (isCloudUser) {
    const path = `coopAssets/${assetId}`;
    try {
      const ref = doc(db, 'coopAssets', assetId);
      const existingSnap = existingAssetId ? await getDoc(ref) : null;
      if (existingSnap?.exists()) {
        await updateDoc(ref, {
          name: nextItem.name,
          category: nextItem.category,
          source: nextItem.source,
          estimatedValue: nextItem.estimatedValue,
          quantity: nextItem.quantity,
          unit: nextItem.unit,
          acquiredYear: nextItem.acquiredYear,
          condition: nextItem.condition,
          notes: nextItem.notes,
          recordedByUid: nextItem.recordedByUid,
          recordedByName: nextItem.recordedByName,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, {
          assetId: nextItem.assetId,
          cooperativeId: nextItem.cooperativeId,
          name: nextItem.name,
          category: nextItem.category,
          source: nextItem.source,
          estimatedValue: nextItem.estimatedValue,
          quantity: nextItem.quantity,
          unit: nextItem.unit,
          acquiredYear: nextItem.acquiredYear,
          condition: nextItem.condition,
          notes: nextItem.notes,
          recordedByUid: nextItem.recordedByUid,
          recordedByName: nextItem.recordedByName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
      throw error;
    }
  }

  const currentLocal = await loadSavedCoopAssets(isCloudUser);
  const baseList = currentLocal.length > 0 ? currentLocal : isCloudUser ? [] : DEFAULT_COOP_ASSETS;
  const idx = baseList.findIndex((item) => item.assetId === assetId);
  const updatedList =
    idx >= 0
      ? baseList.map((item) => (item.assetId === assetId ? nextItem : item))
      : [nextItem, ...baseList];
  await saveCoopAssetsList(updatedList, isCloudUser);
  return nextItem;
}

export async function deleteCoopAsset(params: {
  assetId: string;
  actor: CoopMemberSummary;
  isCloudUser: boolean;
  isOnline: boolean;
}): Promise<void> {
  const { assetId, actor, isCloudUser, isOnline } = params;
  if (!canAccessCoopAssets(actor)) {
    throw new Error('Hanya Admin / Owner atau Bendahara Koperasi yang dapat menghapus aset.');
  }
  if (!assetId) {
    throw new Error('ID aset tidak valid.');
  }
  if (isCloudUser && !isOnline) {
    throw new Error('Sambungkan internet untuk menghapus data aset dari cloud koperasi.');
  }

  if (isCloudUser) {
    const path = `coopAssets/${assetId}`;
    try {
      await deleteDoc(doc(db, 'coopAssets', assetId));
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
      throw error;
    }
  }

  const currentLocal = await loadSavedCoopAssets(isCloudUser);
  await saveCoopAssetsList(currentLocal.filter((a) => a.assetId !== assetId), isCloudUser);
}

export async function updateMemberCommitteeAndDues(params: {
  actor: CoopMemberSummary;
  targetMember: CoopMemberSummary;
  updates: MemberDuesUpdateInput;
  isCloudUser: boolean;
  isOnline: boolean;
}): Promise<CoopMemberSummary> {
  const { actor, targetMember, updates, isCloudUser, isOnline } = params;
  if (!canAccessCoopAssets(actor)) {
    throw new Error('Hanya Admin / Owner atau Bendahara yang berwenang mengatur iuran dan akses anggota.');
  }
  if (updates.committeeRole !== undefined && actor.role !== 'pengurus') {
    throw new Error('Hanya Admin / Owner Koperasi yang dapat menunjuk atau mengubah jabatan pengurus & Bendahara.');
  }
  if (updates.accessFrozen === true && targetMember.role === 'pengurus') {
    throw new Error('Akun Admin / Owner Koperasi utama tidak dapat dibekukan.');
  }
  if (updates.accessFrozen === true && targetMember.uid === actor.uid) {
    throw new Error('Anda tidak dapat membekukan akun Anda sendiri yang sedang digunakan.');
  }

  const validationErr = validateMemberDuesUpdate(updates);
  if (validationErr) {
    throw new Error(validationErr);
  }
  if (isCloudUser && !isOnline) {
    throw new Error('Sambungkan internet untuk memperbarui status iuran dan akses anggota di cloud.');
  }

  const nextCommitteeRole =
    updates.committeeRole !== undefined
      ? updates.committeeRole
      : targetMember.committeeRole ?? (targetMember.role === 'pengurus' ? 'Ketua' : 'Anggota');
  const nextMonthlyDues =
    updates.monthlyDuesAmount !== undefined
      ? Math.round(updates.monthlyDuesAmount)
      : (targetMember.monthlyDuesAmount ?? DEFAULT_MONTHLY_DUES_IDR);
  const nextUnpaidMonths =
    updates.unpaidDuesMonths !== undefined
      ? Math.round(updates.unpaidDuesMonths)
      : (targetMember.unpaidDuesMonths ?? 0);
  const nextLastPaidMonth =
    updates.lastDuesPaidMonth !== undefined
      ? updates.lastDuesPaidMonth
      : (targetMember.lastDuesPaidMonth ?? '');
  const nextAccessFrozen =
    updates.accessFrozen !== undefined
      ? updates.accessFrozen
      : Boolean(targetMember.accessFrozen);
  const nextFrozenReason =
    nextAccessFrozen
      ? (updates.frozenReason ?? targetMember.frozenReason ?? 'Menunggak iuran kas koperasi minimal 2 bulan sesuai AD/ART kelompok.').slice(0, 200)
      : '';
  const nextFrozenAtIso = nextAccessFrozen
    ? (targetMember.accessFrozen && targetMember.frozenAtIso
        ? targetMember.frozenAtIso
        : new Date().toISOString())
    : '';

  if (isCloudUser) {
    const userPath = `users/${targetMember.uid}`;
    const patch: Record<string, unknown> = {
      monthlyDuesAmount: nextMonthlyDues,
      unpaidDuesMonths: nextUnpaidMonths,
      lastDuesPaidMonth: nextLastPaidMonth,
      accessFrozen: nextAccessFrozen,
      frozenReason: nextFrozenReason,
      frozenAtIso: nextFrozenAtIso,
      updatedAt: serverTimestamp(),
    };
    if (updates.committeeRole !== undefined && actor.role === 'pengurus') {
      patch.committeeRole = nextCommitteeRole;
    }

    try {
      await updateDoc(doc(db, 'users', targetMember.uid), patch);

      if (updates.committeeRole !== undefined && actor.role === 'pengurus') {
        const treasurerRef = doc(db, 'coopTreasurers', targetMember.uid);
        if (nextCommitteeRole === 'Bendahara') {
          const existingTreas = await getDoc(treasurerRef);
          if (!existingTreas.exists()) {
            await setDoc(treasurerRef, {
              uid: targetMember.uid,
              roleTitle: 'Bendahara',
              grantedBy: actor.uid,
              createdAt: serverTimestamp(),
            });
          }
        } else {
          await deleteDoc(treasurerRef).catch(() => {});
        }
      }
    } catch (error) {
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.UPDATE, userPath);
      }
      throw error;
    }
  }

  const updatedMember: CoopMemberSummary = {
    ...targetMember,
    committeeRole: nextCommitteeRole,
    monthlyDuesAmount: nextMonthlyDues,
    unpaidDuesMonths: nextUnpaidMonths,
    lastDuesPaidMonth: nextLastPaidMonth || undefined,
    accessFrozen: nextAccessFrozen,
    frozenReason: nextFrozenReason || undefined,
    frozenAtIso: nextFrozenAtIso || undefined,
  };

  if (!isCloudUser) {
    const saved = await loadSavedMembers();
    const base = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
    const idx = base.findIndex((m) => m.uid === targetMember.uid);
    if (idx >= 0) {
      base[idx] = updatedMember;
    } else {
      base.push(updatedMember);
    }
    await saveMembersList(base);
  }

  return updatedMember;
}


