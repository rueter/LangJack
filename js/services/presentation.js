/**
 * Presentations: a second way of writing a text, for example Erzya Cyrillic as IPA (`# text_ipa = ...` in CoNLL-U, a
 * second line in the interlinear output). Each language has presentations of its own, and a presentation is written
 * in a plain tab-separated file, not in code, so that anyone can write one for another language (see
 * js/presentations/myv_ipa.tsv, which is also the model to copy). A presentation is a list of ordered rewrite rules,
 * applied one after the other to every word of the text, as in a sound-change applier. The format:
 *
 *   ; a line starting with a semicolon is a comment
 *   @lang        myv                       language code (required)
 *   @id          ipa                       name of the presentation, unique within the language (required)
 *   @label       IPA                       what the user sees (default: the id)
 *   @field       text_ipa                  the CoNLL-U comment key (default: text_<id>)
 *   @description Erzya Cyrillic to IPA     (optional)
 *   @letters     \p{Script=Cyrillic}́ what a word is made of: the inside of a regular-expression [...] (default \p{L}\p{M});
 *                                          everything else in the text (spaces, punctuation, other scripts) is left as it is
 *   @lowercase   yes                       words are lower-cased before the rules (default yes)
 *   @alphabet    абвгд...                  every letter of the writing system, for testCombinations (optional)
 *   @class       V   аоуэыяеёюи            a name for a set of letters, used as {V} below
 *   @when        ^лемма\+Hom2(\+|$)         the rules that follow apply only when the analysis the user chose for the word
 *                                          (its raw form, lemma+Tag+Tag) matches this regular expression, until the next
 *                                          @when; a bare `@when` ends the condition. Homographs are told apart this way (+Hom1,
 *                                          +Hom2 ...). With no analysis (plain text) such rules are skipped. Put them before
 *                                          the general rule whose result they change.
 *   @word        written <TAB> result <TAB> note
 *                                          a word-level exception: this written form (compared in lower case when @lowercase is
 *                                          on) is given exactly as `result`, and no rule touches it. Use it for what no rule with a
 *                                          context can say (a word whose spelling does not show its syllables). Whole words only:
 *                                          an inflected form is a word of its own and needs its own line. One line per word;
 *                                          the same word twice is an error.
 *   from <TAB> to <TAB> left <TAB> right <TAB> note        one rewrite rule per line
 *
 * `from` is the text to replace (it may hold {CLASS}), `to` what it becomes (empty or left out: the text is deleted). `left` and `right` are
 * the contexts the text must stand in, written as regular expressions with {CLASS} for a class and # for the edge of
 * the word; a context that begins with ! must NOT hold. The last three columns may be left out. The rules apply in the
 * order written, each to the result of the one before, and every rule looks at the whole word at once: a rule never
 * sees the letters it changes itself. A first rule line "from<TAB>to..." is taken for a header and skipped.
 */

