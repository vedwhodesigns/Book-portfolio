import { Component, useEffect, useState, useCallback, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@astryxdesign/core/theme';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { useToast } from '@astryxdesign/core/Toast';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import './styles.css';
import { api, setTz } from './api.js';
import { AppCtx, Icon, Spinner, clearScreenCache, Btn, Card, Notice, TextField } from './ui.jsx';
import Home from './pages/Home.jsx';
import Comments from './pages/Comments.jsx';
import { backfillPosters } from './posters.js';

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
  { path: 'competitors', label: 'Competitors', icon: 'compare' },
  { path: 'brain', label: 'Algorithm brain', icon: 'sparkle' },
  { path: 'accounts', label: 'Accounts', icon: 'users' },
  { path: 'library', label: 'Library', icon: 'image' },
  { path: 'lab', label: 'Video Lab', icon: 'download' },
  { path: 'research', label: 'Research', icon: 'layers', ext: true },
  { path: 'settings', label: 'Settings', icon: 'settings' },
];
// Home and Comments come with the app. Every other screen is its own file: fetched when it is first opened, or in a quiet
// moment after the start, so it is already there by the time it is tapped.
const ready = { home: Home, comments: Comments };
const LATER = {
  calendar: () => import('./pages/Calendar.jsx'),
  compose: () => import('./pages/Compose.jsx'),
  queue: () => import('./pages/Queue.jsx'),
  plans: () => import('./pages/Plans.jsx'),
  analytics: () => import('./pages/Analytics.jsx'),
  accounts: () => import('./pages/Accounts.jsx'),
  library: () => import('./pages/Library.jsx'),
  settings: () => import('./pages/Settings.jsx'),
  research: () => import('./pages/Research.jsx'),
  lab: () => import('./pages/Lab.jsx'),
  competitors: () => import('./pages/Competitors.jsx'),
  brain: () => import('./pages/Brain.jsx'),
  inbox: () => import('./pages/Inbox.jsx'),
  alerts: () => import('./pages/Alerts.jsx'),
  planner: () => import('./pages/Planner.jsx'),
  review: () => import('./pages/Review.jsx'),
  post: () => import('./pages/PostDrawer.jsx'),
  guest: () => import('./pages/GuestBrain.jsx'),
};
// A creator's private brain page: opened by its link, without the rest of Postroom and without a password
const GUEST = /^#\/reel-test\/([\w-]{24,64})/;
const guestToken = () => GUEST.exec(location.hash)?.[1] || null;
const isPage = (p) => p !== 'post' && p !== 'guest' && (Object.hasOwn(ready, p) || Object.hasOwn(LATER, p));
const fetchScreen = (name) => (ready[name] ? Promise.resolve() : LATER[name]().then((m) => { ready[name] = m.default; }));
/** Shows a screen; the first time it may have to be fetched. */
function Screen({ name, quiet, ...props }) {
  const [failed, setFailed] = useState(false);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (ready[name]) return undefined;
    let on = true;
    fetchScreen(name).then(() => on && redraw((n) => n + 1)).catch(() => {
      if (!on) return;
      // usually: Postroom was updated since this page was opened, and the old file is gone. Load the new version, once.
      let last = 0;
      try { last = Number(sessionStorage.getItem('pr-refetch') || 0); sessionStorage.setItem('pr-refetch', String(Date.now())); } catch { /* private mode */ }
      if (navigator.onLine !== false && Date.now() - last > 30000) location.reload(); else setFailed(true);
    });
    return () => { on = false; };
  }, [name]);
  const C = ready[name];
  if (C) return <C {...props} />;
  if (failed) return <Notice tone="bad" action={<Btn size="sm" onClick={() => location.reload()}>Try again</Btn>}>This screen didn't load. Check the connection.</Notice>;
  return quiet ? null : <div className="empty"><Spinner /></div>;
}
/** After the first screen is up: fetch the others one by one, only while the phone has nothing else to do. */
function fetchTheRest() {
  if (navigator.connection?.saveData) return;
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 400));
  const left = ['review', 'analytics', 'compose', 'alerts', 'post', ...Object.keys(LATER).filter((n) => n !== 'guest')];
  const next = () => { const n = left.shift(); if (n) idle(() => fetchScreen(n).catch(() => {}).then(next)); };
  setTimeout(next, 1500);
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, qs] = h.split('?');
  return { path: isPage(path) ? path : 'home', params: Object.fromEntries(new URLSearchParams(qs || '')) };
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
    <div className="login">
      <form className="card" onSubmit={submit}>
        <div className="logo-mark" style={{ width: 40, height: 40, borderRadius: 12 }}><Icon name="send" size={20} /></div>
        <h1>Postroom</h1>
        <p className="muted" style={{ marginTop: 0 }}>Schedule Instagram, YouTube and TikTok from one place.</p>
        <TextField id="pw" label="Password" style={{ marginTop: 18 }} type="password" autoFocus value={pw} onChange={(e) => setPw(e.currentTarget.value)} autoComplete="current-password" />
        {err && <Notice tone="bad" style={{ marginTop: 12 }}>{err}</Notice>}
        <Btn type="submit" kind="primary" block style={{ marginTop: 16, height: 40 }} disabled={busy || !pw}>{busy ? <Spinner /> : 'Sign in'}</Btn>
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
  const [openId, setOpenId] = useState(null);
  // Side menu: full (icons + text) or slim (icons only). Remembered on this device; slim by default on narrower screens.
  const [navMin, setNavMin] = useState(() => { const v = localStorage.getItem('pr_nav_min'); return v == null ? window.innerWidth < 1200 : v === '1'; });
  const toggleNav = () => setNavMin((m) => { localStorage.setItem('pr_nav_min', m ? '0' : '1'); return !m; });
  const [bump, setBump] = useState(0);
  const [retrying, setRetrying] = useState(false);

  const showToast = useToast();
  const toast = useCallback((msg, kind = '') => {
    showToast({ body: String(msg), type: kind === 'bad' ? 'error' : 'info', isAutoHide: true, autoHideDuration: kind === 'bad' ? 6000 : 3200, uniqueID: String(msg) });
  }, [showToast]);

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
    fetchTheRest();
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

  const waiting = <div className="login"><div className="col" style={{ alignItems: 'center', gap: 10 }}><Spinner />{retrying && <span className="small muted">Reconnecting to Postroom…</span>}</div></div>;
  if (authed === null) return waiting;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;
  if (!config) return waiting;

  const needsAttention = accounts.filter((a) => a.status !== 'active').length;
  return (
    <AppCtx.Provider value={ctx}>
      <div className={`shell ${navMin ? 'nav-min' : ''}`}>
        <nav className="side" aria-label="Main">
          <div className="logo">
            <span className="logo-mark"><Icon name="send" size={15} /></span><span className="nav-lbl">Postroom</span>
            <button className="nav-toggle" onClick={toggleNav} title={navMin ? 'Show the full menu' : 'Icons only'} aria-label={navMin ? 'Show the full menu' : 'Icons only'} aria-expanded={!navMin}>
              <Icon name={navMin ? 'chevR' : 'chevL'} size={16} />
            </button>
          </div>
          <Btn href="#/compose" kind="primary" className="compose-btn" title="New post"><Icon name="plus" size={16} /><span className="nav-lbl"> New post</span></Btn>
          <div className="nav col" style={{ gap: 2 }}>
            {NAV.map((n) => [
              n.ext && <div key={`${n.path}-h`} className="tiny faint nav-lbl nav-head" style={{ padding: '14px 10px 4px', textTransform: 'uppercase', letterSpacing: '.05em', fontWeight: 600 }}>Extensions</div>,
              <a key={n.path} href={`#/${n.path}`} className={route.path === n.path ? 'on' : ''} title={n.label}>
                <Icon name={n.icon} />
                <span className="nav-lbl">{n.label}</span>
                {n.path === 'plans' && plansCount > 0 && <span className="badge">{plansCount}</span>}
                {n.path === 'inbox' && unread > 0 && <span className="badge">{unread}</span>}
                {n.path === 'alerts' && alerts > 0 && <span className="badge">{alerts}</span>}
                {n.path === 'comments' && toReply > 0 && <span className="badge">{toReply}</span>}
                {n.path === 'review' && toCheck > 0 && <span className="badge">{toCheck}</span>}
                {n.path === 'accounts' && needsAttention > 0 && <span className="badge" title="Needs attention">!</span>}
              </a>,
            ])}
          </div>
          <div className="side-foot tiny faint nav-lbl">Times in {config.timezone}</div>
        </nav>
        <main className="main" id="main">
          <Screen name={route.path} params={route.params} key={route.path} />
        </main>
        <nav className="tabbar" aria-label="Main">
          {[['home', 'Home', 'home'], ['comments', 'Comments', 'chat'], ['compose', 'Post', 'plus'], ['review', 'Review', 'film'], ['analytics', 'Analytics', 'chart'], ['alerts', 'Alerts', 'bell']].map(([p, l, i]) => (
            <a key={p} href={`#/${p}`} aria-current={route.path === p ? 'page' : undefined} className={`${route.path === p ? 'on' : ''} ${p === 'compose' ? 'plus' : ''}`}>
              <span className="ic"><Icon name={i} size={p === 'compose' ? 22 : 21} stroke={route.path === p ? 2.2 : 1.8} /></span><span className="lbl">{l}</span>
              {p === 'comments' && toReply > 0 && <span className="badge">{toReply > 99 ? '99+' : toReply}</span>}
              {p === 'review' && toCheck > 0 && <span className="badge">{toCheck > 99 ? '99+' : toCheck}</span>}
              {p === 'alerts' && alerts > 0 && <span className="badge">{alerts > 99 ? '99+' : alerts}</span>}
              {p === 'home' && (needsAttention > 0 || plansCount > 0) && <span className="badge dot-badge" aria-label="Needs attention" />}
            </a>
          ))}
        </nav>
      </div>
      {openId && <Screen name="post" quiet id={openId} onClose={() => setOpenId(null)} />}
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
      <div className="login"><Card pad className="col" style={{ gap: 10, maxWidth: 420 }}>
        <h2 style={{ margin: 0 }}>Postroom hit a snag</h2>
        <span className="small muted">This screen crashed. Reloading usually fixes it. If it keeps happening, send Claude this:</span>
        <code className="small" style={{ wordBreak: 'break-word' }}>{guestToken() ? 'Reel test' : location.hash || '#/'} · {String(e.message || e).slice(0, 200)}</code>
        <Btn kind="primary" onClick={() => location.reload()}>Reload</Btn>
      </Card></div>
    );
  }
}
// The Astryx theme around everything. Light, dark or the phone's own setting is chosen in Settings and kept on this device.
// On a phone toasts come in at the top: the bottom is where Approve, Send and the tab bar are.
const PHONE = window.matchMedia('(max-width: 640px)').matches;
const readMode = () => { try { const t = localStorage.getItem('pr-theme'); return t === 'light' || t === 'dark' ? t : 'system'; } catch { return 'system'; } };
function Root() {
  const [mode, setMode] = useState(readMode);
  const [guest, setGuest] = useState(guestToken);
  useEffect(() => { const on = () => setGuest(guestToken()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  useEffect(() => { const on = () => setMode(readMode()); window.addEventListener('postroom:theme', on); return () => window.removeEventListener('postroom:theme', on); }, []);
  return (
    <Theme theme={neutralTheme} mode={mode}>
      <LayerProvider toast={{ position: PHONE ? 'topEnd' : 'bottomEnd', maxVisible: 3 }} inset={{ blockStart: 'env(safe-area-inset-top, 0px)', blockEnd: 'var(--tabbar-h, 0px)' }}><Guard>{guest ? <Screen name="guest" key={guest} token={guest} /> : <App />}</Guard></LayerProvider>
    </Theme>
  );
}
const start = guestToken() ? 'guest' : parseHash().path;
if (!ready[start]) fetchScreen(start).catch(() => {}); // opened on another screen: fetch it while the app starts
createRoot(document.getElementById('app')).render(<Root />);
window.__postroomStarted = true;
try { sessionStorage.removeItem('pr-reloads'); } catch { /* private mode */ }
