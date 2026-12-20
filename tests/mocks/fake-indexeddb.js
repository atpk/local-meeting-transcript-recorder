// Minimal in-memory IndexedDB substitute covering only what
// storage/indexeddb.js actually uses (open/onupgradeneeded, a single
// objectStore per transaction, put/get/delete/getAll, one index per store).
// Not a general-purpose IndexedDB polyfill — just enough to exercise the
// real repository code against something that behaves like a browser would,
// without a network dependency to install a full package for it.

function makeRequest() {
  return { result: undefined, error: null, onsuccess: null, onerror: null };
}

function fireSuccess(req, result) {
  req.result = result;
  queueMicrotask(() => {
    if (req.onsuccess) req.onsuccess({ target: req });
  });
}

function makeObjectStore(storeState) {
  return {
    createIndex(indexName, keyPath) {
      storeState.indexes.set(indexName, keyPath);
    },
    put(record) {
      const req = makeRequest();
      let key = storeState.keyPath ? record[storeState.keyPath] : undefined;
      if ((key === undefined || key === null) && storeState.autoIncrement) {
        key = storeState.nextAutoKey++;
        record = { ...record, [storeState.keyPath]: key };
      }
      storeState.data.set(key, record);
      fireSuccess(req, key);
      return req;
    },
    get(key) {
      const req = makeRequest();
      fireSuccess(req, storeState.data.get(key));
      return req;
    },
    delete(key) {
      const req = makeRequest();
      storeState.data.delete(key);
      fireSuccess(req, undefined);
      return req;
    },
    getAll() {
      const req = makeRequest();
      fireSuccess(req, Array.from(storeState.data.values()));
      return req;
    },
    clear() {
      const req = makeRequest();
      storeState.data.clear();
      fireSuccess(req, undefined);
      return req;
    },
    index(indexName) {
      const keyPath = storeState.indexes.get(indexName);
      return {
        getAll(value) {
          const req = makeRequest();
          const results = Array.from(storeState.data.values()).filter((r) => r[keyPath] === value);
          fireSuccess(req, results);
          return req;
        }
      };
    }
  };
}

function makeDbHandle(dbState) {
  return {
    objectStoreNames: { contains: (name) => dbState.stores.has(name) },
    createObjectStore(storeName, opts = {}) {
      const storeState = {
        keyPath: opts.keyPath,
        autoIncrement: !!opts.autoIncrement,
        data: new Map(),
        indexes: new Map(),
        nextAutoKey: 1
      };
      dbState.stores.set(storeName, storeState);
      return makeObjectStore(storeState);
    },
    transaction(storeNames) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      return {
        objectStore(name) {
          if (!names.includes(name)) throw new Error(`Store "${name}" not in transaction scope`);
          return makeObjectStore(dbState.stores.get(name));
        }
      };
    },
    close() {}
  };
}

function createFakeIndexedDB() {
  const databases = new Map(); // name -> { version, stores: Map<storeName, storeState> }

  function open(name, version) {
    const req = makeRequest();
    queueMicrotask(() => {
      let dbState = databases.get(name);
      const oldVersion = dbState ? dbState.version : 0;
      if (!dbState) {
        dbState = { version: 0, stores: new Map() };
        databases.set(name, dbState);
      }
      const db = makeDbHandle(dbState);
      req.result = db;
      if (version > oldVersion) {
        req.onupgradeneeded && req.onupgradeneeded({ target: req });
      }
      dbState.version = version;
      fireSuccess(req, db);
    });
    return req;
  }

  return { open, _databases: databases };
}

module.exports = { createFakeIndexedDB };
