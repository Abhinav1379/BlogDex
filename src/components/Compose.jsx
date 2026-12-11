import { useState } from 'react';
import { Avatar, ErrorBox, Icon, Modal } from './ui';
import { check, friendlyError, supabase } from '../lib';
import { useApp } from '../context';
import { imageTypes, validateImage } from '../../shared/images.mjs';
import PostImage from './PostImage';
import { contentLabels, ContentFields, readFields } from './CampusContent';

export default function Compose({ onClose, post = null, preset = 'post', related = null }) {
  const { profile, refresh, notify } = useApp();
  const [body, setBody] = useState(post?.body || '');
  const type = post?.entry_type || preset;
  const fixedAudience = ['challenge','submission'].includes(type) ? 'all' : type === 'utility' ? 'campus' : null;
  const [audience, setAudience] = useState(post?.audience || fixedAudience || 'campus');
  const limit = type === 'blog' ? 20000 : type === 'submission' ? 10000 : 1000;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [image, setImage] = useState(null);
  const [removeImage, setRemoveImage] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget, event.nativeEvent.submitter);
    let uploadedPath = null;
    let savedPost = false;
    try {
      const text = body.trim();
      if (!text) throw new Error('Write something to post.');
      if ([...text].length > limit) throw new Error(`This post can contain up to ${limit.toLocaleString()} characters.`);
      const extra = readFields(type, form, post, related);
      let imagePath = removeImage ? null : post?.image_path || null;
      if (image) {
        const extension = validateImage(image);
        uploadedPath = `${profile.id}/${crypto.randomUUID()}.${extension}`;
        check(await supabase.storage.from('blogdex-images').upload(uploadedPath, image, { contentType: image.type, upsert: false }));
        imagePath = uploadedPath;
      }
      if (!post) {
        // No .select() here: asking for the new row back is rejected by the posts read policy.
        check(await supabase.from('blogdex_posts').insert({ author_id: profile.id, body: text, image_path: imagePath, audience, entry_type: type, ...extra }));
      } else {
        // Match the version we loaded so a concurrent edit is never silently overwritten.
        let query = supabase.from('blogdex_posts').update({ body: text, image_path: imagePath, audience, ...extra }).eq('id', post.id).eq('author_id', profile.id).eq('body', post.body).eq('audience', post.audience);
        query = post.updated_at ? query.eq('updated_at', post.updated_at) : query.is('updated_at', null);
        const saved = check(await query.select('id'));
        if (!saved.length) throw new Error('Could not save. The post may have changed in another window, or your account may be restricted. Refresh and try again.');
      }
      savedPost = true;
      if (post?.image_path && post.image_path !== imagePath) await supabase.storage.from('blogdex-images').remove([post.image_path]);
      refresh(); notify(post ? 'Post updated.' : 'Your thought is out there.'); onClose();
    } catch (error) {
      if (uploadedPath && !savedPost) await supabase.storage.from('blogdex-images').remove([uploadedPath]);
      setError(friendlyError(error));
    }
    finally { setBusy(false); }
  }
  const length = [...body].length;
  return <Modal title={post ? 'Edit your post' : `New ${contentLabels[type] || 'post'}`} onClose={() => { if (!busy) onClose(); }} wide>
    <form className="compose-form" onSubmit={submit}>
      <div className="compose-author"><Avatar profile={profile} /><strong>{profile.display_name}</strong></div>
      <label>Who can see this?<select value={audience} disabled={busy || Boolean(fixedAudience) || related?.audience === 'campus'} onChange={event => setAudience(event.target.value)}>
        <option value="campus">My campus</option><option value="all">All universities</option>
      </select></label>
      <ContentFields type={type} post={post} />
      <label className="sr-only" htmlFor="compose-body">Post text</label><textarea id="compose-body" className="compose-textarea" autoFocus required rows={5} placeholder="What’s on your mind?" value={body} onChange={event => setBody(event.target.value)} disabled={busy} />
      <ErrorBox message={error} />
      <label className="image-picker">{type === 'blog' ? 'Cover image' : 'Attach image'} (JPG, PNG, WebP · max 5 MB)<input type="file" accept={Object.keys(imageTypes).join(',')} disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        if (!file) return;
        try { validateImage(file); setImage(file); setRemoveImage(false); setError(''); }
        catch (error) { setError(error.message); event.target.value = ''; }
      }} /></label>
      {image && <p>{image.name} <button type="button" className="text-button" disabled={busy} onClick={() => setImage(null)}>Remove selection</button></p>}
      {!image && !removeImage && post?.image_path && <><PostImage path={post.image_path} /><button type="button" className="text-button" disabled={busy} onClick={() => setRemoveImage(true)}>Remove image</button></>}
      <div className="compose-toolbar"><div className="compose-actions"><span className={`character-count ${length > limit ? 'over-limit' : ''}`}>{length} / {limit.toLocaleString()}</span>
        {type === 'blog' && <button className="button secondary" name="save" value="draft" disabled={busy || length > limit || !body.trim()}>Save draft</button>}
        <button className="button primary" name="save" value="publish" disabled={busy || length > limit || !body.trim()}>{busy ? 'Saving…' : post && !post.draft ? 'Save changes' : 'Publish'}<Icon name="send" size={15} /></button>
      </div></div>
    </form>
  </Modal>;
}
