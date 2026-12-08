import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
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
  deleteEncryptedTransaction,
  loadAllEncryptedTransactions,
  loadAllStoredBlocks,
  loadKeyVaultEntries,
  loadMeta,
  loadSavedMembers,
  saveEncryptedBlock,
  saveEncryptedTransaction,
  saveKeyVaultEntry,
  saveMembersList,
  saveMeta,
  type StoredEncryptedTxRecord,
} from './offlineDb';
import { DEFAULT_COOP_ID, DEMO_MEMBERS, ensureEncryptedSeedVault } from './seedData';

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
  return {
    uid: String(d.uid ?? ''),
    displayName: String(d.displayName ?? ''),
    memberCode: String(d.memberCode ?? ''),
    cooperativeId: String(d.cooperativeId ?? DEFAULT_COOP_ID),
    role: d.role === 'pengurus' ? 'pengurus' : 'anggota',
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
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      existingProfile = mapUserDocToSummary(snap.data() as Record<string, unknown>);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const isManager = await isAuthorizedCloudManager(uid, email);

  if (existingProfile) {
    if (isManager && existingProfile.role !== 'pengurus') {
      return { ...existingProfile, role: 'pengurus', approvalStatus: 'approved' };
    }
    return existingProfile;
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
    // Resubmit rejected registration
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
  onPendingChange: (pendingCount: number) => void,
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
      onPendingChange(snap.size);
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

  let members = isCloudUser ? [activeUser] : await loadSavedMembers();
  if (!isCloudUser && members.length === 0) {
    members = DEMO_MEMBERS;
  }

  // Protect unsynced local edits and pending offline deletes from being clobbered by remote pulls
  const existingLocalTxs = await loadAllEncryptedTransactions();
  const localPendingIds = new Set(
    existingLocalTxs.filter((r) => r.syncState !== 'synced').map((r) => r.txId)
  );
  const pendingDeletes = await loadPendingDeletes();
  const pendingDeleteIds = new Set(pendingDeletes.map((d) => d.txId));

  // If online and authenticated with Firebase, pull authorized cloud records
  if (isCloudUser && isOnline) {
    if (activeUser.role === 'pengurus') {
      try {
        const usrSnap = await getDocs(query(collection(db, 'users'), limit(100)));
        const cloudMembers: CoopMemberSummary[] = [];
        for (const docSnap of usrSnap.docs) {
          const summary = mapUserDocToSummary(docSnap.data() as Record<string, unknown>);
          // Enrich with private village/phone info when authorized as Pengurus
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
          cloudMembers.push(summary);
        }
        if (cloudMembers.length > 0) {
          members = cloudMembers;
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
        await saveEncryptedTransaction({
          txId: d.txId,
          memberId: d.memberId,
          memberName: owner?.displayName ?? existingLocal?.memberName ?? activeUser.displayName,
          memberCode: owner?.memberCode ?? existingLocal?.memberCode ?? activeUser.memberCode,
          cooperativeId: d.cooperativeId,
          txType: d.txType,
          monthKey: d.monthKey,
          clientCreatedIso: d.clientCreatedIso,
          updatedAtIso: existingLocal?.updatedAtIso ?? cloudUpdatedIso,
          editCount: existingLocal?.editCount ?? (cloudUpdatedIso ? 1 : undefined),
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
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        await saveEncryptedBlock({
          blockId: d.blockId,
          memberId: d.memberId,
          cooperativeId: d.cooperativeId,
          encryptedPayload: d.encryptedPayload as EncryptedPayload,
          updatedAtIso: d.updatedAt?.toDate?.()?.toISOString?.() ?? new Date().toISOString(),
        });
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
    members: activeUser.role === 'pengurus' ? members : [activeUser],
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
    if (code === 'not-found' || code === 'permission-denied') {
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
  for (const blkId of pendingBlockIds) {
    const blk = allBlocks.find((b) => b.blockId === blkId);
    if (!blk) continue;
    const path = `harvestBlocks/${blk.blockId}`;
    try {
      await setDoc(doc(db, 'harvestBlocks', blk.blockId), {
        blockId: blk.blockId,
        memberId: blk.memberId,
        cooperativeId: blk.cooperativeId,
        encryptedPayload: blk.encryptedPayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      syncedCount += 1;
    } catch (error) {
      remainingBlockIds.push(blkId);
      failedCount += 1;
      if (isFirestorePermissionError(error) && !firstPermFailure) {
        firstPermFailure = { error, op: OperationType.WRITE, path };
      }
    }
  }
  await savePendingBlockIds(remainingBlockIds);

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
  const dek = await getOrCreateMemberDek(activeUser.uid, activeUser.cooperativeId, isCloudUser);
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
      } catch (error) {
        await queuePendingBlock(blockId);
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.CREATE, path);
        }
      }
    } else {
      await queuePendingBlock(blockId);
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
