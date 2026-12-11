import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { createIdentity, openConversation, openMessage, restoreIdentity, sealMessage } from '../../shared/dm-crypto.mjs';
import { Avatar, Empty, ErrorBox, Icon, Modal, Spinner } from '../components/ui';
import { useApp } from '../context';
import { messagingKey } from '../dm-storage';
import { check, compact, friendlyError, supabase, timeAgo } from '../lib';

const tabs = [['inbox', 'Inbox'], ['following', 'Following'], ['search', 'Search people'], ['blocked', 'Blocked']];
const pageSize = 30;
const historySize = 40;
const dmError = error => ['42P01', 'PGRST205', 'PGRST202'].includes(error?.code)
  ? 'Messaging is unavailable until the BlogDex messaging migration is applied.'
  : friendlyError(error);

function useDmQuery(load, version) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let cancelled = false;
    load().then(value => {
      if (!cancelled) setResult({ load, data: value, error: '' });
    }).catch(error => {
      if (!cancelled) setResult(current => ({ load, data: current?.load === load ? current.data : null, error: dmError(error) }));
    });
    return () => { cancelled = true; };
  }, [load, version]);
  return result?.load === load ? result : { data: null, error: '' };
}

export default function Messages() {
  const { profile, dmUnread, refreshDms } = useApp();
  const { peerId } = useParams();
  const [params] = useSearchParams();
  const tab = tabs.some(([id]) => id === params.get('tab')) ? params.get('tab') : 'inbox';
  const [setupVersion, setSetupVersion] = useState(0);
  const [identity, setIdentity] = useState(null);
  const loadIdentity = useCallback(async () => {
    const record = check(await supabase.from('blogdex_dm_keys')
      .select('public_key,recovery_iv,recovery_ciphertext').eq('user_id', profile.id).maybeSingle());
    if (!record) return {};
    const privateKey = await messagingKey(profile.id, record.public_key);
    return { record, privateKey };
  }, [profile.id]);
  const setup = useDmQuery(loadIdentity, setupVersion);
  const keys = identity || setup.data;
  const validPeer = peerId && peerId !== profile.id
    && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(peerId);
  return <section className="main-column dm-page">
    <div className="page-heading"><div><h1>Messages<span className="heading-dot">.</span></h1><p>End-to-end encrypted direct messages</p></div><span className="page-heading-icon"><Icon name="message" size={25} /></span></div>
    <nav className="dm-tabs admin-tabs" aria-label="Messages">
      {tabs.map(([id, label]) => <Link key={id} className={!peerId && tab === id ? 'active' : ''}
        aria-current={!peerId && tab === id ? 'page' : undefined} to={id === 'inbox' ? '/messages' : `/messages?tab=${id}`}>
        {label}{id === 'inbox' && dmUnread > 0 && <span className="count-badge">{compact(dmUnread)}</span>}
      </Link>)}
    </nav>
    <ErrorBox message={setup.error} onRetry={() => setSetupVersion(value => value + 1)} />
    {keys && !keys.privateKey && <MessagingSetup key={keys.record?.public_key || 'new'} record={keys.record} onReady={next => {
      setIdentity(next); refreshDms();
    }} reload={() => setSetupVersion(value => value + 1)} />}
    {!keys && !setup.error && <Spinner label="Checking messaging key…" />}
    {peerId ? validPeer ? <Conversation key={peerId} peerId={peerId} identity={keys} />
      : <Empty title="Conversation unavailable." />
      : <Directory key={tab} tab={tab} />}
  </section>;
}

