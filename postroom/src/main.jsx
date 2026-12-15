import { render, Component } from 'preact';
import { useEffect, useState, useCallback, useMemo } from 'preact/hooks';
import './styles.css';
import { api, setTz } from './api.js';
import { AppCtx, Icon, Spinner, clearScreenCache } from './ui.jsx';
import Calendar from './pages/Calendar.jsx';
import Compose from './pages/Compose.jsx';
import Queue from './pages/Queue.jsx';
import Plans from './pages/Plans.jsx';
import Analytics from './pages/Analytics.jsx';
import Accounts from './pages/Accounts.jsx';
import Library from './pages/Library.jsx';
import Settings from './pages/Settings.jsx';
import Research from './pages/Research.jsx';
import Inbox from './pages/Inbox.jsx';
import Alerts from './pages/Alerts.jsx';
import Planner from './pages/Planner.jsx';
import Home from './pages/Home.jsx';
import Comments from './pages/Comments.jsx';
import Lab from './pages/Lab.jsx';
import Review from './pages/Review.jsx';
import { backfillPosters } from './posters.js';
import PostDrawer from './pages/PostDrawer.jsx';

const NAV = [
  { path: 'home', label: 'Home', icon: 'home' },
  { path: 'comments', label: 'Comments', icon: 'chat' },
  { path: 'calendar', label: 'Calendar', icon: 'calendar' },
  { path: 'queue', label: 'Queue', icon: 'list' },
  { path: 'inbox', label: 'DMs', icon: 'inbox' },
  { path: 'alerts', label: 'Alerts', icon: 'bell' },
  { path: 'review', label: 'Review', icon: 'film' },
  { path: 'planner', label: 'Planner', icon: 'board' },
  { path: 'plans', label: 'Approvals', icon: 'sparkle' },
  { path: 'analytics', label: 'Analytics', icon: 'chart' },
  { path: 'accounts', label: 'Accounts', icon: 'users' },
  { path: 'library', label: 'Library', icon: 'image' },
  { path: 'lab', label: 'Video Lab', icon: 'download' },
  { path: 'research', label: 'Research', icon: 'layers', ext: true },
  { path: 'settings', label: 'Settings', icon: 'settings' },
];
const PAGES = { home: Home, comments: Comments, calendar: Calendar, compose: Compose, queue: Queue, plans: Plans, analytics: Analytics, accounts: Accounts, library: Library, settings: Settings, research: Research, lab: Lab, inbox: Inbox, alerts: Alerts, planner: Planner, review: Review };

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { path: PAGES[path] ? path : 'home', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}

function Login({ onDone }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api('login', { method: 'POST', body: { password: pw } });
      onDone();
    } catch (x) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="login">
      <form class="card" onSubmit={submit}>
        <div class="logo-mark" style={{ width: 40, height: 40, borderRadius: 12 }}><Icon name="send" size={20} /></div>
        <h1>Postroom</h1>
        <p class="muted" style={{ marginTop: 0 }}>Schedule Instagram, YouTube and TikTok from one place.</p>
        <div class="field" style={{ marginTop: 18 }}>
          <label for="pw">Password</label>
          <input id="pw" class="input" type="password" autoFocus value={pw} onInput={(e) => setPw(e.currentTarget.value)} autoComplete="current-password" />
        </div>
        {err && <div class="notice bad" style={{ marginTop: 12 }}>{err}</div>}
        <button class="btn primary block" style={{ marginTop: 16, height: 40 }} disabled={busy || !pw}>{busy ? <Spinner /> : 'Sign in'}</button>
      </form>
    </div>
  );
}

