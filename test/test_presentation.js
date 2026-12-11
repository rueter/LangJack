import assert from 'node:assert';
import fs from 'node:fs';
import {
  parsePresentation, convertText, convertSentence, readingOf, checkPresentation, testCombinations, registerPresentation, clearPresentations, presentationsFor,
  present, loadBundledPresentations, PresentationError
} from '../js/services/presentation.js';
import { ConlluExporter } from '../js/services/conllu-exporter.js';
import { InterlinearExporter } from '../js/services/interlinear-exporter.js';
import { treebankService } from '../js/services/treebank-service.js';

const readFile = async (url) => fs.readFileSync(url, 'utf8');
const MYV = new URL('../js/presentations/myv_ipa.tsv', import.meta.url);
const EXAMPLES = new URL('../misc/myv_ipa_conversion.tsv', import.meta.url);

console.log('--- the bundled Erzya IPA presentation reproduces every example in misc/myv_ipa_conversion.tsv ---');
const myv = parsePresentation(fs.readFileSync(MYV, 'utf8'), 'myv_ipa.tsv');
assert.strictEqual(myv.lang, 'myv');
assert.strictEqual(myv.field, 'text_ipa');
{
  const res = checkPresentation(myv, fs.readFileSync(EXAMPLES, 'utf8'));
  assert.ok(res.total >= 33, `${res.total} examples`);
  assert.deepStrictEqual(res.failures, [], JSON.stringify(res.failures));
}
console.log('✓ examples');

console.log('--- combinations of letters (what the examples do not cover) ---');
{
  const res = testCombinations(myv, { length: 2 });
  assert.strictEqual(res.letters.length, 33, 'the @alphabet');
  assert.strictEqual(res.total, 33 + 33 * 33);
  // every letter is converted by some rule; a new gap would show here
  assert.deepStrictEqual(res.gaps, []);
  assert.deepStrictEqual(res.flagged, []);
  assert.strictEqual(convertText(myv, 'щупамс'), 'ʃtʲupams');
  // р before a palatalized dental is palatalized too (phonetic); before a plain one it is not; л is left out
  assert.strictEqual(convertText(myv, 'парсемс'), 'parʲsʲems');
  for (const d of 'дзснт') {
    assert.ok(convertText(myv, 'р' + d + 'е').startsWith('rʲ'), `р${d}е`);
    assert.ok(convertText(myv, 'р' + d + 'а').startsWith('r') && !convertText(myv, 'р' + d + 'а').startsWith('rʲ'), `р${d}а`);
  }
  assert.ok(convertText(myv, 'лсе').startsWith('l') && !convertText(myv, 'лсе').startsWith('lʲ'), 'л is not palatalized before a soft dental');
  // и after the hard ж ч ш is ɪ, after any other consonant i
  for (const c of 'жчш') assert.ok(convertText(myv, c + 'и').endsWith('ɪ'), `${c}и`);
  for (const c of 'бвгдзклмнпрстфхц') assert.ok(convertText(myv, c + 'и').endsWith('i'), `${c}и`);
  const out = (w) => convertText(myv, w);
  // every dental before я е ё ю и, or before ь, is palatalized; no other consonant is (the regular rule)
  for (const c of 'дзлнрстц') {
    for (const v of 'яеёюиь') assert.ok(out(c + v).includes('ʲ'), `${c}${v} → ${out(c + v)}`);
  }
  for (const c of 'бвгжкмпфхчшй') {
    for (const v of 'яеёюи') assert.ok(!out(c + v).includes('ʲ'), `${c}${v} → ${out(c + v)}`);
  }
  // an iotated vowel after a vowel is j + vowel; ы and the plain vowels never palatalize
  for (const a of 'аоуэы') for (const v of 'яеёюи') assert.ok(out(a + v).includes('j'), `${a}${v}`);
  for (const c of 'дзлнрстц') for (const v of 'аоуэы') assert.ok(!out(c + v).includes('ʲ'), `${c}${v}`);
  // three letters too, to the same effect, and nothing throws
  const three = testCombinations(myv, { length: 3, letters: 'аеклнтьв' });
  assert.strictEqual(three.total, 8 + 64 + 512);
  assert.deepStrictEqual(three.gaps, []);
}
console.log('✓ combinations');

