import { useEffect, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import PostCard from '../components/PostCard';
import { utilities } from '../components/CampusContent';
import { Empty, ErrorBox, Spinner } from '../components/ui';
import { useApp } from '../context';
import { check, friendlyError, supabase } from '../lib';

const sections = {
  events: ['Events', 'event', 'New event'],
  clubs: ['Clubs', 'club', 'Create club'],
  gigs: ['Gigs', 'gig', 'Post a gig'],
  blogs: ['Blogs', 'blog', 'Write a blog'],
  challenges: ['Challenges', 'challenge', 'New challenge'],
  utilities: ['Campus utilities', 'utility', 'New listing'],
  drafts: ['Blog drafts', 'blog'],
};

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}
function calendarBounds(month) {
  const [year, number] = month.split('-').map(Number);
  return [new Date(year, number - 1, 1), new Date(year, number, 1)];
}
function eventDay(post) {
  return new Date(post.details.starts_at).getDate();
}

export default function CampusHub() {
  const { section } = useParams();
  const selected = Object.hasOwn(sections, section) ? section : 'events';
  return <section className="main-column">
    <nav className="dm-tabs admin-tabs" aria-label="Campus resources">
      {Object.entries(sections).map(([key, [title]]) => <NavLink key={key} to={`/campus/${key}`}>{title}</NavLink>)}
    </nav>
    <CampusListings key={selected} section={selected} />
  </section>;
}

function CampusListings({ section }) {
  const { profile, membership, isAdmin, version, openCompose } = useApp();
  const [title, type, createLabel] = sections[section];
  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [day, setDay] = useState(null);
  const [category, setCategory] = useState('');
  const [mode, setMode] = useState('');
  const [skills, setSkills] = useState('');
  const [minimum, setMinimum] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [limit, setLimit] = useState(30);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const canCreate = createLabel && (type !== 'challenge' || isAdmin)
    && (type !== 'club' || isAdmin || ['moderator','organiser'].includes(membership.campus_role));
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        let query = supabase.from('blogdex_feed').select('*').eq('entry_type', type)
          .eq('draft', section === 'drafts').limit(limit);
        if (section === 'events') {
          const [start, end] = calendarBounds(month);
          const endTime = date => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
          query = query.gte('details->>starts_at', endTime(start)).lt('details->>starts_at', endTime(end))
            .order('details->>starts_at', { ascending: true });
        } else query = query.order('created_at', { ascending: false });
        if (section === 'drafts') query = query.eq('author_id', profile.id);
        if (section === 'challenges') query = query.eq('details->>month', month);
        if (category) query = query.eq('details->>category', category);
        if (mode) query = query.eq('details->>work_mode', mode);
        if (skills.trim()) query = query.ilike('details->>skills', `%${skills.trim().replace(/[\\%_]/g, '\\$&')}%`);
        if (minimum !== '') query = query.gte('gig_pay', Number(minimum)).eq('details->>currency', currency.trim().toUpperCase());
        const data = check(await query);
        if (active) { setRows(data); setError(''); }
      } catch (error) { if (active) setError(friendlyError(error)); }
    })();
    return () => { active = false; };
  }, [type, section, month, category, mode, skills, minimum, currency, profile.id, limit, version]);
  const shown = day === null ? rows : rows?.filter(post => eventDay(post) === day);
  const [start, end] = calendarBounds(month);
  const days = new Date(end.getFullYear(), end.getMonth(), 0).getDate();
  return <>
    <div className="page-heading"><h1>{title}</h1>
      {canCreate && <button className="button primary" onClick={() => openCompose(type)}>{createLabel}</button>}
      {section === 'blogs' && <Link to="/campus/drafts" className="button secondary">My drafts</Link>}</div>
    {section === 'events' && <div className="campus-panel form-stack">
      <label>Calendar month<input type="month" value={month} onChange={event => {
        if (event.target.value) { setMonth(event.target.value); setDay(null); setLimit(30); setRows(null); }
      }} required /></label>
      <div className="campus-calendar" aria-label="Event calendar">
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(label => <strong key={label}>{label}</strong>)}
        {Array.from({ length: start.getDay() }, (_, index) => <span key={`blank-${index}`} />)}
        {Array.from({ length: days }, (_, index) => {
          const date = index + 1;
          const count = rows?.filter(post => eventDay(post) === date).length || 0;
          return <button key={date} className={day === date ? 'calendar-selected' : ''} aria-pressed={day === date}
            aria-label={`Day ${date}, ${count} loaded events`} onClick={() => setDay(day === date ? null : date)}>
            {date}{count > 0 && <small>{count}</small>}
          </button>;
        })}
      </div>
      {day !== null && <button className="text-button" onClick={() => setDay(null)}>Show the whole month</button>}
    </div>}
    {section === 'challenges' && <div className="campus-panel form-stack">
      <label>Challenge month (UTC)<input type="month" value={month} onChange={event => {
        if (event.target.value) { setMonth(event.target.value); setRows(null); }
      }} required /></label>
      <MonthlyLeaderboard key={month} month={month} />
    </div>}
    {section === 'gigs' && <div className="campus-tools campus-panel form-stack">
      <label>Skill<input value={skills} maxLength={80} onChange={event => setSkills(event.target.value)} /></label>
      <label>Work mode<select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="">Any</option><option value="remote">Remote</option><option value="on_campus">On campus</option>
      </select></label>
      <label>Minimum pay<input type="number" min="0" value={minimum} onChange={event => setMinimum(event.target.value)} /></label>
      <label>Currency code<input value={currency} maxLength={3} onChange={event => setCurrency(event.target.value)} /></label>
    </div>}
    {section === 'utilities' && <div className="campus-panel form-stack"><label>Category<select value={category} onChange={event => setCategory(event.target.value)}>
      <option value="">All categories</option>{Object.entries(utilities).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label></div>}
    <ErrorBox message={error} />
    {!shown && !error ? <Spinner /> : shown?.length ? <div className="feed-list">
      {shown.map(post => <PostCard key={post.id} post={post} />)}
    </div> : !error && <Empty title={day === null ? `No ${title.toLowerCase()} yet.` : 'No events on this day.'} />}
    {rows?.length === limit && limit < 990 && <button className="button secondary load-more" onClick={() => setLimit(count => count + 30)}>Load more</button>}
  </>;
}

