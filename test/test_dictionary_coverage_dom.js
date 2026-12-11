import assert from 'node:assert';
import fs from 'node:fs';

// A minimal stand-in for the page, enough for js/controllers/dictionary-coverage.js (no browser needed).
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this._text = ''; this.className = ''; this.value = ''; this.listeners = {}; this.open = false; this.options = []; this.title = ''; }
  set textContent(t) { this._text = String(t); this.children = []; if (this.tag === 'select') this.options = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); if (this.tag === 'select') { this.options.push(c); if (this.options.length === 1 && !this.value) this.value = c.value; } return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(c)); }
  replaceChildren(...cs) { this.children = []; this._text = ''; if (this.tag === 'select') this.options = []; cs.forEach((c) => this.appendChild(c)); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { (this.listeners[type] || []).forEach((f) => f()); }
  all(tag) { return this.children.flatMap((c) => [...(c.tag === tag ? [c] : []), ...c.all(tag)]); }
}
const ids = {};
const make = (id, tag = 'div') => { ids[id] = new Node_(tag); return ids[id]; };
for (const id of ['dictCoverage', 'dictCoverageCurrent', 'dictCoverageBody', 'dictCoverageHead', 'dictCoverageHeadReverse', 'dictCoverageNote']) make(id);
make('dictCoverageSource', 'select');
const src = make('srcLangSelect', 'select');
const tgt = make('tgtLangSelect', 'select');
const option = (value, text) => { const o = new Node_('option'); o.value = value; o.textContent = text; return o; };
src.append(option('myv', 'myv (Erzya)'), option('liv', 'liv (Livonian)'), option('fin', 'fin (Finnish)'));
tgt.append(option('all', 'All Languages'), option('fin', 'fin (Finnish)'), option('liv', 'liv (Livonian)'), option('myv', 'myv (Erzya)'));
src.value = 'fin'; tgt.value = 'liv';
const windowListeners = {};
globalThis.window = { addEventListener: (t, f) => { (windowListeners[t] ||= []).push(f); } };
globalThis.document = { readyState: 'complete', getElementById: (id) => ids[id] || null, createElement: (tag) => new Node_(tag) };
let fetched = 0;
globalThis.fetch = async (url) => { fetched++; return { ok: true, json: async () => JSON.parse(fs.readFileSync(new URL(`../${url}`, import.meta.url), 'utf8')) }; };

await import('../js/controllers/dictionary-coverage.js');
const wait = () => new Promise((r) => setTimeout(r, 10));
const rows = () => ids.dictCoverageBody.all('tr').map((tr) => tr.all('td').map((td) => td.textContent));

console.log('--- collapsed: nothing is loaded or drawn ---');
await wait();
assert.strictEqual(fetched, 0, 'the data is fetched only when the section is opened');
assert.strictEqual(rows().length, 0);
console.log('✓ collapsed');

console.log('--- opening shows the pair the page is set to, and both directions ---');
ids.dictCoverage.open = true; ids.dictCoverage.fire('toggle'); await wait();
assert.strictEqual(fetched, 1);
assert.match(ids.dictCoverageCurrent.textContent, /^fin → liv: 75 entries · reverse liv → fin: 21,697/);
assert.match(ids.dictCoverageCurrent.textContent, /much thinner/);
assert.strictEqual(ids.dictCoverageSource.value, 'fin', 'the section starts at the page language');
assert.match(ids.dictCoverageSource.options.map((o) => o.textContent).join('|'), /liv \(Livonian\)/, 'names from the page language lists');
const liv = rows().find((r) => r[0].startsWith('liv'));
assert.ok(liv, 'a row for liv');
assert.match(liv[1], /^75 ⚠$/, 'the thin direction is marked');
assert.strictEqual(liv[2], '21,697');
assert.match(ids.dictCoverageHead.textContent, /fin → target/);
assert.match(ids.dictCoverageNote.textContent, /uralicNLP\/dictionary-fst/);
console.log('✓ opened');

console.log('--- the section\'s own language list, and the page selectors ---');
ids.dictCoverageSource.value = 'kpv'; ids.dictCoverageSource.fire('change');
assert.match(ids.dictCoverageHead.textContent, /kpv → target/);
assert.ok(rows().some((r) => r[0].startsWith('rus')));
tgt.value = 'myv'; tgt.fire('change');
assert.strictEqual(ids.dictCoverageSource.value, 'fin', 'a change of the page languages follows');
assert.match(ids.dictCoverageCurrent.textContent, /^fin → myv/);
tgt.value = 'all'; tgt.fire('change');
assert.match(ids.dictCoverageCurrent.textContent, /Choose a target language/);
(windowListeners['langjack-dict-changed'] || []).forEach((f) => f());
assert.strictEqual(fetched, 1, 'the data was fetched once');
console.log('✓ controls');
console.log('🎉 DICTIONARY COVERAGE DOM TESTS PASSED 🎉');
