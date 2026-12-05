#!/usr/bin/env node
// Builds data/tag-definitions.json: what each morphological tag LangJack shows means, per language.
//
//   node scripts/harvest-tags.mjs                                  reads ../giellalt (the lang-ISO checkouts next to this repo)
//   node scripts/harvest-tags.mjs --giellalt /path/to/giellalt --langs vro,liv,myv,sms,mdf,koi,kpv,apu --glossary sme,sma
//   node scripts/harvest-tags.mjs --all                            every tag of the CG feed, ignoring misc/tag_selection.tsv
//
// Which tags: the tags that reach the Constraint Grammar feed, i.e. those in lang-ISO/src/cg3/generated-tag-list.cg3
// (GiellaLT writes that list from the analyser's own tag set), not every symbol the lexc files declare, and of those only the
// ones listed in misc/tag_selection.tsv (one tag per line; a line starting with ; is a comment), unless --all.
// What they mean: the documentation comments in lang-ISO/src/fst/morphology/root.lexc,
//     +Tag    !!≈ * **@CODE@** - description
// The entries are [tag, description, group] or [tag, description, group, where the description came from].
// A tag the language's own root.lexc does not describe is described from the glossary languages (default sme, then sma:
// the most carefully documented), and the entry says so. A tag nobody describes is listed with no description, so it shows up
// as work still to do (`missing` in the output, and the count printed here).
// The tag groups ("Tags for POS", ...) are the `!! ##` headings of root.lexc that stand above the tag.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, dflt) => { const i = args.indexOf(name); if (i < 0) return dflt; const v = args[i + 1]; args.splice(i, 2); return v ?? dflt; };
const giellalt = path.resolve(option('--giellalt', path.join(here, '..', '..', 'giellalt')));
const langs = option('--langs', 'vro,liv,myv,sms,mdf,koi,kpv,apu').split(',').map(s => s.trim()).filter(Boolean);
const glossaryLangs = option('--glossary', 'sme,sma').split(',').map(s => s.trim()).filter(Boolean);
const outFile = path.resolve(option('--out', path.join(here, '..', 'data', 'tag-definitions.json')));
const selectionFile = path.resolve(option('--select', path.join(here, '..', 'misc', 'tag_selection.tsv')));
const useAll = (() => { const i = args.indexOf('--all'); if (i < 0) return false; args.splice(i, 1); return true; })();

/** The tags of the selection file: the first column of every line that is not a comment; null when there is none (all tags). */
function readSelection() {
  if (useAll || !fs.existsSync(selectionFile)) return null;
  const tags = new Set();
  for (const raw of fs.readFileSync(selectionFile, 'utf8').split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith(';') || raw.trimStart().startsWith('#')) continue;
    tags.add(raw.trim().split(/\s+/)[0].replace(/^\+/, ''));
  }
  return tags;
}
const selection = readSelection();

const NAMES = {
  vro: 'Võro', liv: 'Livonian', myv: 'Erzya', sms: 'Skolt Sami', mdf: 'Moksha', koi: 'Komi-Permyak', kpv: 'Komi-Zyrian',
  apu: 'Apurinã', sme: 'North Sami', sma: 'South Sami'
};

const repoDir = (lang) => path.join(giellalt, `lang-${lang}`);

/** The tags of the CG feed: `LIST Tag = Tag ;` lines of generated-tag-list.cg3. */
function feedTags(lang) {
  const file = path.join(repoDir(lang), 'src', 'cg3', 'generated-tag-list.cg3');
  const tags = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^LIST\s+(\S+)\s*=\s*(\S+)\s*;/.exec(line);
    if (m) tags.push(m[1]);
  }
  return tags;
}

/** Cleans a description: markdown marks, placeholders such as XX, a lead-in colon or dash. */
function cleanDescription(s) {
  let d = String(s || '')
    .replace(/\*\*/g, '')
    .replace(/@CODE@/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:=\-–—]+/, '')
    .trim();
  d = d.split(' ').filter(w => !/^(XX|ХХ)$/.test(w)).join(' ').replace(/\s+-$/, '').trim();
  return d;
}

/**
 * The documented tags of root.lexc: a Map in file order, tag -> { d: description, g: group }.
 * Only the Multichar_Symbols part is read (everything above the first LEXICON). A line there is one or more tags and a
 * comment, written in the several ways the languages use:
 *     +Tag    !!≈ * **@CODE@** - description          (sme, sma, vro, ...)
 *     +Tag    !!≈ * @CODE@ description                (myv)
 *     +Tag    !!= * **@CODE@**:  description          (mdf)
 *     +Tag    !! description                          (koi)
 * The group is the last `!! ## ...` heading above the tag.
 */
