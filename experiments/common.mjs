// Shared by the experiment scripts: the project folder, the track library with the real circuits loaded, and
// reading and writing files, saved seasons included (the app's own format, web/js/store.js).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {fileURLToPath, pathToFileURL} from 'node:url';
import * as T from '../web/js/tracks.js';
import {replacer, reviver} from '../web/js/store.js';

export {T};
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOGS = path.join(ROOT, 'experiments', 'logs'), CKPT = path.join(ROOT, 'experiments', 'checkpoints');
export const load = m => import(pathToFileURL(path.join(ROOT, 'web', 'js', m)).href);   // a module of web/js
export const readJson = f => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;

const circuits = f => readJson(path.join(ROOT, 'web', 'tracks', f));
T.setCircuits(T.withTum(circuits('circuits.json'), circuits('tum-widths.json')));

// A saved season or pre-season: a file exported by the app (.json.gz or .json), or one written by writeRun
export function readRun(file) {
  const raw = fs.readFileSync(file);
  return JSON.parse((file.endsWith('.gz') ? zlib.gunzipSync(raw) : raw).toString(), reviver);
}
export const writeRun = (file, state) => fs.writeFileSync(file, JSON.stringify(state, replacer));