console.log('--- homographs told apart by the chosen analysis (@when) ---');
{
  const raw = (lemma, hom, rest = 'V+Inf') => `${lemma}${hom ? `+${hom}` : ''}+${rest}`;
  const out = (w, r) => convertText(myv, w, r);
  assert.strictEqual(out('парсемс', raw('парсемс', 'Hom1')), 'parʲsʲems');
  assert.strictEqual(out('парсемс', raw('парсемс', 'Hom2')), 'parsʲems');
  assert.strictEqual(out('морсемс', raw('морсемс', 'Hom1')), 'morsʲems');
  assert.strictEqual(out('морсемс', raw('морсемс', 'Hom2')), 'morʲsʲems');
  // another form of the same verb follows its reading
  assert.strictEqual(out('парсесть', 'парсемс+Hom1+V+Ind+Prt1+ScPl3'), 'parʲsʲestʲ');
  assert.strictEqual(out('парсесть', 'парсемс+Hom2+V+Ind+Prt1+ScPl3'), 'parsʲestʲ');
  // no reading, or a reading without a Hom tag, or another lemma: the general (phonetic) rule
  assert.strictEqual(out('парсемс', null), 'parʲsʲems');
  assert.strictEqual(out('парсемс', raw('парсемс', null)), 'parʲsʲems');
  assert.strictEqual(out('морсемс', null), 'morʲsʲems');
  for (const [lemma, hom1, hom2] of [['арсемс', 'arʲsʲems', 'arsʲems'], ['карсемс', 'karʲsʲems', 'karsʲems'], ['марсемс', 'marʲsʲems', 'marsʲems']]) {
    assert.strictEqual(out(lemma, raw(lemma, 'Hom1')), hom1, `${lemma} +Hom1`);
    assert.strictEqual(out(lemma, raw(lemma, 'Hom2')), hom2, `${lemma} +Hom2`);
    assert.strictEqual(out(lemma, raw(lemma, null)), hom1, `${lemma} without a Hom tag`);
  }
  assert.strictEqual(out('барсемс', raw('барсемс', 'Hom2')), 'barʲsʲems', 'only the listed lemmas');
  // a sentence: each token with the analysis chosen for it, whatever lies between stays
  const tok = (form, rawReading) => ({ form, selectedReading: rawReading ? { raw: rawReading } : null });
  const toks = [tok('Парсемс', 'парсемс+Hom2+V+Inf'), tok('морсемс', 'морсемс+Hom1+V+Inf'), tok(',', null), tok('парсемс', 'парсемс+Hom1+V+Inf')];
  assert.strictEqual(convertSentence(myv, 'Парсемс морсемс, парсемс', toks), 'parsʲems morsʲems, parʲsʲems');
  assert.strictEqual(convertSentence(myv, 'Парсемс морсемс', []), 'parʲsʲems morʲsʲems');
  assert.strictEqual(readingOf({ customReading: { raw: 'a+N' }, selectedReading: { raw: 'b+N' } }), 'a+N', 'a custom reading wins');
  assert.strictEqual(readingOf({}), null);
  // errors in @when
  assert.throws(() => parsePresentation('@lang\tzz\n@id\tx\n@when\t(\na\tb', 'f.tsv'), /line 3: @when is not a valid regular expression/);
  // a toy: the condition ends at a bare @when
  const toy = parsePresentation('@lang\tzz\n@id\tx\n@when\t^b\\+\na\tA\n@when\na\tz', 'f.tsv');
  assert.strictEqual(convertText(toy, 'aa', 'b+N'), 'AA');
  assert.strictEqual(convertText(toy, 'aa', 'c+N'), 'zz');
  assert.strictEqual(convertText(toy, 'aa', null), 'zz');
}
console.log('✓ @when');

