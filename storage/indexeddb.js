// Thin promise-based wrapper around IndexedDB. Used by the background
// service worker, popup, and dashboard — all of which have native
// IndexedDB access. This is the primary store for transcript sessions and
// entries; chrome.storage.local is reserved for small settings only.

export const DB_NAME = 'mtr_transcripts';
// v2 adds RAW_EVENTS_STORE only — existing sessions/entries stores and all
// data in them are untouched by this upgrade (IndexedDB upgrades never drop
// a store you don't explicitly delete), so prior meeting history keeps
// working exactly as before after this change ships.
export const DB_VERSION = 2;
export const SESSIONS_STORE = 'sessions';
export const ENTRIES_STORE = 'entries';
export const RAW_EVENTS_STORE = 'rawEvents';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
        const sessions = db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
        sessions.createIndex('startTime', 'startTime');
        sessions.createIndex('status', 'status');
      }
      if (!db.objectStoreNames.contains(ENTRIES_STORE)) {
        const entries = db.createObjectStore(ENTRIES_STORE, { keyPath: 'id' });
        entries.createIndex('meetingId', 'meetingId');
      }
      if (!db.objectStoreNames.contains(RAW_EVENTS_STORE)) {
        const rawEvents = db.createObjectStore(RAW_EVENTS_STORE, { keyPath: 'id', autoIncrement: true });
        rawEvents.createIndex('meetingId', 'meetingId');
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putRecord(storeName, record) {
  const db = await openDB();
  return reqToPromise(db.transaction(storeName, 'readwrite').objectStore(storeName).put(record));
}

export async function getRecord(storeName, id) {
  const db = await openDB();
  return reqToPromise(db.transaction(storeName, 'readonly').objectStore(storeName).get(id));
}

export async function deleteRecord(storeName, id) {
  const db = await openDB();
  return reqToPromise(db.transaction(storeName, 'readwrite').objectStore(storeName).delete(id));
}

export async function getAllRecords(storeName) {
  const db = await openDB();
  return reqToPromise(db.transaction(storeName, 'readonly').objectStore(storeName).getAll());
}

export async function getByIndex(storeName, indexName, value) {
  const db = await openDB();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return reqToPromise(store.index(indexName).getAll(value));
}

export async function clearStore(storeName) {
  const db = await openDB();
  return reqToPromise(db.transaction(storeName, 'readwrite').objectStore(storeName).clear());
}
