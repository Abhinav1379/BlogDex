import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { checkinQr } from '../../shared/checkin-qr.mjs';
import { useApp } from '../context';
import { check, friendlyError, supabase } from '../lib';
import { CampusSelect, useUniversities } from '../pages/CampusDesk';
import { ErrorBox, Modal, Spinner } from './ui';

export const contentLabels = {
  post: 'post', event: 'event', club: 'club', club_announcement: 'club announcement', gig: 'gig',
  team: 'team', blog: 'blog', challenge: 'challenge', submission: 'submission', utility: 'campus listing',
};
const eventTypes = { hackathon: 'Hackathon', sports: 'Sports', fest: 'Fest', competition: 'Competition', other: 'Other' };
export const utilities = { lost_found: 'Lost and found', notes: 'Notes sharing', senior_qa: 'Senior Q&A', book_resale: 'Book resale' };
const tracks = { writing: 'Writing', coding: 'Coding' };
const workModes = { remote: 'Remote', on_campus: 'On campus' };
const dateLabel = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const safeUrl = value => /^https:\/\/[^\s]+$/i.test(value || '') ? value : null;

function choices(items) {
  return Object.entries(items).map(([value, label]) => <option key={value} value={value}>{label}</option>);
}
function localInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function ContentFields({ type, post }) {
  const details = post?.details || {};
  if (type === 'post') return null;
  return <div className="form-stack">
    <label>Title<input name="title" minLength={2} maxLength={120} defaultValue={post?.title} required /></label>
    {type === 'event' && <>
      <label>Event type<select name="event_type" defaultValue={details.event_type || 'other'}>{choices(eventTypes)}</select></label>
      <label>Starts<input name="starts_at" type="datetime-local" defaultValue={localInput(details.starts_at)} required /></label>
      <label>Registration deadline<input name="deadline" type="datetime-local" defaultValue={localInput(details.deadline)} required /></label>
      <label>Venue<input name="venue" maxLength={200} defaultValue={details.venue} required /></label>
      <label>Registration link<input name="registration_url" type="url" placeholder="https://" maxLength={508} defaultValue={details.registration_url} required /></label>
    </>}
    {(type === 'team' || type === 'gig') && <label>Skills needed<input name="skills" maxLength={300} defaultValue={details.skills} required /></label>}
    {type === 'gig' && <>
      <label>Work mode<select name="work_mode" defaultValue={details.work_mode || 'on_campus'}>{choices(workModes)}</select></label>
      <label>Pay amount<input name="pay" type="number" min="0" max="99999999" step="0.01" defaultValue={details.pay} required /></label>
      <label>Currency code<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} defaultValue={details.currency || 'INR'} required /></label>
      <label className="dm-checkbox"><input type="checkbox" name="no_fee" defaultChecked={details.no_fee} required /> Applicants will never be asked to pay a fee</label>
    </>}
    {type === 'challenge' && <>
      <label>Track<select name="track" defaultValue={details.track || 'writing'}>{choices(tracks)}</select></label>
      <label>Month (UTC)<input name="month" type="month" defaultValue={details.month} required /></label>
      <label>Submission deadline<input name="deadline" type="datetime-local" defaultValue={localInput(details.deadline)} required /></label>
    </>}
    {type === 'submission' && <p>Paste your writing or code as plain text.</p>}
    {type === 'utility' && <>
      <label>Category<select name="category" defaultValue={details.category || 'lost_found'}>{choices(utilities)}</select></label>
      <label>Resource link<input name="resource_url" type="url" placeholder="https://" maxLength={508} defaultValue={details.resource_url} /></label>
    </>}
  </div>;
}

export function readFields(type, form, post, related) {
  if (type === 'post') return {};
  const field = name => String(form.get(name) || '').trim();
  const named = (...fields) => Object.fromEntries(fields.map(name => [name, field(name)]));
  const toIso = name => new Date(field(name)).toISOString();
  const result = { title: field('title'), details: {} };
  if (type === 'event') result.details = { ...named('event_type', 'venue', 'registration_url'), starts_at: toIso('starts_at'), deadline: toIso('deadline') };
  if (type === 'gig') result.details = { ...named('skills', 'work_mode', 'pay'), currency: field('currency').toUpperCase(), no_fee: form.has('no_fee') };
  if (type === 'team') result.details = { skills: field('skills'), event_id: post?.details?.event_id || related?.id };
  if (type === 'challenge') result.details = { ...named('track', 'month'), deadline: toIso('deadline') };
  if (type === 'submission') result.details = { challenge_id: post?.details?.challenge_id || related?.id };
  if (type === 'utility') result.details = named('category', 'resource_url');
  if (type === 'blog') result.draft = field('save') === 'draft';
  if (type === 'club_announcement' && !post) result.club_id = related?.id;
  return result;
}

