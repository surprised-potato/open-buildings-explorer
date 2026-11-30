/**
 * Pluggable persistence layer for user-encoded CRUD records.
 *
 * Phase 1 uses IndexedDbRepository (works offline on GitHub Pages with zero
 * backend dependencies) and falls back cleanly to MemoryRepository in unit
 * tests or restricted browser contexts. A future FirestoreRepository or
 * RestApiRepository simply implements RecordRepository.
 */
import type { RecordEnvelope } from './types';

export interface RecordRepository {
  listByPlace(place: string): Promise<RecordEnvelope[]>;
  listAll(): Promise<RecordEnvelope[]>;
  get(id: string): Promise<RecordEnvelope | null>;
  getByTargetId(place: string, targetId: string): Promise<RecordEnvelope | null>;
  put(record: RecordEnvelope): Promise<void>;
  remove(id: string): Promise<void>;
  bulkPut(records: RecordEnvelope[]): Promise<number>;
  clearPlace(place: string): Promise<void>;
}

const DB_NAME = 'open-buildings-records-v1';
const DB_VERSION = 1;
const STORE_NAME = 'records';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by_place', 'place', { unique: false });
        store.createIndex('by_place_target', ['place', 'targetId'], { unique: false });
        store.createIndex('by_status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class IndexedDbRepository implements RecordRepository {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) this.dbPromise = openDb();
    return this.dbPromise;
  }

  async listByPlace(place: string): Promise<RecordEnvelope[]> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const idx = tx.objectStore(STORE_NAME).index('by_place');
    const rows = (await reqPromise(idx.getAll(place))) as RecordEnvelope[];
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAll(): Promise<RecordEnvelope[]> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const rows = (await reqPromise(tx.objectStore(STORE_NAME).getAll())) as RecordEnvelope[];
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<RecordEnvelope | null> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const row = (await reqPromise(tx.objectStore(STORE_NAME).get(id))) as RecordEnvelope | undefined;
    return row ?? null;
  }

  async getByTargetId(place: string, targetId: string): Promise<RecordEnvelope | null> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const idx = tx.objectStore(STORE_NAME).index('by_place_target');
    const rows = (await reqPromise(idx.getAll([place, targetId]))) as RecordEnvelope[];
    return rows[0] ?? null;
  }

  async put(record: RecordEnvelope): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    await txDone(tx);
  }

  async remove(id: string): Promise<void> {
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    await txDone(tx);
  }

  async bulkPut(records: RecordEnvelope[]): Promise<number> {
    if (records.length === 0) return 0;
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const r of records) store.put(r);
    await txDone(tx);
    return records.length;
  }

  async clearPlace(place: string): Promise<void> {
    const existing = await this.listByPlace(place);
    if (existing.length === 0) return;
    const db = await this.db();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const r of existing) store.delete(r.id);
    await txDone(tx);
  }
}

export class MemoryRepository implements RecordRepository {
  private map = new Map<string, RecordEnvelope>();

  async listByPlace(place: string): Promise<RecordEnvelope[]> {
    return [...this.map.values()]
      .filter((r) => r.place === place)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAll(): Promise<RecordEnvelope[]> {
    return [...this.map.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<RecordEnvelope | null> {
    return this.map.get(id) ?? null;
  }

  async getByTargetId(place: string, targetId: string): Promise<RecordEnvelope | null> {
    for (const r of this.map.values()) {
      if (r.place === place && r.targetId === targetId) return r;
    }
    return null;
  }

  async put(record: RecordEnvelope): Promise<void> {
    this.map.set(record.id, structuredClone(record));
  }

  async remove(id: string): Promise<void> {
    this.map.delete(id);
  }

  async bulkPut(records: RecordEnvelope[]): Promise<number> {
    for (const r of records) this.map.set(r.id, structuredClone(r));
    return records.length;
  }

  async clearPlace(place: string): Promise<void> {
    for (const [k, v] of this.map.entries()) {
      if (v.place === place) this.map.delete(k);
    }
  }
}

export function createDefaultRepository(): RecordRepository {
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDbRepository();
  }
  return new MemoryRepository();
}