console.log('--- a text: words converted, everything else kept ---');
assert.strictEqual(convertText(myv, 'Кудо, велесэ!'), 'kudo, velʲese!');
assert.strictEqual(convertText(myv, 'ВЕЛЕСЭ   pel 12'), 'velʲese   pel 12', 'capitals lower-cased; other scripts and digits stay');
assert.strictEqual(convertText(myv, 'кудо́'), 'kudo', 'stress mark dropped');
assert.strictEqual(convertText(myv, ''), '');
console.log('✓ text');

console.log('--- the bundled Komi-Zyrian IPA presentation reproduces every example in misc/kpv_ipa_conversion.tsv ---');
const kpv = parsePresentation(fs.readFileSync(new URL('../js/presentations/kpv_ipa.tsv', import.meta.url), 'utf8'), 'kpv_ipa.tsv');
{
  assert.strictEqual(kpv.lang, 'kpv');
  assert.strictEqual(kpv.field, 'text_ipa');
  const res = checkPresentation(kpv, fs.readFileSync(new URL('../misc/kpv_ipa_conversion.tsv', import.meta.url), 'utf8'));
  assert.ok(res.total >= 100, `the examples were read (${res.total})`);
  assert.deepStrictEqual(res.failures, [], `Komi examples that fail: ${res.failures.map(f => `${f.lit} ${f.expected} ≠ ${f.got}`).join('; ')}`);
  const combos = testCombinations(kpv, { length: 2 });
  assert.deepStrictEqual(combos.gaps, [], `a letter no Komi rule converts: ${combos.gaps.join(' ')}`);
  const out = (w) => convertText(kpv, w);
  assert.strictEqual(out('Ӧӧ'), 'ɘː', 'a doubled vowel is long');
  assert.strictEqual(out('кудз'), 'kud͡ʑ');
  assert.strictEqual(out('Государство, ёна!'), 'gosudarstvo, jona!', 'capitals and punctuation');
  assert.strictEqual(out('ӧтик'), 'ɘcik', 'т before и is palatal');
  assert.strictEqual(out('ті'), 'ti', 'і palatalizes nothing');
  assert.strictEqual(out('дя'), 'ɟa', 'дя -> ɟa');
  assert.strictEqual(out('нянь'), 'ɲaɲ');
}
console.log('✓ Komi-Zyrian examples');

console.log('--- the bundled Udmurt IPA presentation reproduces every example in misc/udm_ipa_conversion.tsv ---');
const udm = parsePresentation(fs.readFileSync(new URL('../js/presentations/udm_ipa.tsv', import.meta.url), 'utf8'), 'udm_ipa.tsv');
{
  assert.strictEqual(udm.lang, 'udm');
  assert.strictEqual(udm.field, 'text_ipa');
  const res = checkPresentation(udm, fs.readFileSync(new URL('../misc/udm_ipa_conversion.tsv', import.meta.url), 'utf8'));
  assert.ok(res.total >= 40, `the examples were read (${res.total})`);
  assert.deepStrictEqual(res.failures, [], `Udmurt examples that fail: ${res.failures.map(f => `${f.lit} ${f.expected} ≠ ${f.got}`).join('; ')}`);
  const combos = testCombinations(udm, { length: 2 });
  assert.deepStrictEqual(combos.gaps, [], `a letter no Udmurt rule converts: ${combos.gaps.join(' ')}`);
  const out = (w) => convertText(udm, w);
  assert.strictEqual(out('Финляндия'), 'finʎanɟija', 'н is plain before a soft д');
  assert.strictEqual(out('куинь, куиз, куала'), 'kʷiɲ, kuiz, kʷala', 'ку is kʷ only in the куин- and куа- words');
  assert.strictEqual(out('дӥнь тӥ'), 'diɲ ti', 'ӥ is i');
  assert.strictEqual(out('бё кё'), 'bʲo kʲo', 'any other consonant is palatalized before ё, as in Komi');
  assert.strictEqual(out('дунне'), 'duɲːe', 'a doubled н before е is soft and long');
}
console.log('✓ Udmurt examples');

