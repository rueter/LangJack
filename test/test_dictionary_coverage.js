import assert from 'assert';
import fs from 'fs';
import { pairEntries, sourceLanguages, pairsFrom, describePair, isLoaded, THIN_RATIO } from '../js/services/dictionary-coverage.js';
import { dictionaryService, FST_DICTIONARY_FILES } from '../js/services/dictionary-service.js';

// The coverage section of Settings: entries per language pair in each direction, from data/dictionary-coverage.json
// (scripts/harvest-dictionary-coverage.mjs). The service works on that data; the data must be self-consistent.
const data = JSON.parse(fs.readFileSync(new URL('../data/dictionary-coverage.json', import.meta.url), 'utf8'));

// --- the data hangs together
const total = data.pairs.reduce((n, p) => n + p[2], 0);
assert.strictEqual(total, data.meta.entries, 'the pairs add up to the entries');
assert.strictEqual(Object.values(data.languages).reduce((n, l) => n + l.src, 0), data.meta.entries, 'every entry has one source');
assert.strictEqual(Object.values(data.languages).reduce((n, l) => n + l.tgt, 0), data.meta.entries, 'every entry has one target');
for (const p of data.pairs) for (const i of p[3]) assert(data.meta.files[i], `file index ${i} of ${p[0]}->${p[1]}`);
assert.deepStrictEqual(new Set(data.meta.files.map((f) => f.file)), new Set(FST_DICTIONARY_FILES.map((f) => f.file)),
  'the three files of the data are the three the add-on downloads');
console.log('✓ the coverage data is consistent');

// --- a small data set with a known shape
const small = {
  meta: { files: [{ file: 'a.hfstol' }, { file: 'b.hfstol' }], generated: '2026-12-11', commit: 'x' },
  languages: { aaa: { src: 110, tgt: 100 }, bbb: { src: 100, tgt: 5 }, ccc: { src: 0, tgt: 5 } },
  pairs: [['aaa', 'bbb', 100, [0]], ['bbb', 'aaa', 5, [1]], ['aaa', 'ccc', 10, [0]]]
};
assert.deepStrictEqual(pairEntries(small, 'aaa', 'bbb'), { entries: 100, files: ['a.hfstol'] });
assert.deepStrictEqual(pairEntries(small, 'ccc', 'aaa'), { entries: 0, files: [] });
assert.deepStrictEqual(sourceLanguages(small), ['aaa', 'bbb'], 'ccc is never a source: it cannot be looked up');
const rows = pairsFrom(small, 'bbb');
assert.deepStrictEqual(rows.map((r) => [r.target, r.forward, r.reverse, r.thin]), [['aaa', 5, 100, true]]);
const rowsA = pairsFrom(small, 'aaa');
assert.deepStrictEqual(rowsA.map((r) => r.target), ['bbb', 'ccc']);
assert.strictEqual(rowsA[1].forward, 10);
assert.strictEqual(rowsA[1].reverse, 0);
assert.strictEqual(rowsA[1].thin, false, 'a pair that exists one way only is not "thin" against nothing');
assert.strictEqual(pairsFrom(small, 'ccc')[0].target, 'aaa', 'a language that is only a target still lists its pairs');
assert(describePair(small, 'bbb', 'aaa').includes('much thinner than the reverse'));
assert(describePair(small, 'aaa', 'bbb').includes('the reverse is much thinner'));
assert.strictEqual(describePair(small, 'aaa', 'all'), '');
assert(describePair(small, 'ccc', 'bbb').includes('no entries in either direction'));
assert(isLoaded(['a.hfstol'], new Set(['a.hfstol'])) && !isLoaded(['a.hfstol'], new Set(['b.hfstol'])));
assert(THIN_RATIO > 0 && THIN_RATIO < 1);
console.log('✓ pairs, directions and the thin marker');

// --- on the real data: the gap that was found, and symmetric pairs
const real = (a, b) => pairEntries(data, a, b).entries;
assert(real('fin', 'liv') < real('liv', 'fin') * THIN_RATIO, 'fin -> liv is thin against liv -> fin');
assert(describePair(data, 'fin', 'liv').includes('thinner'));
assert(Math.abs(real('kpv', 'rus') - real('rus', 'kpv')) / real('kpv', 'rus') < 0.02, 'kpv <-> rus is balanced');
assert(sourceLanguages(data).includes('myv') && sourceLanguages(data).includes('kpv'));
console.log('✓ the known gap (fin -> liv) and a balanced pair on the real data');

// --- which files are loaded
await dictionaryService.init();
const loaded = dictionaryService.loadedFstFiles();
assert(loaded instanceof Set);
for (const f of loaded) assert(FST_DICTIONARY_FILES.some((d) => d.file === f));
assert(loaded.has('generator-gt-norm.hfstol') && loaded.has('analyser-gt-desc.hfstol'), 'the packaged generator and analyser count as loaded');
console.log('✓ loaded dictionary files are reported');

// --- the page has what the controller needs, and the files are precached
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const controller = fs.readFileSync(new URL('../js/controllers/dictionary-coverage.js', import.meta.url), 'utf8');
const ids = new Set([...controller.matchAll(/\$\('([A-Za-z]+)'\)/g)].map((m) => m[1]));
for (const id of ids) assert(html.includes(`id="${id}"`), `index.html has #${id}`);
assert(/<details id="dictCoverage"(?![^>]*\sopen)/.test(html), 'the section starts collapsed');
assert(html.includes('js/controllers/dictionary-coverage.js'));
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
for (const f of ['js/controllers/dictionary-coverage.js', 'js/services/dictionary-coverage.js', 'data/dictionary-coverage.json']) assert(sw.includes(`'${f}'`), `sw.js precaches ${f}`);
console.log('✓ the section is in the page, collapsed, and precached');