export function CampusPostSummary({ post, detail }) {
  const fields = post.details || {};
  const type = post.entry_type;
  const link = safeUrl(type === 'event' ? fields.registration_url : fields.resource_url);
  return <>
    {post.promoted && <span className="announcement-badge">Promoted</span>}
    {post.official && <span className="announcement-badge">Official</span>}
    {type === 'club' && <span className="announcement-badge">{post.approved_at ? 'Verified club' : 'Pending verification'}</span>}
    {post.draft && <span className="announcement-badge">Draft</span>}
    {post.title && <h2 className="campus-entry-title">{detail ? post.title : <Link to={`/post/${post.id}`}>{post.title}</Link>}</h2>}
    {type === 'event' && <p className="campus-meta">{eventTypes[fields.event_type]} · {dateLabel(fields.starts_at)} · {fields.venue}<br />Register by {dateLabel(fields.deadline)}</p>}
    {type === 'gig' && <p className="campus-meta">{workModes[fields.work_mode]} · {fields.currency} {fields.pay} · Skills: {fields.skills}</p>}
    {type === 'team' && <p className="campus-meta">Skills needed: {fields.skills} · <Link to={`/post/${fields.event_id}`}>Event</Link></p>}
    {type === 'challenge' && <p className="campus-meta">{tracks[fields.track]} · {fields.month} · Submissions close {dateLabel(fields.deadline)}</p>}
    {type === 'submission' && <p className="campus-meta"><Link to={`/post/${fields.challenge_id}`}>View challenge</Link></p>}
    {type === 'utility' && <p className="campus-meta">{utilities[fields.category]}</p>}
    {link && <a className="text-button" href={link} target="_blank" rel="noopener noreferrer">{type === 'event' ? 'Registration' : 'Open resource'}</a>}
  </>;
}

function useContent(load, deps) {
  const { version } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    load().then(result => { if (active) { setData(result); setError(''); } }).catch(error => {
      if (active) setError(friendlyError(error));
    });
    return () => { active = false; };
  }, [version, ...deps]);
  return { data, error, setError };
}

function useCampusAction() {
  const { notify, refresh } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (request, success, apply) => {
    setBusy(true); setError('');
    try {
      const data = check(await request);
      apply?.(data);
      if (success) notify(success);
      refresh();
    } catch (error) { setError(friendlyError(error)); }
    finally { setBusy(false); }
  };
  return { run, busy, error, setError };
}

export function CampusPostActions({ post }) {
  const { isAdmin, membership, profile, openCompose } = useApp();
  const own = post.author_id === profile.id;
  const moderates = isAdmin || (membership.campus_role === 'moderator' && membership.university_id === post.university_id);
  const [promoting, setPromoting] = useState(false);
  const canPromote = own && post.audience === 'all' && (post.official || isAdmin)
    && ['post','event','club_announcement'].includes(post.entry_type);
  return <div className="campus-post-actions">
    {post.entry_type === 'event' && <EventActions post={post} canIssue={own || moderates} />}
    {post.entry_type === 'club' && <ClubActions post={post} own={own} moderates={moderates} />}
    {post.entry_type === 'team' && <TeamActions post={post} own={own} />}
    {post.entry_type === 'challenge' && <ChallengeActions post={post} />}
    {post.entry_type === 'submission' && <SubmissionActions post={post} moderates={moderates && !own} />}
    {canPromote && <button className="text-button" onClick={() => setPromoting(true)}>Request campus promotion</button>}
    {promoting && <Promote post={post} onClose={() => setPromoting(false)} />}
    {post.draft && <p className="muted">Only you can read this draft. Use Edit post to publish it.</p>}
    {post.entry_type === 'event' && <button className="button secondary small-button" onClick={() => openCompose('team', post)}>Start a team</button>}
    {post.entry_type === 'event' && <RelatedPosts name="Teams" type="team" field="details->>event_id" id={post.id} />}
  </div>;
}

function RelatedPosts({ name, type, field, id }) {
  const { data, error } = useContent(async () => check(await supabase.from('blogdex_feed').select('id,title,body,username')
    .eq('entry_type', type).eq(field, id).eq('draft', false).order('created_at', { ascending: false }).limit(50)), [id, type, field]);
  return <div className="campus-related"><h3>{name}</h3><ErrorBox message={error} />
    {!data && !error ? <Spinner /> : data?.length ? <ul>{data.map(row => <li key={row.id}><Link to={`/post/${row.id}`}>{row.title}</Link> · @{row.username}</li>)}</ul>
      : !error && <p className="muted">None yet.</p>}
  </div>;
}