function MonthlyLeaderboard({ month }) {
  const { version } = useApp();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    supabase.rpc('blogdex_month_leaderboard', { challenge_month: month }).then(result => {
      if (!active) return;
      if (result.error) setError(friendlyError(result.error));
      else { setRows(result.data); setError(''); }
    });
    return () => { active = false; };
  }, [month, version]);
  return <div><h2>Monthly campus leaderboard</h2><ErrorBox message={error} />
    {rows?.length ? <ol>{rows.map(row => <li key={row.university}>{row.university} · {row.points} points</li>)}</ol>
      : rows && <p className="muted">No scores yet.</p>}
  </div>;
}

export function DeadlineReminders() {
  const { profile, version } = useApp();
  const [events, setEvents] = useState([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const reminders = check(await supabase.from('blogdex_rsvps').select('event_id').eq('reminder', true).eq('user_id', profile.id));
        const now = new Date();
        const result = reminders.length ? check(await supabase.from('blogdex_feed').select('id,title,details')
          .in('id', reminders.map(row => row.event_id))
          .gte('details->>deadline', now.toISOString().replace(/\.\d{3}Z$/, 'Z'))
          .lte('details->>deadline', new Date(+now + 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z'))
          .order('details->>deadline')) : [];
        if (active) { setEvents(result); setError(''); }
      } catch (error) { if (active) setError(friendlyError(error)); }
    })();
    return () => { active = false; };
  }, [profile.id, version]);
  return <><ErrorBox message={error} />{events.length > 0 && <div className="campus-panel">
    <h2>Registration deadlines</h2>{events.map(event => <p key={event.id}>
      <Link to={`/post/${event.id}`}>{event.title}</Link> · {new Date(event.details.deadline).toLocaleString()}
    </p>)}</div>}</>;
}
