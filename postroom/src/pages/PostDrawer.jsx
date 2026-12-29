import { useEffect, useState } from 'react';
import { api, fmtDateTime, wallTime, relTime, fmtNum, fmtDur } from '../api.js';
import { useApp, useAsync, Icon, Avatar, StatusPill, PF, KIND, Spinner, PfMark, Btn, Notice, Pill, TextBox, TextField } from '../ui.jsx';
import { Drawer } from '../overlays.jsx';
import { PostGrowth } from './Insights.jsx';
import LiveEdit from './LiveEdit.jsx';

export default function PostDrawer({ id, onClose }) {
  const { toast, refresh, openPost, go, accounts = [] } = useApp();
  const { data: p, loading, error, reload } = useAsync(() => api(`posts/${id}`), [id]);
  const [edit, setEdit] = useState(null);
  const [liveEdit, setLiveEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setEdit(null); setLiveEdit(false); }, [id]); // another post opened in the same panel: never carry the old text over

  const act = async (fn, msg) => {
    setBusy(true);
    try {
      await fn();
      if (msg) toast(msg);
      refresh();
      reload();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const save = () => act(async () => {
    await api(`posts/${id}`, { method: 'PATCH', body: { caption: edit.caption, title: edit.title || null, scheduled_at: edit.at } });
    setEdit(null);
  }, 'Saved');

  if (loading && !p) return <Drawer onClose={onClose} title="Post"><Spinner /></Drawer>;
  if (error) return <Drawer onClose={onClose} title="Post"><Notice tone="bad">{error.message}</Notice></Drawer>;

  const editable = ['draft', 'scheduled', 'failed'].includes(p.status);
  const canEditLive = p.status === 'published' && p.permalink && p.kind !== 'story';
  const m = p.metrics || {};
  const hasMetrics = Object.keys(m).length > 0;

  return (
    <Drawer
      onClose={onClose}
      title={
        <div className="row">
          <Avatar src={p.account.profile_picture_url} name={p.account.username} platform={p.platform} size={34} />
          <div className="col" style={{ gap: 0 }}>
            <b>@{p.account.username}</b>
            <span className="tiny muted">{PF[p.platform].label} {KIND[p.kind]}</span>
          </div>
        </div>
      }
      foot={
        <>
          {p.needs_ok && <Btn kind="primary" disabled={busy} onClick={() => act(() => api(`posts/${id}/approve`, { method: 'POST', body: {} }), p.group_id ? 'Approved on every platform: it will post on time' : 'Approved: it will post on time')}><Icon name="check" size={16} /> Approve{p.group_id ? ' all' : ''} to post</Btn>}
          {p.status === 'failed' && <Btn kind="primary" disabled={busy} onClick={() => act(() => api(`posts/${id}/retry`, { method: 'POST' }).then(() => api('run', { method: 'POST' }).catch(() => {})), 'Retrying…')}><Icon name="refresh" size={16} /> Retry now</Btn>}
          {p.status === 'draft' && <Btn kind="primary" disabled={busy} onClick={() => act(() => api(`posts/${id}/schedule`, { method: 'POST', body: {} }), p.group_id ? 'Scheduled on every platform' : 'Scheduled')}><Icon name="clock" size={16} /> Schedule{p.group_id ? ' all' : ''}</Btn>}
          {editable && !edit && <Btn onClick={() => setEdit({ caption: p.caption, title: p.title || '', at: wallTime(p.scheduled_at) })}>Edit</Btn>}
          {canEditLive && !liveEdit && <Btn onClick={() => setLiveEdit(true)}>Edit</Btn>}
          {p.status === 'published' && p.platform === 'instagram' && ['reel', 'image'].includes(p.kind)
            && accounts.some((a) => a.platform === 'x' && a.status === 'active' && a.brand?.name && a.brand.name === p.account?.brand?.name)
            && <Btn disabled={busy} onClick={() => act(async () => { const r = await api(`posts/${id}/copy-x`, { method: 'POST' }); toast(r.existed ? 'Already on X: opening it' : 'X copy made: check the caption, then tap Approve'); openPost(r.id); })}><PfMark platform="x" size={14} /> Post on X</Btn>}
          {p.permalink && <Btn href={p.permalink} target="_blank" rel="noreferrer"><Icon name="external" size={16} /> Open</Btn>}
          <Btn onClick={() => { onClose(); go(`compose?from=${id}`); }}><Icon name="copy" size={16} /> Duplicate</Btn>
          <span className="grow" />
          {editable && <Btn danger disabled={busy} onClick={() => confirm('Cancel this post?') && act(() => api(`posts/${id}/cancel`, { method: 'POST' }), 'Cancelled')}>Cancel post</Btn>}
          {p.status === 'published' && ['youtube', 'instagram'].includes(p.platform) && (p.upload?.archived
            ? <Btn disabled={busy} onClick={() => act(() => api(`posts/${id}/archive`, { method: 'POST', body: { undo: true } }), 'Public again on YouTube')}>Unarchive</Btn>
            : <Btn disabled={busy} onClick={() => confirm(p.platform === 'youtube' ? 'Archive this video? It becomes Private on YouTube (only you can see it) and leaves analytics. You can unarchive it any time.' : 'Mark this post archived? It leaves Postroom analytics. Instagram doesn\'t let apps archive posts, so also archive it in the Instagram app (post → ⋯ → Archive).') && act(() => api(`posts/${id}/archive`, { method: 'POST' }), p.platform === 'youtube' ? 'Archived: now Private on YouTube' : 'Archived in Postroom. Archive it in the Instagram app too')}>Archive</Btn>)}
          {['cancelled', 'draft', 'failed'].includes(p.status) && <Btn kind="ghost" danger iconOnly aria-label="Delete" disabled={busy} onClick={() => confirm('Delete this post for good?') && act(async () => { await api(`posts/${id}`, { method: 'DELETE' }); onClose(); }, 'Deleted')}><Icon name="trash" size={16} /></Btn>}
        </>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <div className="row wrap">
          <StatusPill status={p.status} post={p} />
          <span className="small muted">{p.status === 'published' ? `Published ${fmtDateTime(p.published_at)}` : `${fmtDateTime(p.scheduled_at)} · ${relTime(p.scheduled_at)}`}</span>
          {p.created_by === 'claude' && <Pill><Icon name="sparkle" size={12} /> by Claude</Pill>}
        </div>
        {p.status === 'processing' && p.progress != null && p.progress < 1 && (
          <div><div className="progress"><div style={{ width: `${Math.round(p.progress * 100)}%` }} /></div><span className="tiny faint">Uploading {Math.round(p.progress * 100)}%</span></div>
        )}
        {p.needs_ok && <Notice tone="warn"><Icon name="alert" size={16} /><span>This won't post until you tap <b>Approve</b>. Any later change (time, caption, video) needs your OK again.</span></Notice>}
        {p.error && <Notice tone={p.status === 'failed' ? 'bad' : 'warn'}><Icon name="alert" size={16} /><span>{p.error}{p.status !== 'failed' && ' (retrying automatically)'}</span></Notice>}
        {p.note && <Notice tone="info"><Icon name="inbox" size={16} /><span>{p.note}</span></Notice>}
        {p.inbox && p.caption && (
          <div className="field"><label>Caption to paste in TikTok</label>
            <div className="copy-field"><TextBox readOnly style={{ minHeight: 70 }} value={p.caption} /><Btn iconOnly aria-label="Copy" onClick={() => navigator.clipboard.writeText(p.caption).then(() => toast('Copied'))}><Icon name="copy" size={16} /></Btn></div>
          </div>
        )}

        {liveEdit && canEditLive && <LiveEdit key={p.id} post={p} onClose={() => setLiveEdit(false)} onSaved={() => { setLiveEdit(false); refresh(); reload(); }} />}

        {p.status === 'published' && (
          <div className="row tiny faint" style={{ gap: 8 }}>
            <span>{p.metrics_at ? `Stats updated ${relTime(p.metrics_at)}` : 'No stats yet'}</span>
            <Btn kind="ghost" size="sm" disabled={busy} onClick={() => act(() => api('analytics/refresh', { method: 'POST', body: { post_id: id } }).then(reload), 'Stats updated')}><Icon name="refresh" size={13} /> Refresh</Btn>
          </div>
        )}
        {hasMetrics && (
          <div className="acct-card" style={{ padding: 0 }}>
            <div className="stats" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
              {[['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], [m.saves != null ? 'saves' : 'shares', m.saves != null ? 'Saves' : 'Shares']].map(([k, l]) => (
                <div className="stat" key={k}><b className="num">{fmtNum(m[k])}</b><span>{l}</span></div>
              ))}
            </div>
          </div>
        )}

        {p.status === 'published' && <PostGrowth id={id} platform={p.platform} key={p.metrics_at || 'x'} />}

        <div className="media-strip">
          {p.cover && (
            <a href={p.cover.url} target="_blank" rel="noreferrer" className="media-tile" style={{ width: 110 }} title={p.platform === 'youtube' ? 'YouTube thumbnail' : 'Reel cover'}>
              <img src={p.cover.url} alt="" />
              <span className="meta">{p.platform === 'youtube' ? 'Thumbnail' : 'Cover'}</span>
            </a>
          )}
          {p.media.map((x) => (
            <a key={x.id} href={x.url} target="_blank" rel="noreferrer" className="media-tile" style={{ width: 110 }}>
              {x.poster_url ? <img src={x.poster_url} alt="" /> : <span />}
              <span className="meta">{x.kind === 'video' ? fmtDur(x.duration_s) : 'Image'}</span>
            </a>
          ))}
        </div>

        {edit ? (
          <div className="col" style={{ gap: 12 }}>
            {p.platform === 'youtube' && (
              <TextField label="Title" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.currentTarget.value })} />
            )}
            <TextBox label="Caption" value={edit.caption} onChange={(e) => setEdit({ ...edit, caption: e.currentTarget.value })} />
            <div className="field"><label>Time</label><input type="datetime-local" className="input" value={edit.at} onChange={(e) => setEdit({ ...edit, at: e.currentTarget.value })} /></div>
            <div className="row"><Btn kind="primary" disabled={busy} onClick={save}>Save</Btn><Btn kind="ghost" onClick={() => setEdit(null)}>Cancel</Btn></div>
          </div>
        ) : (
          <div>
            {p.title && <div style={{ fontWeight: 650, marginBottom: 4 }}>{p.title}</div>}
            <div style={{ whiteSpace: 'pre-wrap' }} className={p.caption ? '' : 'muted'}>{p.caption || 'No caption'}</div>
          </div>
        )}

        {p.platform === 'youtube' && <div className="small muted">Visibility: {p.options.privacy || 'public'} · Made for kids: {p.options.made_for_kids ? 'yes' : 'no'}{p.options.tags?.length ? ` · Tags: ${p.options.tags.join(', ')}` : ''}</div>}
        {p.platform === 'tiktok' && <div className="small muted">{p.options.mode === 'inbox' ? 'Sent to inbox' : `Direct post · ${({ PUBLIC_TO_EVERYONE: 'Everyone', MUTUAL_FOLLOW_FRIENDS: 'Friends', FOLLOWER_OF_CREATOR: 'Followers', SELF_ONLY: 'Only me' })[p.options.privacy_level] || ''}`}</div>}

        {p.siblings.length > 0 && (
          <div>
            <div className="label" style={{ marginBottom: 6 }}>Also posting to</div>
            <div className="col" style={{ gap: 4 }}>
              {p.siblings.map((s) => (
                <button key={s.id} className="chip" onClick={() => openPost(s.id)}>
                  <PfMark platform={s.platform} size={16} /><span className="grow">@{s.username} · {KIND[s.kind]}</span><StatusPill status={s.status} />
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="label" style={{ marginBottom: 6 }}>Activity</div>
          <div className="col" style={{ gap: 6 }}>
            {p.events.map((e, i) => (
              <div key={i} className="row small" style={{ alignItems: 'flex-start' }}>
                <span className="dot" style={{ marginTop: 6, color: e.level === 'error' ? 'var(--bad)' : e.level === 'warn' ? 'var(--warn)' : 'var(--text-3)' }} />
                <span className="grow" style={{ wordBreak: 'break-word' }}>{e.message}</span>
                <span className="faint tiny" style={{ whiteSpace: 'nowrap' }}>{relTime(e.at)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Drawer>
  );
}