console.log('--- the bundled Apurinã IPA presentation ---');
const apu = parsePresentation(fs.readFileSync(new URL('../js/presentations/apu_ipa.tsv', import.meta.url), 'utf8'), 'apu_ipa.tsv');
{
  assert.strictEqual(apu.lang, 'apu');
  assert.strictEqual(apu.field, 'text_ipa');
  const res = checkPresentation(apu, fs.readFileSync(new URL('../misc/apu_ipa_conversion.tsv', import.meta.url), 'utf8'));
  assert.ok(res.total >= 15, `the examples were read (${res.total})`);
  assert.deepStrictEqual(res.failures, [], `Apurinã examples that fail: ${res.failures.map(f => `${f.lit} ${f.expected} ≠ ${f.got}`).join('; ')}`);
  const out = (w) => convertText(apu, w);
  assert.strictEqual(out('aryãryãte'), 'aɾɨãɾɨãte', 'r is ɾ, y is ɨ');
  assert.strictEqual(out('asỹka'), 'asɨ̃ka', 'ỹ is ɨ̃');
  assert.strictEqual(out('nhixerẽka'), 'ɲiʃeɾẽka', 'nh is ɲ, x is ʃ');
  assert.strictEqual(out('atha ãthe'), 'aca ãce', 'th is c');
  assert.strictEqual(out('awãatxi'), 'aɰãːt͡ʃi', 'w is ɰ, tx is t͡ʃ, ãa is ãː');
  assert.strictEqual(out('Awãaĩ'), 'aɰãaĩ', 'the compound is the exception (ãa not long), w is ɰ');
  assert.strictEqual(out('ãawy'), 'ãːɰɨ', 'w is ɰ');
  assert.strictEqual(out('paama nỹãkuuna'), 'paːma nɨ̃ãkuːna', 'aa is aː, uu is uː');
  assert.strictEqual(out('ii oo yy ãã ĩĩ ỹỹ ũu paãri'), 'iː oː ɨː ãː ĩː ɨ̃ː ũː paãɾi', 'every doubled vowel is long; a nasal + the oral vowel too, the other way round not');
  assert.strictEqual(out('pa\u0303anaru asy\u0303ka'), 'pãːnaɾu asɨ̃ka', 'a letter + combining tilde is read as the precomposed vowel');
  assert.strictEqual(out('-aãtanery').startsWith('aãta'), true, 'the hyphen of a suffix writes nothing');
  // i: j between two vowels and word-initially before a vowel; i between consonants; aiku has three syllables (a.i.ku).
  // ia, aia, aːia, pik are patterns for the contexts, not Apurinã words
  assert.strictEqual(out('aiku'), 'aiku', 'aiku has three syllables: its i is a vowel, not j');
  assert.strictEqual(out('ia'), 'ja', 'word-initial i before a vowel is j');
  assert.strictEqual(out('aia'), 'aja', 'i between vowels is j');
  assert.strictEqual(out('aːia'), 'aːja', 'a long vowel before it makes no difference');
  assert.strictEqual(out('pik'), 'pik', 'i between consonants is i');
  assert.strictEqual(out('ĩa aĩa'), 'ĩa aĩa', 'the nasal ĩ is not touched');
}
// @word: a word-level exception list, applied before the rules and left alone by them
{
  const src = '@lang\txx\n@id\tipa\n@class\tV\tai\n@word\tsia\tsi.a\tthe i is a vowel here\n@word\tKaia\tka.ia\tgiven in capitals\nfrom\tto\tleft\tright\ni\tj\t#\t{V}\ni\tj\t{V}\t{V}\n';
  const def = parsePresentation(src, 'xx_ipa.tsv');
  assert.strictEqual(def.words.size, 2);
  assert.strictEqual(convertText(def, 'sia'), 'si.a', 'the exception is given as listed, the rules do not touch it');
  assert.strictEqual(convertText(def, 'Sia, SIA'), 'si.a, si.a', 'compared in lower case, like the rules');
  assert.strictEqual(convertText(def, 'kaia'), 'ka.ia', 'a listed key written with capitals still matches');
  assert.strictEqual(convertText(def, 'aia'), 'aja', 'a word not in the list goes through the rules');
  assert.strictEqual(convertText(def, 'siaa'), 'siaa', 'whole words only: a longer word is not the exception, it goes through the rules');
  assert.throws(() => parsePresentation('@lang\txx\n@id\tipa\n@word\tsia\n', 'x'), /@word needs the written form and its result/);
  assert.throws(() => parsePresentation('@lang\txx\n@id\tipa\n@word\tsia\ta\n@word\tSIA\tb\n', 'x'), /listed twice/);
  // the exceptions are also checked by the examples table, like any rule
  const res = checkPresentation(def, 'lit\tipa\nsia\tsi.a\naia\taja\n');
  assert.deepStrictEqual(res.failures, []);
}
{
  // aiku is listed in the Apurinã file as the model of an exception, and says what the rules say
  assert.strictEqual(apu.words.get('aiku'), 'aiku');
  assert.strictEqual(convertText(apu, 'Aiku'), 'aiku');
}
console.log('✓ Apurinã');