function MessagingSetup({ record, onReady, reload }) {
  const { profile, notify } = useApp();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function close() {
    if (!busy) { setOpen(false); setDraft(null); setSaved(false); setError(''); reload(); }
  }
  async function start() {
    setOpen(true);
    if (record) return;
    setBusy(true);
    try {
      if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
        throw new Error('Encrypted messaging requires HTTPS and browser storage.');
      }
      setDraft(await createIdentity(profile.id));
    } catch (error) { setError(dmError(error)); }
    finally { setBusy(false); }
  }
  async function submit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError('');
    try {
      const next = record
        ? { record, privateKey: await restoreIdentity(profile.id, record, String(form.get('code') || '')) }
        : { record: draft.record, privateKey: draft.privateKey };
      await messagingKey(profile.id, next.record.public_key, next.privateKey);
      if (!record) check(await supabase.rpc('blogdex_register_dm_key', {
        key_hex: next.record.public_key, backup_iv: next.record.recovery_iv, backup_ciphertext: next.record.recovery_ciphertext,
      }));
      onReady(next);
    } catch (error) { setError(dmError(error)); }
    finally { setBusy(false); }
  }
  return <div className="dm-panel dm-setup">
    <div><strong>{record ? 'Unlock messages on this device' : 'Enable encrypted messaging'}</strong>
      <p>{record ? 'Use the recovery code you saved when you enabled messaging.' : 'Set up your messaging key so people who follow you can send you messages.'}</p>
    </div>
    <button className="button secondary" onClick={start}>{record ? 'Unlock' : 'Set up'}</button>
    {open && <Modal title={record ? 'Unlock encrypted messages' : 'Save your recovery code'} onClose={close}>
      <form className="modal-body form-stack" onSubmit={submit}>
        {record ? <label>Recovery code<input name="code" type="password" autoComplete="off" spellCheck={false} required /></label>
          : draft ? <>
            <p>Save this code in a password manager. It unlocks your messages on other devices and restores access if you clear browser storage. Keep it private.</p>
            <label>Recovery code<textarea className="dm-code" value={draft.code} spellCheck={false} rows={2} readOnly onFocus={event => event.currentTarget.select()} /></label>
            <button type="button" className="button secondary" onClick={async () => {
              try { await navigator.clipboard.writeText(draft.code); notify('Recovery code copied.'); }
              catch { setError('Select the recovery code and copy it manually.'); }
            }}>Copy recovery code</button>
            <label className="dm-checkbox"><input type="checkbox" checked={saved} onChange={event => setSaved(event.target.checked)} /> I saved my recovery code</label>
          </> : busy && <Spinner label="Creating your key…" />}
        <ErrorBox message={error} />
        {(record || draft) && <button className="button primary" disabled={busy || (!record && !saved)}>
          {busy ? 'Working…' : record ? 'Unlock messages' : 'Enable messages'}
        </button>}
      </form>
    </Modal>}
  </div>;
}

