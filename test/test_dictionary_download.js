import assert from 'assert';
import fs from 'fs';
import { fetchBinaryResumable } from '../js/services/analyzer-service.js';
import { dictionaryService, FST_DICTIONARY_FILES } from '../js/services/dictionary-service.js';

// The three UralicNLP dictionary transducers are 13-72 MB. A connection that drops at 75-85% used to end the whole download;
// now what has arrived is kept and the rest is asked for with a Range request. All three files are fetched, one failing does
// not stop the others, and what loaded (or did not) is reported.
const real = new Uint8Array(await fs.promises.readFile(new URL('./fixtures/lemma-paradigm/gen.hfstol', import.meta.url)));
const realFetch = globalThis.fetch;

/** A fake server for one file: honours Range; the first `cuts` answers die after `cutAt` of the bytes. */
function serve(bytes, { cuts = 0, cutAt = 0.8, ranges = true, log = [] } = {}) {
  let served = 0;
  return async (url, options) => {
    const range = options && options.headers && options.headers.Range;
    log.push(range || 'GET');
    let from = 0;
    let status = 200;
    if (range && ranges) { from = +/bytes=(\d+)-/.exec(range)[1]; status = 206; }
    const slice = bytes.subarray(from);
    const cut = served++ < cuts;
    const headers = { 'Content-Length': String(slice.length) };
    let pulls = 0;
    const stream = new ReadableStream({
      // a chunk first, then (for a cut answer) the failure on the next read, as a real connection drop looks to the reader
      pull(controller) {
        if (!cut) { controller.enqueue(slice); controller.close(); return; }
        if (pulls++ === 0) controller.enqueue(slice.subarray(0, Math.floor(slice.length * cutAt)));
        else controller.error(new TypeError('network error'));
      }
    });
    return new Response(stream, { status, headers });
  };
}

try {
  // 1. the connection drops at 80%: the rest comes with a Range request, the bytes are the same
  let log = [];
  globalThis.fetch = serve(real, { cuts: 1, log });
  let progress = [];
  let out = await fetchBinaryResumable('https://example.test/a.hfstol', { retryDelayMs: 0, onProgress: (r, t, p) => progress.push(p) });
  assert.deepStrictEqual(new Uint8Array(out.buffer), real);
  assert.strictEqual(out.attempts, 2);
  assert(/^bytes=\d+-$/.test(log[1]), `the second request resumes: ${log.join(', ')}`);
  assert(+/bytes=(\d+)-/.exec(log[1])[1] === Math.floor(real.length * 0.8));
  assert.strictEqual(progress[progress.length - 1], 100);
  console.log('✓ a dropped connection is resumed with a Range request');

  // 2. dropped twice in a row: still resumes each time
  globalThis.fetch = serve(real, { cuts: 2, cutAt: 0.5 });
  out = await fetchBinaryResumable('https://example.test/a.hfstol', { retryDelayMs: 0 });
  assert.deepStrictEqual(new Uint8Array(out.buffer), real);
  assert.strictEqual(out.attempts, 3);
  console.log('✓ several drops in a row');

  // 3. a server that ignores Range sends the whole file again: the count starts over, the result is still right
  log = [];
  globalThis.fetch = serve(real, { cuts: 1, ranges: false, log });
  out = await fetchBinaryResumable('https://example.test/a.hfstol', { retryDelayMs: 0 });
  assert.deepStrictEqual(new Uint8Array(out.buffer), real);
  console.log('✓ a server without ranges: start again');

  // 4. it does not retry forever, and a missing file is not retried at all
  globalThis.fetch = serve(real, { cuts: 99 });
  await assert.rejects(() => fetchBinaryResumable('https://example.test/a.hfstol', { retryDelayMs: 0, retries: 2 }), /network error/);
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response('', { status: 404, statusText: 'Not Found' }); };
  await assert.rejects(() => fetchBinaryResumable('https://example.test/missing.hfstol', { retryDelayMs: 0 }), /HTTP 404/);
  assert.strictEqual(calls, 1, 'a 404 is final');
  console.log('✓ gives up after the retries; a 404 at once');

  // 5. all three dictionaries are downloaded; one that cannot be had is reported, the others are kept
  const seen = [];
  globalThis.fetch = async (url, options) => {
    const clean = String(url).replace(/[?&]_t=\d+$/, '');
    seen.push(clean);
    if (clean.endsWith('analyser-gt-norm.hfstol')) return new Response('', { status: 404, statusText: 'Not Found' });
    return serve(real)(url, options);
  };
  await dictionaryService.init();
  const before = dictionaryService.dictGenerators.length;
  const results = await dictionaryService.downloadAllDictionaries();
  assert.strictEqual(results.length, 3);
  assert(results[0].size === real.length && results[1].size === real.length, JSON.stringify(results));
  assert(/analyser-gt-norm/.test(results[2].error), results[2].error);
  for (const f of ['generator-gt-norm', 'analyser-gt-desc', 'analyser-gt-norm']) assert(seen.some((u) => u.includes(f)), `${f} was asked for`);
  assert(dictionaryService.dictGenerators.length >= 2);
  // a downloaded copy replaces the packaged one: it is not held twice
  assert(!dictionaryService.packagedHfst.has('models/dictionary-generator.hfstol'));
  assert(!dictionaryService.packagedHfst.has('models/dictionary-analyser.hfstol'));
  assert(dictionaryService.dictGenerators.length <= before, 'not more transducers than before: the new copies replaced the old');
  console.log('✓ all three dictionaries are asked for; a failing one is reported');

  // 6. the next start-up loads the downloaded copies, and says what it loaded
  globalThis.fetch = async () => new Response('', { status: 404, statusText: 'Not Found' });
  await dictionaryService.init();
  const lines = dictionaryService.dictStatusLines();
  assert(lines.some((l) => l.startsWith('✓') && l.includes('downloaded')), lines.join('\n'));
  assert(FST_DICTIONARY_FILES.length === 3);
  console.log('✓ start-up reports the loaded transducers');

  // 7. every mirror fails: an error naming the files, and the status shows nothing loaded as failed silently
  globalThis.fetch = async () => new Response('', { status: 503, statusText: 'Unavailable' });
  const fresh = new (dictionaryService.constructor)();
  await assert.rejects(() => fresh.downloadAllDictionaries(), /Failed to download the UralicNLP dictionaries.*generator-gt-norm/s);
  console.log('✓ nothing reachable: a clear error');
} finally {
  globalThis.fetch = realFetch;
}
