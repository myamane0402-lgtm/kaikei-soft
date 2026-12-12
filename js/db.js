/*
 * データの保存（ブラウザの IndexedDB）。
 * データはこのブラウザの中だけに保存され、どこにも送信されません。
 */
(function (root) {
  'use strict';
  const DB_NAME = 'kaikei-soft';
  const DB_VERSION = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('receipts')) db.createObjectStore('receipts', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function run(store, mode, fn) {
    return open().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(store, mode);
          const os = tx.objectStore(store);
          let result;
          const req = fn(os);
          if (req) req.onsuccess = () => (result = req.result);
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        })
    );
  }

  const KaikeiDB = {
    getAll: (store) => run(store, 'readonly', (os) => os.getAll()),
    get: (store, key) => run(store, 'readonly', (os) => os.get(key)),
    put: (store, value) => run(store, 'readwrite', (os) => os.put(value)),
    remove: (store, key) => run(store, 'readwrite', (os) => os.delete(key)),
    clear: (store) => run(store, 'readwrite', (os) => os.clear()),
    async getSetting(key, fallback) {
      const row = await KaikeiDB.get('settings', key);
      return row ? row.value : fallback;
    },
    setSetting: (key, value) => KaikeiDB.put('settings', { key, value }),
    newId() {
      if (root.crypto && typeof root.crypto.randomUUID === 'function') {
        try {
          return root.crypto.randomUUID();
        } catch (e) {
          /* file:// などで使えないときは下へ */
        }
      }
      return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    },
  };

  root.KaikeiDB = KaikeiDB;
})(typeof self !== 'undefined' ? self : this);
