import { useEffect, useRef, useState } from 'react';
import { languages, translateText } from '../../shared/translation.mjs';
import { ErrorBox } from './ui';

export default function PostTranslation({ text, privateMessage = false }) {
  const [open, setOpen] = useState(privateMessage);
  const [from, setFrom] = useState('en');
  const [to, setTo] = useState(() => {
    const preferred = navigator.language?.split('-')[0];
    return languages.some(([code]) => code === preferred) && preferred !== 'en' ? preferred : 'hi';
  });
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  const controller = useRef(null);
  useEffect(() => { revision.current++; setResult(null); setError(''); setBusy(false); }, [text]);
  useEffect(() => () => { revision.current++; controller.current?.abort(); }, [text]);
  async function translate() {
    const request = ++revision.current;
    setBusy(true); setError(''); setResult(null);
    try {
      if (privateMessage) controller.current = new AbortController();
      const value = await translateText(text, from, to, fetch, { privateMessage, signal: controller.current?.signal });
      if (request === revision.current) setResult({ text: value, language: to });
    } catch (error) {
      if (request === revision.current) setError(error.name === 'TimeoutError' ? 'Translation timed out. Try again.' : error.message);
    } finally { if (request === revision.current) setBusy(false); }
  }
  return <div className="post-translation">
    {!privateMessage && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Close translation' : 'Translate'}</button>}
    {open && <div className="translation-panel">
      <div className="translation-controls">
        <label>Original language<select value={from} disabled={busy} onChange={event => { setFrom(event.target.value); setResult(null); }}>{languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
        <label>Translate to<select value={to} disabled={busy} onChange={event => { setTo(event.target.value); setResult(null); }}>{languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
        <button type="button" className="button secondary" disabled={busy || from === to} onClick={translate}>{busy ? 'Translating…' : privateMessage ? 'Send to MyMemory and translate' : 'Translate'}</button>
      </div>
      <small className="muted">{privateMessage ? <>Translating shares this message in plain text with MyMemory. <a href="https://mymemory.translated.net/terms-and-conditions" target="_blank" rel="noreferrer">MyMemory privacy terms</a>.</> : 'Free translation by MyMemory. Translating sends this post’s text to MyMemory. Language pairs and daily usage are limited.'}</small>
      <ErrorBox message={error} />
      <div aria-live="polite" aria-busy={busy}>{result && <><p className="translation-label">Machine translation · {languages.find(([code]) => code === result.language)?.[1]}</p><p className="post-text" lang={result.language} dir="auto">{result.text}</p><button type="button" className="text-button" onClick={() => setResult(null)}>Show original only</button></>}</div>
    </div>}
  </div>;
}
