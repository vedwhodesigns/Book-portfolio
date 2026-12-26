import { useState } from 'react';
import { api } from '../api.js';
import { useApp, Icon, PfMark, CopyField, Seg, Spinner, useAsync, Btn, Card, Pill, TextField } from '../ui.jsx';

const KEYS = {
  instagram: { fields: [['META_APP_ID', 'Meta app ID'], ['META_APP_SECRET', 'Meta app secret'], ['META_CONFIG_ID', 'Configuration ID (config_id)']], where: 'Meta for Developers → your app → App settings → Basic (ID & secret); Use cases → Instagram → Customize → API setup with Unified login (configuration)' },
  youtube: { fields: [['GOOGLE_CLIENT_ID', 'Google OAuth client ID'], ['GOOGLE_CLIENT_SECRET', 'Google OAuth client secret']], where: 'Google Cloud console → APIs & Services → Credentials → your OAuth client' },
  tiktok: { fields: [['TIKTOK_CLIENT_KEY', 'TikTok client key'], ['TIKTOK_CLIENT_SECRET', 'TikTok client secret']], where: 'TikTok for Developers → Manage apps → your app' },
  x: { fields: [['X_CLIENT_ID', 'X OAuth 2.0 Client ID'], ['X_CLIENT_SECRET', 'X OAuth 2.0 Client Secret']], where: 'console.x.com → your app → Keys and tokens → OAuth 2.0 Client ID and Client Secret' },
};

// Replies and DMs post from Postroom (default). The switch exists for the case Meta ever hides them: then Postroom copies the
// reply and opens the post in Instagram / Facebook instead.
function MetaLive() {
  const { config, toast, refresh } = useApp();
  const [busy, setBusy] = useState(false);
  const set = async (on) => {
    setBusy(true);
    try { await api('settings', { method: 'POST', body: { META_APP_LIVE: on ? '' : 'false' } }); await refresh(); toast(on ? 'Replies post from Postroom' : 'Replies use Copy & open'); }
    catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <Card pad>
      <h2 className="row"><PfMark platform="instagram" size={16} /> Replies</h2>
      <p className="small muted" style={{ marginTop: 0 }}>{config.meta_live
        ? 'Instagram and Facebook comment replies and DMs post straight from Postroom.'
        : 'Replies use Copy & open: Postroom copies your reply and opens the post in Instagram / Facebook.'}</p>
      <Btn size="sm" disabled={busy} onClick={() => set(!config.meta_live)}>{busy ? <Spinner /> : null}{config.meta_live ? 'Use Copy & open instead' : 'Post replies from Postroom'}</Btn>
    </Card>
  );
}

