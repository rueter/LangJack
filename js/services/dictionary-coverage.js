/**
 * Dictionary coverage: how many entries a language pair has in each direction in the UralicNLP dictionary transducers
 * (data/dictionary-coverage.json, built by scripts/harvest-dictionary-coverage.mjs). The dictionary should hold each pair both
 * ways, but a few pairs are thin in one direction (fin -> liv has 75 entries, liv -> fin 21,697), and that is worth seeing when
 * you work with the reverse direction. Pure functions, no DOM.
 *
 * data: { meta: { files: [{ file, ... }] }, languages: { code: { src, tgt } }, pairs: [[source, target, entries, [file indexes]]] }
 */

/** A pair this much thinner than its reverse (or missing) is marked. */
export const THIN_RATIO = 0.8;

const entryOf = (data, source, target) => (data && data.pairs ? data.pairs.find((p) => p[0] === source && p[1] === target) : null) || null;

/** { entries, files: [fst file names] } of source -> target; entries 0 when the pair does not exist. */
export function pairEntries(data, source, target) {
  const p = entryOf(data, source, target);
  if (!p) return { entries: 0, files: [] };
  return { entries: p[2], files: p[3].map((i) => data.meta.files[i].file) };
}

/** Languages that can be looked up (they are a source somewhere), the best covered first. */
export function sourceLanguages(data) {
  return Object.entries((data && data.languages) || {})
    .filter(([, v]) => v.src > 0)
    .sort((a, b) => b[1].src - a[1].src || (a[0] < b[0] ? -1 : 1))
    .map(([code]) => code);
}

/**
 * Every target of a source language, with both directions side by side:
 * [{ target, forward, reverse, forwardFiles, reverseFiles, thin }], the biggest forward count first.
 * `target` lists also the languages that only have the pair the other way (forward 0).
 * `thin`: the forward direction is under THIN_RATIO of the reverse one (or empty while the reverse is not).
 */
export function pairsFrom(data, source) {
  const targets = new Set();
  for (const p of (data && data.pairs) || []) {
    if (p[0] === source) targets.add(p[1]);
    if (p[1] === source) targets.add(p[0]);
  }
  const rows = [...targets].map((target) => {
    const f = pairEntries(data, source, target);
    const r = pairEntries(data, target, source);
    return {
      target,
      forward: f.entries,
      reverse: r.entries,
      forwardFiles: f.files,
      reverseFiles: r.files,
      thin: r.entries > 0 && f.entries < r.entries * THIN_RATIO
    };
  });
  return rows.sort((a, b) => b.forward - a.forward || b.reverse - a.reverse || (a.target < b.target ? -1 : 1));
}

/**
 * The one line for the pair the user is working with:
 * "myv → fin: 17,815 entries · reverse fin → myv: 18,529" (+ a note when one direction is thin).
 * target 'all' (no target chosen) has no pair: returns ''.
 */
export function describePair(data, source, target, fmt = (n) => n.toLocaleString('en-US')) {
  if (!source || !target || target === 'all') return '';
  const f = pairEntries(data, source, target).entries;
  const r = pairEntries(data, target, source).entries;
  let line = `${source} → ${target}: ${fmt(f)} entries · reverse ${target} → ${source}: ${fmt(r)}`;
  if (f === 0 && r === 0) line = `${source} → ${target}: no entries in either direction`;
  else if (r > 0 && f < r * THIN_RATIO) line += ' (this direction is much thinner than the reverse)';
  else if (f > 0 && r < f * THIN_RATIO) line += ' (the reverse is much thinner)';
  return line;
}

/** True when a loadable file that holds this pair is loaded now; `loadedFiles` is a Set of fst file names. */
export function isLoaded(files, loadedFiles) {
  return files.some((f) => loadedFiles.has(f));
}
