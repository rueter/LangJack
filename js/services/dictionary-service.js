/**
 * Dictionary Service: Supplies glosses for words and lemmas using:
 * 1. User custom dictionaries (stored in IndexedDB),
 * 2. HFST dictionary transducers (UralicNLP full generator-norm & analyser .hfstol),
 * 3. Pre-packaged starter dictionaries.
 * Supports filtering by ISO language and adding/importing custom dictionaries.
 */

import { HfstInputStream } from '../lib/hfst/core.js';
import { storageService } from './storage-service.js';
import { normalizeLangCode, KNOWN_LANGUAGES, MIN_MODEL_BYTES, looksLikeTransducer, readResponseBody, fetchBinaryResumable } from './analyzer-service.js';
import { stripGuessTags } from './tag-mapper.js';
import { formatGloss } from './gloss-format.js';
import { SpellRelaxService } from './spell-relax-service.js';
import { VERDD_POS_FALLBACK, POS_UNDETERMINED, DESCRIPTION_TYPE, toVerddPos } from './verdd-api-service.js';

export const FST_DICTIONARY_LANGUAGES = {
  vro: 'Võro',
  myv: 'Erzya',
  mdf: 'Moksha',
  fin: 'Finnish',
  sms: 'Skolt Sami',
  sme: 'North Sami',
  smn: 'Inari Sami',
  sma: 'South Sami',
  sje: 'Pite Sami', // a source language of analyser-gt-norm (19,780 entries), analyser and generator exist upstream
  kpv: 'Komi-Zyrian',
  koi: 'Komi-Permyak',
  udm: 'Udmurt',
  mhr: 'Meadow Mari',
  mrj: 'Hill Mari',
  olo: 'Livvi-Karelian',
  fkv: 'Kven',
  fit: 'Meänkieli',
  vep: 'Veps',
  est: 'Estonian',
  liv: 'Livonian',
  vot: 'Votic',
  izt: 'Ingrian'
};

async function fetchBinary(path) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    const url = chrome.runtime.getURL(path);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
    return resp.arrayBuffer();
  }
  if (typeof process !== 'undefined' && process.versions?.node) {
    const fs = await import('node:fs/promises');
    const buf = await fs.readFile(path);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const resp = await fetch(path);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${path}`);
  return resp.arrayBuffer();
}

async function fetchText(path) {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    const url = chrome.runtime.getURL(path);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
    return resp.text();
  }
  if (typeof process !== 'undefined' && process.versions?.node) {
    const fs = await import('node:fs/promises');
    return fs.readFile(path, 'utf8');
  }
  const resp = await fetch(path);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${path}`);
  return resp.text();
}

/**
 * Splits a raw gloss string containing multiple alternatives into individual words or word sets.
 * Splits on delimiters (comma, semicolon, slash, pipe) that occur outside parentheses/brackets,
 * while preserving multi-word phrases (word sets like "folha de papel", "canoa tradicional",
 * "cachorro d'água", "sich rühren", "go to", "sheet of paper").
 * @param {string} rawGloss
 * @returns {string[]}
 */
export function splitGlossItem(rawGloss) {
  if (!rawGloss || typeof rawGloss !== 'string') return [];
  const trimmed = rawGloss.trim();
  if (!trimmed) return [];

  const results = [];
  let current = '';
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (char === '(') {
      parenDepth++;
      current += char;
    } else if (char === ')') {
      if (parenDepth > 0) parenDepth--;
      current += char;
    } else if (char === '[') {
      bracketDepth++;
      current += char;
    } else if (char === ']') {
      if (bracketDepth > 0) bracketDepth--;
      current += char;
    } else if ((char === ',' || char === ';' || char === '/' || char === '|') && parenDepth === 0 && bracketDepth === 0) {
      const part = current.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
      if (part) results.push(part);
      current = '';
    } else {
      current += char;
    }
  }

  const lastPart = current.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (lastPart) results.push(lastPart);

  return results.filter(Boolean);
}

/**
 * Parts of speech a custom gloss can have: the Ve'rdd set, so an entry can be sent there later. "UND" (undetermined)
 * is not a part of speech, it means "not known yet", so it does not count.
 */
/** The details of a custom entry that go with it to Ve'rdd (see updateCustomEntryDetails). */
export const CUSTOM_DETAIL_FIELDS = ['src_homo', 'tgt_homo', 'ex_src', 'ex_tgt', 'ex_form', 'rel_type'];

export const CUSTOM_POS_CHOICES = VERDD_POS_FALLBACK.filter((p) => p !== POS_UNDETERMINED);

/** The canonical POS for what a user or an HFST tag gave ("n", "V", "Po"), or '' when it is no usable part of speech. */
export function normalizeCustomPos(pos) {
  const text = String(pos ?? '').trim();
  if (!text) return '';
  const mapped = toVerddPos(text, CUSTOM_POS_CHOICES);
  return CUSTOM_POS_CHOICES.includes(mapped) ? mapped : '';
}

/** Id prefix of dictionary transducers the user uploaded (private: kept only in this browser). */
export const UPLOADED_DICT_PREFIX = 'custom_dict_';

/**
 * The three UralicNLP dictionary transducers (uralicNLP/dictionary-fst). Each covers different SOURCE languages (the code before the
 * colon in the lexc line, `myv_васта:mdf_пола`, which is what a lookup starts from), so all three are needed. The target side (after
 * the colon) has its own, wider set of languages. Source languages: the generator rus, sme, sms, nob, myv, sma, olo, udm, smn, swe,
 * smj ...; analyser-gt-desc fin, kpv, eng, mdf, liv, mhr, deu, mns, hun, est, lav, fkv ...; analyser-gt-norm fin, mrj, yrk, vro,
 * est, sje, swe, eng (the last one in both directions).
 * `packaged` is the older copy a full build carries in models/ (replaced by the download, so the same data is not held twice).
 */
