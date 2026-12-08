import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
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
import type { ApprovedVaultBundle } from './realtimeApproval';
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
  type StoredKeyEntry,
} from './offlineDb';
import { DEFAULT_COOP_ID, DEMO_MEMBERS, ensureEncryptedSeedVault } from './seedData';

const dekMemoryCache = new Map<string, CryptoKey>();
const PENDING_DELETED_KEY = 'pending_deleted_tx_ids';
const FARMER_TOKEN_META_PREFIX = 'farmer_token_';
const DEMO_UID_SET = new Set(DEMO_MEMBERS.map((m) => m.uid));

interface PendingDeleteEntry {
  txId: string;
  memberId: string;
}

export async function loadFarmerToken(uid: string): Promise<string | null> {
  if (!uid) return null;
  const token = await loadMeta<string>(`${FARMER_TOKEN_META_PREFIX}${uid}`);
  return typeof token === 'string' && token.length > 0 ? token : null;
}

export async function saveFarmerToken(uid: string, token: string): Promise<void> {
  if (!uid || !token) return;
  await saveMeta(`${FARMER_TOKEN_META_PREFIX}${uid}`, token);
}

export async function clearFarmerToken(uid: string): Promise<void> {
  if (!uid) return;
  await saveMeta(`${FARMER_TOKEN_META_PREFIX}${uid}`, '');
}

async function loadPendingDeletes(): Promise<PendingDeleteEntry[]> {
  const raw = await loadMeta<Array<string | PendingDeleteEntry>>(PENDING_DELETED_KEY);
  if (!Array.isArray(raw)) return [];
  const normalized: PendingDeleteEntry[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      normalized.push({ txId: item.trim(), memberId: '' });
    } else if (item && typeof item === 'object' && typeof item.txId === 'string' && item.txId.trim()) {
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

function isFirestorePermissionError(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  if (code === 'permission-denied') return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /Missing or insufficient permissions|permission-denied/i.test(msg);
}

async function syncMemberToCoopServer(params: {
  member: CoopMemberSummary;
  keyVault?: StoredKeyEntry | null;
  blocks?: Array<{
    blockId: string;
    memberId: string;
    cooperativeId: string;
    encryptedPayload: EncryptedPayload;
    updatedAtIso: string;
  }>;
  transactions?: StoredEncryptedTxRecord[];
  deletedTxIds?: string[];
  adminToken?: string | null;
}): Promise<boolean> {
  try {
    const { adminToken, ...payload } = params;
    const farmerToken = await loadFarmerToken(params.member.uid);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SawitKas',
    };
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    }
    if (farmerToken) {
      headers['X-Farmer-Token'] = farmerToken;
    }
    const res = await fetch('/api/coop/sync', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => ({}))) as { farmerToken?: string };
    if (typeof body.farmerToken === 'string' && body.farmerToken.length > 0) {
      await saveFarmerToken(params.member.uid, body.farmerToken);
    }
    return true;
  } catch {
    return false;
  }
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