function documentedTags(lang) {
  const file = path.join(repoDir(lang), 'src', 'fst', 'morphology', 'root.lexc');
  const out = new Map();
  let group = '';
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^\s*LEXICON\b/.test(raw)) break;
    const h = /^!!\s*#{2,4}\s+(.+?)\s*$/.exec(raw);
    if (h) { group = h[1].replace(/\*\*/g, '').trim(); continue; }
    const m = /^\s*((?:\+\S+\s+)+?)\s*!!?[≈=]?\s*(.*)$/.exec(raw);
    if (!m) continue;
    const d = cleanDescription(m[2].replace(/^\*?\s*\*{0,2}@CODE@\*{0,2}/, ''));
    for (const t of m[1].trim().split(/\s+/)) {
      const tag = t.replace(/^\+/, '');
      // the first description of a tag stands; a later line for the same tag only fills in a missing one
      if (!out.has(tag)) out.set(tag, { d, g: group });
      else if (!out.get(tag).d && d) out.get(tag).d = d;
    }
  }
  return out;
}

const gitHead = (lang) => {
  try { return execFileSync('git', ['-C', repoDir(lang), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return ''; }
};

const documented = {};
for (const l of [...new Set([...langs, ...glossaryLangs])]) documented[l] = documentedTags(l);

const result = {
  meta: {
    description: 'Morphological tags that reach the Constraint Grammar feed, per language, with what they mean. Built by scripts/harvest-tags.mjs; edit nothing here, change the lexc documentation (or the glossary languages) and run it again.',
    generated: new Date().toISOString().slice(0, 10),
    glossaryOrder: glossaryLangs,
    selection: selection ? path.relative(path.join(here, '..'), selectionFile) : null,
    sources: [...new Set([...langs, ...glossaryLangs])].map(l => ({
      lang: l, name: NAMES[l] || l, repo: `giellalt/lang-${l}`, commit: gitHead(l),
      files: ['src/cg3/generated-tag-list.cg3', 'src/fst/morphology/root.lexc']
    }))
  },
  languages: {}
};

let report = [];
const seen = new Set();
for (const lang of langs) {
  const allFeed = feedTags(lang);
  const feed = selection ? allFeed.filter(t => selection.has(t)) : allFeed;
  // order: as the language's own root.lexc lists them, then as the glossary languages list them, then the rest alphabetically
  const rank = new Map();
  let n = 0;
  for (const src of [lang, ...glossaryLangs]) for (const tag of documented[src].keys()) if (!rank.has(tag)) rank.set(tag, n++);
  const tags = [...feed].sort((x, y) => (rank.has(x) ? rank.get(x) : 1e6) - (rank.has(y) ? rank.get(y) : 1e6) || (x < y ? -1 : x > y ? 1 : 0));
  const entries = [];
  let own = 0, borrowed = 0, missing = 0;
  for (const tag of tags) {
    const mine = documented[lang].get(tag);
    if (mine && mine.d) { entries.push([tag, mine.d, mine.g || '']); own++; continue; }
    let found = null;
    for (const g of glossaryLangs) {
      const e = documented[g].get(tag);
      if (e && e.d) { found = [tag, e.d, mine?.g || e.g || '', g]; break; }
    }
    if (found) { entries.push(found); borrowed++; continue; }
    // inflection-class tags (N_100_pan, V_12_kirjuta ...) are paradigm names, not documented in root.lexc
    const cls = /^([A-Z][A-Za-z]*)_(\d+)_(.+)$/.exec(tag);
    if (cls) { entries.push([tag, `Inflection class ${cls[2]} (the \u201c${cls[3]}\u201d type)`, 'Inflection classes', 'pattern']); borrowed++; }
    else { entries.push([tag, '', mine?.g || '']); missing++; }
  }
  result.languages[lang] = { name: NAMES[lang] || lang, feedTotal: allFeed.length, tags: entries };
  for (const t of feed) seen.add(t);
  report.push(`${lang}: ${feed.length} of the ${allFeed.length} tags of the CG feed: ${own} described by ${lang}, ${borrowed} from ${glossaryLangs.join('/')} or by pattern, ${missing} without a description`);
}

if (selection) {
  const unknown = [...selection].filter(t => !seen.has(t));
  if (unknown.length) console.log(`in ${path.relative(process.cwd(), selectionFile)} but in no language's feed (a typo?): ${unknown.join(' ')}`);
}
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result) + '\n');
console.log(report.join('\n'));
console.log(`wrote ${path.relative(process.cwd(), outFile)} (${(fs.statSync(outFile).size / 1024).toFixed(0)} kB)`);
