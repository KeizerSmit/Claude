// Lokale opslag van Topset in IndexedDB (eigen database, los van Pulse).
let db = null;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('topset', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function init() { if (!db) db = await open(); }

function tx(mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    let result;
    const r = fn(t.objectStore('kv'));
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const kv = {
  get: (k) => tx('readonly', (s) => s.get(k)),
  set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
  del: (k) => tx('readwrite', (s) => s.delete(k)),
};

/** Vraag de browser om je data niet op te ruimen bij weinig opslagruimte. */
export async function persist() { try { return await navigator.storage?.persist?.(); } catch { return false; } }
