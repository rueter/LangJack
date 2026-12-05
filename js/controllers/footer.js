/**
 * The footer of the page: the version, a reference of what the morphological tags mean (from
 * data/tag-definitions.json, loaded the first time it is opened) and the acknowledgments (plain HTML in index.html).
 * Nothing here is needed to analyse text, so a failure only shows a message in the footer.
 */
import { APP_VERSION, APP_BUILD } from '../version.js';
import { mergeTags, filterMerged, sourceNote } from '../services/tag-reference.js';

const DATA_URL = 'data/tag-definitions.json';
const $ = (id) => document.getElementById(id);

let data = null;
let loading = null;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function loadData() {
  if (data) return data;
  if (!loading) {
    loading = fetch(DATA_URL).then((r) => {
      if (!r.ok) throw new Error(`${DATA_URL}: HTTP ${r.status}`);
      return r.json();
    }).then((j) => { data = j; return j; });
    loading.catch(() => { loading = null; });
  }
  return loading;
}

function renderTags() {
  const list = $('tagRefList');
  const all = mergeTags(data);
  const undescribed = all.filter((e) => !e.description).length;
  const shown = filterMerged(all, {
    query: $('tagRefSearch').value,
    lang: $('tagRefLang').value,
    showUndescribed: $('tagRefUndescribed').checked
  });

  $('tagRefUndescribedCount').textContent = String(undescribed);
  list.textContent = '';
  if (!shown.length) list.appendChild(el('p', 'tagref-empty', 'No tag matches.'));
  const dl = el('dl', 'tagref-items');
  for (const e of shown) {
    const dt = el('dt', 'tagref-tag', `+${e.tag}`);
    const dd = el('dd', 'tagref-desc');
    dd.appendChild(el('span', e.description ? '' : 'tagref-none', e.description || 'no definition in the lexc files yet'));
    const note = sourceNote(e);
    if (note) dd.appendChild(el('span', 'tagref-from', ` (${note})`));
    const used = el('div', 'tagref-langs', 'used in ');
    e.languages.forEach((l, i) => {
      const chip = el('span', 'tagref-lang', l.lang);
      if (l.description) chip.title = `${l.lang}: ${l.description}`;
      used.appendChild(chip);
      if (i < e.languages.length - 1) used.appendChild(document.createTextNode(', '));
    });
    dd.appendChild(used);
    dl.append(dt, dd);
  }
  list.appendChild(dl);

  const names = Object.entries(data.languages).map(([code, info]) => `${code} (${info.name})`).join(', ');
  $('tagRefSource').textContent =
    `${shown.length} of ${all.length} tags shown, in alphabetical order. They are chosen in ${data.meta.selection || 'the harvest script'} from the tags of the Constraint Grammar feed `
    + `(lang-xxx/src/cg3/generated-tag-list.cg3) of ${names}; the meanings are from lang-xxx/src/fst/morphology/root.lexc `
    + `(the wording most languages share; hover a language code to see its own wording); a tag a language does not describe takes its meaning from ${data.meta.glossaryOrder.join(' or ')}. Collected ${data.meta.generated}.`;
}

function fillLanguages() {
  const select = $('tagRefLang');
  if (select.options.length) return;
  const any = document.createElement('option');
  any.value = '';
  any.textContent = 'all languages';
  select.appendChild(any);
  for (const [code, info] of Object.entries(data.languages)) {
    const o = document.createElement('option');
    o.value = code;
    o.textContent = `${code} (${info.name})`;
    select.appendChild(o);
  }
}

async function openTags() {
  const status = $('tagRefStatus');
  try {
    status.textContent = data ? '' : 'Loading…';
    await loadData();
    status.textContent = '';
    fillLanguages();
    renderTags();
  } catch (e) {
    status.textContent = `The tag list could not be loaded (${e.message}).`;
  }
}

export function initFooter() {
  const version = $('appVersion');
  if (version) version.textContent = `v${APP_VERSION} · build ${APP_BUILD}`;
  const details = $('tagReference');
  if (!details) return;
  details.addEventListener('toggle', () => { if (details.open) openTags(); });
  $('tagRefLang').addEventListener('change', renderTags);
  $('tagRefSearch').addEventListener('input', renderTags);
  $('tagRefUndescribed').addEventListener('change', renderTags);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initFooter);
  else initFooter();
}
