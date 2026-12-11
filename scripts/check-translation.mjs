import assert from 'node:assert/strict';
import { isAnnouncement, languages, splitTranslation, translateText } from '../shared/translation.mjs';
assert.ok(languages.length > 80);
for (const text of ['#announcement Hello', 'Hi #Announcement!', '📣#ANNOUNCEMENT']) assert.ok(isAnnouncement(text));
for (const text of ['#announcements', '#announcement_extra', 'word#announcement', '#announcementह']) assert.equal(isAnnouncement(text), false);
for (const text of ['word '.repeat(200), 'தமிழ்🙂'.repeat(140), 'a'.repeat(1000), 'first\nsecond']) {
  const chunks = splitTranslation(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every(chunk => new TextEncoder().encode(chunk).length <= 480));
}
let calls = 0;
const fakeFetch = async url => {
  calls++;
  assert.equal(new URL(url).searchParams.get('langpair'), 'en|hi');
  return { ok: true, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'नमस्ते' } }) };
};
assert.equal(await translateText('Hello', 'en', 'hi', fakeFetch), 'नमस्ते');
await translateText('Hello', 'en', 'hi', fakeFetch);
assert.equal(calls, 1);
await translateText('Hello', 'en', 'hi', fakeFetch, { privateMessage: true });
await translateText('Hello', 'en', 'hi', fakeFetch, { privateMessage: true });
assert.equal(calls, 3);
await translateText('x'.repeat(2000), 'en', 'hi', fakeFetch, { privateMessage: true });
await assert.rejects(translateText('x'.repeat(2001), 'en', 'hi', fakeFetch, { privateMessage: true }), /2,000/);
const canceled = new AbortController();
canceled.abort();
await assert.rejects(translateText('Canceled', 'en', 'hi', () => assert.fail('Aborted request sent'), {
  privateMessage: true, signal: canceled.signal,
}), { name: 'AbortError' });
assert.equal(await translateText('Hello', 'en', 'en', fakeFetch), 'Hello');
await assert.rejects(translateText('Hello', 'xx', 'hi', fakeFetch), /supported/);
await assert.rejects(translateText('a'.repeat(1001), 'en', 'hi', fakeFetch), /1,000/);
await assert.rejects(translateText('Quota', 'en', 'hi', async () => ({ ok: true, json: async () => ({ quotaFinished: true }) })), /limit/);
await assert.rejects(translateText('Failure', 'en', 'hi', async () => ({ ok: true, json: async () => ({ responseStatus: 403 }) })), /unavailable/);
console.log(`Translation checks passed (${languages.length} language choices).`);