export const FST_DICTIONARY_FILES = [
  { id: 'uralic_full_dictionary', file: 'generator-gt-norm.hfstol', packaged: 'models/dictionary-generator.hfstol', name: 'Full UralicNLP Dictionary Transducer (nightly)' },
  { id: 'uralic_dict_analyser_desc', file: 'analyser-gt-desc.hfstol', packaged: 'models/dictionary-analyser.hfstol', name: 'UralicNLP Dictionary Analyser, desc (nightly)' },
  { id: 'uralic_dict_analyser_norm', file: 'analyser-gt-norm.hfstol', packaged: null, name: 'UralicNLP Dictionary Analyser, norm (nightly)' }
];
const FST_DICTIONARY_BASES = [
  'https://raw.githubusercontent.com/Rootroo-ltd/uralicnlpmodels/main/nightly/dictionary/',
  'https://models.uralicnlp.com/nightly/dictionary/'
];

const megabytes = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

export class DictionaryService {
  constructor() {
    this.dictGenerators = []; // Array of Hfst instances (generator-norm, analyser)
    this.uploadedDicts = new Map(); // id -> { hfst, name } of the uploaded private dictionaries
    this.activeDictId = 'uralic_full_dictionary';
    this.activeDictName = 'Uralic Multi-Language Dictionary Transducers';
    this.isLoaded = false;
    this.customEntriesCache = [];
    this.bundledEntries = []; // Packaged TSV dictionary entries (e.g. apu-por)
    this.fstDicts = new Map(); // FST_DICTIONARY_FILES id -> Hfst of the downloaded copy
    this.packagedHfst = new Map(); // packaged path -> Hfst
    this.dictLoadReport = []; // what was loaded and what failed, for the settings panel: [{ name, source, ok, size?, error?, optional? }]

    // Pre-packaged dictionary model paths
    this.packagedDictPaths = [
      'models/dictionary-generator.hfstol',
      'models/dictionary-analyser.hfstol',
      'models/bundled_dict.hfstol'
    ];
  }

  async init() {
    try {
      await this.loadAvailableDictionaries();
      await this.refreshCustomEntries();
    } catch (e) {
      console.warn('Could not initialize full dictionary, falling back to starter:', e);
      await this.loadBundledDictionary();
    }
  }

  /**
   * Loads all available packaged or cached dictionary transducers.
   */
  async loadAvailableDictionaries() {
    this.dictGenerators = [];
    this.fstDicts.clear();
    this.packagedHfst.clear();
    this.dictLoadReport = [];

    // Check IndexedDB first for the downloaded dictionary transducers (up to three, each with its own source languages)
    const downloadedIds = new Set();
    for (const d of FST_DICTIONARY_FILES) {
      try {
        const saved = await storageService.getModel(d.id);
        if (!saved || !saved.buffer) continue;
        const hfst = HfstInputStream.fromBuffer(saved.buffer).read();
        this.dictGenerators.push(hfst);
        this.fstDicts.set(d.id, hfst);
        downloadedIds.add(d.id);
        this.dictLoadReport.push({ name: saved.name || d.name, source: 'downloaded', ok: true, size: saved.size || saved.buffer.byteLength });
        if (d.id === 'uralic_full_dictionary' || !this.isLoaded) {
          this.activeDictId = saved.id;
          this.activeDictName = saved.name || d.name;
        }
        this.isLoaded = true;
      } catch (e) {
        this.dictLoadReport.push({ name: d.name, source: 'downloaded', ok: false, error: (e && e.message) || String(e) });
      }
    }

    // Private dictionaries the user uploaded earlier (kept in this browser): newest first, ahead of the packaged ones
    try {
      const uploaded = (await storageService.getAllModels())
        .filter((m) => m && m.type === 'dictionary' && String(m.id).startsWith(UPLOADED_DICT_PREFIX) && m.buffer)
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      this.uploadedDicts.clear();
      for (const m of uploaded) {
        try {
          this.uploadedDicts.set(m.id, { hfst: HfstInputStream.fromBuffer(m.buffer).read(), name: m.name });
        } catch (err) {
          console.warn(`Could not read the saved dictionary "${m.name}":`, err.message);
        }
      }
      const loaded = uploaded.filter((m) => this.uploadedDicts.has(m.id));
      if (loaded.length) {
        this.dictGenerators = [...loaded.map((m) => this.uploadedDicts.get(m.id).hfst), ...this.dictGenerators];
        this.activeDictId = loaded[0].id;
        this.activeDictName = loaded[0].name;
        this.isLoaded = true;
      }
    } catch (e) {
      // no saved uploads
    }

    for (const path of this.packagedDictPaths) {
      // a downloaded (newer) copy of the same transducer is already loaded: do not hold the older one as well
      if (FST_DICTIONARY_FILES.some((d) => d.packaged === path && downloadedIds.has(d.id))) continue;
      try {
        const buffer = await fetchBinary(path);
        const hfst = HfstInputStream.fromBuffer(buffer).read();
        this.dictGenerators.push(hfst);
        this.packagedHfst.set(path, hfst);
        this.dictLoadReport.push({ name: path, source: 'packaged', ok: true, size: buffer.byteLength });
        this.isLoaded = true;
      } catch (err) {
        // a lite build or the web page has no packaged dictionaries, which is fine, but a full build that cannot read one
        // must say so: that used to look like "the dictionary does nothing"
        this.dictLoadReport.push({ name: path, source: 'packaged', ok: false, optional: true, error: (err && err.message) || String(err) });
      }
    }

    if (this.dictGenerators.length > 0) {
      this.activeDictName = this.activeDictName || `Uralic Dictionaries (${this.dictGenerators.length} transducers loaded)`;
    } else {
      await this.loadBundledDictionary();
    }

    // Load bundled packaged TSV dictionaries (e.g. models/dict-apu-por.tsv, models/dict-koi.tsv)
    try {
      const apuTsv = await fetchText('models/dict-apu-por.tsv');
      if (apuTsv) {
        this.loadPackagedTsvDictionary(apuTsv, 'apu', 'por');
      }
    } catch (e) {
      // Safe to ignore if optional
    }

    try {
      const koiTsv = await fetchText('models/dict-koi.tsv');
      if (koiTsv) {
        this.loadPackagedTsvDictionary(koiTsv, 'koi', 'kpv');
      }
    } catch (e) {
      // Safe to ignore if optional
    }
  }