function Promote({ post, onClose }) {
  const { version, membership } = useApp();
  const { universities } = useUniversities(version);
  const action = useCampusAction();
  return <Modal title="Request campus promotion" onClose={() => { if (!action.busy) onClose(); }}>
    <form className="modal-body form-stack" onSubmit={event => {
      event.preventDefault();
      const campus = new FormData(event.currentTarget).get('campus');
      action.run(supabase.rpc('blogdex_request_promotion', { target_post: post.id, receiving_campus: campus }), 'Promotion sent for review.', onClose);
    }}>
      <p>The receiving campus must approve the promotion before it appears in My Campus.</p>
      <label>Receiving university<CampusSelect universities={universities.filter(row => row.id !== membership.university_id)} /></label>
      <ErrorBox message={action.error} /><button className="button primary" disabled={action.busy}>Request promotion</button>
    </form>
  </Modal>;
}

function EventActions({ post, canIssue }) {
  const { profile } = useApp();
  const { data, error } = useContent(async () => {
    const [rsvp, count, attendance] = await Promise.all([
      supabase.from('blogdex_rsvps').select('going,reminder').eq('event_id', post.id).eq('user_id', profile.id).maybeSingle(),
      supabase.rpc('blogdex_campus_rsvp_count', { event_id: post.id }),
      supabase.from('blogdex_attendance').select('certificate_id,checked_in_at').eq('event_id', post.id).eq('user_id', profile.id).maybeSingle(),
    ]);
    return { rsvp: check(rsvp), count: check(count), attendance: check(attendance) };
  }, [post.id, profile.id]);
  const action = useCampusAction();
  const [code, setCode] = useState('');
  const [qr, setQr] = useState('');
  const [certificate, setCertificate] = useState(false);
  const canvas = useRef(null);
  useEffect(() => {
    if (!qr || !canvas.current) return;
    const ctx = canvas.current.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 232, 232);
    ctx.fillStyle = '#000';
    checkinQr(qr).forEach((row, y) => row.forEach((cell, x) => { if (cell) ctx.fillRect((x + 4) * 8, (y + 4) * 8, 8, 8); }));
  }, [qr]);
  function saveRsvp(next) {
    action.run(supabase.rpc('blogdex_set_rsvp', { event: post.id, going_value: next.going ?? null, reminder_value: next.reminder ?? null }));
  }
  async function scan(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    let image;
    try {
      image = await createImageBitmap(file);
      const [barcode] = await new globalThis.BarcodeDetector({ formats: ['qr_code'] }).detect(image);
      if (!barcode || !/^[A-F0-9]{24}$/.test(barcode.rawValue)) throw new Error('No campus check-in code found. Type the code instead.');
      setCode(barcode.rawValue);
    } catch (error) { action.setError(friendlyError(error)); }
    finally { image?.close(); }
  }
  return <div className="campus-panel">
    <ErrorBox message={error || action.error} />
    {data && <><p>{data.count} {Number(data.count) === 1 ? 'person from your campus is' : 'people from your campus are'} going</p>
      <div className="dm-actions">
        <button className="button secondary small-button" onClick={() => saveRsvp({ going: !data.rsvp?.going })} disabled={action.busy}>{data.rsvp?.going ? 'Cancel RSVP' : 'RSVP · Going'}</button>
        <button className="button secondary small-button" onClick={() => saveRsvp({ reminder: !data.rsvp?.reminder })} disabled={action.busy}>{data.rsvp?.reminder ? 'Remove reminder' : 'Remind me before the deadline'}</button>
      </div></>}
    {canIssue && <button className="button secondary small-button" disabled={action.busy}
      onClick={() => action.run(supabase.rpc('blogdex_issue_checkin', { event: post.id }), '', setQr)}>Generate check-in QR</button>}
    {qr && <figure className="campus-qr"><canvas ref={canvas} width="232" height="232" aria-label="Event check-in QR code" />
      <figcaption><code>{qr}</code><br />Valid for ten minutes. Generating a new code expires this one.</figcaption></figure>}
    {data?.attendance ? <button className="button secondary" onClick={() => setCertificate(true)}>Attendance certificate</button>
      : <form className="form-stack" onSubmit={event => {
        event.preventDefault();
        action.run(supabase.rpc('blogdex_check_in', { event: post.id, provided_code: code }), 'Checked in.');
      }}>
        <label>Event check-in code<input value={code} maxLength={24} onChange={event => setCode(event.target.value)} required /></label>
        {globalThis.BarcodeDetector && <label>Scan or upload QR image<input type="file" accept="image/*" capture="environment" onChange={scan} /></label>}
        <button className="button secondary small-button" disabled={action.busy}>Check in</button>
      </form>}
    {certificate && data?.attendance && <Modal title="Attendance certificate" onClose={() => setCertificate(false)}>
      <div className="modal-body"><section className="attendance-certificate">
        <h2>Campus Connect</h2><h3>Certificate of attendance</h3>
        <p>{profile.display_name} attended <strong>{post.title}</strong>.</p>
        <p>{dateLabel(data.attendance.checked_in_at)}</p><small>Certificate ID {data.attendance.certificate_id}</small>
      </section><button className="button secondary" onClick={() => window.print()}>Print or save as PDF</button></div>
    </Modal>}
  </div>;
}

