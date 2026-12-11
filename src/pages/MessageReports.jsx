import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../context';
import { check, friendlyError, supabase, timeAgo } from '../lib';
import { Empty, ErrorBox, Spinner } from '../components/ui';

export default function MessageReports() {
  const { notify } = useApp();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null);
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion(value => value + 1);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = check(await supabase.from('blogdex_dm_reports')
          .select('message_id,reason,status,created_at,sender:blogdex_profiles!blogdex_dm_reports_sender_id_fkey(username),reporter:blogdex_profiles!blogdex_dm_reports_reporter_id_fkey(username)')
          .eq('status', 'open').order('created_at', { ascending: false }).order('message_id')
          .range(page * 30, (page + 1) * 30));
        if (!cancelled) { setRows(data); setError(''); }
      } catch (error) {
        if (!cancelled) setError(['42P01', 'PGRST205'].includes(error?.code)
          ? 'Apply the messaging migration to review message reports.' : friendlyError(error));
      }
    })();
    return () => { cancelled = true; };
  }, [page, version]);
  async function resolve(id, status) {
    setBusy(id);
    try {
      check(await supabase.from('blogdex_dm_reports').update({ status }).eq('message_id', id).select('message_id').single());
      notify(status === 'resolved' ? 'Report resolved.' : 'Report dismissed.'); refresh();
    } catch (error) { setError(friendlyError(error)); }
    finally { setBusy(null); }
  }
  return <>
    <div className="section-heading"><h2>Open message reports</h2><button className="text-button" onClick={refresh}>Refresh</button></div>
    <ErrorBox message={error} onRetry={refresh} />
    {!rows && !error ? <Spinner /> : rows && !rows.length ? <Empty icon="shield" title="No open message reports." /> : rows &&
      <div className="admin-list">{rows.slice(0, 30).map(row => <div key={row.message_id} className="report-card">
        <div className="report-heading"><span>{timeAgo(row.created_at)}</span><span className="dm-code">{row.message_id}</span></div>
        <p className="report-reason dm-report-reason">{row.reason}</p>
        <div className="muted">Reported by @{row.reporter?.username || 'unavailable'} · Sender {row.sender
          ? <Link to={`/profile/${row.sender.username}`}>@{row.sender.username}</Link> : 'unavailable'}</div>
        <div className="report-actions">
          <button className="button secondary small-button" disabled={Boolean(busy)} onClick={() => resolve(row.message_id, 'dismissed')}>Dismiss</button>
          <button className="button primary small-button" disabled={Boolean(busy)} onClick={() => resolve(row.message_id, 'resolved')}>Resolve</button>
        </div>
      </div>)}</div>}
    {(page > 0 || rows?.length > 30) && <div className="dm-paging">
      <button className="button secondary small-button" disabled={!page || (!rows && !error)} onClick={() => {
        setRows(null); setPage(value => value - 1);
      }}>Previous</button>
      <button className="button secondary small-button" disabled={!rows || rows.length <= 30} onClick={() => {
        setRows(null); setPage(value => value + 1);
      }}>Next</button>
    </div>}
  </>;
}
