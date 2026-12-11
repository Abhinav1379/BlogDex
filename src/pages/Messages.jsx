import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router-dom';
import { createIdentity, openConversation, openMessage, restoreIdentity, sealMessage } from '../../shared/dm-crypto.mjs';
import { Avatar, Empty, ErrorBox, Icon, Modal, Spinner } from '../components/ui';
import { languages } from '../../shared/translation.mjs';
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
        .select('blocked_id,person:blogdex_profiles!blogdex_dm_blocks_blocked_id_fkey(*)')
        .eq('blocker_id', profile.id).order('blocked_id').range(page * pageSize, (page + 1) * pageSize));
      return rows.map(row => ({ person_id: row.blocked_id, ...row.person }));
    } else {
      if (tab === 'search' && term.length < 2) return [];
      request = supabase.rpc('blogdex_dm_people', { search_term: term, following_only: tab === 'following' }).order('username');
    }
    const rows = check(await request.range(page * pageSize, (page + 1) * pageSize));
    if (!rows.length) return rows;
    const profiles = check(await supabase.from('blogdex_profiles').select('*').in('id', rows.map(row => row.person_id)));
    const pictures = new Map(profiles.map(person => [person.id, person.avatar_path]));
    return rows.map(row => ({ ...row, avatar_path: pictures.get(row.person_id) }));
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
  const query = supabase.from('blogdex_messages').select('id,sender_id,recipient_id,iv,ciphertext,created_at,deleted_at')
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
  const [deleteIds, setDeleteIds] = useState(null);
  const [hideOnly, setHideOnly] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [selectedIds, setSelectedIds] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [forwarding, setForwarding] = useState(false);
  const [translateId, setTranslateId] = useState(null);
  const [enterToSend, setEnterToSend] = useState(() => {
    try { return localStorage.getItem('blogdex-enter-to-send') !== 'off'; }
    catch { return true; }
  });
  const [showSafety, setShowSafety] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const viewport = useRef(null);
  const scrollBefore = useRef(null);
  const lastRead = useRef('');
  const pending = useRef(null);

  const loadPeer = useCallback(async () => {
    const [details, dm] = await Promise.all([
      supabase.from('blogdex_profiles').select('*').eq('id', peerId).maybeSingle(),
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
      if (latest.every((row, index) => row.id === current[index]?.id && row.deleted_at === current[index].deleted_at)
        && (current.length === latest.length || history.data.length > historySize)) return current;
      return history.data.length > historySize && current.some(row => ids.has(row.id))
        ? [...latest, ...current.filter(row => !ids.has(row.id))] : latest;
    });
    if (messages.length <= historySize || !messages.some(row => ids.has(row.id))) setOlder(history.data.length > historySize);
  }, [history.data]);
  useEffect(() => {
    const ids = messages.slice(historySize).filter(row => !row.deleted_at).map(row => row.id);
    let cancelled = false;
    (async () => {
      for (let index = 0; index < ids.length && !cancelled; index += historySize) {
        const batch = ids.slice(index, index + historySize);
        const rows = check(await supabase.from('blogdex_messages').select('id,deleted_at').in('id', batch));
        if (cancelled) continue;
        const matched = new Map(rows.map(row => [row.id, row.deleted_at]));
        if (matched.size === batch.length && rows.every(row => !row.deleted_at)) continue;
        const checked = new Set(batch);
        setMessages(current => current.filter(row => !checked.has(row.id) || matched.has(row.id)).map(row => matched.get(row.id)
          ? { ...row, deleted_at: matched.get(row.id), iv: null, ciphertext: null } : row));
      }
    })().catch(error => { if (!cancelled) setIssue(dmError(error)); });
    return () => { cancelled = true; };
  }, [dmVersion, messages.length]);
  useEffect(() => {
    let cancelled = false;
    if (!sharedKey || !messages.length) return;
    Promise.all(messages.filter(row => !row.deleted_at).map(async row => {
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
    const incoming = messages.find(row => row.sender_id === peerId && !row.deleted_at);
    if (!incoming || !bodies.get(incoming.id)?.text || !atBottom || document.visibilityState !== 'visible' || lastRead.current === incoming.id) return;
    lastRead.current = incoming.id;
    supabase.rpc('blogdex_read_dms', { target_id: peerId, through_id: incoming.id }).then(result => {
      if (result.error && lastRead.current === incoming.id) lastRead.current = '';
      else if (!result.error) refreshDms();
    });
  }, [messages, bodies, atBottom, dmVersion, peerId, refreshDms]);

  const person = peer.data?.person;
  const state = peer.data?.state;
  const canSend = Boolean(sharedKey && state?.can_send && peerKey && following.has(peerId));
  const translationText = messages.some(row => row.id === translateId && !row.deleted_at) && bodies.get(translateId)?.text;
  const selected = [...messages].reverse().filter(row => selectedIds?.includes(row.id) && !row.deleted_at);
  const selectedTexts = selected.map(row => bodies.get(row.id)?.text);
  const canCopy = selectedTexts.length > 0 && selectedTexts.every(Boolean);
  const replyPreview = id => messages.some(row => row.id === id && !row.deleted_at)
    ? bodies.get(id)?.text || 'Earlier message' : 'Earlier message unavailable';
  async function send(event) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || busy || !canSend) return;
    setBusy(true); setIssue('');
    try {
      if (pending.current?.body !== body || pending.current?.replyTo !== replyTo) {
        pending.current = { body, replyTo, sealed: await sealMessage(sharedKey, profile.id, peerId, body, { replyTo }) };
      }
      const { sealed } = pending.current;
      check(await supabase.rpc('blogdex_send_dm', {
        message_id: sealed.id, target_id: peerId, message_iv: sealed.iv, message_ciphertext: sealed.ciphertext,
      }));
      pending.current = null; setDraft(''); setReplyTo(null); setAtBottom(true); refreshDms();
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
  async function deleteMessage() {
    setBusy(true); setIssue('');
    try {
      check(await supabase.rpc(hideOnly ? 'blogdex_hide_dms' : 'blogdex_delete_dms', { target_messages: deleteIds }));
      setMessages(current => hideOnly ? current.filter(row => !deleteIds.includes(row.id))
        : current.map(row => deleteIds.includes(row.id)
          ? { ...row, deleted_at: new Date().toISOString(), iv: null, ciphertext: null } : row));
      setDeleteIds(null); setSelectedIds(null); refreshDms();
    } catch (error) { setIssue(dmError(error)); }
    finally { setBusy(false); }
  }
  async function clearConversation() {
    setBusy(true); setIssue('');
    try {
      check(await supabase.rpc('blogdex_clear_dms', { target_id: peerId }));
      setMessages([]); setBodies(new Map()); setOlder(false); setClearing(false);
      setSelectedIds(null); setReplyTo(null); refreshDms();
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
    {messages.length > 0 && <div className="dm-actions" aria-label="Conversation actions">
      <button className="button secondary small-button" onClick={() => setSelectedIds(current => current ? null : [])}>
        {selectedIds ? 'Cancel selection' : 'Select messages'}
      </button>
      {selectedIds ? <>
        <span className="muted" role="status">{selected.length} selected</span>
        <button className="button secondary small-button" disabled={!canCopy} onClick={async () => {
          try { await navigator.clipboard.writeText(selectedTexts.join('\n\n')); notify('Messages copied.'); setSelectedIds(null); }
          catch { setIssue('Clipboard access is unavailable.'); }
        }}>Copy</button>
        <button className="button secondary small-button" disabled={!canCopy || !privateKey} onClick={() => setForwarding(true)}>Forward</button>
        <button className="button secondary small-button" disabled={!canCopy || selected.length !== 1 || !canSend} onClick={() => {
          setReplyTo(selected[0].id); setSelectedIds(null);
        }}>Reply</button>
        <button className="button secondary small-button" disabled={!selected.length}
          onClick={() => { setIssue(''); setHideOnly(true); setDeleteIds(selected.map(row => row.id)); }}>Delete for me</button>
        <button className="button danger-subtle small-button" disabled={!selected.length || selected.some(row => row.sender_id !== profile.id)}
          onClick={() => { setIssue(''); setHideOnly(false); setDeleteIds(selected.map(row => row.id)); }}>Delete for everyone</button>
      </> : <button className="button secondary small-button" onClick={() => { setIssue(''); setClearing(true); }}>Clear conversation</button>}
    </div>}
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
          {selectedIds && !row.deleted_at && <label className="dm-select-message">
            <input type="checkbox" checked={selectedIds.includes(row.id)}
              disabled={selectedIds.length >= 15 && !selectedIds.includes(row.id)} onChange={event => {
                const checked = event.target.checked;
                setSelectedIds(current => checked ? [...current, row.id] : current.filter(id => id !== row.id));
              }} /> Select message
          </label>}
          {!row.deleted_at && body?.forwarded && <small className="muted">Forwarded</small>}
          {!row.deleted_at && body?.replyTo && <blockquote className="dm-reply">{replyPreview(body.replyTo)}</blockquote>}
          <p dir="auto">{row.deleted_at ? <em>Message deleted</em>
            : body?.text ?? (body === null ? 'This message could not be decrypted.' : privateKey ? 'Encrypted message' : 'Unlock to read this message.')}</p>
          <div className="dm-message-info"><time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
            {!selectedIds && body?.text && !row.deleted_at && <button className="text-button" onClick={() => setTranslateId(row.id)}>Translate</button>}
            {!selectedIds && !own && !row.deleted_at && <button className="text-button" aria-label="Report message" onClick={() => setReport(row.id)}><Icon name="flag" size={13} /> Report</button>}
            {!selectedIds && own && !row.deleted_at && <button className="text-button" onClick={() => { setIssue(''); setHideOnly(false); setDeleteIds([row.id]); }}>Delete for everyone</button>}
          </div>
        </article>;
      })}
    </div>
    {canSend ? <form className="dm-compose form-stack" onSubmit={send}>
      {replyTo && <div className="dm-actions"><blockquote className="dm-reply">{replyPreview(replyTo)}</blockquote>
        <button type="button" className="text-button" onClick={() => setReplyTo(null)}>Cancel reply</button></div>}
      <label>Message<textarea name="message" rows={2} maxLength={2000} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)}
        enterKeyHint={enterToSend ? 'send' : 'enter'} onKeyDown={event => {
          if (!enterToSend || event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat && !busy && draft.trim()) event.currentTarget.form.requestSubmit();
        }} required /></label>
      <label className="dm-checkbox"><input type="checkbox" checked={enterToSend} onChange={event => {
        const checked = event.target.checked;
        setEnterToSend(checked);
        try { localStorage.setItem('blogdex-enter-to-send', checked ? 'on' : 'off'); } catch { /* Storage may be disabled. */ }
      }} /> Enter to send{enterToSend && <span className="muted">Shift+Enter for a new line</span>}</label>
      <button className="button primary" disabled={busy || !draft.trim()}>{busy ? 'Sending…' : 'Send'}</button>
    </form> : composerStatus && <p className="dm-hint muted">{composerStatus}</p>}
    {showSafety && <Modal title="Verify encryption" onClose={() => setShowSafety(false)}>
      <div className="modal-body form-stack"><p>Compare this code with your contact through a trusted channel. Both codes should match.</p><code className="dm-code">{secret.data?.safetyCode}</code></div>
    </Modal>}
    {report && <ReportMessage messageId={report} onClose={() => setReport(null)} />}
    {translationText && <TranslateMessage text={translationText} onClose={() => setTranslateId(null)} />}
    {forwarding && <ForwardMessages identity={identity} texts={selectedTexts} onClose={() => setForwarding(false)} onDone={() => {
      setForwarding(false); setSelectedIds(null); refreshDms(); notify('Messages forwarded.');
    }} />}
    {(deleteIds || clearing) && <Modal title={clearing ? 'Clear conversation?' : hideOnly ? 'Delete for me?' : 'Delete for everyone?'} onClose={() => {
      if (!busy) { setDeleteIds(null); setClearing(false); }
    }}>
      <div className="modal-body form-stack">
        <p>{clearing ? 'Existing messages will disappear from your inbox. The other person keeps their copy.'
          : hideOnly ? 'The selected messages disappear from your inbox. The other person keeps their copy.'
            : 'The selected messages disappear from both conversations. The recipient may already have read or saved them.'}</p>
        <ErrorBox message={issue} />
        <div className="modal-actions"><button className="button secondary" disabled={busy} onClick={() => {
          setDeleteIds(null); setClearing(false);
        }}>Cancel</button>
          <button className="button danger-subtle" disabled={busy} onClick={clearing ? clearConversation : deleteMessage}>
            {busy ? 'Working…' : clearing ? 'Clear conversation' : hideOnly ? 'Delete for me' : 'Delete for everyone'}</button></div>
      </div>
    </Modal>}
  </div>;
}