console.log('--- bundled loading and the registry ---');
clearPresentations();
{
  const res = await loadBundledPresentations(readFile);
  assert.deepStrictEqual(res, { loaded: ['myv:ipa', 'kpv:ipa', 'udm:ipa', 'apu:ipa'], errors: [] });
  assert.deepStrictEqual(presentationsFor('myv').map(d => d.id), ['ipa']);
  assert.deepStrictEqual(presentationsFor('kpv').map(d => d.id), ['ipa']);
  assert.strictEqual(present('Ті эстэн нин', 'kpv', 'ipa'), 'ti esten ɲin');
  assert.strictEqual(present('ашо', 'myv', 'ipa'), 'aʃo');
  assert.strictEqual(present('ашо', 'mdf', 'ipa'), null, 'another language has none');
  assert.strictEqual(present('ашо', 'myv', 'fut'), null);
}
console.log('✓ registry');

console.log('--- a presentation written for another language (the format is data, not code) ---');
const toy = [
  '; toy: x = ks, only at the start; q is deleted before a vowel; v is w after a consonant',
  '@lang\txyz', '@id\tfut', '@label\tTranscription', '@class\tV\taeiou', '@letters\tA-Za-z',
  'from\tto\tleft\tright\tnote',
  'x\tks\t#\t\tword-initial only',
  'q\t\t\t{V}\tdeleted before a vowel',
  'v\tw\t!{V}\t\tafter anything but a vowel',
  'ee\tē'
].join('\n');
{
  const def = parsePresentation(toy, 'toy.tsv');
  assert.strictEqual(def.field, 'text_fut', 'the field defaults to text_<id>');
  assert.strictEqual(convertText(def, 'xax qa qb'), 'ksax a qb');
  assert.strictEqual(convertText(def, 'Avo vav'), 'avo wav', 'v after a vowel stays, v at the start or after a consonant -> w; and "Avo": v after a');
  assert.strictEqual(convertText(def, 'See'), 'sē');
  registerPresentation(def);
  assert.strictEqual(present('xa', 'xyz', 'fut'), 'ksa');
  assert.deepStrictEqual(presentationsFor('xyz').map(d => d.id), ['fut']);
}
console.log('✓ toy presentation');

console.log('--- mistakes in a file are reported with the line ---');
assert.throws(() => parsePresentation('@id\tx\nа\tb', 'f.tsv'), /f\.tsv: no @lang/);
assert.throws(() => parsePresentation('@lang\tzz\n@id\tx\n@bogus\t1', 'f.tsv'), /line 3: unknown directive @bogus/);
assert.throws(() => parsePresentation('@lang\tzz\n@id\tx\na\tb\t{NOPE}', 'f.tsv'), /line 3: class \{NOPE\} is not defined/);
assert.throws(() => parsePresentation('@lang\tzz\n@id\tx\na\tb\t(unclosed', 'f.tsv'), (e) => e instanceof PresentationError && /line 3/.test(e.message));
assert.throws(() => parsePresentation('@lang\tzz\n@id\tbad id', 'f.tsv'), /@id/);
console.log('✓ errors');

