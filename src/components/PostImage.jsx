import { useEffect, useState } from 'react';
import { check, friendlyError, supabase } from '../lib';

export default function PostImage({ path }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setUrl(''); setError('');
    supabase.storage.from('blogdex-images').createSignedUrl(path, 3600).then(result => {
      const data = check(result);
      if (!cancelled) setUrl(data.signedUrl);
    }).catch(error => { if (!cancelled) setError(friendlyError(error)); });
    return () => { cancelled = true; };
  }, [path]);
  if (!path) return null;
  return url ? <a href={url} target="_blank" rel="noopener noreferrer"><img className="post-image" src={url} alt="Image attached to this post" loading="lazy" /></a> : <p className="muted" role={error ? 'alert' : undefined}>{error || 'Loading image…'}</p>;
}
