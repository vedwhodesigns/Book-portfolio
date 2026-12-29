// Home: the phone-first start screen. What needs you, what's next, how each brand is doing, what just went out.
import { api, fmtNum, fmtTime, fmtDate, relTime, dayKey, todayKey, addDays } from '../api.js';
import { useApp, useAsync, Icon, Spinner, PfMark, Avatar, Btn, Card, Pill } from '../ui.jsx';

const SHORTCUTS = [
  ['competitors', 'Competitors', 'compare'],
  ['lab', 'Video Lab', 'download'],
  ['calendar', 'Calendar', 'calendar'],
  ['queue', 'Queue', 'list'],
  ['planner', 'Planner', 'board'],
  ['inbox', 'DMs', 'inbox'],
  ['accounts', 'Accounts', 'users'],
  ['library', 'Library', 'image'],
  ['settings', 'Settings', 'settings'],
];

const dayLabel = (d) => {
  const k = dayKey(d);
  return k === todayKey() ? 'Today' : k === addDays(todayKey(), 1) ? 'Tomorrow' : fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short' });
};
const greeting = () => {
  const h = Number(new Intl.DateTimeFormat('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
const Thumb = ({ src }) => (src ? <img className="h-thumb" src={src} alt="" loading="lazy" /> : <span className="h-thumb" />);

/** Group cross-posts (same group, same minute) into one row with both platform marks. */
function groupUpcoming(list) {
  const out = [];
  const byKey = new Map();
  for (const p of list) {
    const k = p.group_id || p.id;
    if (byKey.has(k)) { const g = byKey.get(k); g.platforms.push(p.platform); g.accounts.push(p.username); g.needs_ok = g.needs_ok || p.needs_ok; continue; }
    const row = { ...p, platforms: [p.platform], accounts: [p.username] };
    byKey.set(k, row);
    out.push(row);
  }
  return out;
}

export default function Home() {
  const { openPost, accounts } = useApp();
  const { data: d, loading, reload } = useAsync(() => api('home'), []);
  if (loading && !d) return <div className="empty"><Spinner /></div>;
  if (!d) return null;
  const n = d.needs;
  const todo = [
    n.comments > 0 && { href: '#/comments', icon: 'inbox', tone: 'info', text: `${n.comments} comment repl${n.comments === 1 ? 'y' : 'ies'} to review` },
    n.needs_ok > 0 && { href: '#/queue', icon: 'alert', tone: 'warn', text: `${n.needs_ok} scheduled post${n.needs_ok === 1 ? ' needs' : 's need'} your OK to go out` },
    n.failed > 0 && { href: '#/queue?tab=failed', icon: 'alert', tone: 'bad', text: `${n.failed} post${n.failed === 1 ? '' : 's'} failed` },
    n.reconnect > 0 && { href: '#/accounts', icon: 'alert', tone: 'bad', text: `${n.reconnect} account${n.reconnect === 1 ? ' needs' : 's need'} reconnecting` },
    n.approvals > 0 && { href: '#/plans', icon: 'sparkle', tone: 'info', text: `${n.approvals} plan${n.approvals === 1 ? '' : 's'} from Claude to approve` },
    n.drafts > 0 && { href: '#/queue?tab=drafts', icon: 'list', tone: '', text: `${n.drafts} draft${n.drafts === 1 ? '' : 's'} waiting` },
  ].filter(Boolean);
  const upcoming = groupUpcoming(d.upcoming);
  let lastDay = null;
  const brandAcct = (b) => accounts.find((a) => a.brand?.name === b);

  return (
    <div className="home">
      <div className="home-head">
        <div>
          <div className="tiny faint">{fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })}</div>
          <h1>{greeting()}</h1>
        </div>
        <Btn kind="ghost" iconOnly aria-label="Refresh" onClick={reload}>{loading ? <Spinner /> : <Icon name="refresh" size={18} />}</Btn>
      </div>

      <div className="home-cols"><div className="home-main">
      {todo.length > 0 && (
        <div className="h-todo">
          {todo.map((t) => (
            <a key={t.text} href={t.href} className={`h-todo-item ${t.tone}`}>
              <span className="ic"><Icon name={t.icon} size={18} /></span>
              <span className="grow">{t.text}</span>
              <span className="faint" aria-hidden="true"><Icon name="chevR" size={18} /></span>
            </a>
          ))}
        </div>
      )}

      {d.empty_slots.length > 0 && (
        <section className="h-sec">
          <div className="row between"><h2>Open slots</h2><span className="tiny faint">next 24 hours</span></div>
          <Card className="h-list">
            {d.empty_slots.map((e) => {
              const a = brandAcct(e.brand);
              return (
                <a key={e.brand} className="h-item h-slotrow" href={`#/compose${a ? `?account=${a.id}` : ''}`}>
                  <Avatar src={a?.profile_picture_url} name={e.brand} size={40} />
                  <span className="grow" style={{ minWidth: 0 }}>
                    <b className="ellipsis">{e.brand}</b>
                    <span className="tiny faint">{e.time ? `${e.time} · empty slot` : 'Empty slot'}</span>
                  </span>
                  <span className="h-add" aria-label={`Post for ${e.brand}`}><Icon name="plus" size={18} /></span>
                </a>
              );
            })}
          </Card>
        </section>
      )}

      <section className="h-sec">
        <div className="row between"><h2>Up next</h2><a className="tiny muted" href="#/calendar">Calendar →</a></div>
        {!upcoming.length ? (
          <a className="card h-empty" href="#/compose"><Icon name="plus" size={18} /> Nothing scheduled. Make a post</a>
        ) : (
          <Card className="h-list">
            {upcoming.map((p) => {
              const dl = dayLabel(p.scheduled_at);
              const head = dl !== lastDay ? (lastDay = dl) : null;
              return [
                head && <div key={`h${p.id}`} className="h-day">{head}</div>,
                <button key={p.id} className="h-item" onClick={() => openPost(p.id)}>
                  <Thumb src={p.thumb} />
                  <span className="grow" style={{ minWidth: 0 }}>
                    <span className="row" style={{ gap: 6 }}><b>{fmtTime(p.scheduled_at)}</b>{p.status === 'processing' && <Pill tone="info">Posting…</Pill>}{p.needs_ok && <Pill tone="warn">Needs your OK</Pill>}</span>
                    <span className="ellipsis small">{p.title || '(no caption)'}</span>
                    <span className="tiny faint ellipsis">{p.brand || `@${p.username}`}</span>
                  </span>
                  <span className="row" style={{ gap: 3 }}>{[...new Set(p.platforms)].map((pf) => <PfMark key={pf} platform={pf} size={16} />)}</span>
                </button>,
              ];
            })}
          </Card>
        )}
      </section>

      </div><div className="home-side">
      {d.brands.length > 0 && (
        <section className="h-sec">
          <div className="row between"><h2>Last 7 days</h2><a className="tiny muted" href="#/analytics">Analytics →</a></div>
          <div className="h-brands">
            {d.brands.map((b) => (
              <a key={b.brand} className="card h-brand" href="#/analytics">
                <div className="row between" style={{ gap: 6 }}>
                  <Avatar src={brandAcct(b.brand)?.profile_picture_url} name={b.brand} size={28} />
                  <span className="row" style={{ gap: 3 }}>{(b.platforms || []).map((pf) => <PfMark key={pf} platform={pf} size={14} />)}</span>
                </div>
                <b className="ellipsis small">{b.brand}</b>
                <div className="h-big">{fmtNum(b.views_7d)}</div>
                <div className="tiny faint">views · {b.posts_7d} post{b.posts_7d === 1 ? '' : 's'}</div>
                <div className="tiny faint">{fmtNum(b.followers)} followers</div>
              </a>
            ))}
          </div>
        </section>
      )}

      {d.recent.length > 0 && (
        <section className="h-sec">
          <h2>Just posted</h2>
          <Card className="h-list">
            {d.recent.map((p) => (
              <button key={p.id} className="h-item" onClick={() => openPost(p.id)}>
                <Thumb src={p.thumb} />
                <span className="grow" style={{ minWidth: 0 }}>
                  <span className="ellipsis small"><b>{p.title || '(no caption)'}</b></span>
                  <span className="tiny faint ellipsis">{p.brand || `@${p.username}`} · {relTime(p.published_at)}</span>
                </span>
                <span className="h-views"><PfMark platform={p.platform} size={14} /><b>{fmtNum(p.views)}</b><span className="tiny faint">views</span></span>
              </button>
            ))}
          </Card>
        </section>
      )}

      </div></div>

      <section className="h-sec h-shortcuts">
        <h2>Everything else</h2>
        <div className="h-grid">
          {SHORTCUTS.map(([path, label, icon]) => (
            <a key={path} href={`#/${path}`} className="h-tile"><span className="ic"><Icon name={icon} size={20} /></span>{label}</a>
          ))}
        </div>
      </section>
    </div>
  );
}