function ClaudeKey() {
  const { config, toast, refresh } = useApp();
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const fromVercel = config.settings?.ANTHROPIC_API_KEY === 'vercel';
  const save = async (value) => {
    setBusy(true);
    try {
      await api('settings', { method: 'POST', body: { ANTHROPIC_API_KEY: value } });
      setV('');
      toast(value ? 'Claude API key saved — Write with Claude is on' : 'Claude API key removed');
      refresh();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      <div className="row">
        {config.ai ? <Pill tone="good"><span className="dot" />On</Pill> : <Pill>Off</Pill>}
        {!fromVercel && config.ai && <Btn kind="ghost" size="sm" danger disabled={busy} onClick={() => save('')}>Remove key</Btn>}
      </div>
      {!fromVercel && (
        <div className="row">
          <TextField type="password" autoComplete="off" placeholder={config.ai ? 'Saved — paste a new key to replace' : 'Paste a Claude API key (sk-ant-…)'} value={v} onChange={(e) => setV(e.currentTarget.value)} />
          <Btn kind="primary" size="sm" disabled={!v || busy} onClick={() => save(v)}>{busy ? <Spinner /> : 'Save'}</Btn>
        </div>
      )}
      <span className="tiny faint">Get one at platform.claude.com → API keys → Create key. Billed per use by Anthropic; a caption costs a fraction of a cent.</span>
    </div>
  );
}

function PlatformKeys({ p }) {
  const { config, toast, refresh } = useApp();
  const [vals, setVals] = useState({});
  const [busy, setBusy] = useState(false);
  const k = KEYS[p.id];
  if (!k) return null; // Facebook Pages use the Instagram (Meta) keys
  const save = async () => {
    setBusy(true);
    try {
      await api('settings', { method: 'POST', body: vals });
      setVals({});
      toast(`${p.label} keys saved`);
      refresh();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const dirty = Object.values(vals).some((v) => v);
  return (
    <div className="col" style={{ gap: 10, padding: '14px 0', borderTop: '1px solid var(--line)' }}>
      <div className="row wrap">
        <PfMark platform={p.id} size={22} />
        <b style={{ width: 90 }}>{p.label}</b>
        {p.configured ? <Pill tone="good"><span className="dot" />Ready</Pill> : <Pill tone="warn">Keys needed</Pill>}
        {p.id === 'youtube' && p.configured && <Pill tone={config.audited.youtube ? 'good' : ''}>{config.audited.youtube ? 'Audited: public uploads' : 'Not audited: uploads are private'}</Pill>}
        {p.id === 'tiktok' && p.configured && <Pill tone={config.audited.tiktok ? 'good' : ''}>{config.audited.tiktok ? 'Audited: public posts' : 'Not audited: "Only me" or inbox'}</Pill>}
      </div>
      <div className="grid2">
        {k.fields.map(([key, label]) => (
          <div className="field" key={key}>
            <label htmlFor={key}>{label}</label>
            <TextField id={key} type={key.includes('SECRET') ? 'password' : 'text'} autoComplete="off"
              placeholder={config.settings?.[key] === 'vercel' ? 'Set in Vercel' : config.settings?.[key] ? 'Saved — paste to replace' : 'Paste here'}
              disabled={config.settings?.[key] === 'vercel'} value={vals[key] || ''} onChange={(e) => setVals({ ...vals, [key]: e.currentTarget.value })} />
          </div>
        ))}
      </div>
      <div className="field"><label>Redirect URL to paste into the {p.label} developer app</label><CopyField value={p.redirect_uri} /></div>
      <div className="row between wrap">
        <span className="tiny faint">Find the keys in: {k.where}. Full walkthrough in SETUP.md.</span>
        <Btn kind="primary" size="sm" disabled={!dirty || busy} onClick={save}>{busy ? <Spinner /> : 'Save keys'}</Btn>
      </div>
    </div>
  );
}

function theme() {
  try { return localStorage.getItem('pr-theme') || 'system'; } catch { return 'system'; }
}
export function applyTheme(t) {
  try { localStorage.setItem('pr-theme', t); } catch { /* private mode */ }
  window.dispatchEvent(new Event('postroom:theme')); // main.jsx hands it to the Astryx theme
}

export default function Settings() {
  const { config, accounts } = useApp();
  const [t, setT] = useState(theme());
  const needs = accounts.filter((a) => a.status !== 'active').length;
  return (
    <>
      <div className="page-head"><h1>Settings</h1></div>
      <div className="col" style={{ gap: 16, maxWidth: 820 }}>
        <Card className="mobile-links">
          <div className="link-list">
            <a className="link-row" href="#/accounts"><span className="ic"><Icon name="users" size={17} /></span><span className="grow">Accounts{needs ? ` (${needs} need attention)` : ''}</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/planner"><span className="ic"><Icon name="board" size={17} /></span><span className="grow">Planner</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/plans"><span className="ic"><Icon name="sparkle" size={17} /></span><span className="grow">Approvals</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/library"><span className="ic"><Icon name="image" size={17} /></span><span className="grow">Library</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/research"><span className="ic"><Icon name="layers" size={17} /></span><span className="grow">Research</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/inbox"><span className="ic"><Icon name="inbox" size={17} /></span><span className="grow">Inbox</span><Icon name="chevR" size={16} /></a>
            <a className="link-row" href="#/analytics"><span className="ic"><Icon name="chart" size={17} /></span><span className="grow">Analytics</span><Icon name="chevR" size={16} /></a>
          </div>
        </Card>

        <Card pad id="platform-keys">
          <h2>Platform keys</h2>
          <p className="small muted" style={{ marginTop: 0 }}>Each platform needs a free developer app (one-time). Paste its two keys here — no Vercel needed. Your accounts then connect by logging in on the platform's own page.</p>
          {config.platforms.map((p) => <PlatformKeys key={p.id} p={p} />)}
        </Card>

        <MetaLive />

        <Card pad>
          <h2 className="row"><Icon name="sparkle" size={16} /> Claude</h2>
          <div className="kv">
            <span className="label">MCP connector URL</span>
            {config.mcp_url ? <CopyField value={config.mcp_url} /> : <span className="small muted">Set <code>MCP_KEY</code> in Vercel to enable.</span>}
            <span className="label">Write with Claude</span>
            <ClaudeKey />
          </div>
          {config.mcp_url && (
            <ol className="setup-steps">
              <li>In Claude (claude.ai or the desktop app) open <b>Settings → Connectors → Add custom connector</b>.</li>
              <li>Paste the URL above and save. Keep it private — it works like a password.</li>
              <li>Ask things like <i>"Plan next week's posts from my library — reels on Instagram, Shorts on YouTube, and TikTok inbox drafts, at my best hours."</i></li>
              <li>Claude's posts arrive under <a href="#/plans">Plans</a>; nothing publishes until you approve.</li>
            </ol>
          )}
        </Card>

        <Card pad>
          <h2>App</h2>
          <div className="kv">
            <span className="label">Theme</span>
            <Seg value={t} onChange={(v) => { setT(v); applyTheme(v); }} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
            <span className="label">Time zone</span>
            <span className="small">{config.timezone} <span className="faint">(change with APP_TIMEZONE)</span></span>
            <span className="label">Publisher</span>
            <span className="small">{config.cron ? 'Runs every minute via Supabase cron' : <span style={{ color: 'var(--bad)' }}>CRON_SECRET is not set — scheduled posts won't go out.</span>}</span>
            <span className="label">Fail-safe</span>
            <Failsafe />
            <span className="label">Media storage</span>
            <span className="small">{config.storage.mode === 'blob' ? 'Vercel Blob' : config.storage.mode === 'local' ? 'On this PC' : <span style={{ color: 'var(--bad)' }}>Not set up — connect a Vercel Blob store</span>}</span>
          </div>
          <div className="divider" />
          <Btn onClick={() => api('logout', { method: 'POST' }).then(() => location.reload())}><Icon name="logout" size={16} /> Sign out</Btn>
        </Card>
      </div>
    </>
  );
}

/** Is the cloud backup ready to post if the PC goes offline? */
function Failsafe() {
  const { data: f } = useAsync(() => api('failsafe'), []);
  if (!f) return <span className="small faint">…</span>;
  if (!f.on) return <span className="small" style={{ color: 'var(--warn, #b7791f)' }}>Not set up yet: if this PC is off, scheduled posts wait for it.</span>;
  const age = f.pc.age_s == null ? 'never' : f.pc.age_s < 90 ? 'just now' : `${Math.round(f.pc.age_s / 60)} min ago`;
  return (
    <span className="small">
      {f.pc.alive ? <>On. PC last seen {age}; if it goes offline, the cloud posts for it within ~4 min.</> : <span style={{ color: 'var(--bad)' }}>PC offline (last seen {age}). The cloud is posting for it.</span>}
      {f.upcoming_files ? <> Cloud copies: {f.cloud_copies}/{f.upcoming_files} upcoming files{f.cloud_copies < f.upcoming_files ? ' (the rest are being copied)' : ' ✓'}.</> : null}
    </span>
  );
}
