import type {
  CoopAssetItem,
  CoopMemberSummary,
  EncryptedPayload,
  HarvestBlock,
  SecurityLockConfig,
} from '../types/plantation';

export interface StoredEncryptedTxRecord {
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

export interface StoredKeyEntry {
  memberId: string;
  cooperativeId: string;
  wrappedDekBase64: string;
  keyIvBase64: string;
  keyVersion: number;
}

const DB_NAME = 'sawitkas_encrypted_vault_v1';
const DB_VERSION = 1;
const STORE_TX = 'transactions';
const STORE_BLOCKS = 'blocks';
const STORE_KEYS = 'keyVaults';
const STORE_META = 'meta';

const FALLBACK_STORAGE_PREFIX = 'sawitkas_fallback_';

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openVaultDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TX)) {
        db.createObjectStore(STORE_TX, { keyPath: 'txId' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOCKS)) {
        db.createObjectStore(STORE_BLOCKS, { keyPath: 'blockId' });
      }
      if (!db.objectStoreNames.contains(STORE_KEYS)) {
        db.createObjectStore(STORE_KEYS, { keyPath: 'memberId' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error);
    };
  });
  return cachedDbPromise;
}

function readFallbackList<T>(storeName: string): T[] {
  try {
    const raw = localStorage.getItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackList<T>(storeName: string, list: T[]): void {
  try {
    localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`, JSON.stringify(list));
  } catch {
    // Ignore fallback storage quota/privacy restrictions
  }
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  if (!hasIndexedDb()) {
    return readFallbackList<T>(storeName);
  }
  try {
    const db = await openVaultDb();
    return await new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as T[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return readFallbackList<T>(storeName);
  }
}

async function idbPut<T>(storeName: string, item: T, keyField?: keyof T): Promise<void> {
  if (!hasIndexedDb()) {
    const list = readFallbackList<T>(storeName);
    const keyVal = keyField ? item[keyField] : undefined;
    const next = keyVal !== undefined
      ? [...list.filter((x) => x[keyField!] !== keyVal), item]
      : [...list, item];
    writeFallbackList(storeName, next);
    return;
  }
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(item);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const list = readFallbackList<T>(storeName);
    const keyVal = keyField ? item[keyField] : undefined;
    const next = keyVal !== undefined
      ? [...list.filter((x) => x[keyField!] !== keyVal), item]
      : [...list, item];
    writeFallbackList(storeName, next);
  }
}

async function idbDelete(storeName: string, keyValue: string, keyField = 'txId'): Promise<void> {
  if (!hasIndexedDb()) {
    const list = readFallbackList<Record<string, unknown>>(storeName);
    const next = list.filter((x) => x[keyField] !== keyValue);
    writeFallbackList(storeName, next);
    return;
  }
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(keyValue);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const list = readFallbackList<Record<string, unknown>>(storeName);
    const next = list.filter((x) => x[keyField] !== keyValue);
    writeFallbackList(storeName, next);
  }
}

export async function loadAllEncryptedTransactions(): Promise<StoredEncryptedTxRecord[]> {
  return idbGetAll<StoredEncryptedTxRecord>(STORE_TX);
}

export async function saveEncryptedTransaction(record: StoredEncryptedTxRecord): Promise<void> {
  await idbPut(STORE_TX, record, 'txId');
}

export async function deleteEncryptedTransaction(txId: string): Promise<void> {
  await idbDelete(STORE_TX, txId, 'txId');
}

export async function loadAllStoredBlocks(): Promise<
  Array<{
    blockId: string;
    memberId: string;
    cooperativeId: string;
    encryptedPayload: EncryptedPayload;
    updatedAtIso: string;
  }>
> {
  return idbGetAll(STORE_BLOCKS);
}

export async function saveEncryptedBlock(
  block: Omit<HarvestBlock, 'payload'> & { encryptedPayload: EncryptedPayload }
): Promise<void> {
  await idbPut(STORE_BLOCKS, block, 'blockId');
}

export async function deleteEncryptedBlock(blockId: string): Promise<void> {
  await idbDelete(STORE_BLOCKS, blockId, 'blockId');
}

export async function loadKeyVaultEntries(): Promise<StoredKeyEntry[]> {
  return idbGetAll<StoredKeyEntry>(STORE_KEYS);
}

export async function saveKeyVaultEntry(entry: StoredKeyEntry): Promise<void> {
  await idbPut(STORE_KEYS, entry, 'memberId');
}

export async function loadMeta<T>(key: string): Promise<T | null> {
  const rows = await idbGetAll<{ key: string; value: T }>(STORE_META);
  const hit = rows.find((r) => r.key === key);
  return hit ? hit.value : null;
}

export async function saveMeta<T>(key: string, value: T): Promise<void> {
  await idbPut(STORE_META, { key, value }, 'key');
}

function securityLockMetaKey(uid?: string): string {
  return uid ? `security_lock_config::${uid}` : 'security_lock_config';
}

export async function loadSecurityLockConfig(uid?: string): Promise<SecurityLockConfig> {
  const defaultCfg: SecurityLockConfig = {
    pinEnabled: false,
    biometricEnabled: false,
    autoLockMinutes: 5,
  };
  if (uid) {
    const scoped = await loadMeta<SecurityLockConfig>(securityLockMetaKey(uid));
    if (scoped) return scoped;
    return defaultCfg;
  }
  const stored = await loadMeta<SecurityLockConfig>('security_lock_config');
  return stored ?? defaultCfg;
}

export async function saveSecurityLockConfig(
  config: SecurityLockConfig,
  uid?: string
): Promise<void> {
  await saveMeta(securityLockMetaKey(uid), config);
}

export async function loadSavedMembers(isCloudUser = false): Promise<CoopMemberSummary[]> {
  const key = isCloudUser ? 'cloud_coop_members' : 'coop_members';
  const members = await loadMeta<CoopMemberSummary[]>(key);
  return members ?? [];
}

export async function saveMembersList(
  members: CoopMemberSummary[],
  isCloudUser = false
): Promise<void> {
  const key = isCloudUser ? 'cloud_coop_members' : 'coop_members';
  await saveMeta(key, members);
}

export async function loadSavedCoopAssets(isCloudUser = false): Promise<CoopAssetItem[]> {
  const key = isCloudUser ? 'cloud_coop_assets' : 'coop_assets';
  const assets = await loadMeta<CoopAssetItem[]>(key);
  return Array.isArray(assets) ? assets : [];
}

export async function saveCoopAssetsList(
  assets: CoopAssetItem[],
  isCloudUser = false
): Promise<void> {
  const key = isCloudUser ? 'cloud_coop_assets' : 'coop_assets';
  await saveMeta(key, assets);
}

export async function purgeMemberLocalVaultData(
  memberId: string,
  isCloudUser = false
): Promise<void> {
  const [txs, blocks, members] = await Promise.all([
    loadAllEncryptedTransactions(),
    loadAllStoredBlocks(),
    loadSavedMembers(isCloudUser),
  ]);

  for (const tx of txs) {
    if (tx.memberId === memberId) {
      await idbDelete(STORE_TX, tx.txId, 'txId');
    }
  }
  for (const blk of blocks) {
    if (blk.memberId === memberId) {
      await idbDelete(STORE_BLOCKS, blk.blockId, 'blockId');
    }
  }
  await idbDelete(STORE_KEYS, memberId, 'memberId');
  await idbDelete(STORE_META, securityLockMetaKey(memberId), 'key');

  if (members.length > 0) {
    await saveMembersList(
      members.filter((m) => m.uid !== memberId),
      isCloudUser
    );
  }
}
