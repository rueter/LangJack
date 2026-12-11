#!/usr/bin/env node
// Builds data/dictionary-coverage.json: how many entries each language pair has in each direction in the UralicNLP dictionary
// transducers, so the Settings panel can show where the dictionary is thin (for example fin -> liv has 75 entries, liv -> fin 21,697).
//
//   node scripts/harvest-dictionary-coverage.mjs                       reads ../uralicNLP/dictionary-fst (next to this repo)
//   node scripts/harvest-dictionary-coverage.mjs --dir /path/to/dictionary-fst --out data/dictionary-coverage.json
//
// The three transducers are built from dict1.lexc, dict2.lexc and dict3.lexc (build.sh in that folder):
//   dict1 -> analyser-gt-desc.hfstol, dict2 -> generator-gt-norm.hfstol, dict3 -> analyser-gt-norm.hfstol.
// A lexc line is `myv_васта:mdf_пола #;`: the language code before the colon is the SOURCE (what a lookup starts from), the code
// after it the TARGET. The same entry written twice counts once.
// The JSON: { meta, languages: { code: { src, tgt } }, pairs: [[source, target, entries, [file indexes]]] } with the file indexes
// pointing into meta.files.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v ?? dflt; };
const dir = path.resolve(option('--dir', path.join(here, '..', '..', 'uralicNLP', 'dictionary-fst')));
const outFile = path.resolve(option('--out', path.join(here, '..', 'data', 'dictionary-coverage.json')));

const FILES = [
  { lexc: 'dict1.lexc', fst: 'analyser-gt-desc.hfstol' },
  { lexc: 'dict2.lexc', fst: 'generator-gt-norm.hfstol' },
  { lexc: 'dict3.lexc', fst: 'analyser-gt-norm.hfstol' }
];

const LANG = /^\s*([a-z]{3})_(.*)$/;
const seen = new Set();
const pairs = new Map(); // "src\ttgt" -> { n, files: Set }
const src = new Map();
const tgt = new Map();
const bump = (m, k, by = 1) => m.set(k, (m.get(k) || 0) + by);
const meta = { files: [] };

FILES.forEach((f, index) => {
  const text = fs.readFileSync(path.join(dir, f.lexc), 'utf8');
  let entries = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('!') || line.startsWith('LEXICON') || line.startsWith('Multichar')) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const left = LANG.exec(line.slice(0, colon));
    const right = LANG.exec(line.slice(colon + 1).replace(/\s*#\s*;.*$/, '').trim());
    if (!left || !right) continue;
    const key = `${left[1]}\t${left[2].trim()}\t${right[1]}\t${right[2].trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries++;
    const pk = `${left[1]}\t${right[1]}`;
    if (!pairs.has(pk)) pairs.set(pk, { n: 0, files: new Set() });
    const p = pairs.get(pk);
    p.n++;
    p.files.add(index);
    bump(src, left[1]);
    bump(tgt, right[1]);
  }
  meta.files.push({ file: f.fst, lexc: f.lexc, entries });
});

let commit = '';
try { commit = execFileSync('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* not a git checkout */ }

const languages = {};
for (const code of [...new Set([...src.keys(), ...tgt.keys()])].sort()) languages[code] = { src: src.get(code) || 0, tgt: tgt.get(code) || 0 };
const list = [...pairs.entries()]
  .map(([k, v]) => { const [s, t] = k.split('\t'); return [s, t, v.n, [...v.files].sort()]; })
  .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));

const result = {
  meta: {
    description: 'Entries per language pair and direction in the UralicNLP dictionary transducers (uralicNLP/dictionary-fst). Built by scripts/harvest-dictionary-coverage.mjs from the lexc sources; edit nothing here.',
    generated: new Date().toISOString().slice(0, 10),
    commit,
    files: meta.files,
    entries: seen.size
  },
  languages,
  pairs: list
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result) + '\n');
console.log(`${seen.size} unique entries, ${Object.keys(languages).length} languages, ${list.length} directed pairs`);
console.log(`wrote ${path.relative(process.cwd(), outFile)} (${(fs.statSync(outFile).size / 1024).toFixed(0)} kB)`);