  /**
   * Loads entries from a packaged TSV dictionary into the in-memory bundled lexicon.
   * Keeps each gloss separate as individual words or word sets.
   */
  loadPackagedTsvDictionary(tsvContent, defaultSrc = 'apu', defaultTgt = 'por') {
    if (!tsvContent || typeof tsvContent !== 'string') return;
    const lines = tsvContent.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('lemma\t')) continue;
      const cols = trimmed.split('\t').map(c => c.trim().replace(/^["']|["']$/g, ''));
      if (cols.length >= 2) {
        const lemma = cols[0];
        const rawGloss = cols[1];
        const tgt_lang = normalizeLangCode(cols[2] || defaultTgt);
        const pos = cols[3] || '';
        const src_lang = normalizeLangCode(cols[4] || defaultSrc);
        const tgt_pos = cols[6] || ''; // optional 7th column: part of speech of the gloss
        if (lemma && rawGloss) {
          const glossParts = splitGlossItem(rawGloss);
          for (const gloss of glossParts) {
            this.bundledEntries.push({
              src_lang,
              lemma,
              pos,
              tgt_pos,
              tgt_lang,
              gloss,
              source: 'packaged_dictionary'
            });
          }
        }
      }
    }
  }

  /**
   * Refreshes custom user entries from IndexedDB.
   */
  async refreshCustomEntries() {
    try {
      this.customEntriesCache = await storageService.getCustomEntries();
    } catch (e) {
      console.warn('Failed to load custom entries:', e);
      this.customEntriesCache = [];
    }
  }

  /**
   * Loads the bundled starter dictionary as fallback.
   */
  async loadBundledDictionary() {
    const starterPath = 'models/bundled_dict.hfstol';
    const buffer = await fetchBinary(starterPath);
    const hfst = HfstInputStream.fromBuffer(buffer).read();
    this.dictGenerators = [hfst];
    this.activeDictId = 'bundled_dict';
    this.activeDictName = 'Bundled Starter Dictionary';
    this.isLoaded = true;
    return true;
  }

  /**
   * Loads a dictionary transducer directly from an ArrayBuffer and saves it.
   */
  async loadFromBuffer(buffer, id, name, saveToDb = true) {
    const hfst = HfstInputStream.fromBuffer(buffer).read();
    // uploading the same file name again replaces the earlier copy instead of stacking up
    const previous = this.uploadedDicts.get(id);
    if (previous) this.dictGenerators = this.dictGenerators.filter((g) => g !== previous.hfst);
    if (String(id).startsWith(UPLOADED_DICT_PREFIX)) this.uploadedDicts.set(id, { hfst, name });
    this.dictGenerators.unshift(hfst);
    this.activeDictId = id;
    this.activeDictName = name;
    this.isLoaded = true;

    if (saveToDb) {
      await storageService.saveModel(id, name, 'dictionary', buffer);
    }
    return true;
  }

  /** Id for an uploaded private dictionary: the same file name always gives the same id (a new upload replaces it). */
  uploadedDictId(fileName) {
    return `${UPLOADED_DICT_PREFIX}${String(fileName || 'dictionary').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_')}`;
  }

  /** The private dictionaries uploaded in this browser: [{ id, name, size, timestamp }], newest first. */
  async listUploadedDictionaries() {
    return (await storageService.getAllModels())
      .filter((m) => m && m.type === 'dictionary' && String(m.id).startsWith(UPLOADED_DICT_PREFIX))
      .map((m) => ({ id: m.id, name: m.name, size: m.size || (m.buffer ? m.buffer.byteLength : 0), timestamp: m.timestamp || 0 }))
      .sort((a, b) => b.timestamp - a.timestamp);
  }

  /** Forgets an uploaded private dictionary: removed from this browser and from the lookups. */
  async removeUploadedDictionary(id) {
    if (!String(id).startsWith(UPLOADED_DICT_PREFIX)) throw new Error('Not an uploaded dictionary');
    const loaded = this.uploadedDicts.get(id);
    if (loaded) this.dictGenerators = this.dictGenerators.filter((g) => g !== loaded.hfst);
    this.uploadedDicts.delete(id);
    await storageService.deleteModel(id);
    if (this.activeDictId === id) {
      const next = [...this.uploadedDicts.entries()][0];
      this.activeDictId = next ? next[0] : null;
      this.activeDictName = next ? next[1].name : `Uralic Dictionaries (${this.dictGenerators.length} transducers loaded)`;
    }
  }

  /** What the dictionary transducers did at start-up, one line each, for the settings panel: "✓ name (source, size)" or "✗ name: why". */
  dictStatusLines() {
    const lines = this.dictLoadReport.map((r) => {
      if (r.ok) return `✓ ${r.name} (${r.source}, ${megabytes(r.size || 0)})`;
      const why = r.optional ? `${r.error} (not in this build?)` : r.error;
      return `✗ ${r.name}: ${why}`;
    });
    for (const [, u] of this.uploadedDicts) lines.push(`✓ ${u.name} (uploaded)`);
    return lines;
  }

  /** The names of the dictionary transducer files that are loaded now (downloaded or packaged), e.g. 'analyser-gt-desc.hfstol'. */
  loadedFstFiles() {
    const files = new Set();
    for (const d of FST_DICTIONARY_FILES) {
      if (this.fstDicts.has(d.id) || (d.packaged && this.packagedHfst.has(d.packaged))) files.add(d.file);
    }
    return files;
  }

  /** Candidate URLs of one of the three dictionary transducers, the most reliable first. */
  getFstDictionaryUrls(file) {
    return FST_DICTIONARY_BASES.map((base) => `${base}${file}`);
  }

  /**
   * Downloads one dictionary transducer (with resume after a dropped connection), loads it, and keeps it in this browser.
   * It replaces the older copy of the same transducer, downloaded or packaged.
   */
  async downloadFstDictionary(entry, onProgress = null) {
    let lastError = null;
    for (const url of this.getFstDictionaryUrls(entry.file)) {
      try {
        const { buffer, attempts } = await fetchBinaryResumable(`${url}?_t=${Date.now()}`, { onProgress, fetchOptions: { cache: 'reload' } });
        if (!looksLikeTransducer(buffer)) {
          lastError = new Error(`${url} did not send a transducer (${buffer.byteLength} bytes)`);
          continue;
        }
        const hfst = HfstInputStream.fromBuffer(buffer).read();
        const replaced = [this.fstDicts.get(entry.id), entry.packaged ? this.packagedHfst.get(entry.packaged) : null].filter(Boolean);
        if (replaced.length) this.dictGenerators = this.dictGenerators.filter((g) => !replaced.includes(g));
        if (entry.packaged) this.packagedHfst.delete(entry.packaged);
        this.fstDicts.set(entry.id, hfst);
        this.dictGenerators.push(hfst);
        this.isLoaded = true;
        await storageService.saveModel(entry.id, entry.name, 'dictionary', buffer);
        if (entry.id === 'uralic_full_dictionary' || !this.activeDictId) { this.activeDictId = entry.id; this.activeDictName = entry.name; }
        this.dictLoadReport = this.dictLoadReport.filter((r) => r.name !== entry.name && r.name !== entry.packaged);
        this.dictLoadReport.push({ name: entry.name, source: 'downloaded', ok: true, size: buffer.byteLength });
        return { id: entry.id, file: entry.file, name: entry.name, size: buffer.byteLength, sourceUrl: url, attempts };
      } catch (err) {
        lastError = err;
      }
    }
    throw new Error(`${entry.file}: ${lastError ? lastError.message : 'all mirrors unreachable'}`);
  }

  /**
   * Downloads all three UralicNLP dictionary transducers, one after the other. One that fails does not stop the others;
   * it throws only when none could be had. Progress: onProgress({ index, count, file, received, total, percent }).
   * Resolves with [{ id, file, name, size, sourceUrl } | { id, file, error }].
   */
  async downloadAllDictionaries(onProgress = null) {
    const results = [];
    for (let i = 0; i < FST_DICTIONARY_FILES.length; i++) {
      const entry = FST_DICTIONARY_FILES[i];
      try {
        results.push(await this.downloadFstDictionary(entry, (received, total, percent) => {
          if (onProgress) onProgress({ index: i, count: FST_DICTIONARY_FILES.length, file: entry.file, received, total, percent });
        }));
      } catch (err) {
        results.push({ id: entry.id, file: entry.file, error: err.message });
      }
    }
    if (results.every((r) => r.error)) {
      throw new Error(`Failed to download the UralicNLP dictionaries: ${results.map((r) => r.error).join('; ')}`);
    }
    return results;
  }

  /**
   * Prioritized candidate URLs for UralicNLP dictionary downloads.
   * If a language code is provided, returns language-specific dictionary URLs first,
   * followed by the full multi-language transducer URLs.
   */
  getDictionaryDownloadUrls(langCode = null) {
    const urls = [];
    if (langCode && langCode !== 'all') {
      const cleanLang = normalizeLangCode(langCode);
      urls.push(
        `https://raw.githubusercontent.com/Rootroo-ltd/uralicnlpmodels/main/nightly/${cleanLang}/dictionary.json`,
        `https://cdn.jsdelivr.net/gh/Rootroo-ltd/uralicnlpmodels@main/nightly/${cleanLang}/dictionary.json`,
        `http://models.uralicnlp.com/nightly/${cleanLang}/dictionary.json`,
        `https://models.uralicnlp.com/nightly/${cleanLang}/dictionary.json`
      );
    }
    urls.push(
      'https://raw.githubusercontent.com/Rootroo-ltd/uralicnlpmodels/main/nightly/dictionary/generator-gt-norm.hfstol',
      // a Git LFS object: the raw URL (and jsDelivr) send a pointer text, media.githubusercontent.com the real file
      'https://media.githubusercontent.com/media/Rootroo-ltd/uralicnlpmodels/main/nightly/dictionary/generator-gt-norm.hfstol',
      'https://cdn.jsdelivr.net/gh/Rootroo-ltd/uralicnlpmodels@main/nightly/dictionary/generator-gt-norm.hfstol',
      'http://models.uralicnlp.com/nightly/dictionary/generator-gt-norm.hfstol',
      'https://models.uralicnlp.com/nightly/dictionary/generator-gt-norm.hfstol'
    );
    return urls;
  }

  /**
   * Downloads UralicNLP dictionary transducer or language-specific dictionary.
   */
  async downloadAndLoadDictionary(url = null, onProgress = null, langCode = null) {
    const candidateUrls = url
      ? [url, ...this.getDictionaryDownloadUrls(langCode).filter(u => u !== url)]
      : this.getDictionaryDownloadUrls(langCode);

    let lastError = null;
    let successfulUrl = null;
    let jsonText = null;
    let buffer = null;

    for (const downloadUrl of candidateUrls) {
      try {
        const bustUrl = downloadUrl.includes('?')
          ? `${downloadUrl}&_t=${Date.now()}`
          : `${downloadUrl}?_t=${Date.now()}`;
        const r = await fetch(bustUrl, { cache: 'reload' });
        if (!r.ok) {
          lastError = new Error(`HTTP ${r.status} ${r.statusText} from ${downloadUrl}`);
          continue;
        }
        const contentType = r.headers.get('Content-Type') || '';
        if (downloadUrl.endsWith('.json') || contentType.includes('json')) {
          const text = await r.text();
          if (/^version https:\/\/git-lfs/.test(text)) { // a Git LFS pointer, not the dictionary
            lastError = new Error(`${downloadUrl} sent a Git LFS pointer, not the dictionary`);
            continue;
          }
          jsonText = text;
        } else {
          const announced = +(r.headers.get('Content-Length') || 0);
          if (announced > 0 && announced < MIN_MODEL_BYTES) {
            lastError = new Error(`${downloadUrl} sent ${announced} bytes (a Git LFS pointer, not the dictionary)`);
            continue;
          }
          const body = await readResponseBody(r, onProgress);
          if (!looksLikeTransducer(body)) {
            lastError = new Error(`${downloadUrl} did not send a transducer (${body.byteLength} bytes)`);
            continue;
          }
          buffer = body;
        }
        successfulUrl = downloadUrl;
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (!successfulUrl) {
      throw new Error(`Failed to download UralicNLP dictionary: ${lastError ? lastError.message : 'All mirrors unreachable'}`);
    }

    if (jsonText !== null) {
      const count = await this.importUralicJsonDictionary(jsonText, langCode || 'myv');
      return { id: `uralic_${langCode || 'custom'}_dict`, name: `UralicNLP ${langCode || ''} Dictionary (${count} entries)`, size: jsonText.length, sourceUrl: successfulUrl };
    }

    const id = 'uralic_full_dictionary';
    const name = 'Full UralicNLP Dictionary Transducer (nightly)';
    await this.loadFromBuffer(buffer, id, name, true);
    return { id, name, size: buffer.byteLength, sourceUrl: successfulUrl };
  }

  /**
   * Looks up candidate glosses for a given lemma.
   * Checks custom user entries first, then HFST dictionary transducers.
   * @param {string} lemma - The base word / lemma (e.g. 'вастома', 'kissa')
   * @param {string} srcLang - ISO 639-3 source language code (e.g. 'myv', 'fin', 'sms')
   * @param {string|null} targetLang - Desired ISO 639-3 target gloss language (e.g. 'eng', 'fin', 'rus') or null for all
   * @returns {Array<{ gloss: string, lang: string, pos?: string, source: string }>}
   */
  lookupGlosses(lemma, srcLang = 'myv', targetLang = 'eng', preferredTgtLang = null) {
    if (!lemma || typeof lemma !== 'string') return [];

    let cleanLemma = stripGuessTags(lemma);
    if (!cleanLemma || /^(?:\+guess|«\+?guess»)$/i.test(cleanLemma)) {
      return [];
    }
    if (/^guess$/i.test(cleanLemma) && (srcLang || '').toLowerCase() !== 'eng') {
      return [];
    }

    // If a compound string with # or analysis string with + was passed, extract base lemma
    if (cleanLemma.includes('#')) {
      const sections = cleanLemma.split('#').filter(Boolean);
      let comp = '';
      for (const sec of sections) {
        const parts = sec.split('+').filter(Boolean);
        if (parts.length > 0) comp += parts[0];
      }
      cleanLemma = comp;
    } else if (cleanLemma.includes('+')) {
      const parts = cleanLemma.split('+').filter(Boolean);
      cleanLemma = parts[0] || '';
    }
    cleanLemma = cleanLemma.replace(/#/g, '').trim();

    if (!cleanLemma || /^(?:\+guess|«\+?guess»)$/i.test(cleanLemma)) {
      return [];
    }
    if (/^guess$/i.test(cleanLemma) && (srcLang || '').toLowerCase() !== 'eng') {
      return [];
    }

    const cleanSrcLang = normalizeLangCode(srcLang || 'myv');
    const cleanTgtLang = targetLang && targetLang !== 'all' ? normalizeLangCode(targetLang) : null;

    const rawGlossList = [];
    const seenGlosses = new Set();

    const addGloss = (gloss, lang, pos, source) => {
      if (!gloss) return;
      const normalizedLang = (lang || 'eng').toLowerCase();
      const parts = splitGlossItem(gloss);
      for (const part of parts) {
        const cleanGloss = part.replace(/^[#_]+|[#_]+$/g, '').replace(/_/g, ' ').trim();
        if (!cleanGloss) continue;

        const key = `${normalizedLang}:${cleanGloss.toLowerCase()}`;
        if (!seenGlosses.has(key)) {
          seenGlosses.add(key);
          rawGlossList.push({
            gloss: cleanGloss,
            lang: normalizedLang,
            pos: pos || '',
            source
          });
        }
      }
    };

    // Check if lemma was typed with keyboard spell relax (e.g. kiil' -> kiiĺ)
    const canonLemma = SpellRelaxService.hasRelaxPattern(cleanLemma, cleanSrcLang)
      ? SpellRelaxService.toCanonical(cleanLemma, cleanSrcLang)
      : null;

    // 1. Check user custom dictionary entries (highest priority)
    for (const entry of this.customEntriesCache) {
      const matchSrc = !entry.src_lang || entry.src_lang.toLowerCase() === cleanSrcLang;
      const matchLemma = entry.lemma.toLowerCase() === cleanLemma.toLowerCase() ||
                         (canonLemma && entry.lemma.toLowerCase() === canonLemma.toLowerCase());
      const matchTgt = !cleanTgtLang || entry.tgt_lang.toLowerCase() === cleanTgtLang;

      if (matchSrc && matchLemma && matchTgt) {
        addGloss(entry.gloss, entry.tgt_lang, entry.pos, 'custom_user');
      }
    }

    // 2. Check bundled packaged dictionary entries (e.g. models/dict-apu-por.tsv)
    for (const entry of this.bundledEntries) {
      const matchSrc = !entry.src_lang || entry.src_lang.toLowerCase() === cleanSrcLang;
      const matchLemma = entry.lemma.toLowerCase() === cleanLemma.toLowerCase() ||
                         (canonLemma && entry.lemma.toLowerCase() === canonLemma.toLowerCase());
      const matchTgt = !cleanTgtLang || entry.tgt_lang.toLowerCase() === cleanTgtLang;

      if (matchSrc && matchLemma && matchTgt) {
        addGloss(entry.gloss, entry.tgt_lang, entry.pos, 'packaged_dictionary');
      }
    }

    // 3. Check loaded HFST dictionary transducers
    if (this.dictGenerators.length > 0) {
      const queries = [`${cleanSrcLang}_${cleanLemma}`];
      if (cleanLemma !== cleanLemma.toLowerCase()) {
        queries.push(`${cleanSrcLang}_${cleanLemma.toLowerCase()}`);
      }
      if (canonLemma && canonLemma !== cleanLemma) {
        queries.push(`${cleanSrcLang}_${canonLemma}`);
        if (canonLemma !== canonLemma.toLowerCase()) {
          queries.push(`${cleanSrcLang}_${canonLemma.toLowerCase()}`);
        }
      }

      // Komi-Permyak (koi) and Komi-Zyrian (kpv) are sister Komi varieties that share vocabulary.
      // UralicNLP multi-dictionary transducer indexes Komi under 'kpv', so query kpv as well.
      if (cleanSrcLang === 'koi') {
        queries.push(`kpv_${cleanLemma}`);
        if (cleanLemma !== cleanLemma.toLowerCase()) {
          queries.push(`kpv_${cleanLemma.toLowerCase()}`);
        }
        if (canonLemma && canonLemma !== cleanLemma) {
          queries.push(`kpv_${canonLemma}`);
        }
      }

      for (const dictHfst of this.dictGenerators) {
        for (const query of queries) {
          try {
            const rawResults = dictHfst.lookup(query);
            if (rawResults && rawResults.length > 0) {
              for (const [resStr] of rawResults) {
                const underscoreIdx = resStr.indexOf('_');
                if (underscoreIdx > 0) {
                  const resLang = resStr.substring(0, underscoreIdx).toLowerCase();
                  const resGloss = resStr.substring(underscoreIdx + 1);

                  if (!cleanTgtLang || resLang === cleanTgtLang) {
                    addGloss(resGloss, resLang, '', 'dictionary_fst');
                  }
                } else {
                  if (!cleanTgtLang || cleanTgtLang === 'eng') {
                    addGloss(resStr, cleanTgtLang || 'eng', '', 'dictionary_fst');
                  }
                }
              }
            }
          } catch (err) {
            // Ignore lookup errors
          }
        }
      }

      // If koi lemma has kpv translation equivalents from the packaged lexicon (e.g. кӧр -> кор),
      // bridge through kpv to dictionary FST for multilingual glosses (eng, rus, fin, etc.)
      if (cleanSrcLang === 'koi' && (!cleanTgtLang || cleanTgtLang !== 'kpv')) {
        const kpvEquivalents = rawGlossList.filter(g => g.lang === 'kpv').map(g => g.gloss);
        for (const kpvLemma of kpvEquivalents) {
          if (!kpvLemma || kpvLemma.toLowerCase() === cleanLemma.toLowerCase()) continue;
          for (const dictHfst of this.dictGenerators) {
            try {
              const kpvResults = dictHfst.lookup(`kpv_${kpvLemma}`) || [];
              for (const [resStr] of kpvResults) {
                const uIdx = resStr.indexOf('_');
                if (uIdx > 0) {
                  const rLang = resStr.substring(0, uIdx).toLowerCase();
                  const rGloss = resStr.substring(uIdx + 1);
                  if (!cleanTgtLang || rLang === cleanTgtLang) {
                    addGloss(rGloss, rLang, '', 'dictionary_fst');
                  }
                }
              }
            } catch (_) {}
          }
        }
      }
    }

    // Post-filter: Remove redundant composite concatenations from dictionary transducers
    // (e.g. "tapaaminen kohtaaminen" where both "tapaaminen" and "kohtaaminen" are separate individual words,
    // or "встреча приём" where both "встреча" and "приём" are separate individual words).
    // Genuine word sets (e.g. "folha de papel", "canoa tradicional", "sich rühren", "go to") are preserved
    // because not all of their constituent words exist independently as single-word glosses for that language.
    const singleWordGlossesByLang = new Map();
    for (const item of rawGlossList) {
      const words = item.gloss.split(/\s+/).filter(Boolean);
      if (words.length === 1) {
        let set = singleWordGlossesByLang.get(item.lang);
        if (!set) {
          set = new Set();
          singleWordGlossesByLang.set(item.lang, set);
        }
        set.add(item.gloss.toLowerCase());
      }
    }

    const filteredList = rawGlossList.filter(item => {
      const words = item.gloss.split(/\s+/).filter(Boolean);
      if (words.length > 1) {
        const singleWords = singleWordGlossesByLang.get(item.lang);
        if (singleWords) {
          const allPartsExistAsSingleWords = words.every(w => singleWords.has(w.toLowerCase()));
          if (allPartsExistAsSingleWords) {
            return false;
          }
        }
      }
      return true;
    });

    if (preferredTgtLang && preferredTgtLang !== 'all') {
      const cleanPref = normalizeLangCode(preferredTgtLang);
      filteredList.sort((a, b) => {
        const aMatch = (a.lang || '').toLowerCase() === cleanPref ? 1 : 0;
        const bMatch = (b.lang || '').toLowerCase() === cleanPref ? 1 : 0;
        return bMatch - aMatch;
      });
    }

    return filteredList;
  }

  /**
   * Adds custom dictionary entries and persists them.
   * Splits multi-gloss input into individual words or word sets.
   */
  async addCustomEntry(entry, { requirePos = false } = {}) {
    if (!entry) return null;
    if (requirePos) {
      // both the source word and the target gloss need a part of speech
      const pos = normalizeCustomPos(entry.pos);
      const tgt_pos = normalizeCustomPos(entry.tgt_pos);
      if (!pos) throw new Error('A part of speech is required for the source word (one of: ' + CUSTOM_POS_CHOICES.join(', ') + ').');
      if (!tgt_pos) throw new Error('A part of speech is required for the target gloss (one of: ' + CUSTOM_POS_CHOICES.join(', ') + ').');
      entry = { ...entry, pos, tgt_pos };
    }
    const glossParts = splitGlossItem(entry.gloss || '');
    if (glossParts.length > 1) {
      const items = glossParts.map(gp => ({ ...entry, gloss: gp }));
      await storageService.addDictionaryEntries(items);
      await this.refreshCustomEntries();
      return items[0];
    } else {
      const cleanEntry = { ...entry, gloss: (glossParts[0] || entry.gloss || '').trim() };
      const saved = await storageService.addDictionaryEntry(cleanEntry);
      await this.refreshCustomEntries();
      return saved;
    }
  }

  /** Custom entries that still lack a usable part of speech for the source word or for the target gloss. */
  entriesMissingPos() {
    return this.customEntriesCache.filter((e) => !normalizeCustomPos(e.pos) || !normalizeCustomPos(e.tgt_pos));
  }

  async _setEntryPos(id, field, pos, what) {
    const clean = normalizeCustomPos(pos);
    if (!clean) throw new Error(`Choose a part of speech for the ${what}: ${CUSTOM_POS_CHOICES.join(', ')}`);
    const entry = this.customEntriesCache.find((e) => e.id === id);
    if (!entry) throw new Error('Unknown entry');
    await storageService.addDictionaryEntry({ ...entry, [field]: clean });
    await this.refreshCustomEntries();
    return clean;
  }

  /** Sets the part of speech of the source word of an existing custom entry. */
  updateCustomEntryPos(id, pos) {
    return this._setEntryPos(id, 'pos', pos, 'source word');
  }

  /** Sets the part of speech of the target gloss of an existing custom entry. */
  updateCustomEntryTgtPos(id, pos) {
    return this._setEntryPos(id, 'tgt_pos', pos, 'target gloss');
  }

  /**
   * Sets the details an entry carries for Ve'rdd: the homonym numerals of the headword (src_homo) and of the gloss (tgt_homo)
   * and the example sentence pair (ex_src with the word as it stands in it, ex_form; ex_tgt with the gloss), and the relation
   * type (rel_type: 13 when the gloss describes the word in several words; 0 or blank for a word-for-word translation).
   * A blank value clears the field; a homonym numeral is 0 or a positive whole number.
   */
  async updateCustomEntryDetails(id, fields) {
    const entry = this.customEntriesCache.find((e) => e.id === id);
    if (!entry) throw new Error('Unknown entry');
    const next = { ...entry };
    for (const [key, value] of Object.entries(fields || {})) {
      if (!CUSTOM_DETAIL_FIELDS.includes(key)) throw new Error(`Not a detail of a custom entry: ${key}`);
      const text = String(value ?? '').trim();
      if (key === 'src_homo' || key === 'tgt_homo') {
        if (text !== '' && !/^\d+$/.test(text)) throw new Error('A homonym number is 0 or a positive whole number.');
        if (text === '') delete next[key]; else next[key] = Number(text);
      } else if (key === 'rel_type') {
        // Ve'rdd's two translation types: 0 (word for word) is the default and is not stored, 13 is a description
        if (!['', '0', String(DESCRIPTION_TYPE)].includes(text)) throw new Error('A relation type is Translation or Description translation.');
        if (text === String(DESCRIPTION_TYPE)) next[key] = DESCRIPTION_TYPE; else delete next[key];
      } else if (text === '') {
        delete next[key];
      } else {
        next[key] = text;
      }
    }
    await storageService.addDictionaryEntry(next);
    await this.refreshCustomEntries();
    return next;
  }

  /** Records that an entry now lives in Ve'rdd: when, the lexeme ids, and the homonym numerals Ve'rdd used. */
  async markEntrySent(id, { sourceId, targetId, srcHomo, tgtHomo } = {}) {
    const entry = this.customEntriesCache.find((e) => e.id === id);
    if (!entry) return null;
    const next = { ...entry, verdd_sent_at: Date.now() };
    if (sourceId) next.verdd_source_id = sourceId;
    if (targetId) next.verdd_target_id = targetId;
    if (srcHomo !== null && srcHomo !== undefined && srcHomo !== '') next.src_homo = Number(srcHomo);
    if (tgtHomo !== null && tgtHomo !== undefined && tgtHomo !== '') next.tgt_homo = Number(tgtHomo);
    await storageService.addDictionaryEntry(next);
    await this.refreshCustomEntries();
    return next;
  }

  /**
   * Deletes a custom dictionary entry by ID.
   */
  async deleteCustomEntry(id) {
    await storageService.deleteDictionaryEntry(id);
    await this.refreshCustomEntries();
  }

  /**
   * Imports multiple entries from TSV, CSV, JSON, or Lexc text.
   * Keeps each gloss separate as individual words or word sets.
   */
  async importCustomDictionary(content, format = 'tsv', defaultSrcLang = 'myv', defaultTgtLang = 'eng') {
    const entries = [];
    const cleanContent = content.trim();

    if (format === 'json') {
      const parsed = JSON.parse(cleanContent);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item.lemma && item.gloss) {
            const parts = splitGlossItem(item.gloss);
            for (const p of parts) {
              entries.push({
                src_lang: (item.src_lang || defaultSrcLang).toLowerCase(),
                lemma: item.lemma.trim(),
                pos: (item.pos || '').trim(),
                tgt_pos: (item.tgt_pos || '').trim(),
                tgt_lang: (item.tgt_lang || defaultTgtLang).toLowerCase(),
                gloss: p,
                notes: item.notes || ''
              });
            }
          }
        }
      }
    } else if (format === 'lexc') {
      const lines = cleanContent.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('LEXICON') || trimmed.startsWith('!') || trimmed.startsWith('#')) continue;

        const colonIdx = trimmed.indexOf(':');
        if (colonIdx > 0) {
          let left = trimmed.substring(0, colonIdx).trim();
          let right = trimmed.substring(colonIdx + 1).replace(/#;?/, '').trim();

          let src_lang = defaultSrcLang;
          let lemma = left;
          let tgt_lang = defaultTgtLang;
          let rawGloss = right;

          if (left.includes('_')) {
            const parts = left.split('_');
            src_lang = parts[0];
            lemma = parts.slice(1).join('_');
          }
          if (right.includes('_')) {
            const parts = right.split('_');
            tgt_lang = parts[0];
            rawGloss = parts.slice(1).join('_').replace(/_/g, ' ');
          }

          const parts = splitGlossItem(rawGloss);
          for (const p of parts) {
            entries.push({
              src_lang: src_lang.toLowerCase(),
              lemma,
              pos: '',
              tgt_lang: tgt_lang.toLowerCase(),
              gloss: p,
              notes: 'Imported from lexc'
            });
          }
        }
      }
    } else {
      const delimiter = format === 'csv' ? ',' : '\t';
      const lines = cleanContent.split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const cols = trimmed.split(delimiter).map(c => c.trim().replace(/^["']|["']$/g, ''));
        if (cols.length >= 2 && /^lemma$/i.test(cols[0]) && /^gloss$/i.test(cols[1])) continue; // the header row (as LangJack exports it)
        if (cols.length >= 2) {
          const lemma = cols[0];
          const rawGloss = cols[1];
          const tgt_lang = cols[2] || defaultTgtLang;
          const pos = cols[3] || '';
          const src_lang = cols[4] || defaultSrcLang;
          const tgt_pos = cols[6] || ''; // optional 7th column: part of speech of the gloss

          if (lemma && rawGloss) {
            const parts = splitGlossItem(rawGloss);
            for (const p of parts) {
              entries.push({
                src_lang: src_lang.toLowerCase(),
                lemma,
                pos,
                tgt_pos,
                tgt_lang: tgt_lang.toLowerCase(),
                gloss: p,
                notes: 'Imported from spreadsheet'
              });
            }
          }
        }
      }
    }

    if (entries.length > 0) {
      await storageService.addDictionaryEntries(entries);
      await this.refreshCustomEntries();
    }

    return entries.length;
  }

  /**
   * Imports UralicNLP TinyDB/JSON dictionary formats into custom entries.
   * Keeps each gloss separate as individual words or word sets.
   */
  async importUralicJsonDictionary(jsonContent, defaultSrcLang = 'myv') {
    const cleanLang = normalizeLangCode(defaultSrcLang);
    let parsed;
    try {
      parsed = typeof jsonContent === 'string' ? JSON.parse(jsonContent) : jsonContent;
    } catch (e) {
      return 0;
    }

    const entries = [];
    const dataObj = parsed._default || parsed;
    const items = Array.isArray(dataObj) ? dataObj : Object.values(dataObj);

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const lObj = item.lg?.l;
      const lemma = (typeof lObj === 'string' ? lObj : lObj?.['#text']) || item.lemma || '';
      const pos = lObj?.['@pos'] || item.pos || '';

      if (!lemma) continue;

      const trList = [];
      const mgList = Array.isArray(item.mg) ? item.mg : (item.mg ? [item.mg] : []);
      for (const m of mgList) {
        if (!m) continue;
        const tgData = m.tg || m.tr;
        if (Array.isArray(tgData)) {
          trList.push(...tgData);
        } else if (tgData) {
          trList.push(tgData);
        }
      }
      const directTr = item.tr || item.translations;
      if (Array.isArray(directTr)) trList.push(...directTr);
      else if (directTr) trList.push(directTr);

      for (const tr of trList) {
        const tgtLang = normalizeLangCode(tr?.['@xml:lang'] || tr?.xml_lang || tr?.lang || 'por');
        const tVal = tr?.t || tr?.gloss || tr?.text;
        const glosses = [];
        if (Array.isArray(tVal)) {
          for (const g of tVal) {
            if (typeof g === 'string') glosses.push(g);
            else if (g && typeof g === 'object') glosses.push(g['#text'] || '');
          }
        } else if (typeof tVal === 'string') {
          glosses.push(tVal);
        } else if (tVal && typeof tVal === 'object') {
          glosses.push(tVal['#text'] || '');
        }

        for (const gloss of glosses) {
          const cleanGloss = (gloss || '').trim();
          if (cleanGloss) {
            const parts = splitGlossItem(cleanGloss);
            for (const p of parts) {
              entries.push({
                src_lang: cleanLang,
                lemma: lemma.trim(),
                pos: (pos || '').trim(),
                tgt_lang: tgtLang,
                gloss: p,
                notes: 'Imported from UralicNLP dictionary'
              });
            }
          }
        }
      }
    }

    if (entries.length > 0) {
      await storageService.addDictionaryEntries(entries);
      await this.refreshCustomEntries();
    }
    return entries.length;
  }

  /**
   * Exports all custom entries as TSV or JSON.
   */
  async exportCustomDictionary(format = 'tsv') {
    const entries = await storageService.getCustomEntries();
    if (format === 'json') {
      return JSON.stringify(entries, null, 2);
    }
    if (format === 'apertium') return this.apertiumBidix(entries);
    const header = ['lemma', 'gloss', 'target_lang', 'pos', 'source_lang', 'notes', 'target_pos'].join('\t');
    const rows = entries.map(e => [
      e.lemma,
      e.gloss,
      e.tgt_lang,
      e.pos || '',
      e.src_lang,
      e.notes || '',
      e.tgt_pos || ''
    ].join('\t'));
    return [header, ...rows].join('\n');
  }

  /**
   * Custom entries as an Apertium bilingual dictionary (.dix): blanks inside a word are written <b/>.
   * Symbol names are the usual Apertium ones (n, vblex, adj ...); a POS we have no name for becomes its lowercase self.
   */
  apertiumBidix(entries) {
    const SYM = {
      n: 'n', noun: 'n', propn: 'np', prop: 'np', v: 'vblex', verb: 'vblex', a: 'adj', adj: 'adj',
      adv: 'adv', pron: 'prn', num: 'num', adp: 'pr', po: 'pr', pr: 'pr', cc: 'cnjcoo', cconj: 'cnjcoo',
      cs: 'cnjsub', sconj: 'cnjsub', interj: 'ij', intj: 'ij', det: 'det', aux: 'vaux', part: 'part'
    };
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // escape the text, then write the blank element (which formatGloss produced) unescaped
    const side = (text, pos) => {
      const marked = formatGloss(text, 'apertium', '\u0000');
      const sym = SYM[String(pos || '').toLowerCase()] || String(pos || '').toLowerCase();
      return marked.split('\u0000').map(esc).join('<b/>') + (sym ? `<s n="${esc(sym)}"/>` : '');
    };
    const body = entries.map((e) =>
      `    <e><p><l>${side(e.lemma, e.pos)}</l><r>${side(e.gloss, e.tgt_pos || e.pos)}</r></p></e>`);
    return ['<?xml version="1.0" encoding="UTF-8"?>', '<dictionary>', '  <section id="main" type="standard">', ...body,
      '  </section>', '</dictionary>', ''].join('\n');
  }

  /**
   * Returns all available source languages present in the FST dictionary transducers,
   * packaged bundled TSV dictionaries, and user custom TSV dictionaries.
   * @returns {Record<string, string>} Mapping of language code -> language display name
   */
  getSourceLanguages() {
    const langs = new Map();

    // 1. Languages present in the FST dictionary transducers
    for (const [code, name] of Object.entries(FST_DICTIONARY_LANGUAGES)) {
      langs.set(code.toLowerCase(), name);
    }

    // 2. Languages present in bundled packaged dictionaries (e.g. apu, koi)
    for (const entry of this.bundledEntries) {
      if (entry.src_lang) {
        const c = entry.src_lang.toLowerCase();
        if (!langs.has(c)) {
          langs.set(c, KNOWN_LANGUAGES[c] || c.toUpperCase());
        }
      }
    }

    // 3. Languages present in custom user TSV dictionaries / custom entries
    for (const entry of this.customEntriesCache) {
      if (entry.src_lang) {
        const c = entry.src_lang.toLowerCase();
        if (!langs.has(c)) {
          langs.set(c, KNOWN_LANGUAGES[c] || c.toUpperCase());
        }
      }
    }

    return Object.fromEntries(langs);
  }

  /**
   * Checks if a language is present as a source language in the FST dictionary
   * or in a custom/bundled TSV dictionary.
   * @param {string} langCode
   * @returns {boolean}
   */
  hasSourceLanguage(langCode) {
    if (!langCode) return false;
    const clean = normalizeLangCode(langCode);
    const available = this.getSourceLanguages();
    return clean in available;
  }
}

export const dictionaryService = new DictionaryService();