export async function ensureCloudUserProfile(
  uid: string,
  displayName: string,
  email: string | null
): Promise<CoopMemberSummary> {
  const userPath = `users/${uid}`;
  let existingProfile: CoopMemberSummary | null = null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      const d = snap.data();
      existingProfile = {
        uid: d.uid,
        displayName: d.displayName,
        memberCode: d.memberCode,
        cooperativeId: d.cooperativeId,
        role: d.role,
        totalHectares: d.totalHectares,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  // Check if user is an authorized manager
  let isManager =
    email === 'pebriadriaantoprasetia@mail.ugm.ac.id' || email === 'mhskoperasi@gmail.com';
  if (!isManager) {
    try {
      const mgrSnap = await getDoc(doc(db, 'coopManagers', uid));
      if (mgrSnap.exists()) isManager = true;
    } catch {
      // Non-managers cannot read other manager docs
    }
  }

  if (existingProfile) {
    return existingProfile;
  }

  const shortSuffix = uid.slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  const safeDisplayName = (displayName || '').trim().slice(0, 100) || 'Anggota Koperasi';
  const newProfile: CoopMemberSummary = {
    uid,
    displayName: safeDisplayName,
    memberCode: `KSM-${shortSuffix}`,
    cooperativeId: DEFAULT_COOP_ID,
    role: isManager ? 'pengurus' : 'anggota',
    totalHectares: 4.0,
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

  // Seed initial block for cloud user
  const dek = await getOrCreateMemberDek(uid, DEFAULT_COOP_ID, true);
  const blockId = `blk-${uid.slice(0, 12)}-a1`;
  const blockPayload: HarvestBlockPayload = {
    name: 'Blok A1 · Kebun Utama',
    hectares: 4.0,
    plantingYear: 2017,
    palmCount: 544,
    soilType: 'Mineral',
    variety: 'Tenera DxP',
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
    updatedAtIso: new Date().toISOString(),
  });

  return newProfile;
}

export async function loadVaultData(
  activeUser: CoopMemberSummary,
  isCloudUser: boolean,
  isOnline: boolean,
  adminToken?: string | null
): Promise<{
  transactions: DecryptedTransaction[];
  blocks: HarvestBlock[];
  members: CoopMemberSummary[];
}> {
  await ensureEncryptedSeedVault();

  let members = await loadSavedMembers();
  if (members.length === 0) {
    members = DEMO_MEMBERS;
  }

  // Protect unsynced local edits and pending offline deletes from being clobbered by remote pulls
  const existingLocalTxs = await loadAllEncryptedTransactions();
  const localPendingIds = new Set(
    existingLocalTxs.filter((r) => r.syncState !== 'synced').map((r) => r.txId)
  );
  const pendingDeletes = await loadPendingDeletes();
  const pendingDeleteIds = new Set(pendingDeletes.map((d) => d.txId));

  // Pull cross-device synced farmer profiles, blocks, and encrypted transactions for Admin/Owner
  if (activeUser.role === 'pengurus' && isOnline && !isCloudUser) {
    try {
      const headers: Record<string, string> = {};
      if (adminToken) {
        headers.Authorization = `Bearer ${adminToken}`;
      }
      const res = await fetch('/api/coop/vault', {
        credentials: 'include',
        headers,
      });
      if (res.ok) {
        const vault = (await res.json()) as {
          members?: CoopMemberSummary[];
          keyVaults?: StoredKeyEntry[];
          blocks?: Array<{
            blockId: string;
            memberId: string;
            cooperativeId: string;
            encryptedPayload: EncryptedPayload;
            updatedAtIso: string;
          }>;
          transactions?: StoredEncryptedTxRecord[];
        };
        if (Array.isArray(vault.keyVaults)) {
          for (const kv of vault.keyVaults) {
            await saveKeyVaultEntry(kv);
          }
        }
        if (Array.isArray(vault.members)) {
          const vaultMemberIds = new Set(vault.members.map((m) => m.uid));
          const mergedMap = new Map<string, CoopMemberSummary>();
          for (const m of members) {
            if (DEMO_UID_SET.has(m.uid) && !vaultMemberIds.has(m.uid)) {
              mergedMap.set(m.uid, m);
            }
          }
          for (const m of vault.members) {
            mergedMap.set(m.uid, m);
          }
          members = Array.from(mergedMap.values());
          await saveMembersList(members);
        }
        if (Array.isArray(vault.blocks)) {
          for (const blk of vault.blocks) {
            await saveEncryptedBlock(blk);
          }
        }
        if (Array.isArray(vault.transactions)) {
          const serverTxIds = new Set(vault.transactions.map((tx) => tx.txId));
          for (const localTx of existingLocalTxs) {
            if (
              !DEMO_UID_SET.has(localTx.memberId) &&
              localTx.syncState === 'synced' &&
              !localPendingIds.has(localTx.txId) &&
              !serverTxIds.has(localTx.txId)
            ) {
              await deleteEncryptedTransaction(localTx.txId);
            }
          }
          for (const tx of vault.transactions) {
            if (pendingDeleteIds.has(tx.txId) || localPendingIds.has(tx.txId)) {
              continue;
            }
            await saveEncryptedTransaction({ ...tx, syncState: 'synced' });
          }
        }
      }
    } catch {
      // Offline or server unavailable; keep local vault
    }
  } else if (activeUser.role === 'anggota' && isOnline && !isCloudUser) {
    // Pull cross-device updates for approved local farmers when farmerToken is present
    try {
      const farmerToken = await loadFarmerToken(activeUser.uid);
      if (farmerToken) {
        const res = await fetch(`/api/coop/approval-status?uid=${encodeURIComponent(activeUser.uid)}`, {
          headers: { 'X-Farmer-Token': farmerToken },
        });
        if (res.ok) {
          const statusBody = (await res.json().catch(() => ({}))) as {
            approvalStatus?: ApprovalStatus;
            keyVault?: StoredKeyEntry | null;
            blocks?: ApprovedVaultBundle['blocks'];
            transactions?: StoredEncryptedTxRecord[];
          };
          if (statusBody.approvalStatus === 'approved') {
            if (statusBody.keyVault) {
              await saveKeyVaultEntry(statusBody.keyVault);
            }
            if (Array.isArray(statusBody.blocks)) {
              for (const blk of statusBody.blocks) {
                await saveEncryptedBlock(blk);
              }
            }
            if (Array.isArray(statusBody.transactions)) {
              const serverTxIds = new Set(statusBody.transactions.map((t) => t.txId));
              for (const localTx of existingLocalTxs) {
                if (
                  localTx.memberId === activeUser.uid &&
                  !DEMO_UID_SET.has(localTx.memberId) &&
                  localTx.syncState === 'synced' &&
                  !localPendingIds.has(localTx.txId) &&
                  !serverTxIds.has(localTx.txId)
                ) {
                  await deleteEncryptedTransaction(localTx.txId);
                }
              }
              for (const tx of statusBody.transactions) {
                if (pendingDeleteIds.has(tx.txId) || localPendingIds.has(tx.txId)) {
                  continue;
                }
                await saveEncryptedTransaction({ ...tx, syncState: 'synced' });
              }
            }
          }
        }
      }
    } catch {
      // Offline or server unavailable; keep local vault
    }
  }

  // If online and authenticated with Firebase, pull authorized cloud records
  if (isCloudUser && isOnline) {
    const txPath = 'transactions';
    try {
      const txQuery =
        activeUser.role === 'pengurus'
          ? query(collection(db, txPath), limit(200))
          : query(collection(db, txPath), where('memberId', '==', activeUser.uid), limit(200));
      const snap = await getDocs(txQuery);
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        if (pendingDeleteIds.has(d.txId) || localPendingIds.has(d.txId)) {
          continue;
        }
        const owner = members.find((m) => m.uid === d.memberId) ?? activeUser;
        await saveEncryptedTransaction({
          txId: d.txId,
          memberId: d.memberId,
          memberName: owner.displayName,
          memberCode: owner.memberCode,
          cooperativeId: d.cooperativeId,
          txType: d.txType,
          monthKey: d.monthKey,
          clientCreatedIso: d.clientCreatedIso,
          syncSource: d.syncSource,
          syncState: 'synced',
          encryptedPayload: d.encryptedPayload as EncryptedPayload,
        });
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

    if (activeUser.role === 'pengurus') {
      try {
        const usrSnap = await getDocs(query(collection(db, 'users'), limit(100)));
        const cloudMembers: CoopMemberSummary[] = [];
        usrSnap.forEach((docSnap) => {
          const d = docSnap.data();
          cloudMembers.push({
            uid: d.uid,
            displayName: d.displayName,
            memberCode: d.memberCode,
            cooperativeId: d.cooperativeId,
            role: d.role,
            totalHectares: d.totalHectares,
          });
        });
        if (cloudMembers.length > 0) {
          members = cloudMembers;
          await saveMembersList(cloudMembers);
        }
      } catch (error) {
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.LIST, 'users');
        }
      }
    }
  }

  // Decrypt accessible records locally
  const rawTxs = await loadAllEncryptedTransactions();
  const accessibleTxs =
    activeUser.role === 'pengurus'
      ? rawTxs
      : rawTxs.filter((r) => r.memberId === activeUser.uid);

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
      // Skip undecryptable corrupted record gracefully
    }
  }

  decryptedTxs.sort((a, b) => b.payload.dateIso.localeCompare(a.payload.dateIso));

  const rawBlocks = await loadAllStoredBlocks();
  const accessibleBlocks =
    activeUser.role === 'pengurus'
      ? rawBlocks
      : rawBlocks.filter((b) => b.memberId === activeUser.uid);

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
  adminToken?: string | null;
}): Promise<DecryptedTransaction> {
  const { activeUser, txType, payload, isOnline, isCloudUser, adminToken } = params;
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
    syncState: isOnline ? 'synced' : 'pending_sync',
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
  } else if (isOnline && !isCloudUser) {
    const keyVaults = await loadKeyVaultEntries();
    const kv = keyVaults.find((v) => v.memberId === activeUser.uid) ?? null;
    const ok = await syncMemberToCoopServer({
      member: activeUser,
      keyVault: kv,
      transactions: [record],
      adminToken,
    });
    if (!ok) {
      record.syncState = 'pending_sync';
    }
  }

  await saveEncryptedTransaction(record);

  return {
    ...record,
    payload,
  };
}

