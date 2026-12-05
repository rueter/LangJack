import assert from 'node:assert';
import fs from 'node:fs';

// A minimal stand-in for the page, enough for js/controllers/footer.js (no browser needed).
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this._text = ''; this.className = ''; this.value = ''; this.checked = false; this.listeners = {}; this.open = false; this.options = []; this.classList = { add: (c) => { this.className += ` ${c}`; } }; }
  set textContent(t) { this._text = String(t); this.children = []; if (this.tag === 'select') this.options = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); if (this.tag === 'select') { this.options.push(c); if (this.options.length === 1) this.value = c.value; } return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type) { (this.listeners[type] || []).forEach(f => f()); }
  all(tag) { return this.children.flatMap(c => [...(c.tag === tag ? [c] : []), ...c.all(tag)]); }
}
const ids = {};
for (const id of ['appVersion', 'tagReference', 'tagRefLang', 'tagRefSearch', 'tagRefUndescribed', 'tagRefUndescribedCount', 'tagRefStatus', 'tagRefList', 'tagRefSource', 'srcLangSelect']) {
  ids[id] = new Node_(id === 'tagRefLang' || id === 'srcLangSelect' ? 'select' : 'div');
}
ids.srcLangSelect.value = 'kpv';
globalThis.document = {
  readyState: 'complete',
  getElementById: (id) => ids[id] || null,
  createElement: (tag) => new Node_(tag),
  createTextNode: (t) => { const n = new Node_('#text'); n._text = t; return n; }
};
globalThis.fetch = async (url) => ({ ok: true, json: async () => JSON.parse(fs.readFileSync(new URL(`../${url}`, import.meta.url), 'utf8')) });

await import('../js/controllers/footer.js');
const wait = () => new Promise(r => setTimeout(r, 10));

assert.match(ids.appVersion.textContent, /^v\d+\.\d+\.\d+ · build r\d+$/, 'the version is shown');

console.log('--- opening the tag reference loads one alphabetical list ---');
ids.tagReference.open = true; ids.tagReference.fire('toggle'); await wait();
assert.strictEqual(ids.tagRefLang.options.length, 9, 'all languages + 8');
assert.strictEqual(ids.tagRefLang.value, '', 'all languages at first');
const text = () => ids.tagRefList.textContent;
const tagsShown = () => ids.tagRefList.all('dt').map(n => n.textContent);
assert.ok(tagsShown().length >= 50, 'tags are listed');
assert.ok(tagsShown().includes('+Sg'));
assert.deepStrictEqual(tagsShown(), [...tagsShown()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }) || (a < b ? -1 : 1)), 'alphabetical');
assert.match(text(), /used in /);
assert.ok(ids.tagRefList.all('span').some(s => s.className === 'tagref-lang' && s.title), 'a language code carries its own wording');
assert.match(ids.tagRefSource.textContent, /alphabetical order/);
assert.ok(Number(ids.tagRefUndescribedCount.textContent) >= 0);
console.log('✓ open');

console.log('--- language, search and the undescribed switch ---');
const before = tagsShown().length;
ids.tagRefLang.value = 'apu'; ids.tagRefLang.fire('change');
assert.ok(tagsShown().length < before && tagsShown().length > 10, 'only the tags Apurinã uses');
ids.tagRefLang.value = ''; ids.tagRefSearch.value = 'locative'; ids.tagRefSearch.fire('input');
assert.ok(tagsShown().length >= 1 && tagsShown().length < 6, 'filtered');
ids.tagRefSearch.value = 'zzzzzz'; ids.tagRefSearch.fire('input');
assert.match(text(), /No tag matches/);
ids.tagRefSearch.value = ''; ids.tagRefUndescribed.checked = true; ids.tagRefUndescribed.fire('change');
assert.ok(tagsShown().length >= before, 'the undescribed ones are added');
console.log('✓ controls');
console.log('🎉 FOOTER DOM TESTS PASSED 🎉');