console.log('--- CoNLL-U: # text_ipa straight after # text, before the translations and the comment ---');
clearPresentations();
await loadBundledPresentations(readFile);
const tok = (id, form) => ({ id, form, lemma: form, upos: 'NOUN', selectedReading: { lemma: form, raw: `${form}+N+Sg+Nom` } });
const sent = { sent_id: 1, text: 'Кудо велесэ.', tokens: [tok(1, 'Кудо'), tok(2, 'велесэ'), tok(3, '.')] };
const tr = [{ lang: 'eng', text: 'a house in the village' }];
{
  const out = ConlluExporter.export([sent], tr, null, 'note', { presentations: ['ipa'], lang: 'myv' });
  assert.deepStrictEqual(out.split('\n').slice(0, 5), [
    '# sent_id = 1', '# text = Кудо велесэ.', '# text_ipa = kudo velʲese.', '# text_eng = a house in the village', '# comment = note'
  ]);
  assert.ok(!ConlluExporter.export([sent], tr, null, '').includes('text_ipa'), 'off unless asked');
  assert.ok(!ConlluExporter.export([sent], tr, null, '', { presentations: ['ipa'], lang: 'fin' }).includes('text_ipa'), 'only for a language that has it');
  assert.ok(ConlluExporter.export([{ ...sent, lang: 'myv' }], tr, null, '', { presentations: ['ipa'], lang: 'fin' }).includes('# text_ipa'), "the sentence's own language wins");
}
{
  // Komi-Zyrian goes through the same exporters: the language picks the presentation
  const ksent = { sent_id: 2, text: 'Ті эстэн нин.', tokens: [tok(1, 'Ті'), tok(2, 'эстэн'), tok(3, 'нин'), tok(4, '.')] };
  const out = ConlluExporter.export([ksent], [], null, '', { presentations: ['ipa'], lang: 'kpv' });
  assert.deepStrictEqual(out.split('\n').slice(0, 3), ['# sent_id = 2', '# text = Ті эстэн нин.', '# text_ipa = ti esten ɲin.']);
  const plain = InterlinearExporter.exportPlainText([ksent], [], { presentations: ['ipa'], lang: 'kpv' });
  assert.ok(plain.split('\n')[1].endsWith('ti esten ɲin.'), plain.split('\n').slice(0, 2).join('\n'));
}
console.log('✓ conllu');

console.log('--- interlinear: a line under the original and one under the word forms ---');
{
  const plain = InterlinearExporter.exportPlainText([sent], tr, { presentations: ['ipa'], lang: 'myv' });
  const lines = plain.split('\n');
  assert.ok(lines[0].startsWith('a. Original:') && lines[1].startsWith('   IPA:') && lines[1].endsWith('kudo velʲese.'), lines.slice(0, 3).join('\n'));
  assert.ok(lines[2].startsWith('b. Word form:') && lines[3].startsWith('   IPA:') && lines[3].endsWith('kudo\tvelʲese\t.'), lines.join('\n'));
  assert.ok(!InterlinearExporter.exportPlainText([sent], tr).includes('IPA'));
  const html = InterlinearExporter.exportHTML([sent], tr, { presentations: ['ipa'], lang: 'myv' });
  assert.ok(html.includes('(a) IPA:') && html.includes('velʲese') && html.includes('(b) IPA:'));
}
console.log('✓ interlinear');

console.log('--- saved treebanks carry it for the language they were saved in ---');
{
  treebankService.exportOptions = { presentations: ['ipa'] };
  const tb = await treebankService.saveSentence(sent, tr, 'myv', 'all');
  assert.ok(treebankService.generateSingleConllu(tb).includes('# text_ipa = kudo velʲese.'));
  assert.ok(treebankService.generateCombinedConllu().includes('# text_ipa = kudo velʲese.'));
  const fin = await treebankService.saveSentence(sent, tr, 'fin', 'all');
  assert.ok(!treebankService.generateSingleConllu(fin).includes('text_ipa'), 'a Finnish treebank gets none');
  treebankService.exportOptions = {};
  assert.ok(!treebankService.generateCombinedConllu().includes('text_ipa'));
  await treebankService.clearAccumulatedFile();
}
console.log('✓ treebank');

console.log('🎉 PRESENTATION TESTS PASSED 🎉');
process.exit(0);