function ClubActions({ post, own, moderates }) {
  const { profile, openCompose } = useApp();
  const { data, error } = useContent(async () => ({ followed: check(await supabase.from('blogdex_club_follows').select('following')
    .eq('club_id', post.id).eq('user_id', profile.id).maybeSingle())?.following }), [post.id, profile.id]);
  const action = useCampusAction();
  return <>
    <ErrorBox message={error || action.error} />
    {!post.approved_at && moderates && !own && <button className="button secondary" disabled={action.busy}
      onClick={() => action.run(supabase.rpc('blogdex_approve_club', { club: post.id }), 'Club verified.')}>Verify club</button>}
    {post.approved_at && <><div className="dm-actions">
      <button className="button secondary small-button" disabled={action.busy || !data} onClick={() => action.run(
        supabase.rpc('blogdex_set_club_follow', { club: post.id, follow: !data.followed }),
      )}>{data?.followed ? 'Unfollow club' : 'Follow club'}</button>
      {own && <button className="button secondary small-button" onClick={() => openCompose('club_announcement', post)}>New announcement</button>}
    </div><RelatedPosts name="Club announcements" type="club_announcement" field="club_id" id={post.id} /></>}
  </>;
}

function TeamActions({ post, own }) {
  const { profile } = useApp();
  const { data, error } = useContent(async () => check(await supabase.from('blogdex_team_requests')
    .select('user_id,status,person:blogdex_profiles(username,display_name)').eq('team_id', post.id).order('created_at').limit(100)), [post.id]);
  const action = useCampusAction();
  const request = data?.find(row => row.user_id === profile.id);
  return <div className="campus-panel">
    <ErrorBox message={error || action.error} />
    {own ? <><h3>Join requests</h3>{!data?.length && <p>None yet.</p>}{data?.map(row => <div className="dm-actions" key={row.user_id}>
      {row.person ? <Link to={`/profile/${row.person.username}`}>{row.person.display_name}</Link> : 'Unavailable member'} · {row.status}
      {row.status === 'pending' && [true, false].map(accept => <button key={String(accept)} className="button secondary small-button" disabled={action.busy}
        onClick={() => action.run(supabase.rpc('blogdex_review_team', { target_team: post.id, member: row.user_id, accept }), 'Request reviewed.')}>{accept ? 'Accept' : 'Decline'}</button>)}
    </div>)}</> : request ? <p>Your request is {request.status}.</p> : <button className="button secondary small-button" disabled={action.busy || !data}
      onClick={() => action.run(supabase.rpc('blogdex_request_team', { target_team: post.id }), 'Request sent.')}>Request to join</button>}
  </div>;
}

function ChallengeActions({ post }) {
  const { openCompose } = useApp();
  const { data, error } = useContent(async () => check(await supabase.rpc('blogdex_challenge_leaderboard', { challenge: post.id })), [post.id]);
  return <>
    {Date.parse(post.details.deadline) > Date.now() && <button className="button secondary small-button" onClick={() => openCompose('submission', post)}>Submit entry</button>}
    <RelatedPosts name="Submissions" type="submission" field="details->>challenge_id" id={post.id} />
    <h3>Campus leaderboard</h3><ErrorBox message={error} />
    {data?.length ? <ol>{data.map(row => <li key={row.university}>{row.university} · {row.points} points across {row.submissions} {Number(row.submissions) === 1 ? 'entry' : 'entries'}</li>)}</ol>
      : !error && <p className="muted">No scores yet.</p>}
  </>;
}

function SubmissionActions({ post, moderates }) {
  const { data, error } = useContent(async () => check(await supabase.from('blogdex_challenge_scores').select('score')
    .eq('submission_id', post.id).maybeSingle()), [post.id]);
  const action = useCampusAction();
  return <><ErrorBox message={error || action.error} />
    {data && <p>Score: {data.score}/100</p>}
    {moderates && <form className="form-stack" onSubmit={event => {
      event.preventDefault();
      const points = Number(new FormData(event.currentTarget).get('score'));
      action.run(supabase.rpc('blogdex_score_submission', { target_submission: post.id, points }), 'Score saved.');
    }}><label>Score after the challenge closes<input type="number" name="score" min="0" max="100" required /></label>
      <button className="button secondary small-button" disabled={action.busy}>Save score</button></form>}
  </>;
}
