/**
 * The tag reference in the footer: what the morphological tags of an analysis mean. The data is data/tag-definitions.json,
 * made by scripts/harvest-tags.mjs from the GiellaLT lexc files: for each language the chosen tags that reach the Constraint
 * Grammar feed, as [tag, description, group] or [tag, description, group, where the description came from].
 * The page shows one alphabetical list of tags, each with one definition and the languages that use it. This file merges,
 * sorts and filters; it touches no page.
 */

/** @returns {{tag: string, description: string, group: string, from: string}[]} */
export function entriesOf(languageData) {
  const rows = languageData && Array.isArray(languageData.tags) ? languageData.tags : [];
  return rows.map(([tag, description, group, from]) => ({
    tag: String(tag), description: String(description || ''), group: String(group || ''), from: String(from || '')
  }));
}

const lower = (s) => String(s || '').toLowerCase();
/** Two wordings that differ only in case, punctuation or spacing are the same wording. */
const wording = (s) => lower(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * One entry per tag, in alphabetical order (case ignored, digits first):
 *   tag, description (the wording most languages share; a language's own documentation before one borrowed from the glossary
 *   languages), from ('' when a language's own, else where it was borrowed from), languages: [{lang, description}] for every
 *   language that has the tag in its feed (description is that language's own wording, '' when it has none).
 */
export function mergeTags(data) {
  const order = Object.keys((data && data.languages) || {});
  const byTag = new Map();
  for (const lang of order) {
    for (const e of entriesOf(data.languages[lang])) {
      if (!byTag.has(e.tag)) byTag.set(e.tag, { tag: e.tag, languages: [], own: [], borrowed: [] });
      const m = byTag.get(e.tag);
      m.languages.push({ lang, description: e.description });
      if (e.description && !e.from) m.own.push({ lang, description: e.description });
      else if (e.description) m.borrowed.push({ description: e.description, from: e.from });
    }
  }
  const merged = [];
  for (const m of byTag.values()) {
    let description = '';
    let from = '';
    if (m.own.length) {
      const groups = new Map();
      for (const o of m.own) {
        const key = wording(o.description);
        if (!groups.has(key)) groups.set(key, { description: o.description, count: 0 });
        groups.get(key).count++;
      }
      // the most shared wording; on a tie the one met first (the language order of the data)
      description = [...groups.values()].reduce((best, g) => (g.count > best.count ? g : best)).description;
    } else if (m.borrowed.length) {
      ({ description, from } = m.borrowed[0]);
    }
    merged.push({ tag: m.tag, description, from, languages: m.languages });
  }
  return merged.sort((a, b) => a.tag.localeCompare(b.tag, 'en', { sensitivity: 'base', numeric: true }) || (a.tag < b.tag ? -1 : 1));
}

/**
 * Keeps the entries that match the query (in the tag, the definition or a language's wording; several words must all match),
 * that a language uses when `lang` is given, and, unless `showUndescribed`, only those that have a definition.
 */
export function filterMerged(entries, { query = '', lang = '', showUndescribed = false } = {}) {
  const words = lower(query).split(/\s+/).map(w => w.replace(/^\+/, '')).filter(Boolean);
  return entries.filter((e) => {
    if (!e.description && !showUndescribed) return false;
    if (lang && !e.languages.some(l => l.lang === lang)) return false;
    const hay = `${lower(e.tag)} ${lower(e.description)} ${e.languages.map(l => lower(l.description)).join(' ')}`;
    return words.every((w) => hay.includes(w));
  });
}

/** Where a definition was borrowed from, for the page: '' when it is the languages' own. */
export function sourceNote(entry) {
  if (!entry.from) return '';
  if (entry.from === 'pattern') return 'inflection-class tag: described from its name';
  return `defined in the ${entry.from} lexc only`;
}
