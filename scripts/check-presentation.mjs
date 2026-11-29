#!/usr/bin/env node
// Checks a presentation file (js/services/presentation.js): its examples, and what it does with combinations of letters.
//
//   node scripts/check-presentation.mjs js/presentations/myv_ipa.tsv
//        [--examples misc/myv_ipa_conversion.tsv]   rows "written form <TAB> wanted result": every one must come out as written
//        [--combos 2]                               run all 1- and 2-letter strings (--combos 3 adds the 3-letter ones)
//        [--letters абвг]                           combine these letters instead of the file's @alphabet
//        [--all]                                    print every combination, not only the flagged ones
//
// Flagged: a letter of the source script that no rule converted (a gap in the rules).
// Exit status 1 when an example fails; combinations only report.
import fs from 'node:fs';
import { parsePresentation, checkPresentation, testCombinations, convertText } from '../js/services/presentation.js';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
if (!file) {
  console.error('usage: node scripts/check-presentation.mjs <presentation.tsv> [--examples file] [--combos 2|3] [--letters ...] [--all]');
  process.exit(2);
}

let def;
try {
  def = parsePresentation(fs.readFileSync(file, 'utf8'), file);
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(2);
}
console.log(`${def.lang}/${def.id}: ${def.rules.length} rules, writes # ${def.field}`);
let failed = false;

const examples = opt('--examples');
if (examples) {
  const res = checkPresentation(def, fs.readFileSync(examples, 'utf8'));
  console.log(`examples (${examples}): ${res.ok}/${res.total} as wanted`);
  for (const f of res.failures) console.log(`  ✗ ${f.lit}   wanted ${f.expected}   got ${f.got}${f.note ? `   (${f.note})` : ''}`);
  failed = res.failures.length > 0;
}

const combos = opt('--combos');
if (combos) {
  const res = testCombinations(def, { letters: opt('--letters') || '', length: Number(combos) });
  console.log(`combinations of ${res.letters.length} letters (${res.letters.join('')}), up to length ${combos}: ${res.total} strings, ${res.flagged.length} flagged`);
  if (res.gaps.length) console.log(`letters no rule converts: ${res.gaps.join(' ')}`);
  const shown = args.includes('--all') ? res.rows : res.flagged;
  const cols = 6;
  for (let i = 0; i < shown.length; i += cols) {
    console.log('  ' + shown.slice(i, i + cols).map(r => `${r.word} → ${r.result}`.padEnd(18)).join(''));
  }
}
if (!examples && !combos) {
  console.log(convertText(def, args.slice(1).join(' ') || ''));
}
process.exit(failed ? 1 : 0);
