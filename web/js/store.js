// Saving training runs: IndexedDB (automatic, every generation) and export/import as a file.

const DB = 'singleseater', STORE = 'runs', KEY = 'current';

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(req && req.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}
export const saveRun = state => tx('readwrite', s => s.put(state, KEY));
export const loadRun = () => tx('readonly', s => s.get(KEY));
export const clearRun = () => tx('readwrite', s => s.delete(KEY));

// ---------------------------------------------------------------- file export / import
const TYPES = {f32: Float32Array, f64: Float64Array, i32: Int32Array};
function toB64(ta) {
  const bytes = new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64, T) {
  const s = atob(b64), bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new T(bytes.buffer);
}
const replacer = (k, v) => {
  for (const [tag, T] of Object.entries(TYPES)) if (v instanceof T) return {['__' + tag]: toB64(v)};
  return v;
};
const reviver = (k, v) => {
  if (v && typeof v === 'object') for (const [tag, T] of Object.entries(TYPES)) if (('__' + tag) in v) return fromB64(v['__' + tag], T);
  return v;
};

export async function exportRun(state) {
  const json = JSON.stringify({format: 'singleseater-run', ...state}, replacer);
  const blob = new Blob([json], {type: 'application/json'});
  if (typeof CompressionStream === 'undefined') return {blob, ext: 'json'};
  const gz = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  return {blob: gz, ext: 'json.gz'};
}

export async function importRun(file) {
  let stream = file.stream();
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) stream = stream.pipeThrough(new DecompressionStream('gzip'));
  const state = JSON.parse(await new Response(stream).text(), reviver);
  if (state.format !== 'singleseater-run') throw new Error('not a SingleSeater AI run file');
  delete state.format;
  return state;
}
