import assert from 'assert';
import fs from 'fs';
import { openWorkbenchTab, clampTabLimit, DEFAULT_TAB_LIMIT, MAX_TAB_LIMIT } from '../js/lib/workbench-tabs.js';

// Opening the workbench from a page (floater button, context menu): next to the page, at most 1-3 tabs, the oldest reused.
const BASE = 'chrome-extension://abc/index.html';

/** A fake browser: tabs by id, an opener, and a store of ids. */
function fake() {
  let next = 100;
  const tabs = new Map();
  const log = [];
  const api = {
    create: async (o) => { const t = { id: next++, url: o.url, index: o.index ?? 99, windowId: 1 }; tabs.set(t.id, t); log.push(['create', o]); return t; },
    get: async (id) => { if (!tabs.has(id)) throw new Error('No tab'); return tabs.get(id); },
    update: async (id, p) => { if (!tabs.has(id)) throw new Error('No tab'); Object.assign(tabs.get(id), p.url ? { url: p.url } : {}); log.push(['update', id, p]); return tabs.get(id); },
    focusWindow: async (w) => { log.push(['focus', w]); }
  };
  let ids = [];
  const store = { get: async () => ids, set: async (v) => { ids = v; } };
  return { tabs, log, api, store, ids: () => ids };
}
const opener = { id: 5, index: 3 };
const open = (f, text, limit, o = opener) => openWorkbenchTab({ url: `${BASE}?text=${text}`, workbenchUrl: BASE, opener: o, limit, api: f.api, store: f.store });

// 1. the limit is 1-3, 2 at first
assert.strictEqual(clampTabLimit(undefined), DEFAULT_TAB_LIMIT);
assert.strictEqual(DEFAULT_TAB_LIMIT, 2);
assert.strictEqual(clampTabLimit('3'), 3);
assert.strictEqual(clampTabLimit(9), MAX_TAB_LIMIT);
assert.strictEqual(clampTabLimit(0), DEFAULT_TAB_LIMIT);
assert.strictEqual(clampTabLimit('x'), DEFAULT_TAB_LIMIT);
console.log('✓ the limit is 1 to 3, 2 at first');

// 2. a new tab opens right next to the page it came from
let f = fake();
let r = await open(f, 'a', 2);
assert.strictEqual(r.reused, false);
assert.deepStrictEqual(f.log[0][1], { url: `${BASE}?text=a`, active: true, index: 4, openerTabId: 5 });
console.log('✓ opens next to the page (index after the opener, openerTabId set)');

// 3. up to the limit new tabs are made, then the oldest is reused and brought to the front
r = await open(f, 'b', 2);
assert.strictEqual(r.reused, false);
assert.strictEqual(f.tabs.size, 2);
const [first, second] = f.ids();
r = await open(f, 'c', 2);
assert.strictEqual(r.reused, true);
assert.strictEqual(r.tabId, first, 'the one opened longest ago');
assert.strictEqual(f.tabs.size, 2, 'no third tab');
assert.strictEqual(f.tabs.get(first).url, `${BASE}?text=c`);
assert(f.log.some((l) => l[0] === 'update' && l[1] === first && l[2].active === true));
assert(f.log.some((l) => l[0] === 'focus'), 'the window is brought to the front');
assert.deepStrictEqual(f.ids(), [second, first], 'the reused tab is the newest now');
r = await open(f, 'd', 2);
assert.strictEqual(r.tabId, second, 'they take turns');
console.log('✓ at the limit the oldest is reused, in turn');

// 4. the limit of 1 keeps one tab; 3 keeps three
f = fake();
await open(f, 'a', 1); await open(f, 'b', 1); await open(f, 'c', 1);
assert.strictEqual(f.tabs.size, 1);
f = fake();
for (const t of 'abcde') await open(f, t, 3);
assert.strictEqual(f.tabs.size, 3);
console.log('✓ limits of 1 and 3');

// 5. a tab the user closed does not count (a new one is opened instead of reusing a dead one)
f = fake();
await open(f, 'a', 2); await open(f, 'b', 2);
const dead = f.ids()[0];
f.tabs.delete(dead);
r = await open(f, 'c', 2);
assert.strictEqual(r.reused, false);
assert.strictEqual(f.tabs.size, 2);
assert(!f.ids().includes(dead));
console.log('✓ closed tabs are forgotten');

// 6. a tab that has gone to another site is not ours any more
f = fake();
await open(f, 'a', 1);
f.tabs.get(f.ids()[0]).url = 'https://example.org/';
r = await open(f, 'b', 1);
assert.strictEqual(r.reused, false, 'the page it showed is not the workbench any more');
assert.strictEqual(f.tabs.size, 2);
console.log('✓ a tab that left the workbench is left alone');

// 7. no opener (a call from the popup, a closed page): still opens; a browser that refuses index/openerTabId gets the plain way
f = fake();
r = await open(f, 'a', 2, null);
assert(!('index' in f.log[0][1]) && !('openerTabId' in f.log[0][1]));
f = fake();
const realCreate = f.api.create;
f.api.create = async (o) => { if ('index' in o || 'openerTabId' in o) throw new Error('bad options'); return realCreate(o); };
r = await open(f, 'a', 2);
assert.strictEqual(f.tabs.size, 1);
console.log('✓ without an opener, and when the browser refuses the position');

// 8. the limit lowered while more are open: the oldest is reused, none is closed
f = fake();
for (const t of 'abc') await open(f, t, 3);
r = await open(f, 'd', 1);
assert.strictEqual(r.reused, true);
assert.strictEqual(f.tabs.size, 3, 'nothing is closed behind the user\'s back');
console.log('✓ lowering the limit closes nothing');

// 9. the page has the setting, the background uses the helper at both places, and the files are precached
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
assert(html.includes('id="settingsWorkbenchTabLimit"') && /<option value="3">3<\/option>/.test(html));
const bg = fs.readFileSync(new URL('../background.js', import.meta.url), 'utf8');
assert.strictEqual((bg.match(/openWorkbenchFromPage\(/g) || []).length, 3, 'defined once, used by the context menu and the floater message');
assert(!/chrome\.tabs\??\.create\??\.?\(\{ url: `index\.html/.test(bg), 'no plain tab creation is left for the workbench');
assert(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8').includes("'js/lib/workbench-tabs.js'"));
console.log('✓ setting in the page, used at both places, precached');
