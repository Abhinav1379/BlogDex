export const languages = Object.entries({
  af: 'Afrikaans', sq: 'Albanian', am: 'Amharic', ar: 'Arabic', hy: 'Armenian', az: 'Azerbaijani',
  eu: 'Basque', be: 'Belarusian', bn: 'Bengali', bs: 'Bosnian', bg: 'Bulgarian', my: 'Burmese',
  ca: 'Catalan', 'zh-CN': 'Chinese (Simplified)', 'zh-TW': 'Chinese (Traditional)', hr: 'Croatian',
  cs: 'Czech', da: 'Danish', nl: 'Dutch', en: 'English', eo: 'Esperanto', et: 'Estonian',
  fi: 'Finnish', fr: 'French', gl: 'Galician', ka: 'Georgian', de: 'German', el: 'Greek',
  gu: 'Gujarati', ht: 'Haitian Creole', ha: 'Hausa', he: 'Hebrew', hi: 'Hindi', hu: 'Hungarian',
  is: 'Icelandic', ig: 'Igbo', id: 'Indonesian', ga: 'Irish', it: 'Italian', ja: 'Japanese',
  jv: 'Javanese', kn: 'Kannada', kk: 'Kazakh', km: 'Khmer', ko: 'Korean', ku: 'Kurdish',
  ky: 'Kyrgyz', lo: 'Lao', lv: 'Latvian', lt: 'Lithuanian', mk: 'Macedonian', ms: 'Malay',
  ml: 'Malayalam', mt: 'Maltese', mr: 'Marathi', mn: 'Mongolian', ne: 'Nepali', no: 'Norwegian',
  ps: 'Pashto', fa: 'Persian', pl: 'Polish', pt: 'Portuguese', pa: 'Punjabi', ro: 'Romanian',
  ru: 'Russian', sr: 'Serbian', si: 'Sinhala', sk: 'Slovak', sl: 'Slovenian', so: 'Somali',
  es: 'Spanish', sw: 'Swahili', sv: 'Swedish', tl: 'Tagalog', tg: 'Tajik', ta: 'Tamil',
  te: 'Telugu', th: 'Thai', tr: 'Turkish', uk: 'Ukrainian', ur: 'Urdu', uz: 'Uzbek',
  vi: 'Vietnamese', cy: 'Welsh', yi: 'Yiddish', yo: 'Yoruba', zu: 'Zulu',
}).sort((a, b) => a[1].localeCompare(b[1]));

const codes = new Set(languages.map(([code]) => code));
export function isAnnouncement(text) {
  return /(?:^|[^\p{L}\p{N}_])#announcement(?![\p{L}\p{N}_])/iu.test(text);
}

export function splitTranslation(text) {
  const chunks = [];
  let chunk = '';
  const encoder = new TextEncoder();
  for (const token of text.match(/\s+|\S+/gu) || []) {
    if (encoder.encode(chunk + token).length <= 480) { chunk += token; continue; }
    if (chunk) { chunks.push(chunk); chunk = ''; }
    for (const character of token) {
      if (encoder.encode(chunk + character).length > 480) { chunks.push(chunk); chunk = ''; }
      chunk += character;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

// shortcut: cache lasts for this tab only, use persistent caching if translation traffic grows.
const cache = new Map();
export async function translateText(text, from, to, fetcher = fetch, { privateMessage = false, signal } = {}) {
  if (!codes.has(from) || !codes.has(to)) throw new Error('Choose a supported source and target language.');
  if (!text.trim() || [...text].length > (privateMessage ? 2000 : 1000)) {
    throw new Error(privateMessage ? 'Translation supports messages up to 2,000 characters.' : 'Translation supports posts up to 1,000 characters.');
  }
  if (from === to) return text;
  const key = JSON.stringify([text, from, to]);
  if (!privateMessage && cache.has(key)) return cache.get(key);
  const translated = [];
  for (const chunk of splitTranslation(text)) {
    signal?.throwIfAborted();
    if (!chunk.trim()) { translated.push(chunk); continue; }
    const query = new URLSearchParams({ q: chunk, langpair: `${from}|${to}` });
    const timeout = AbortSignal.timeout(15000);
    const response = await fetcher(`https://api.mymemory.translated.net/get?${query}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, referrerPolicy: 'no-referrer',
    });
    if (!response.ok) throw new Error(response.status === 429 ? 'Free translation limit reached. Try again later.' : 'Translation service is unavailable. Try again later.');
    const data = await response.json();
    if (data.quotaFinished || Number(data.responseStatus) === 429) throw new Error('Free translation limit reached. Try again tomorrow.');
    if (Number(data.responseStatus) !== 200 || typeof data.responseData?.translatedText !== 'string')
      throw new Error('This language pair is unavailable, or the free service is busy. Try another language later.');
    translated.push(data.responseData.translatedText);
  }
  const result = translated.join(' ');
  if (!privateMessage) {
    if (cache.size >= 200) cache.delete(cache.keys().next().value);
    cache.set(key, result);
  }
  return result;
}
