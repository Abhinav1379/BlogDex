import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Brand, ErrorBox, Spinner } from '../components/ui';
import { useApp } from '../context';
import { check, friendlyError, supabase } from '../lib';

export function CampusSelect({ universities, ...props }) {
  return <select name="campus" required disabled={!universities.length} {...props}><option value="">
    {universities.length ? 'Choose a university' : 'No universities available'}
  </option>
    {universities.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>;
}

export function useUniversities(version) {
  const [universities, setUniversities] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    supabase.from('blogdex_universities').select('id,name').order('name').then(result => {
      if (!active) return;
      if (result.error) setError(friendlyError(result.error));
      else { setUniversities(result.data); setError(''); }
    });
    return () => { active = false; };
  }, [version]);
  return { universities: universities ?? [], loading: universities === null && !error, error };
}

export function VerifyCampus({ error: bootstrapError }) {
  const { session, membership, isAdmin, refresh, signOut, notify, version } = useApp();
  const { universities, loading, error: campusError } = useUniversities(version);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(work, success) {
    setBusy(true); setError('');
    try { check(await work()); if (success) notify(success); refresh(); }
    catch (error) { setError(friendlyError(error)); }
    finally { setBusy(false); }
  }
  function submit(event, action) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (action === 'invite') run(() => supabase.rpc('blogdex_verify_campus', { invite_code: String(data.get('code')).trim().toLowerCase() }));
    if (action === 'manual') run(() => supabase.rpc('blogdex_request_campus', {
      campus: data.get('campus'), reason: data.get('reason'),
    }), 'Request sent to campus moderation.');
    if (action === 'email') run(() => supabase.auth.updateUser({ email: data.get('email') }, {
      emailRedirectTo: new URL('/auth/confirm', window.location.origin).href,
    }), 'Check your email for confirmation links.');
  }
  return <main className="setup-page"><Brand /><div className="setup-card">
    <h1>Verify your campus</h1>
    <p>Verify your confirmed university email, enter an invite code from a campus moderator or site administrator, or request manual approval.</p>
    {isAdmin && <p>Signed in as super admin. <a href="#campus-desk">Open Campus desk</a> to add universities, link email domains, or create invites.</p>}
    <ErrorBox message={bootstrapError || campusError || error} onRetry={refresh} />
    <div className="form-stack">
      <button className="button primary" disabled={busy} onClick={() => run(() => supabase.rpc('blogdex_verify_campus'))}>Verify {session.user.email}</button>
      <form className="form-stack" onSubmit={event => submit(event, 'email')}>
        <label>University email<input type="email" name="email" required /></label>
        <button className="button secondary" disabled={busy}>Change login email</button>
      </form>
      <form className="form-stack" onSubmit={event => submit(event, 'invite')}>
        <label>Campus invite or coupon code<input name="code" autoComplete="off" spellCheck={false} required /></label>
        <small>Confirm your login email before using a code. Shared coupons work once per account until they expire.</small>
        <button className="button secondary" disabled={busy}>Use invite</button>
      </form>
      {membership?.request_status === 'pending' ? <p role="status">Your campus request is pending.</p> :
        loading ? <p role="status">Loading universities…</p> :
        campusError ? null :
        !universities.length ? <p>{isAdmin ? 'Add your first university in Campus desk to enable manual requests.' : 'No universities have been added yet. Ask the site administrator to add yours.'}</p> :
        <form className="form-stack" onSubmit={event => submit(event, 'manual')}>
          {membership?.request_status === 'declined' && <p>Your previous request was declined. You can submit another after 24 hours.</p>}
          <label>University<CampusSelect universities={universities} /></label>
          <label>Why are you requesting access?<textarea name="reason" minLength={5} maxLength={300} required /></label>
          <button className="button secondary" disabled={busy || !universities.length}>Request manual approval</button>
        </form>}
      <button className="text-button" onClick={signOut}>Sign out</button>
    </div>
  </div>{isAdmin && <CampusDesk />}</main>;
}

