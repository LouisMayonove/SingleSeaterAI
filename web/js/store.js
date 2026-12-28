// Saving training runs and seasons: IndexedDB (several saved runs, each saved automatically after every
// step) and export/import as a file.
//
// Each saved run has an id. Its full state is in the 'runs' store under that id; a small summary for the list
// of saved runs is in 'meta' (so listing does not load every run):
//   {id, name, created, updated (ms since 1970), kind ('season' | 'ppo-teams'), stage, round, weekends, of}
// Before 20 December 2026 the browser kept one run, under the id 'current': it stays, listed like the others.
//
//   const id = await saveRun(state, null)   // a new saved run; returns its id
//   await saveRun(state, id)                // save it again (no id: the old single slot 'current')
//   await loadRun(id), listRuns(), deleteRun(id), renameRun(id, name)

const DB = 'singleseater', STORE = 'runs', META = 'meta', LEGACY = 'current';

// what the list shows about a run, from its state
export function runSummary(state) {
  const se = state?.kind === 'season' ? state : null, pre = se ? se.pre : state;
  const done = se ? (se.weekends ?? []).filter(w => w.session === 'done').length : 0;
  return {kind: state?.kind ?? null, stage: se ? se.stage : 'preseason', round: pre?.round ?? 0, weekends: done,
    of: se?.cfg?.calendar?.length ?? 0, teams: pre?.teams?.length ?? 0};
}
const defaultName = t => 'Run of ' + new Date(t).toLocaleString(undefined, {day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'});

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = e => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(META)) {
        const meta = db.createObjectStore(META);
        // the single run of older versions joins the list
        if (e.oldVersion >= 1) {
          const runs = r.transaction.objectStore(STORE), g = runs.get(LEGACY);
          g.onsuccess = () => { if (g.result) { const t = Date.now(); meta.put({id: LEGACY, name: 'Saved run', created: t, updated: t, ...runSummary(g.result)}, LEGACY); } };
        }
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx(stores, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode), req = fn(...stores.map(n => t.objectStore(n)));
    t.oncomplete = () => { db.close(); resolve(req && req.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// Save a run (id null: a new one); returns its id. Keeps its name and creation time.
export async function saveRun(state, id = LEGACY) {
  id ??= newId();
  const old = await tx([META], 'readonly', m => m.get(id)), t = Date.now();
  const meta = {id, name: old?.name ?? defaultName(t), created: old?.created ?? t, updated: t, ...runSummary(state)};
  await tx([STORE, META], 'readwrite', (s, m) => { s.put(state, id); m.put(meta, id); });
  return id;
}
export const loadRun = (id = LEGACY) => tx([STORE], 'readonly', s => s.get(id));
// the saved runs, most recently saved first
export async function listRuns() {
  const all = await tx([META], 'readonly', m => m.getAll());
  return (all ?? []).sort((a, b) => b.updated - a.updated);
}
export const deleteRun = id => tx([STORE, META], 'readwrite', (s, m) => { s.delete(id); m.delete(id); });
export async function renameRun(id, name) {
  const old = await tx([META], 'readonly', m => m.get(id));
  if (old) await tx([META], 'readwrite', m => m.put({...old, name: String(name).slice(0, 80)}, id));
}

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
export const replacer = (k, v) => {
  for (const [tag, T] of Object.entries(TYPES)) if (v instanceof T) return {['__' + tag]: toB64(v)};
  return v;
};
export const reviver = (k, v) => {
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