function Directory({ tab }) {
  const { profile, following, dmVersion, version, refresh, refreshDms, toggleFollow } = useApp();
  const [input, setInput] = useState('');
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState('');
  const load = useCallback(async () => {
    let request;
    if (tab === 'inbox') request = supabase.rpc('blogdex_dm_inbox').order('last_at', { ascending: false }).order('person_id');
    else if (tab === 'blocked') {
      const rows = check(await supabase.from('blogdex_dm_blocks')
        .select('blocked_id,person:blogdex_profiles!blogdex_dm_blocks_blocked_id_fkey(username,display_name)')
        .eq('blocker_id', profile.id).order('blocked_id').range(page * pageSize, (page + 1) * pageSize));
      return rows.map(row => ({ person_id: row.blocked_id, ...row.person }));
    } else {
      if (tab === 'search' && term.length < 2) return [];
      request = supabase.rpc('blogdex_dm_people', { search_term: term, following_only: tab === 'following' }).order('username');
    }
    return check(await request.range(page * pageSize, (page + 1) * pageSize));
  }, [tab, page, term, profile.id]);
  const { data, error } = useDmQuery(load, tab === 'inbox' || tab === 'blocked' ? dmVersion : version);
  const waitingForSearch = tab === 'search' && term.length < 2;
  const emptyTitle = { inbox: 'No conversations yet.', following: 'No people to show.', search: 'No people found.', blocked: 'No blocked accounts.' };
  return <>
    {(tab === 'search' || tab === 'following') && <form className="admin-search dm-search" role="search" aria-label={tab === 'following' ? 'Search following' : 'Find people'} onSubmit={event => {
      event.preventDefault(); setTerm(input.trim().replace(/^@/, '')); setPage(0);
    }}>
      <Icon name="search" size={17} />
      <input aria-label={tab === 'following' ? 'Search people you follow' : 'Search people'} placeholder="Name or username"
        value={input} maxLength={51} onChange={event => {
          setInput(event.target.value);
          if (!event.target.value) { setTerm(''); setPage(0); }
        }} />
      <button className="button secondary small-button">Search</button>
    </form>}
    <ErrorBox message={error} onRetry={tab === 'inbox' || tab === 'blocked' ? refreshDms : refresh} />
    {waitingForSearch ? <p className="dm-hint muted">Enter at least two characters to find people.</p>
      : !data && !error ? <Spinner /> : data && !data.length ? <Empty title={emptyTitle[tab]}
        description={tab === 'inbox' ? 'Open Following to start a conversation.' : undefined} />
        : data && <div className="dm-panel dm-directory">{data.slice(0, pageSize).map(person => {
          const followingPerson = following.has(person.person_id);
          return <div className="dm-person" key={person.person_id}>
            <div className="dm-person-name"><Avatar profile={person} /><div>
              {person.username ? <Link to={`/profile/${person.username}`}><strong>{person.display_name}</strong></Link>
                : <strong>Unavailable account</strong>}
              {person.username && <span>@{person.username}</span>}
            </div></div>
            {person.last_at && <span className="dm-time">{timeAgo(person.last_at)}</span>}
            {Number(person.unread_count) > 0 && <span className="count-badge" aria-label={`${person.unread_count} unread`}>{compact(person.unread_count)}</span>}
            {tab === 'search' && !followingPerson
              ? <button className="button secondary small-button" disabled={busy === person.person_id} onClick={async () => {
                setBusy(person.person_id); await toggleFollow(person.person_id); setBusy('');
              }}>Follow</button>
              : <Link className="button secondary small-button" to={`/messages/${person.person_id}`}>
                {tab === 'blocked' ? 'Manage' : tab === 'inbox' ? 'Open' : 'Message'}
              </Link>}
          </div>;
        })}</div>}
    {!waitingForSearch && (page > 0 || data?.length > pageSize) && <div className="dm-paging">
      <button className="button secondary small-button" disabled={!page || (!data && !error)} onClick={() => setPage(value => Math.max(value - 1, 0))}>Previous</button>
      <button className="button secondary small-button" disabled={!data || data.length <= pageSize} onClick={() => setPage(value => value + 1)}>Next</button>
    </div>}
  </>;
}

async function getHistory(myId, peerId, before) {
  const pair = `and(sender_id.eq.${myId},recipient_id.eq.${peerId}),and(sender_id.eq.${peerId},recipient_id.eq.${myId})`;
  const filter = before
    ? `and(or(${pair}),or(created_at.lt.${before.created_at},and(created_at.eq.${before.created_at},id.lt.${before.id})))`
    : pair;
  const query = supabase.from('blogdex_messages').select('id,sender_id,recipient_id,iv,ciphertext,created_at')
    .or(filter).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(historySize + 1);
  return check(await query);
}