async function writeFirestoreTransactionWithFallback(record: StoredEncryptedTxRecord): Promise<void> {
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
  adminToken?: string | null;
}): Promise<DecryptedTransaction> {
  const { existingTx, activeUser, txType, payload, isOnline, isCloudUser, adminToken } = params;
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
    syncState: isOnline ? 'synced' : 'pending_sync',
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
  } else if (isOnline && !isCloudUser) {
    const members = await loadSavedMembers();
    const owner = members.find((m) => m.uid === existingTx.memberId) ?? activeUser;
    const keyVaults = await loadKeyVaultEntries();
    const kv = keyVaults.find((v) => v.memberId === owner.uid) ?? null;
    const ok = await syncMemberToCoopServer({
      member: owner,
      keyVault: kv,
      transactions: [updatedRecord],
      adminToken,
    });
    if (!ok) {
      updatedRecord.syncState = 'pending_sync';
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
  ownerMember?: CoopMemberSummary | null,
  adminToken?: string | null
): Promise<void> {
  const existingAll = await loadAllEncryptedTransactions();
  const localRecord = existingAll.find((r) => r.txId === txId);
  const resolvedMemberId = ownerMember?.uid || localRecord?.memberId || '';

  await deleteEncryptedTransaction(txId);

  if (isCloudUser) {
    if (isOnline) {
      const path = `transactions/${txId}`;
      try {
        await deleteDoc(doc(db, 'transactions', txId));
      } catch (error) {
        await queuePendingDelete(txId, resolvedMemberId);
        if (isFirestorePermissionError(error)) {
          handleFirestoreError(error, OperationType.DELETE, path);
        }
      }
    } else {
      await queuePendingDelete(txId, resolvedMemberId);
    }
    return;
  }

  if (isOnline && ownerMember) {
    const ok = await syncMemberToCoopServer({
      member: ownerMember,
      deletedTxIds: [txId],
      adminToken,
    });
    if (!ok) {
      await queuePendingDelete(txId, resolvedMemberId || ownerMember.uid);
    }
  } else if (resolvedMemberId || ownerMember?.uid) {
    await queuePendingDelete(txId, resolvedMemberId || ownerMember?.uid || '');
  }
}

export async function syncPendingTransactions(
  isCloudUser: boolean,
  activeUser?: CoopMemberSummary | null,
  adminToken?: string | null
): Promise<{ syncedCount: number; failedCount: number }> {
  const all = await loadAllEncryptedTransactions();
  const pending = all.filter((r) => r.syncState === 'pending_sync' || r.syncState === 'sync_error');
  const pendingDeletes = await loadPendingDeletes();

  if (pending.length === 0 && pendingDeletes.length === 0) {
    return { syncedCount: 0, failedCount: 0 };
  }

  let syncedCount = 0;
  let failedCount = 0;

  if (isCloudUser) {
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

  // Group pending local records and deletions by owning memberId
  const members = await loadSavedMembers();
  const keyVaults = await loadKeyVaultEntries();
  const allBlocks = await loadAllStoredBlocks();
  const memberIds = new Set(pending.map((p) => p.memberId));

  for (const del of pendingDeletes) {
    const targetUid = del.memberId || activeUser?.uid;
    if (targetUid) {
      memberIds.add(targetUid);
    }
  }

  const syncedDeleteIds = new Set<string>();

  for (const uid of memberIds) {
    const member = members.find((m) => m.uid === uid) ?? (activeUser?.uid === uid ? activeUser : null);
    if (!member) continue;
    const memberPending = pending.filter((r) => r.memberId === uid);
    const memberDeleteIds = pendingDeletes
      .filter((d) => (d.memberId || activeUser?.uid) === uid)
      .map((d) => d.txId);
    const kv = keyVaults.find((v) => v.memberId === uid) ?? null;
    const memberBlocks = allBlocks.filter((b) => b.memberId === uid);

    const ok = await syncMemberToCoopServer({
      member,
      keyVault: kv,
      blocks: memberBlocks,
      transactions: memberPending,
      deletedTxIds: memberDeleteIds.length > 0 ? memberDeleteIds : undefined,
      adminToken,
    });
    if (ok) {
      for (const record of memberPending) {
        await saveEncryptedTransaction({ ...record, syncState: 'synced' });
        syncedCount += 1;
      }
      for (const delId of memberDeleteIds) {
        syncedDeleteIds.add(delId);
        syncedCount += 1;
      }
    } else {
      failedCount += memberPending.length + memberDeleteIds.length;
    }
  }

  if (syncedDeleteIds.size > 0) {
    const remainingDeletes = pendingDeletes.filter((d) => !syncedDeleteIds.has(d.txId));
    await savePendingDeletes(remainingDeletes);
  }

  return { syncedCount, failedCount };
}

export async function createEncryptedBlock(params: {
  activeUser: CoopMemberSummary;
  payload: HarvestBlockPayload;
  isOnline: boolean;
  isCloudUser: boolean;
  adminToken?: string | null;
}): Promise<HarvestBlock> {
  const { activeUser, payload, isOnline, isCloudUser, adminToken } = params;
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

  if (isOnline && isCloudUser) {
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
      if (isFirestorePermissionError(error)) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    }
  } else if (isOnline && !isCloudUser) {
    const keyVaults = await loadKeyVaultEntries();
    const kv = keyVaults.find((v) => v.memberId === activeUser.uid) ?? null;
    await syncMemberToCoopServer({
      member: activeUser,
      keyVault: kv,
      blocks: [blockRecord],
      adminToken,
    });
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

export async function loadStoredFarmers(): Promise<CoopMemberSummary[]> {
  await ensureEncryptedSeedVault();
  const saved = await loadSavedMembers();
  const base = saved.length > 0 ? saved : DEMO_MEMBERS;
  return base.filter(
    (m) => m.role === 'anggota' && m.approvalStatus !== 'pending' && m.approvalStatus !== 'rejected'
  );
}

function pickLocalUniqueMemberCode(members: CoopMemberSummary[]): string {
  const existingCodes = new Set(members.map((m) => m.memberCode.toUpperCase()));
  let idx = 16;
  while (idx < 9999) {
    const candidate = `KSM-${String(idx).padStart(3, '0')}`;
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
    idx += 1;
  }
  return `KSM-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

export async function registerLocalFarmerAccount(
  input: FarmerRegistrationInput,
  isOnline = true
): Promise<{ member: CoopMemberSummary; farmerToken: string }> {
  if (!isOnline) {
    throw new Error(
      'Sambungkan internet terlebih dahulu agar permintaan pendaftaran akun dapat dikirim ke Admin / Owner Koperasi.'
    );
  }

  await ensureEncryptedSeedVault();
  const saved = await loadSavedMembers();
  const members = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];

  const uid = `farmer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const memberCode = pickLocalUniqueMemberCode(members);

  let newMember: CoopMemberSummary = {
    uid,
    displayName: input.displayName.trim(),
    memberCode,
    cooperativeId: DEFAULT_COOP_ID,
    role: 'anggota',
    totalHectares: Number(input.hectares),
    village: input.village.trim(),
    phone: input.phone?.trim() || undefined,
    approvalStatus: 'pending',
    requestedAtIso: new Date().toISOString(),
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
  const blockId = `blk-${uid.slice(-8)}-1`;
  const initialBlock = {
    blockId,
    memberId: uid,
    cooperativeId: DEFAULT_COOP_ID,
    encryptedPayload,
    updatedAtIso: new Date().toISOString(),
  };

  const keyVaults = await loadKeyVaultEntries();
  const kv = keyVaults.find((v) => v.memberId === uid);
  let res: Response;
  try {
    res = await fetch('/api/coop/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SawitKas',
      },
      body: JSON.stringify({
        member: newMember,
        pin: input.pin?.trim() || undefined,
        keyVault: kv,
        initialBlock,
      }),
    });
  } catch {
    throw new Error(
      'Gagal terhubung ke server koperasi. Pastikan sinyal aktif untuk mengirim permintaan persetujuan Admin.'
    );
  }

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || 'Gagal mengirim pendaftaran akun ke Admin / Owner Koperasi.');
  }

  const data = (await res.json()) as { member?: CoopMemberSummary; farmerToken?: string };
  if (data.member) {
    newMember = { ...data.member, approvalStatus: data.member.approvalStatus ?? 'pending' };
  }
  const farmerToken = typeof data.farmerToken === 'string' ? data.farmerToken : '';
  if (!farmerToken) {
    throw new Error('Server tidak mengembalikan sesi pemantauan pendaftaran.');
  }

  await saveFarmerToken(newMember.uid, farmerToken);
  await saveEncryptedBlock(initialBlock);
  members.push(newMember);
  await saveMembersList(members);

  return { member: newMember, farmerToken };
}