function App() {
  const [authed, setAuthed] = useState(null);
  const [route, setRoute] = useState(parseHash());
  const [config, setConfig] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [plansCount, setPlansCount] = useState(0);
  const [unread, setUnread] = useState(0);
  const [alerts, setAlerts] = useState(0);
  const [toReply, setToReply] = useState(0);
  const [toCheck, setToCheck] = useState(0);
  const [toasts, setToasts] = useState([]);
  const [openId, setOpenId] = useState(null);
  // Side menu: full (icons + text) or slim (icons only). Remembered on this device; slim by default on narrower screens.
  const [navMin, setNavMin] = useState(() => { const v = localStorage.getItem('pr_nav_min'); return v == null ? window.innerWidth < 1200 : v === '1'; });
  const toggleNav = () => setNavMin((m) => { localStorage.setItem('pr_nav_min', m ? '0' : '1'); return !m; });
  const [bump, setBump] = useState(0);
  const [retrying, setRetrying] = useState(false);

  const toast = useCallback((msg, kind = '') => {
    const id = Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'bad' ? 6000 : 3200);
  }, []);

  const loadBasics = useCallback(async () => {
    const [cfg, accs, plans] = await Promise.all([api('config'), api('accounts'), api('plans')]);
    try { localStorage.setItem('prc:boot', JSON.stringify({ cfg, accs, plans: plans.length })); } catch { /* private mode */ }
    setTz(cfg.timezone);
    setConfig(cfg);
    setAccounts(accs);
    setPlansCount(plans.length);
    api('inbox/status').then((s) => setUnread(s.unread || 0)).catch(() => {});
    loadCounts();
  }, []);
  const loadCounts = useCallback(() => {
    api('notifications', { query: { limit: 1 } }).then((n) => setAlerts(n.unread || 0)).catch(() => {});
    api('inbox/comments/counts').then((c) => setToReply((c.drafts || 0) + (c.needs_you || 0))).catch(() => {});
    api('review/counts').then((c) => setToCheck(c.to_check || 0)).catch(() => {});
  }, []);

  useEffect(() => {
    // open instantly with what this device saw last time; the real answers replace it a moment later
    try {
      const boot = JSON.parse(localStorage.getItem('prc:boot') || 'null');
      if (boot?.cfg) { setTz(boot.cfg.timezone); setConfig(boot.cfg); setAccounts(boot.accs || []); setPlansCount(boot.plans || 0); setAuthed(true); }
    } catch { /* no cache */ }
    // keep trying while the server is starting or restarting, instead of spinning forever
    let tries = 0;
    const check = () => api('session').then((s) => { setRetrying(false); setAuthed(s.authed); }).catch(() => {
      tries += 1;
      setRetrying(true);
      setTimeout(check, Math.min(5000, 1500 * tries));
    });
    check();
    // Keep the service worker registered so phone notifications work once turned on (Alerts page).
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    const onHash = () => setRoute(parseHash());
    const onOut = () => { clearScreenCache(); setAuthed(false); };
    window.addEventListener('hashchange', onHash);
    const seen = new Set();
    const report = (message, stack) => {
      const key = String(message).slice(0, 80);
      if (seen.has(key) || seen.size > 20) return;
      seen.add(key);
      fetch('/api/client-error', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: String(message), stack: stack ? String(stack) : null, page: location.hash || '#/', ua: navigator.userAgent }) }).catch(() => {});
    };
    window.addEventListener('error', (e) => report(e.message, e.error?.stack));
    window.addEventListener('unhandledrejection', (e) => report(e.reason?.message || e.reason, e.reason?.stack));
    window.addEventListener('postroom:signedout', onOut);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('postroom:signedout', onOut); };
  }, []);

  useEffect(() => {
    if (!authed) return;
    let stop = false, tries = 0;
    const boot = () => loadBasics().then(() => { setRetrying(false); return api('config'); }).then((cfg) => {
      // quietly make preview images for videos that arrived without one
      setTimeout(() => backfillPosters(cfg.storage?.mode, () => setBump((b) => b + 1)), 2500);
    }).catch(() => {
      if (stop) return;
      tries += 1;
      setRetrying(true);
      setTimeout(boot, Math.min(5000, 1500 * tries));
    });
    boot();
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadCounts(); }, 60000);
    // OAuth round-trip messages
    const q = new URLSearchParams(location.search);
    // "Share → Postroom" from Instagram / YouTube on the phone (manifest share_target): open Video Lab with the link
    const shared = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
    if (/https:\/\//.test(shared)) {
      const link = /https:\/\/[^\s]+/.exec(shared)[0];
      history.replaceState(null, '', `/#/lab?url=${encodeURIComponent(link)}`);
      location.hash = `#/lab?url=${encodeURIComponent(link)}`;
    }
    if (q.get('connected')) toast(`Connected ${q.get('connected').replace(':', ' @')}`);
    if (q.get('error')) toast(q.get('error'), 'bad');
    if (q.get('connected') || q.get('error')) history.replaceState(null, '', `/${location.hash}`);
    return () => { stop = true; clearInterval(t); };
  }, [authed]);

  const ctx = useMemo(() => ({
    config,
    accounts,
    toast,
    openPost: setOpenId,
    refresh: () => { setBump((b) => b + 1); loadBasics().catch(() => {}); },
    refreshCounts: loadCounts,
    bump,
    go: (path) => { location.hash = `#/${path}`; },
  }), [config, accounts, toast, bump, loadBasics, loadCounts]);

  const waiting = <div class="login"><div class="col" style={{ alignItems: 'center', gap: 10 }}><Spinner />{retrying && <span class="small muted">Reconnecting to Postroom…</span>}</div></div>;
  if (authed === null) return waiting;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;
  if (!config) return waiting;

  const Page = PAGES[route.path];
  const needsAttention = accounts.filter((a) => a.status !== 'active').length;
  return (
    <AppCtx.Provider value={ctx}>
      <div class={`shell ${navMin ? 'nav-min' : ''}`}>
        <nav class="side" aria-label="Main">
          <div class="logo">
            <span class="logo-mark"><Icon name="send" size={15} /></span><span class="nav-lbl">Postroom</span>
            <button class="nav-toggle" onClick={toggleNav} title={navMin ? 'Show the full menu' : 'Icons only'} aria-label={navMin ? 'Show the full menu' : 'Icons only'} aria-expanded={!navMin}>
              <Icon name={navMin ? 'chevR' : 'chevL'} size={16} />
            </button>
          </div>
          <a href="#/compose" class="btn primary compose-btn" title="New post"><Icon name="plus" size={16} /><span class="nav-lbl"> New post</span></a>
          <div class="nav col" style={{ gap: 2 }}>
            {NAV.map((n) => [
              n.ext && <div key={`${n.path}-h`} class="tiny faint nav-lbl nav-head" style={{ padding: '14px 10px 4px', textTransform: 'uppercase', letterSpacing: '.05em', fontWeight: 600 }}>Extensions</div>,
              <a key={n.path} href={`#/${n.path}`} class={route.path === n.path ? 'on' : ''} title={n.label}>
                <Icon name={n.icon} />
                <span class="nav-lbl">{n.label}</span>
                {n.path === 'plans' && plansCount > 0 && <span class="badge">{plansCount}</span>}
                {n.path === 'inbox' && unread > 0 && <span class="badge">{unread}</span>}
                {n.path === 'alerts' && alerts > 0 && <span class="badge">{alerts}</span>}
                {n.path === 'comments' && toReply > 0 && <span class="badge">{toReply}</span>}
                {n.path === 'review' && toCheck > 0 && <span class="badge">{toCheck}</span>}
                {n.path === 'accounts' && needsAttention > 0 && <span class="badge" title="Needs attention">!</span>}
              </a>,
            ])}
          </div>
          <div class="side-foot tiny faint nav-lbl">Times in {config.timezone}</div>
        </nav>
        <main class="main" id="main">
          <Page params={route.params} key={route.path} />
        </main>
        <nav class="tabbar" aria-label="Main">
          {[['home', 'Home', 'home'], ['comments', 'Comments', 'chat'], ['compose', 'Post', 'plus'], ['review', 'Review', 'film'], ['analytics', 'Analytics', 'chart'], ['alerts', 'Alerts', 'bell']].map(([p, l, i]) => (
            <a key={p} href={`#/${p}`} aria-current={route.path === p ? 'page' : undefined} class={`${route.path === p ? 'on' : ''} ${p === 'compose' ? 'plus' : ''}`}>
              <span class="ic"><Icon name={i} size={p === 'compose' ? 22 : 21} stroke={route.path === p ? 2.2 : 1.8} /></span><span class="lbl">{l}</span>
              {p === 'comments' && toReply > 0 && <span class="badge">{toReply > 99 ? '99+' : toReply}</span>}
              {p === 'review' && toCheck > 0 && <span class="badge">{toCheck > 99 ? '99+' : toCheck}</span>}
              {p === 'alerts' && alerts > 0 && <span class="badge">{alerts > 99 ? '99+' : alerts}</span>}
              {p === 'home' && (needsAttention > 0 || plansCount > 0) && <span class="badge dot-badge" aria-label="Needs attention" />}
            </a>
          ))}
        </nav>
      </div>
      {openId && <PostDrawer id={openId} onClose={() => setOpenId(null)} />}
      <div class="toasts" aria-live="polite">
        {toasts.map((t) => <div key={t.id} class={`toast ${t.kind}`}>{t.kind === 'bad' && <Icon name="alert" size={16} />}{t.msg}</div>)}
      </div>
    </AppCtx.Provider>
  );
}

// If anything on a screen crashes, show what happened and a way out instead of a blank page. The remembered screens
// on this device are cleared first, because stale remembered data is the most likely cause.
class Guard extends Component {
  state = { error: null };
  componentDidCatch(error) {
    console.error(error);
    clearScreenCache();
    try { localStorage.removeItem('prc:boot'); } catch { /* private mode */ }
    this.setState({ error });
  }
  render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <div class="login"><div class="card pad col" style={{ gap: 10, maxWidth: 420 }}>
        <h2 style={{ margin: 0 }}>Postroom hit a snag</h2>
        <span class="small muted">This screen crashed. Reloading usually fixes it. If it keeps happening, send Claude this:</span>
        <code class="small" style={{ wordBreak: 'break-word' }}>{location.hash || '#/'} · {String(e.message || e).slice(0, 200)}</code>
        <button class="btn primary" onClick={() => location.reload()}>Reload</button>
      </div></div>
    );
  }
}
render(<Guard><App /></Guard>, document.getElementById('app'));
window.__postroomStarted = true;
try { sessionStorage.removeItem('pr-reloads'); } catch { /* private mode */ }
