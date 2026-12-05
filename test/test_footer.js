import assert from 'node:assert';
import fs from 'node:fs';
import { APP_VERSION, APP_BUILD } from '../js/version.js';
import { entriesOf, mergeTags, filterMerged, sourceNote } from '../js/services/tag-reference.js';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

console.log('--- the version shown in the footer is the version released ---');
for (const m of ['manifest.json', 'manifest.chrome.json', 'manifest.firefox.json']) {
  assert.strictEqual(JSON.parse(read(m)).version, APP_VERSION, `${m} has version ${APP_VERSION}`);
}
const cache = /const CACHE_NAME = '([^']+)'/.exec(read('sw.js'))[1];
assert.strictEqual(cache, `langjack-pwa-v${APP_VERSION}-${APP_BUILD}`, 'sw.js CACHE_NAME follows js/version.js');
console.log('✓ version');

console.log('--- the footer is in the page and its files are precached ---');
const html = read('index.html');
for (const id of ['appVersion', 'tagReference', 'tagRefLang', 'tagRefSearch', 'tagRefList', 'acknowledgments']) {
  assert.ok(html.includes(`id="${id}"`), `index.html has #${id}`);
}
assert.ok(html.includes('js/controllers/footer.js'));
const sw = read('sw.js');
for (const f of ['js/controllers/footer.js', 'js/services/tag-reference.js', 'js/version.js', 'data/tag-definitions.json']) {
  assert.ok(sw.includes(`'${f}'`), `sw.js precaches ${f}`);
}
console.log('✓ page');

console.log('--- data/tag-definitions.json: the tags of the CG feed of each language, with their meaning ---');
const data = JSON.parse(read('data/tag-definitions.json'));
assert.deepStrictEqual(Object.keys(data.languages), ['vro', 'liv', 'myv', 'sms', 'mdf', 'koi', 'kpv', 'apu']);
for (const [lang, info] of Object.entries(data.languages)) {
  const entries = entriesOf(info);
  assert.ok(entries.length >= 25 && entries.length <= 150, `${lang}: ${entries.length} tags selected`);
  assert.ok(info.feedTotal > entries.length, `${lang}: feedTotal`);
  assert.strictEqual(new Set(entries.map(e => e.tag)).size, entries.length, `${lang}: a tag once`);
  const byTag = Object.fromEntries(entries.map(e => [e.tag, e]));
  for (const t of ['N', 'V', 'Sg', 'Pl']) assert.ok(byTag[t] && byTag[t].description, `${lang}: +${t} is described`);
  const described = entries.filter(e => e.description).length;
  assert.ok(described / entries.length > 0.9, `${lang}: most tags are described (${described}/${entries.length})`);
  assert.ok(entries.every(e => !/(^|\s)(XX|ХХ)(\s|$)/.test(e.description)), `${lang}: no XX placeholder`);
}
assert.strictEqual(data.meta.selection, 'misc/tag_selection.tsv');
assert.ok(data.meta.sources.every(s => s.repo && s.files.length === 2), 'sources are named');
console.log('✓ data');

console.log('--- one alphabetical list, with the languages that use each tag ---');
{
  const sample = { languages: {
    aaa: { name: 'A', tags: [['Sg', 'singular', 'Number'], ['Ill', 'illative case', 'Case'], ['N', 'noun', 'POS'], ['Foo', '', 'Case'], ['Gen', 'genitive', 'Case', 'sme']] },
    bbb: { name: 'B', tags: [['N', 'Noun', 'POS'], ['Ill', 'illative (-sse)', 'Case'], ['Gen', 'genitive case', 'Case'], ['2', 'second person', ''], ['N_1_a', 'Inflection class 1', '', 'pattern']] },
    ccc: { name: 'C', tags: [['N', 'noun substantiiv', 'POS'], ['Ill', 'illative (-sse)', 'Case']] }
  } };
  const merged = mergeTags(sample);
  assert.deepStrictEqual(merged.map(e => e.tag), ['2', 'Foo', 'Gen', 'Ill', 'N', 'N_1_a', 'Sg'], 'alphabetical, case ignored, digits first');
  const by = Object.fromEntries(merged.map(e => [e.tag, e]));
  assert.strictEqual(by.N.description, 'noun', 'the wording most languages share (Noun and noun are one wording)');
  assert.deepStrictEqual(by.N.languages.map(l => l.lang), ['aaa', 'bbb', 'ccc'], 'every language that has the tag');
  assert.strictEqual(by.N.languages[2].description, 'noun substantiiv', "a language's own wording is kept");
  assert.strictEqual(by.Ill.description, 'illative (-sse)', 'two languages out of three');
  assert.strictEqual(by.Gen.description, 'genitive case', "a language's own definition before one borrowed");
  assert.strictEqual(by.Gen.from, '');
  assert.strictEqual(by.Foo.description, '');
  assert.deepStrictEqual(filterMerged(merged).map(e => e.tag), ['2', 'Gen', 'Ill', 'N', 'N_1_a', 'Sg'], 'tags with no definition are hidden');
  assert.ok(filterMerged(merged, { showUndescribed: true }).some(e => e.tag === 'Foo'));
  assert.deepStrictEqual(filterMerged(merged, { query: '+ill' }).map(e => e.tag), ['Ill'], 'a leading + is ignored');
  assert.deepStrictEqual(filterMerged(merged, { query: 'case gen' }).map(e => e.tag), ['Gen'], 'every word must match');
  assert.deepStrictEqual(filterMerged(merged, { query: 'substantiiv' }).map(e => e.tag), ['N'], "a language's own wording is searched too");
  assert.deepStrictEqual(filterMerged(merged, { lang: 'ccc' }).map(e => e.tag), ['Ill', 'N'], 'only the tags a language uses');
  const onlyBorrowed = mergeTags({ languages: { aaa: { name: 'A', tags: [['Gen', 'genitive', '', 'sme']] } } })[0];
  assert.deepStrictEqual([onlyBorrowed.description, onlyBorrowed.from], ['genitive', 'sme']);
  assert.strictEqual(sourceNote(onlyBorrowed), 'defined in the sme lexc only');
  assert.strictEqual(sourceNote({ from: 'pattern' }), 'inflection-class tag: described from its name');
  assert.strictEqual(sourceNote({ from: '' }), '');
  const real = mergeTags(data);
  const tags = real.map(e => e.tag);
  assert.deepStrictEqual(tags, [...tags].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }) || (a < b ? -1 : 1)), 'the real data is in order');
  assert.ok(real.find(e => e.tag === 'Sg').languages.length >= 6, 'Sg is used in most languages');
}
console.log('✓ merge and filter');
console.log('🎉 FOOTER TESTS PASSED 🎉');
