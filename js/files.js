// Receipt photos. They are too big for the app's main storage, so they're kept in the browser's file
// database (IndexedDB) on this phone, and go into backups. Nothing is uploaded. Browser only.

const DB_NAME = 'invoices-files';
const STORE = 'files';
let opening = null;

function db() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(new Error('This browser can’t store photos.')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Photo storage is unavailable.'));
    });
    opening.catch(() => { opening = null; });
  }
  return opening;
}
const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = tx.onabort = () => reject(tx.error || new Error('Photo storage failed.'));
});
const result = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export async function putFile(id, blob) {
  const tx = (await db()).transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(blob, id);
  await done(tx);
}
export async function getFile(id) {
  if (!id) return null;
  try {
    return (await result((await db()).transaction(STORE).objectStore(STORE).get(id))) || null;
  } catch {
    return null;
  }
}
export async function deleteFile(id) {
  if (!id) return;
  try {
    const tx = (await db()).transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    await done(tx);
  } catch { /* already gone */ }
}
/** Every stored file as { id: Blob }. */
export async function allFiles() {
  try {
    const store = (await db()).transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([result(store.getAllKeys()), result(store.getAll())]);
    return Object.fromEntries(keys.map((k, i) => [k, values[i]]));
  } catch {
    return {};
  }
}
export async function clearFiles() {
  try {
    const tx = (await db()).transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
  } catch { /* nothing stored */ }
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
export function dataUrlToBlob(dataUrl) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(dataUrl || ''));
  if (!m) return null;
  const bytes = m[2] ? Uint8Array.from(atob(m[3]), c => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[3]));
  return new Blob([bytes], { type: m[1] || 'application/octet-stream' });
}

/**
 * A photo from the camera or library, made smaller (longest side 1600 pixels) and saved as JPEG,
 * which keeps receipts readable at about 200–400 KB each. Returns { blob, width, height }.
 */
export async function preparePhoto(file, maxSide = 1600, quality = 0.78) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That photo couldn’t be opened. Try another one.'));
      i.src = url;
    });
    const w0 = img.naturalWidth || 1200, h0 = img.naturalHeight || 1600;
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const width = Math.max(1, Math.round(w0 * scale)), height = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('That photo couldn’t be saved.'))), 'image/jpeg', quality));
    return { blob, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
