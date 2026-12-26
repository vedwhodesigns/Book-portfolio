import { useState } from 'react';
import { api, fmtNum, relTime } from '../api.js';
import { useApp, Icon, PfMark, PF, Avatar, Spinner, Btn, Card, Notice, Pill } from '../ui.jsx';
import BrandKit from './BrandKit.jsx';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const slotLabel = (s) => `${s.time} ${s.days?.length === 7 || !s.days?.length ? 'daily' : s.days.map((d) => DAYS[d - 1]).join('/')}`;

const HOW = {
  instagram: 'Professional (Creator or Business) Instagram accounts. You log in on Instagram\'s own page.',
  youtube: 'Any YouTube channel. You pick the Google account and channel on Google\'s page — for brand channels, choose the channel when Google asks.',
  tiktok: 'Any TikTok account. You log in on TikTok\'s own page.',
  facebook: 'Facebook Pages, for stats only: views, reach and followers of the Page\'s reels join Analytics. Postroom never posts here. You log in on Facebook and tick the Page.',
};

export default function Accounts() {
  const { accounts, config, toast, refresh } = useApp();
  const [busy, setBusy] = useState(null);
  const [kit, setKit] = useState(null);
  const act = async (id, fn, msg) => {
    setBusy(id);
    try {
      await fn();
      toast(msg);
      refresh();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="page-head">
        <h1>Accounts</h1>
        <span className="sub">Connect as many accounts per platform as you like. Postroom never sees your passwords.</span>
      </div>
      {config.platforms.map((pf) => {
        const list = accounts.filter((a) => a.platform === pf.id);
        return (
          <section className="pf-section" key={pf.id}>
            <div className="pf-section-head">
              <PfMark platform={pf.id} size={24} />
              <h2>{pf.label}</h2>
              <span className="small muted">{list.length} connected</span>
              <div className="grow" />
              {pf.configured
                ? <Btn href={`/api/connect/${pf.id}`}><Icon name="plus" size={16} /> Connect {pf.label}{pf.id === 'facebook' ? '' : ' account'}</Btn>
                : <Pill tone="warn">Setup needed</Pill>}
            </div>
            {!pf.configured && (
              <Notice tone="warn" style={{ marginBottom: 12 }}>
                <Icon name="alert" size={16} />
                <div>
                  <b>One-time setup:</b> create a free {pf.id === 'instagram' || pf.id === 'facebook' ? 'Meta' : pf.id === 'youtube' ? 'Google Cloud' : 'TikTok for Developers'} app, then paste its keys in <a href="#/settings">Settings → Platform keys</a>. Step-by-step in <b>SETUP.md</b>.
                  <div className="tiny" style={{ marginTop: 4 }}>Redirect URL to paste into the app: <code>{pf.redirect_uri}</code></div>
                </div>
              </Notice>
            )}
            <div className="acct-grid">
              {list.map((a) => (
                <Card className="acct-card" key={a.id}>
                  <div className="row">
                    <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={42} />
                    <div className="grow">
                      <div className="ellipsis" style={{ fontWeight: 650 }}>{a.name || a.username}</div>
                      <div className="small muted ellipsis">{a.profile_url ? <a href={a.profile_url} target="_blank" rel="noreferrer">@{a.username}</a> : `@${a.username}`}</div>
                    </div>
                    {a.status === 'active' ? <Pill tone="good"><span className="dot" />Connected</Pill> : <Pill tone="bad"><span className="dot" />Reconnect</Pill>}
                  </div>
                  {a.status !== 'active' && <Notice tone="bad" className="small">{a.status_detail || 'The login expired.'}</Notice>}
                  {a.status === 'active' && a.missing_permissions?.length > 0 && (
                    <Notice tone="warn" className="small">
                      Postroom can't read this channel's {a.missing_permissions.join(' or ')} yet. Tap <b>Reconnect</b>, pick this channel's Google account and <b>tick every box</b> on Google's screen, including “See YouTube Analytics reports”.
                    </Notice>
                  )}
                  <div className="stats">
                    <div className="stat"><b className="num">{fmtNum(a.followers_count)}</b><span>{a.platform === 'youtube' ? 'subscribers' : 'followers'}</span></div>
                    <div className="stat"><b className="num">{a.upcoming}</b><span>upcoming</span></div>
                    <div className="stat"><b className="num">{a.published_7d}</b><span>posted 7d</span></div>
                  </div>
                  <button type="button" className="kit-line" onClick={() => setKit(a)}>
                    <Icon name="sparkle" size={14} />
                    <span className="grow ellipsis">{a.brand?.tone || a.brand?.hashtag_sets?.length ? 'Brand kit set' : 'No brand kit yet'} · {a.slots?.length ? a.slots.map(slotLabel).join(', ') : 'no posting slots'}</span>
                    <span className="tiny faint">Edit</span>
                  </button>
                  {a.failed > 0 && <a className="small" href="#/queue?tab=failed" style={{ color: 'var(--bad)' }}>{a.failed} failed post{a.failed > 1 ? 's' : ''} →</a>}
                  <div className="actions">
                    {a.status !== 'active' || a.missing_permissions?.length > 0
                      ? <Btn kind="primary" size="sm" href={`/api/connect/${a.platform}`}>Reconnect</Btn>
                      : <Btn size="sm" href={`#/compose?account=${a.id}`}><Icon name="plus" size={14} /> Post</Btn>}
                    <Btn kind="ghost" size="sm" disabled={busy === a.id} onClick={() => act(a.id, () => api(`accounts/${a.id}/sync`, { method: 'POST' }), 'Profile refreshed')}>{busy === a.id ? <Spinner /> : <Icon name="refresh" size={14} />} Refresh</Btn>
                    <Btn kind="ghost" size="sm" danger className="push" disabled={busy === a.id} onClick={() => confirm(`Disconnect @${a.username}? Its upcoming posts will be cancelled.`) && act(a.id, () => api(`accounts/${a.id}`, { method: 'DELETE' }), `Disconnected @${a.username}`)}>Disconnect</Btn>
                  </div>
                  {a.token_expires_at && a.platform === 'instagram' && <div className="tiny faint">Login renews automatically · expires {relTime(a.token_expires_at)} if unused</div>}
                </Card>
              ))}
              {pf.configured && (
                <a className="card connect-card" href={`/api/connect/${pf.id}`} style={{ textDecoration: 'none' }}>
                  <div>
                    <div className="ic-big" style={{ width: 40, height: 40, borderRadius: 12, background: 'var(--surface-2)', display: 'grid', placeItems: 'center', margin: '0 auto 10px' }}><Icon name="plus" /></div>
                    <b>Add {pf.label} account</b>
                    <div className="tiny muted" style={{ marginTop: 4, maxWidth: 230 }}>{HOW[pf.id]}</div>
                  </div>
                </a>
              )}
            </div>
          </section>
        );
      })}
      {kit && <BrandKit account={kit} onClose={() => setKit(null)} />}
      <p className="tiny faint">Tip: to connect a second account on the same platform, log out of the first one on that platform's website (or use a private window), then click Connect again.</p>
    </>
  );
}