function TranslateMessage({ text, onClose }) {
  const [from, setFrom] = useState('en');
  const [to, setTo] = useState('hi');
  const [result, setResult] = useState('');
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);
  async function translate(event) {
    event.preventDefault();
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setProgress('Preparing translation…'); setResult(''); setError('');
    let translator;
    try {
      translator = await globalThis.Translator.create({
        sourceLanguage: from, targetLanguage: to, signal,
        monitor: monitor => monitor.addEventListener('downloadprogress', event => {
          if (!signal.aborted) setProgress(`Downloading language data… ${Math.round(event.loaded * 100)}%`);
        }),
      });
      setProgress('Translating…');
      const translated = await translator.translate(text, { signal });
      if (!signal.aborted) setResult(translated);
    } catch {
      if (!signal.aborted) setError('This language pair is unavailable on this device. Try a different pair.');
    } finally {
      translator?.destroy();
      if (!signal.aborted) setProgress(null);
    }
  }
  return <Modal title="Translate message" onClose={onClose}>
    {globalThis.Translator ? <form className="modal-body form-stack" onSubmit={translate}>
      <p>This translation runs on your device. Your browser may download language files first.</p>
      <label>Original language<select value={from} disabled={Boolean(progress)} onChange={event => { setFrom(event.target.value); setResult(''); }}>{languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
      <label>Translate to<select value={to} disabled={Boolean(progress)} onChange={event => { setTo(event.target.value); setResult(''); }}>{languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
      <button className="button primary" disabled={Boolean(progress) || from === to}>Translate</button>
      {progress && <p role="status">{progress}</p>}
      <ErrorBox message={error} />
      {result && <p className="dm-report-reason" lang={to} dir="auto" aria-live="polite">{result}</p>}
    </form> : <p className="modal-body">This browser doesn’t support on-device translation.</p>}
  </Modal>;
}

function ForwardMessages({ identity, texts, onClose, onDone }) {
  const { profile, version } = useApp();
  const [input, setInput] = useState('');
  const [term, setTerm] = useState('');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(null);
  const load = useCallback(async () => check(await supabase.rpc('blogdex_dm_people', {
    search_term: term, following_only: true,
  }).order('username').limit(30)), [term]);
  const list = useDmQuery(load, version);
  async function forward(event) {
    event.preventDefault();
    if (!target || !texts.length || !texts.every(Boolean)) return;
    setBusy(true); setError('');
    try {
      const state = check(await supabase.rpc('blogdex_dm_state', { target_id: target }).maybeSingle());
      if (!state?.can_send || !state.public_key) throw new Error('This person is unavailable for encrypted messages.');
      const { key } = await openConversation(profile.id, identity.record.public_key, identity.privateKey, target, state.public_key);
      const content = JSON.stringify(texts);
      if (pending.current?.target !== target || pending.current?.content !== content) {
        const encrypted = await Promise.all(texts.map(text => sealMessage(key, profile.id, target, text, { forwarded: true })));
        pending.current = { target, content, encrypted };
      }
      check(await supabase.rpc('blogdex_forward_dms', { target_id: target, encrypted_messages: pending.current.encrypted }));
      onDone();
    } catch (error) { setError(dmError(error)); }
    finally { setBusy(false); }
  }
  return <Modal title="Forward messages" onClose={() => { if (!busy) onClose(); }}>
    <div className="modal-body form-stack">
      <form className="admin-search" role="search" aria-label="Find forwarding recipient" onSubmit={event => {
        event.preventDefault(); setTarget(''); setTerm(input.trim().replace(/^@/, ''));
      }}>
        <input aria-label="Find someone you follow" placeholder="Name or username" maxLength={51} value={input} disabled={busy}
          onChange={event => { setInput(event.target.value); if (!event.target.value) setTerm(''); }} />
        <button className="button secondary small-button" disabled={busy}>Search</button>
      </form>
      <ErrorBox message={list.error || error} />
      {!list.data && !list.error ? <Spinner /> : list.data?.length ? <form className="form-stack" onSubmit={forward}>
        <label>Recipient<select value={target} onChange={event => setTarget(event.target.value)} disabled={busy} required>
          <option value="">Choose someone you follow</option>
          {list.data.map(person => <option key={person.person_id} value={person.person_id}>{person.display_name} (@{person.username})</option>)}
        </select></label>
        <button className="button primary" disabled={busy || !target || !texts.length || !texts.every(Boolean)}>
          {busy ? 'Forwarding…' : `Forward ${texts.length === 1 ? 'message' : `${texts.length} messages`}`}
        </button>
      </form> : !list.error && <p className="muted">No people found. Search people you follow by name or username.</p>}
    </div>
  </Modal>;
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