export class PresentationError extends Error {
  constructor(message, line = null, source = '') {
    super(`${source ? `${source}: ` : ''}${line ? `line ${line}: ` : ''}${message}`);
    this.name = 'PresentationError';
    this.line = line;
  }
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Parses the text of a presentation file. Throws a PresentationError that names the line. */
export function parsePresentation(text, source = '') {
  const def = {
    lang: '', id: '', label: '', field: '', description: '', letters: '\\p{L}\\p{M}', lowercase: true, alphabet: '',
    classes: {}, rules: [], words: new Map(), source
  };
  let when = null;
  const wordLines = [];
  const lines = String(text == null ? '' : text).replace(/^﻿/, '').split(/\r?\n/);
  let first = true;
  lines.forEach((raw, idx) => {
    const n = idx + 1;
    if (!raw.trim() || raw.trimStart().startsWith(';')) return;
    if (raw.startsWith('@')) {
      const cols = raw.slice(1).split('\t');
      const key = cols[0].trim().toLowerCase();
      const val = (cols[1] || '').trim();
      switch (key) {
        case 'lang': def.lang = val.toLowerCase(); break;
        case 'id': def.id = val.toLowerCase(); break;
        case 'label': def.label = val; break;
        case 'field': def.field = val; break;
        case 'description': def.description = val; break;
        case 'letters': def.letters = val; break;
        case 'when': {
          if (!val) { when = null; break; }
          try {
            when = new RegExp(val, 'u');
          } catch (e) {
            throw new PresentationError(`@when is not a valid regular expression: ${e.message}`, n, source);
          }
          break;
        }
        case 'alphabet': def.alphabet = val.replace(/\s+/g, ''); break;
        case 'lowercase': def.lowercase = !/^(no|false|0)$/i.test(val); break;
        case 'class': {
          const members = (cols[2] || '').trim();
          if (!/^\w+$/.test(val) || !members) throw new PresentationError('@class needs a name and its letters: @class<TAB>V<TAB>aeiou', n, source);
          def.classes[val] = members;
          break;
        }
        case 'word': {
          const written = val;
          const result = (cols[2] || '').trim();
          if (!written || !result) throw new PresentationError('@word needs the written form and its result: @word<TAB>aiku<TAB>aiku<TAB>note', n, source);
          wordLines.push({ written, result, note: (cols[3] || '').trim(), line: n });
          break;
        }
        default: throw new PresentationError(`unknown directive @${key}`, n, source);
      }
      return;
    }
    const cols = raw.split('\t');
    if (first) {
      first = false;
      if (cols[0].trim().toLowerCase() === 'from' && (cols[1] || '').trim().toLowerCase() === 'to') return;
    }
    def.rules.push({ from: cols[0], to: cols[1] || '', left: (cols[2] || '').trim(), right: (cols[3] || '').trim(), note: (cols[4] || '').trim(), line: n, when });
  });
  if (!def.lang) throw new PresentationError('no @lang', null, source);
  if (!def.id) throw new PresentationError('no @id', null, source);
  if (!/^[a-z0-9_-]+$/.test(def.id)) throw new PresentationError(`@id "${def.id}": letters, digits, - and _ only`, null, source);
  def.label = def.label || def.id;
  def.field = def.field || `text_${def.id}`;
  if (!/^[\w.-]+$/.test(def.field)) throw new PresentationError(`@field "${def.field}" is not a usable comment key`, null, source);
  for (const w of wordLines) {
    const key = def.lowercase ? w.written.toLowerCase() : w.written;
    if (def.words.has(key)) throw new PresentationError(`the word "${w.written}" is listed twice (@word)`, w.line, source);
    def.words.set(key, w.result);
  }
  def.wordNotes = wordLines;
  compile(def);
  return def;
}

function expandClasses(pattern, def, line, source, literal) {
  return pattern.split(/(\{\w+\})/).map((part) => {
    const m = /^\{(\w+)\}$/.exec(part);
    if (!m) return literal ? escapeRegex(part) : part;
    if (!def.classes[m[1]]) throw new PresentationError(`class {${m[1]}} is not defined (@class)`, line, source);
    return `[${def.classes[m[1]]}]`;
  }).join('');
}

function context(spec, kind, def, line, source) {
  if (!spec) return '';
  const negate = spec.startsWith('!');
  let body = expandClasses(negate ? spec.slice(1) : spec, def, line, source, false);
  body = body.replace(/#/g, kind === 'left' ? '^' : '$');
  return kind === 'left' ? `(?<${negate ? '!' : '='}${body})` : `(?${negate ? '!' : '='}${body})`;
}

function compile(def) {
  try {
    new RegExp(`[${def.letters}]`, 'u');
  } catch (e) {
    throw new PresentationError(`@letters is not a valid regular-expression class: ${e.message}`, null, def.source);
  }
  def.wordRe = new RegExp(`[${def.letters}]+`, 'gu');
  for (const rule of def.rules) {
    if (!rule.from) throw new PresentationError('a rule with nothing to replace', rule.line, def.source);
    const src = expandClasses(rule.from, def, rule.line, def.source, true);
    try {
      rule.re = new RegExp(context(rule.left, 'left', def, rule.line, def.source) + src + context(rule.right, 'right', def, rule.line, def.source), 'gu');
    } catch (e) {
      if (e instanceof PresentationError) throw e;
      throw new PresentationError(`not a valid rule: ${e.message}`, rule.line, def.source);
    }
  }
}

/** One word through the rules. `reading` is the raw analysis the user chose for it (lemma+Tag+...), for @when rules. */
export function convertWord(def, word, reading = null) {
  let w = def.lowercase ? String(word).toLowerCase() : String(word);
  if (def.words && def.words.has(w)) return def.words.get(w); // a word-level exception: given as written in the list
  for (const rule of def.rules) {
    if (rule.when && !(reading && rule.when.test(reading))) continue;
    w = w.replace(rule.re, () => rule.to);
  }
  return w;
}

/**
 * A text through the rules, word by word; whatever is not a word (spaces, punctuation, other scripts) stays. With
 * `reading`, the analysis chosen for the text (a single word): the @when rules that match it apply.
 */
export function convertText(def, text, reading = null) {
  return String(text == null ? '' : text).replace(def.wordRe, (word) => convertWord(def, word, reading));
}

/** The raw analysis the user has chosen for a token (a custom one first), or null. */
export function readingOf(token) {
  const r = token && (token.customReading || token.selectedReading);
  return (r && (r.raw || r.cleanRaw)) || null;
}

/**
 * A sentence through the rules, each of its tokens with the analysis chosen for it, so that a homograph is written as
 * its reading says. The tokens are looked for in the text in order; whatever lies between them is converted without
 * a reading.
 */
export function convertSentence(def, text, tokens) {
  const src = String(text == null ? '' : text);
  if (!tokens || !tokens.length) return convertText(def, src);
  let out = '';
  let cursor = 0;
  for (const tok of tokens) {
    const form = (tok && tok.form) || '';
    const at = form ? src.indexOf(form, cursor) : -1;
    if (at < 0) continue;
    out += convertText(def, src.slice(cursor, at)) + convertText(def, form, readingOf(tok));
    cursor = at + form.length;
  }
  return out + convertText(def, src.slice(cursor));
}

/**
 * Checks a presentation against a table of examples: tab-separated, the written form first and the wanted result
 * second, then a note, then (optional) the raw analysis chosen for the word, for @when rules (a header row
 * "lit<TAB>ipa..." is skipped). Returns what failed.
 * @returns {{ total: number, ok: number, failures: Array<{ lit: string, expected: string, got: string, note: string }> }}
 */
export function checkPresentation(def, examplesText) {
  const failures = [];
  let total = 0;
  let seenRow = false;
  for (const raw of String(examplesText || '').replace(/^﻿/, '').split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith(';')) continue;
    const cols = raw.split('\t');
    const header = !seenRow && cols[0].trim().toLowerCase() === 'lit';
    seenRow = true;
    if (header || cols.length < 2 || !cols[0].trim()) continue;
    total++;
    const reading = (cols[3] || '').trim() || null;
    const got = convertText(def, cols[0].trim(), reading);
    if (got !== cols[1].trim()) failures.push({ lit: cols[0].trim(), expected: cols[1].trim(), got, note: (cols[2] || '').trim(), reading });
  }
  return { total, ok: total - failures.length, failures };
}

/**
 * Runs a presentation over combinations of its letters, to see what it does where the examples say nothing: every
 * one-letter word, every two-letter word and, with length 3, every three-letter word. Nothing is invented as a word;
 * these are strings of letters, and the result is for you to read. What is flagged is a letter that no rule converted
 * (still a letter of the source script in the result), which shows a gap in the rules.
 * @param {Object} def  a parsed presentation
 * @param {{ letters?: string, length?: number }} [options]  letters: the letters to combine (default @alphabet, else the
 *   letters the rules mention); length: 1, 2 (default) or 3
 * @returns {{ letters: string[], total: number, rows: Array<{ word: string, result: string, unconverted: string[] }>,
 *   flagged: Array<{ word: string, result: string, unconverted: string[] }>, gaps: string[] }}
 */
export function testCombinations(def, { letters = '', length = 2 } = {}) {
  const single = new RegExp(`^[${def.letters}]$`, 'u');
  let pool = Array.from(letters || def.alphabet || '');
  if (!pool.length) {
    const seen = new Set();
    for (const rule of def.rules) for (const ch of rule.from) if (single.test(ch)) seen.add(ch);
    pool = [...seen];
  }
  pool = [...new Set(pool.filter(ch => single.test(ch)))];
  const rows = [];
  const flagged = [];
  const gaps = new Set();
  const add = (word) => {
    const result = convertText(def, word);
    const unconverted = Array.from(result).filter(ch => single.test(ch));
    const row = { word, result, unconverted };
    rows.push(row);
    if (unconverted.length) {
      flagged.push(row);
      unconverted.forEach(ch => gaps.add(ch));
    }
  };
  const n = Math.max(1, Math.min(3, length | 0));
  const build = (prefix, left) => {
    if (left === 0) { add(prefix); return; }
    for (const ch of pool) build(prefix + ch, left - 1);
  };
  for (let len = 1; len <= n; len++) build('', len);
  return { letters: pool, total: rows.length, rows, flagged, gaps: [...gaps] };
}

// ---------------------------------------------------------------------------------------------------------------------
// The presentations known to the program, by language and id

const REGISTRY = new Map();

export function registerPresentation(def) {
  if (!REGISTRY.has(def.lang)) REGISTRY.set(def.lang, new Map());
  REGISTRY.get(def.lang).set(def.id, def);
  return def;
}

export function unregisterPresentation(lang, id) {
  const m = REGISTRY.get(String(lang || '').toLowerCase());
  return m ? m.delete(String(id || '').toLowerCase()) : false;
}

export function clearPresentations() {
  REGISTRY.clear();
}

/** The presentations defined for a language, in the order they were added. */
export function presentationsFor(lang) {
  const m = REGISTRY.get(String(lang || '').toLowerCase());
  return m ? [...m.values()] : [];
}

export function getPresentation(lang, id) {
  const m = REGISTRY.get(String(lang || '').toLowerCase());
  return (m && m.get(String(id || '').toLowerCase())) || null;
}

/** The text in the presentation, or null when the language has no such presentation. */
export function present(text, lang, id) {
  const def = getPresentation(lang, id);
  return def ? convertText(def, text) : null;
}

// The files that come with LangJack (js/presentations/); the user adds their own in the page
export const BUNDLED_PRESENTATIONS = ['myv_ipa.tsv', 'kpv_ipa.tsv', 'udm_ipa.tsv', 'apu_ipa.tsv'];

const fetchText = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
};

/**
 * Reads and registers the bundled presentations.
 * @param {(url: URL, file: string) => Promise<string>} [readText]  how to get a file's text (tests read from disk)
 * @returns {Promise<{ loaded: string[], errors: string[] }>}
 */
export async function loadBundledPresentations(readText = fetchText) {
  const res = { loaded: [], errors: [] };
  for (const file of BUNDLED_PRESENTATIONS) {
    try {
      const url = new URL(`../presentations/${file}`, import.meta.url);
      const def = parsePresentation(await readText(url, file), file);
      def.bundled = true;
      registerPresentation(def);
      res.loaded.push(`${def.lang}:${def.id}`);
    } catch (e) {
      res.errors.push(`${file}: ${e.message}`);
    }
  }
  return res;
}
