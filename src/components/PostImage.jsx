import { usePrivateImage } from '../usePrivateImage';

export default function PostImage({ path }) {
  const { url, error } = usePrivateImage('blogdex-images', path);
  if (!path) return null;
  return url ? <a href={url} target="_blank" rel="noopener noreferrer"><img className="post-image" src={url} alt="Image attached to this post" loading="lazy" /></a>
    : <p className="muted" role={error ? 'alert' : undefined}>{error || 'Loading image...'}</p>;
}