export type FarmerRecoverResult =
  | { status: 'approved'; member: CoopMemberSummary }
  | { status: 'pending'; member: CoopMemberSummary; farmerToken: string };

export async function recoverFarmerAccountFromCoop(
  memberCode: string,
  pin: string
): Promise<FarmerRecoverResult> {
  await ensureEncryptedSeedVault();
  const res = await fetch('/api/coop/recover', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SawitKas',
    },
    body: JSON.stringify({
      memberCode: memberCode.trim().toUpperCase(),
      pin: pin.trim(),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    approvalStatus?: ApprovalStatus;
    member?: CoopMemberSummary;
    farmerToken?: string;
    keyVault?: StoredKeyEntry | null;
    blocks?: Array<{
      blockId: string;
      memberId: string;
      cooperativeId: string;
      encryptedPayload: EncryptedPayload;
      updatedAtIso: string;
    }>;
    transactions?: StoredEncryptedTxRecord[];
    error?: string;
  };

  if (res.status === 403 && body.approvalStatus === 'pending' && body.member && body.farmerToken) {
    await saveFarmerToken(body.member.uid, body.farmerToken);
    return {
      status: 'pending',
      member: body.member,
      farmerToken: body.farmerToken,
    };
  }

  if (!res.ok || !body.member) {
    throw new Error(body.error || 'Kode Anggota atau PIN 4 angka tidak ditemukan.');
  }

  const approvedMember = await applyApprovedBundleToLocalVault({
    member: body.member,
    keyVault: body.keyVault,
    blocks: body.blocks,
    transactions: body.transactions,
  });

  if (typeof body.farmerToken === 'string' && body.farmerToken.length > 0) {
    await saveFarmerToken(approvedMember.uid, body.farmerToken);
  }

  return { status: 'approved', member: approvedMember };
}

export async function applyApprovedBundleToLocalVault(
  bundle: ApprovedVaultBundle
): Promise<CoopMemberSummary> {
  await ensureEncryptedSeedVault();
  const approvedMember: CoopMemberSummary = {
    ...bundle.member,
    approvalStatus: 'approved',
  };
  delete approvedMember.rejectionReason;

  if (bundle.keyVault) {
    await saveKeyVaultEntry(bundle.keyVault);
  }
  if (Array.isArray(bundle.blocks)) {
    for (const blk of bundle.blocks) {
      await saveEncryptedBlock(blk);
    }
  }
  if (Array.isArray(bundle.transactions)) {
    for (const tx of bundle.transactions) {
      await saveEncryptedTransaction({ ...tx, syncState: 'synced' });
    }
  }

  const saved = await loadSavedMembers();
  const base = saved.length > 0 ? [...saved] : [...DEMO_MEMBERS];
  const merged = [...base.filter((m) => m.uid !== approvedMember.uid), approvedMember];
  await saveMembersList(merged);

  return approvedMember;
}

export async function checkMemberApprovalStatus(uid: string): Promise<
  | ({
      approvalStatus: ApprovalStatus;
      member: CoopMemberSummary;
    } & Omit<ApprovedVaultBundle, 'member'>)
  | { approvalStatus: 'expired' }
  | null
> {
  const farmerToken = await loadFarmerToken(uid);
  if (!farmerToken) return { approvalStatus: 'expired' };
  try {
    const res = await fetch(`/api/coop/approval-status?uid=${encodeURIComponent(uid)}`, {
      headers: {
        'X-Farmer-Token': farmerToken,
      },
    });
    if (res.status === 401 || res.status === 404) {
      return { approvalStatus: 'expired' };
    }
    if (!res.ok) return null;
    return (await res.json()) as {
      approvalStatus: ApprovalStatus;
      member: CoopMemberSummary;
      keyVault?: StoredKeyEntry | null;
      blocks?: ApprovedVaultBundle['blocks'];
      transactions?: StoredEncryptedTxRecord[];
    };
  } catch {
    return null;
  }
}

export async function approveCoopMember(
  uid: string,
  adminToken?: string | null
): Promise<CoopMemberSummary> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SawitKas',
  };
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const res = await fetch('/api/coop/approve', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ uid }),
  });
  const body = (await res.json().catch(() => ({}))) as { member?: CoopMemberSummary; error?: string };
  if (!res.ok || !body.member) {
    throw new Error(body.error || 'Gagal menyetujui pendaftaran akun.');
  }
  return body.member;
}

export async function rejectCoopMember(
  uid: string,
  adminToken?: string | null,
  reason?: string
): Promise<CoopMemberSummary> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SawitKas',
  };
  if (adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }
  const res = await fetch('/api/coop/reject', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ uid, reason }),
  });
  const body = (await res.json().catch(() => ({}))) as { member?: CoopMemberSummary; error?: string };
  if (!res.ok || !body.member) {
    throw new Error(body.error || 'Gagal menolak pendaftaran akun.');
  }
  return body.member;
}

export async function removeLocalMember(uid: string): Promise<void> {
  if (!uid) return;
  const saved = await loadSavedMembers();
  if (saved.length === 0) return;
  await saveMembersList(saved.filter((m) => m.uid !== uid));
}

export async function cancelPendingFarmerAccount(uid: string): Promise<void> {
  if (!uid) return;
  const farmerToken = await loadFarmerToken(uid);
  if (farmerToken) {
    try {
      await fetch('/api/coop/cancel-pending', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SawitKas',
          'X-Farmer-Token': farmerToken,
        },
        body: JSON.stringify({ uid }),
      });
    } catch {
      // Ignore network errors while cancelling locally
    }
  }
  await removeLocalMember(uid);
  await clearFarmerToken(uid);
}
