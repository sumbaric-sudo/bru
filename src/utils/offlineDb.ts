import type {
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

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  if (!hasIndexedDb()) {
    try {
      const raw = localStorage.getItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(storeName: string, item: T, keyField?: keyof T): Promise<void> {
  if (!hasIndexedDb()) {
    const list = await idbGetAll<T>(storeName);
    const keyVal = keyField ? item[keyField] : undefined;
    const next = keyVal !== undefined
      ? [...list.filter((x) => x[keyField!] !== keyVal), item]
      : [...list, item];
    try {
      localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`, JSON.stringify(next));
    } catch {
      // Ignore fallback storage quota/privacy restrictions
    }
    return;
  }
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName: string, keyValue: string, keyField = 'txId'): Promise<void> {
  if (!hasIndexedDb()) {
    const list = await idbGetAll<Record<string, unknown>>(storeName);
    const next = list.filter((x) => x[keyField] !== keyValue);
    try {
      localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${storeName}`, JSON.stringify(next));
    } catch {
      // Ignore fallback storage quota/privacy restrictions
    }
    return;
  }
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(keyValue);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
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

export async function loadSecurityLockConfig(): Promise<SecurityLockConfig> {
  const stored = await loadMeta<SecurityLockConfig>('security_lock_config');
  return (
    stored ?? {
      pinEnabled: false,
      biometricEnabled: false,
      autoLockMinutes: 5,
    }
  );
}

export async function saveSecurityLockConfig(config: SecurityLockConfig): Promise<void> {
  await saveMeta('security_lock_config', config);
}

export async function loadSavedMembers(): Promise<CoopMemberSummary[]> {
  const members = await loadMeta<CoopMemberSummary[]>('coop_members');
  return members ?? [];
}

export async function saveMembersList(members: CoopMemberSummary[]): Promise<void> {
  await saveMeta('coop_members', members);
}
