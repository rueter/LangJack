#!/usr/bin/env node
// Converts text with a presentation file (js/services/presentation.js), e.g. Komi-Zyrian or Erzya Cyrillic to IPA.
//
//   node scripts/convert-presentation.mjs js/presentations/kpv_ipa.tsv "Ті эстэн нин"     text as arguments
//   echo "Ті эстэн нин" | node scripts/convert-presentation.mjs js/presentations/kpv_ipa.tsv    text from stdin
//   node scripts/convert-presentation.mjs js/presentations/kpv_ipa.tsv < in.txt > out.txt      a file, line by line
//        [--reading "морсемс+Hom1+V+Inf"]   the analysis chosen for the word, for @when rules (single words only)
//        [--tsv]                            print "text<TAB>result" per line instead of the result alone
//
// To use it elsewhere, copy this file, js/services/presentation.js and the .tsv, and change the import below.
import fs from 'node:fs';
import { parsePresentation, convertText } from '../js/services/presentation.js';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? null; };
const reading = option('--reading');
const tsv = flag('--tsv');
const file = args.shift();
if (!file) {
  console.error('usage: node scripts/convert-presentation.mjs <presentation.tsv> [text ...] [--reading RAW] [--tsv]\n       (with no text, lines are read from stdin)');
  process.exit(2);
}

let def;
try {
  def = parsePresentation(fs.readFileSync(file, 'utf8'), file);
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exit(2);
}

const convertLine = (line) => {
  const out = convertText(def, line, reading);
  console.log(tsv ? `${line}\t${out}` : out);
};

if (args.length) {
  args.forEach(convertLine);
} else {
  const input = fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  input.split(/\r?\n/).forEach(convertLine);
}
