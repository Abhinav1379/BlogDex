import { useEffect, useState } from 'react';
import { check, friendlyError, supabase } from './lib';

export function usePrivateImage(bucket, path) {
  const [asset, setAsset] = useState(null);
  useEffect(() => {
    if (!path) return;
    let active = true;
    let url;
    const controller = new AbortController();
    supabase.storage.from(bucket).download(path, {}, { signal: controller.signal, cache: 'no-store' }).then(result => {
      const blob = check(result);
      if (!active) return;
      url = URL.createObjectURL(blob);
      setAsset({ path, url });
    }).catch(error => { if (active) setAsset({ path, error: friendlyError(error) }); });
    return () => { active = false; controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [bucket, path]);
  return path && asset?.path === path ? asset : {};
}
