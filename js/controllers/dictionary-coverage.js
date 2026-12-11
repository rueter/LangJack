/**
 * The "Dictionary coverage" part of Settings: a collapsed section that shows, for the language pair you work with and for every
 * other pair of a language, how many dictionary entries there are each way and in which dictionary file (and whether that file is
 * loaded). The numbers come from data/dictionary-coverage.json, loaded the first time the section is opened.
 * Nothing here is needed to look words up, so a failure only shows a message in the section.
 */
import { dictionaryService } from '../services/dictionary-service.js';
import { normalizeLangCode } from '../services/analyzer-service.js';
import { sourceLanguages, pairsFrom, describePair, isLoaded } from '../services/dictionary-coverage.js';

const DATA_URL = 'data/dictionary-coverage.json';
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString('en-US');

let data = null;
let loading = null;
let userPicked = false; // the source language was chosen in the section itself: leave it there when the page language changes

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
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

/** Language names as the page's own language lists write them: "myv (Erzya)" -> { myv: 'Erzya' }. */
function languageNames() {
  const names = {};
  for (const id of ['srcLangSelect', 'tgtLangSelect']) {
    const select = $(id);
    if (!select) continue;
    for (const option of select.options) {
      const m = /^([a-z]{3})\s*\((.+)\)$/.exec(option.textContent.trim());
      if (m) names[m[1]] = m[2];
    }
  }
  return names;
}

const short = (file) => file.replace(/\.hfstol$/, '');

function pageSource() {
  const select = $('srcLangSelect');
  return select ? normalizeLangCode(select.value) : '';
}

function pageTarget() {
  const select = $('tgtLangSelect');
  return select && select.value !== 'all' ? normalizeLangCode(select.value) : '';
}

function render() {
  const box = $('dictCoverage');
  if (!box || !box.open || !data) return;
  const names = languageNames();
  const label = (code) => (names[code] ? `${code} (${names[code]})` : code);
  const loaded = dictionaryService.loadedFstFiles();

  // the pair the page is set to
  $('dictCoverageCurrent').textContent = describePair(data, pageSource(), pageTarget(), fmt)
    || 'Choose a target language at the top of the page to see the pair you work with.';

  // the language list of the section
  const select = $('dictCoverageSource');
  const sources = sourceLanguages(data);
  if (select.options.length !== sources.length) {
    select.replaceChildren(...sources.map((code) => { const o = el('option', label(code)); o.value = code; return o; }));
  }
  if (!userPicked || !sources.includes(select.value)) {
    const wanted = pageSource();
    select.value = sources.includes(wanted) ? wanted : sources[0];
  }
  const source = select.value;

  const body = $('dictCoverageBody');
  body.replaceChildren();
  for (const row of pairsFrom(data, source)) {
    const tr = el('tr');
    tr.append(el('td', label(row.target)));
    tr.append(el('td', fmt(row.forward) + (row.thin ? ' ⚠' : ''), 'num'));
    tr.append(el('td', fmt(row.reverse), 'num'));
    const files = row.forward > 0 ? row.forwardFiles : row.reverseFiles;
    const where = files.map(short).join(', ');
    tr.append(el('td', where ? where + (isLoaded(files, loaded) ? '' : ' · not loaded') : ''));
    if (row.thin) tr.title = 'This direction has far fewer entries than the reverse.';
    body.append(tr);
  }
  $('dictCoverageHead').textContent = `${source} → target`;
  $('dictCoverageHeadReverse').textContent = `target → ${source}`;
  const meta = data.meta;
  $('dictCoverageNote').textContent = `Entries counted in the dictionary sources (uralicNLP/dictionary-fst, ${meta.generated}${meta.commit ? `, ${meta.commit}` : ''}); the files you have may be older or newer. ⚠ = far fewer entries than the reverse direction.`;
}

async function open() {
  const box = $('dictCoverage');
  if (!box || !box.open) return;
  try {
    await loadData();
    render();
  } catch (err) {
    $('dictCoverageNote').textContent = `Could not load the coverage data: ${err.message}`;
  }
}

function init() {
  const box = $('dictCoverage');
  if (!box) return;
  box.addEventListener('toggle', open);
  $('dictCoverageSource').addEventListener('change', () => { userPicked = true; render(); });
  for (const id of ['srcLangSelect', 'tgtLangSelect']) {
    $(id)?.addEventListener('change', () => { userPicked = false; render(); });
  }
  window.addEventListener('langjack-dict-changed', render);
}

if (typeof document !== 'undefined') init();