function Conversation({ peerId, identity }) {
  const { profile, version, dmVersion, refreshDms, notify, following } = useApp();
  const [messages, setMessages] = useState([]);
  const [older, setOlder] = useState(false);
  const [paging, setPaging] = useState(false);
  const [bodies, setBodies] = useState(new Map());
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const [report, setReport] = useState(null);
  const [showSafety, setShowSafety] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const viewport = useRef(null);
  const scrollBefore = useRef(null);
  const lastRead = useRef('');
  const pending = useRef(null);

  const loadPeer = useCallback(async () => {
    const [details, dm] = await Promise.all([
      supabase.from('blogdex_profiles').select('id,display_name,username,is_suspended').eq('id', peerId).maybeSingle(),
      supabase.rpc('blogdex_dm_state', { target_id: peerId }).maybeSingle(),
    ]);
    return { person: check(details), state: check(dm) };
  }, [peerId]);
  const peer = useDmQuery(loadPeer, `${version}/${dmVersion}`);
  const loadHistory = useCallback(() => getHistory(profile.id, peerId), [profile.id, peerId]);
  const history = useDmQuery(loadHistory, dmVersion);
  const peerKey = peer.data?.state?.public_key;
  const myKey = identity?.record?.public_key;
  const privateKey = identity?.privateKey;
  const loadSecret = useCallback(async () => peerKey && privateKey
    ? openConversation(profile.id, myKey, privateKey, peerId, peerKey) : {}, [profile.id, myKey, privateKey, peerId, peerKey]);
  const secret = useDmQuery(loadSecret);
  const sharedKey = secret.data?.key;

  useEffect(() => {
    if (!history.data) return;
    const latest = history.data.slice(0, historySize);
    const ids = new Set(latest.map(row => row.id));
    setMessages(current => {
      if (latest.every((row, index) => row.id === current[index]?.id) && current.length >= latest.length
        && (current.length === latest.length || history.data.length > historySize)) return current;
      return history.data.length > historySize && current.some(row => ids.has(row.id))
        ? [...latest, ...current.filter(row => !ids.has(row.id))] : latest;
    });
    if (messages.length <= historySize || !messages.some(row => ids.has(row.id))) setOlder(history.data.length > historySize);
  }, [history.data]);
  useEffect(() => {
    let cancelled = false;
    if (!sharedKey || !messages.length) return;
    Promise.all(messages.map(async row => {
      try { return [row.id, await openMessage(sharedKey, row)]; }
      catch { return [row.id, null]; }
    })).then(entries => { if (!cancelled) setBodies(new Map(entries)); });
    return () => { cancelled = true; };
  }, [sharedKey, messages]);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    if (scrollBefore.current) {
      node.scrollTop = scrollBefore.current.top + node.scrollHeight - scrollBefore.current.height;
      scrollBefore.current = null;
    } else if (atBottom) node.scrollTop = node.scrollHeight;
  }, [messages, bodies, atBottom]);

  useEffect(() => {
    const incoming = messages.find(row => row.sender_id === peerId);
    if (!incoming || !bodies.get(incoming.id) || !atBottom || document.visibilityState !== 'visible' || lastRead.current === incoming.id) return;
    lastRead.current = incoming.id;
    supabase.rpc('blogdex_read_dms', { target_id: peerId, through_id: incoming.id }).then(result => {
      if (result.error && lastRead.current === incoming.id) lastRead.current = '';
      else if (!result.error) refreshDms();
    });
  }, [messages, bodies, atBottom, dmVersion, peerId, refreshDms]);

  const person = peer.data?.person;
  const state = peer.data?.state;
  const canSend = Boolean(sharedKey && state?.can_send && peerKey && following.has(peerId));
  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || busy || !canSend) return;
    setBusy(true); setIssue('');
    try {
      if (pending.current?.body !== body) pending.current = { body, sealed: await sealMessage(sharedKey, profile.id, peerId, body) };
      const { sealed } = pending.current;
      check(await supabase.rpc('blogdex_send_dm', {
        message_id: sealed.id, target_id: peerId, message_iv: sealed.iv, message_ciphertext: sealed.ciphertext,
      }));
      pending.current = null; setDraft(''); setAtBottom(true); refreshDms();
    } catch (error) { setIssue(dmError(error)); refreshDms(); }
    finally { setBusy(false); }
  }
  async function block() {
    setBusy(true); setIssue('');
    try {
      check(await supabase.rpc('blogdex_set_dm_block', { target_id: peerId, blocked: !state.blocked }));
      notify(state.blocked ? 'Account unblocked.' : 'Account blocked from messaging you.'); refreshDms();
    } catch (error) { setIssue(dmError(error)); }
    finally { setBusy(false); }
  }
  async function loadOlder() {
    setPaging(true); setIssue('');
    try {
      const page = await getHistory(profile.id, peerId, messages[messages.length - 1]);
      const rows = page.slice(0, historySize);
      if (rows.length) {
        const node = viewport.current;
        scrollBefore.current = { top: node.scrollTop, height: node.scrollHeight };
        setMessages(current => [...current, ...rows.filter(row => !current.some(existing => existing.id === row.id))]);
      }
      setOlder(page.length > historySize);
    } catch (error) { setIssue(dmError(error)); }
    finally { setPaging(false); }
  }
  let composerStatus;
  if (state?.blocked) composerStatus = 'You blocked this account.';
  else if (person?.is_suspended || (!person && peer.data)) composerStatus = 'This account is unavailable.';
  else if (!following.has(peerId)) composerStatus = 'Follow this account to send messages.';
  else if (state && !state.can_send) composerStatus = 'Messaging is unavailable for this account.';
  else if (state && !peerKey) composerStatus = 'This person needs to enable encrypted messages first.';
  else if (!privateKey) composerStatus = 'Set up or unlock encrypted messages to send a reply.';

  return <div className="dm-panel dm-thread">
    <header className="dm-thread-head">
      <NavLink to="/messages" className="icon-button" aria-label="Back to inbox"><Icon name="back" /></NavLink>
      <Avatar profile={person} />
      <div className="dm-thread-name">{person ? <Link to={`/profile/${person.username}`}><strong>{person.display_name}</strong><span>@{person.username}</span></Link>
        : <strong>{peer.data ? 'Unavailable account' : 'Conversation'}</strong>}</div>
      {state && (person || state.blocked) && <button className="button secondary small-button" disabled={busy} onClick={block}>{state.blocked ? 'Unblock' : 'Block'}</button>}
      {secret.data?.safetyCode && <button className="icon-button" aria-label="Verify encryption" onClick={() => setShowSafety(true)}><Icon name="shield" /></button>}
    </header>
    <ErrorBox message={peer.error || history.error || secret.error || issue} onRetry={peer.error || history.error ? refreshDms : undefined} />
    <div ref={viewport} className="dm-history" aria-label="Conversation messages" tabIndex={0} onScroll={event => {
      const node = event.currentTarget;
      setAtBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 32);
    }}>
      {older && <button className="button secondary small-button dm-older" disabled={paging} onClick={loadOlder}>{paging ? 'Loading…' : 'Load older messages'}</button>}
      {!history.data && !history.error ? <Spinner /> : history.data && !messages.length && <p className="muted dm-hint">No messages yet.</p>}
      {[...messages].reverse().map(row => {
        const own = row.sender_id === profile.id;
        const body = bodies.get(row.id);
        return <article key={row.id} className={`dm-message ${own ? 'dm-own' : ''}`}>
          <p dir="auto">{body ?? (body === null ? 'This message could not be decrypted.' : privateKey ? 'Encrypted message' : 'Unlock to read this message.')}</p>
          <div className="dm-message-info"><time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            {!own && <button className="text-button" aria-label="Report message" onClick={() => setReport(row.id)}><Icon name="flag" size={13} /> Report</button>}
          </div>
        </article>;
      })}
    </div>
    {canSend ? <form className="dm-compose form-stack" onSubmit={send}>
      <label>Message<textarea name="message" rows={2} maxLength={2000} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} required /></label>
      <button className="button primary" disabled={busy || !draft.trim()}>{busy ? 'Sending…' : 'Send'}</button>
    </form> : composerStatus && <p className="dm-hint muted">{composerStatus}</p>}
    {showSafety && <Modal title="Verify encryption" onClose={() => setShowSafety(false)}>
      <div className="modal-body form-stack"><p>Compare this code with your contact through a trusted channel. Both codes should match.</p><code className="dm-code">{secret.data?.safetyCode}</code></div>
    </Modal>}
    {report && <ReportMessage messageId={report} onClose={() => setReport(null)} />}
  </div>;
}

function ReportMessage({ messageId, onClose }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
    if (reason.length < 5) { setError('Enter at least five characters.'); return; }
    setBusy(true); setError('');
    try {
      check(await supabase.rpc('blogdex_report_dm', { target_message: messageId, report_reason: reason }));
      notify('Report sent to moderation.'); onClose();
    } catch (error) { setError(dmError(error)); }
    finally { setBusy(false); }
  }
  return <Modal title="Report message" onClose={() => { if (!busy) onClose(); }}>
    <form className="modal-body form-stack" onSubmit={submit}>
      <p>Moderators receive the sender, message reference, and the details you enter here.</p>
      <label>What happened?<textarea name="reason" rows={4} minLength={5} maxLength={500} required /></label>
      <ErrorBox message={error} />
      <button className="button primary" disabled={busy}>{busy ? 'Sending…' : 'Submit report'}</button>
    </form>
  </Modal>;
}