export default function CampusDesk() {
  const { membership, isAdmin, version, refresh, notify } = useApp();
  const { universities, error: directoryError } = useUniversities(version);
  const [requests, setRequests] = useState(null);
  const [reports, setReports] = useState([]);
  const [domains, setDomains] = useState([]);
  const [clubs, setClubs] = useState([]);
  const [promotions, setPromotions] = useState([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = isAdmin || membership?.campus_role === 'moderator';
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    (async () => {
      try {
        const data = await Promise.all([
          supabase.rpc('blogdex_pending_campus_requests').limit(100),
          membership?.university_id ? supabase.from('blogdex_reports')
            .select('id,post_id,reason,post:blogdex_posts!inner(body,university_id)').eq('status', 'open')
            .eq('post.university_id', membership.university_id).limit(100) : { data: [] },
          isAdmin ? supabase.from('blogdex_university_domains').select('*').order('domain') : { data: [] },
          membership?.university_id ? supabase.from('blogdex_feed').select('id,title').eq('entry_type', 'club').is('approved_at', null)
            .eq('university_id', membership.university_id).order('created_at').limit(100) : { data: [] },
          membership?.university_id ? supabase.from('blogdex_promotions').select('post_id,university_id,status,post:blogdex_posts(title,body)')
            .eq('university_id', membership.university_id).in('status', ['pending', 'approved']).order('requested_at').limit(100) : { data: [] },
        ]);
        if (!active) return;
        setRequests(check(data[0])); setReports(check(data[1])); setDomains(check(data[2]));
        setClubs(check(data[3])); setPromotions(check(data[4]));
      } catch (error) { if (active) setError(friendlyError(error)); }
    })();
    return () => { active = false; };
  }, [version, allowed, isAdmin, membership?.university_id]);
  async function run(request, message) {
    setBusy(true); setError('');
    try {
      const result = check(await request);
      if (typeof result === 'string') setCode(result);
      if (message) notify(message);
      refresh();
    } catch (error) { setError(friendlyError(error)); }
    finally { setBusy(false); }
  }
  async function submit(event, action) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const campus = data.get('campus') || membership?.university_id;
    if (action === 'university') run(supabase.from('blogdex_universities').insert({ name: String(data.get('name')).trim() }), 'University added.');
    if (action === 'domain') run(supabase.from('blogdex_university_domains').upsert({
      domain: String(data.get('domain')).trim().toLowerCase(), university_id: campus, enabled: true,
    }), 'Email domain saved.');
    if (action === 'invite') run(supabase.rpc('blogdex_issue_campus_invite', { campus }));
    if (action === 'role') {
      try {
        const person = check(await supabase.from('blogdex_profiles').select('id').eq('username', String(data.get('username')).trim().toLowerCase()).single());
        run(supabase.rpc('blogdex_set_campus_role', { member: person.id, new_role: data.get('role') }), 'Role saved.');
      } catch (error) { setError(friendlyError(error)); }
    }
  }
  if (!allowed) return <p>Campus desk is available to campus moderators.</p>;
  return <section id="campus-desk" className="main-column campus-desk">
    <h1>Campus desk</h1><ErrorBox message={error || directoryError} />
    {isAdmin && <p>Add a university first. Then link its exact student email domain for email verification, or create an invite for someone whose email uses another domain.</p>}
    {isAdmin && <div className="campus-tools">
      <form className="form-stack" onSubmit={event => submit(event, 'university')}>
        <label>University name<input name="name" minLength={2} maxLength={120} required /></label>
        <button className="button secondary" disabled={busy}>Add university</button>
      </form>
      <form className="form-stack" onSubmit={event => submit(event, 'domain')}>
        <label>University<CampusSelect universities={universities} /></label>
        <label>Allowed email domain<input name="domain" placeholder="students.example.edu" required /></label>
        <button className="button secondary" disabled={busy || !universities.length}>Save domain</button>
        {domains.length > 0 && <ul>{domains.map(row => <li key={row.domain}>
          {row.domain} · {universities.find(campus => campus.id === row.university_id)?.name}
          <button type="button" className="text-button" disabled={busy} onClick={() => run(
            supabase.from('blogdex_university_domains').update({ enabled: !row.enabled }).eq('domain', row.domain),
            row.enabled ? 'Domain disabled for new verification.' : 'Domain enabled.',
          )}>{row.enabled ? 'Disable domain' : 'Enable domain'}</button>
        </li>)}</ul>}
      </form>
      {membership?.university_id && <form className="form-stack" onSubmit={event => submit(event, 'role')}>
        <label>Verified username<input name="username" required /></label>
        <label>Campus role<select name="role"><option value="student">Student</option><option value="organiser">Club organiser</option><option value="moderator">Campus moderator</option></select></label>
        <button className="button secondary" disabled={busy}>Set role</button>
      </form>}
    </div>}
    <form className="form-stack campus-panel" onSubmit={event => submit(event, 'invite')}>
      {isAdmin && <label>University<CampusSelect universities={universities} /></label>}
      <button className="button secondary" disabled={busy || (isAdmin && !universities.length)}>Create a single-use invite</button>
      {code && <label>Invite code · expires in seven days<input readOnly value={code} onFocus={event => event.target.select()} /></label>}
    </form>
    <h2>Verification requests</h2>
    {!requests && !error && <Spinner />}
    {requests?.length === 0 && <p>No pending requests.</p>}
    {requests?.map(row => <article className="campus-panel" key={row.user_id}>
      <strong>{universities.find(campus => campus.id === row.university_id)?.name}</strong>
      <p>{row.display_name} · @{row.username}</p><p>{row.statement}</p>
      <div className="dm-actions">{[true, false].map(approve => <button key={String(approve)} className="button secondary small-button" disabled={busy}
        onClick={() => run(supabase.rpc('blogdex_review_campus', { member: row.user_id, approve }), 'Request reviewed.')}>{approve ? 'Approve' : 'Decline'}</button>)}</div>
    </article>)}
    {membership?.university_id && <><h2>Campus post reports</h2>
      {!reports.length && <p>No open reports for this campus.</p>}
      {reports.map(row => <article className="campus-panel" key={row.id}>
        <p>{row.reason}</p><Link to={`/post/${row.post_id}`}>{row.post.body.slice(0, 100)}</Link>
        <div className="dm-actions"><button className="button danger-subtle small-button" disabled={busy}
          onClick={() => run(supabase.rpc('blogdex_moderate_post', { target_id: row.post_id, remove_post: true }), 'Post hidden.')}>Hide post</button>
          {['resolved', 'dismissed'].map(resolution => <button key={resolution} className="button secondary small-button" disabled={busy}
            onClick={() => run(supabase.rpc('blogdex_resolve_report', { target_id: row.id, resolution }), 'Report reviewed.')}>{resolution === 'resolved' ? 'Resolve' : 'Dismiss'}</button>)}</div>
      </article>)}
      <h2>Club approvals</h2>
      {!clubs.length && <p>No pending club pages.</p>}
      {clubs.map(club => <p key={club.id}><Link to={`/post/${club.id}`}>{club.title}</Link> · Review club</p>)}
      <h2>Incoming promotions</h2>
      {!promotions.length && <p>No current promotions.</p>}
      {promotions.map(row => <article className="campus-panel" key={row.post_id}>
        <strong>{row.status === 'approved' ? 'Approved' : 'Pending approval'}</strong>
        <p><Link to={`/post/${row.post_id}`}>{row.post?.title || row.post?.body.slice(0, 100) || 'Post unavailable'}</Link></p>
        <div className="dm-actions">{(row.status === 'pending' && membership.campus_role === 'moderator' ? [true, false] : [false]).map(approve =>
          <button key={String(approve)} className="button secondary small-button" disabled={busy}
            onClick={() => run(supabase.rpc('blogdex_review_promotion', { target_post: row.post_id, receiving_campus: row.university_id, approve }), 'Promotion reviewed.')}>
            {approve ? 'Approve promotion' : row.status === 'approved' ? 'Remove promotion' : 'Decline promotion'}
          </button>)}</div>
      </article>)}
    </>}
  </section>;
}
