import type {
  ActiveSessionDraft,
  BatchListItem,
  BatchRecord,
} from './batchTypes.ts';

const DB_NAME = 'roast_logger_db';
const DB_VERSION = 1;
const STORE_BATCHES = 'batches';
const STORE_DRAFTS = 'drafts';
const ACTIVE_DRAFT_KEY = 'active_session';

let dbPromise: Promise<IDBDatabase> | null = null;
let storageFallbackMode = false;
let lastStorageError: string | null = null;

// Safe in-memory fallback if IndexedDB is unavailable or fails to open.
const memoryBatches = new Map<string, BatchRecord>();
let memoryDraft: ActiveSessionDraft | null = null;

export function getStorageError(): string | null {
  return lastStorageError;
}

export function isUsingMemoryFallback(): boolean {
  return storageFallbackMode;
}

export function isStorageAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && !storageFallbackMode;
}

function cloneBatch<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function openDatabase(): Promise<IDBDatabase> {
  if (storageFallbackMode || typeof indexedDB === 'undefined') {
    storageFallbackMode = true;
    lastStorageError = 'IndexedDB tidak tersedia pada perangkat/browser ini.';
    return Promise.reject(new Error(lastStorageError));
  }

  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_BATCHES)) {
          const store = db.createObjectStore(STORE_BATCHES, { keyPath: 'id' });
          store.createIndex('createdAtIso', 'createdAtIso', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          db.createObjectStore(STORE_DRAFTS, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        lastStorageError = null;
        resolve(request.result);
      };

      request.onerror = () => {
        const err = request.error?.message ?? 'Gagal membuka IndexedDB.';
        lastStorageError = err;
        storageFallbackMode = true;
        dbPromise = null;
        reject(new Error(err));
      };

      request.onblocked = () => {
        lastStorageError = 'Akses IndexedDB tertahan oleh tab/jendela lain.';
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastStorageError = msg;
      storageFallbackMode = true;
      dbPromise = null;
      reject(new Error(msg));
    }
  });

  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDatabase().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        try {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          const req = executor(store);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () =>
            reject(req.error ?? new Error(`Transaksi gagal pada ${storeName}.`));
        } catch (err) {
          reject(err);
        }
      }),
  );
}

function toListItem(record: BatchRecord): BatchListItem {
  const item: BatchListItem = {
    id: record.id,
    createdAtIso: record.createdAtIso,
    updatedAtIso: record.updatedAtIso,
    sourceMode: record.sourceMode,
    meta: { ...record.meta },
    summary: cloneBatch(record.summary),
  };
  const refId = record.referenceBatchId ?? record.summary.referenceBatchId;
  const refLabel = record.referenceBatchLabel ?? record.summary.referenceBatchLabel;
  const bbp = record.bbp ?? record.summary.bbp;
  if (refId !== undefined) item.referenceBatchId = refId;
  if (refLabel !== undefined) item.referenceBatchLabel = refLabel;
  if (bbp !== undefined) item.bbp = cloneBatch(bbp);
  return item;
}

function sortNewestFirst<T extends { createdAtIso: string }>(items: T[]): T[] {
  return items.sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
}

export async function saveBatch(batch: BatchRecord): Promise<void> {
  const clean = cloneBatch(batch);
  try {
    await runTx(STORE_BATCHES, 'readwrite', (store) => store.put(clean));
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    memoryBatches.set(clean.id, clean);
    if (!storageFallbackMode) {
      throw err;
    }
  }
}

export async function getBatch(id: string): Promise<BatchRecord | null> {
  try {
    const result = await runTx<BatchRecord | undefined>(
      STORE_BATCHES,
      'readonly',
      (store) => store.get(id),
    );
    return result ? cloneBatch(result) : null;
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    const fallback = memoryBatches.get(id);
    return fallback ? cloneBatch(fallback) : null;
  }
}

export async function getAllBatches(): Promise<BatchRecord[]> {
  try {
    const all = await runTx<BatchRecord[]>(
      STORE_BATCHES,
      'readonly',
      (store) => store.getAll(),
    );
    return sortNewestFirst(Array.isArray(all) ? all.map(cloneBatch) : []);
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    return sortNewestFirst(
      Array.from(memoryBatches.values()).map(cloneBatch),
    );
  }
}

export async function listBatchSummaries(): Promise<BatchListItem[]> {
  try {
    const db = await openDatabase();
    const items = await new Promise<BatchListItem[]>((resolve, reject) => {
      const result: BatchListItem[] = [];
      const tx = db.transaction(STORE_BATCHES, 'readonly');
      const store = tx.objectStore(STORE_BATCHES);
      const index = store.indexNames.contains('createdAtIso')
        ? store.index('createdAtIso')
        : null;
      const cursorReq = index
        ? index.openCursor(null, 'prev')
        : store.openCursor();

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          resolve(index ? result : sortNewestFirst(result));
          return;
        }
        const record = cursor.value as BatchRecord | undefined;
        if (record) {
          result.push(toListItem(record));
        }
        cursor.continue();
      };
      cursorReq.onerror = () =>
        reject(cursorReq.error ?? new Error('Gagal membaca daftar riwayat.'));
    });
    return items;
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    return sortNewestFirst(
      Array.from(memoryBatches.values()).map(toListItem),
    );
  }
}

export async function deleteBatch(id: string): Promise<void> {
  try {
    await runTx(STORE_BATCHES, 'readwrite', (store) => store.delete(id));
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    memoryBatches.delete(id);
    if (!storageFallbackMode) {
      throw err;
    }
  }
}

export async function saveDraft(draft: ActiveSessionDraft): Promise<void> {
  const clean: ActiveSessionDraft = {
    ...cloneBatch(draft),
    key: ACTIVE_DRAFT_KEY,
  };
  try {
    await runTx(STORE_DRAFTS, 'readwrite', (store) => store.put(clean));
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    memoryDraft = clean;
  }
}

export async function loadDraft(): Promise<ActiveSessionDraft | null> {
  try {
    const result = await runTx<ActiveSessionDraft | undefined>(
      STORE_DRAFTS,
      'readonly',
      (store) => store.get(ACTIVE_DRAFT_KEY),
    );
    return result ? cloneBatch(result) : null;
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    return memoryDraft ? cloneBatch(memoryDraft) : null;
  }
}

export async function clearDraft(): Promise<void> {
  try {
    await runTx(STORE_DRAFTS, 'readwrite', (store) =>
      store.delete(ACTIVE_DRAFT_KEY),
    );
  } catch (err) {
    lastStorageError = err instanceof Error ? err.message : String(err);
    memoryDraft = null;
  }
}
