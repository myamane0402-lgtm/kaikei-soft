/*
 * データの保存。
 *
 * - Raspberry Pi などのサーバー（server/index.js）から開いたとき：
 *   データはそのサーバーに保存され、同じサーバーを開いた端末どうしで共有されます。
 * - それ以外（GitHub Pages やファイルを直接開いたとき）：
 *   データはこのブラウザの IndexedDB に保存され、どこにも送信されません。
 */
(function (root) {
  'use strict';
  const DB_NAME = 'kaikei-soft';
  const DB_VERSION = 1;

  // ---------- このブラウザに保存（IndexedDB） ----------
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
  const local = {
    getAll: (store) => run(store, 'readonly', (os) => os.getAll()),
    get: (store, key) => run(store, 'readonly', (os) => os.get(key)),
    put: (store, value) => run(store, 'readwrite', (os) => os.put(value)),
    remove: (store, key) => run(store, 'readwrite', (os) => os.delete(key)),
    clear: (store) => run(store, 'readwrite', (os) => os.clear()),
  };

  // ---------- サーバーに保存（server/index.js） ----------
  // ページと同じ場所を基準にするので、サブフォルダの下で配信しても動きます
  const api = (p) => new URL('api/' + p, root.location.href).toString();
  async function req(method, p, body, headers) {
    let res;
    try {
      res = await fetch(api(p), { method, body, headers, cache: 'no-store' });
    } catch (e) {
      throw new Error('サーバーにつながりません。Wi-Fiやサーバーの電源を確かめてください。');
    }
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      let msg = '';
      try {
        msg = (await res.json()).error || '';
      } catch (e) {
        /* 本文なし */
      }
      throw new Error(`サーバーに保存できませんでした（${res.status}${msg ? ' ' + msg : ''}）`);
    }
    return res;
  }
  const keyOf = (store, value) => (store === 'settings' ? value.key : value.id);
  const enc = encodeURIComponent;
  const remote = {
    async getAll(store) {
      if (store === 'receipts') {
        const list = (await (await req('GET', 'receipts')).json()) || [];
        const out = [];
        for (const m of list) {
          const row = await remote.get('receipts', m.id);
          if (row) out.push(row);
        }
        return out;
      }
      return (await (await req('GET', 'data/' + store)).json()) || [];
    },
    async get(store, key) {
      if (store === 'receipts') {
        const res = await req('GET', 'receipts/' + enc(key));
        if (!res) return undefined;
        return { id: key, blob: await res.blob() };
      }
      const res = await req('GET', `data/${store}/${enc(key)}`);
      return (res && (await res.json())) || undefined;
    },
    async put(store, value) {
      const key = keyOf(store, value);
      if (store === 'receipts') {
        const blob = value.blob;
        await req('PUT', 'receipts/' + enc(key), blob, {
          'Content-Type': blob.type || 'image/jpeg',
          'X-Created-At': String(value.createdAt || Date.now()),
        });
        return key;
      }
      await req('PUT', `data/${store}/${enc(key)}`, JSON.stringify(value), { 'Content-Type': 'application/json' });
      return key;
    },
    async remove(store, key) {
      await req('DELETE', store === 'receipts' ? 'receipts/' + enc(key) : `data/${store}/${enc(key)}`);
    },
    async clear(store) {
      await req('DELETE', store === 'receipts' ? 'receipts' : 'data/' + store);
    },
  };

  // ---------- どちらを使うか決める ----------
  let mode = 'local';
  let serverInfo = null;
  async function detect() {
    if (!/^https?:$/.test(root.location.protocol)) return;
    try {
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl && setTimeout(() => ctl.abort(), 4000);
      const res = await fetch(api('ping'), { cache: 'no-store', signal: ctl && ctl.signal });
      if (timer) clearTimeout(timer);
      if (!res.ok) return;
      const info = await res.json();
      if (info && info.app === 'kaikei-soft' && info.server) {
        mode = 'server';
        serverInfo = info;
      }
    } catch (e) {
      /* サーバーがない（GitHub Pages など）→ このブラウザに保存 */
    }
  }
  const ready = detect();
  /** サーバーの情報（AIのキーがあるかなど）を読み直す */
  async function refresh() {
    await ready;
    if (mode !== 'server') return serverInfo;
    try {
      const res = await fetch(api('ping'), { cache: 'no-store' });
      if (res.ok) serverInfo = await res.json();
    } catch (e) {
      /* そのまま */
    }
    return serverInfo;
  }
  const backend = async () => {
    await ready;
    return mode === 'server' ? remote : local;
  };

  const KaikeiDB = {
    ready,
    refresh,
    api,
    get mode() {
      return mode;
    },
    get serverInfo() {
      return serverInfo;
    },
    getAll: async (store) => (await backend()).getAll(store),
    get: async (store, key) => (await backend()).get(store, key),
    put: async (store, value) => (await backend()).put(store, value),
    remove: async (store, key) => (await backend()).remove(store, key),
    clear: async (store) => (await backend()).clear(store),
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
