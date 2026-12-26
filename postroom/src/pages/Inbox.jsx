import { useState, useEffect, useRef } from 'react';
import { api, relTime, fmtDateTime } from '../api.js';
import { useApp, useAsync, Icon, Seg, Empty, Spinner, Avatar, CopyField, PfMark, copyAndOpen, appName, Btn, Card, Chip, Notice, Pill, TextBox, TextField } from '../ui.jsx';
import { Toggle } from '../overlays.jsx';
import { CommentsList } from './Comments.jsx';

const KIND = {
  welcome: { label: 'Welcome message', hint: 'Sent once, the first time someone DMs you.' },
  dm_keyword: { label: 'DM keyword', hint: 'Someone DMs a keyword → instant reply.' },
  comment_keyword: { label: 'Comment → DM', hint: 'Someone comments a keyword on a post/reel → they get a DM.' },
};

function ago(iso) {
  if (!iso) return 'not yet';
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

function SetupCard({ status, onDone }) {
  const { toast, config } = useApp();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const errors = status.accounts.filter((a) => a.check_error);
  const subscribe = async () => {
    setBusy(true);
    try {
      const r = await api('inbox/subscribe', { method: 'POST' });
      const bad = r.filter((x) => !x.ok);
      toast(bad.length ? `${bad.length} account(s) couldn't be switched on: ${bad[0].reason}` : 'Instant mode on for all accounts', bad.length ? 'bad' : '');
      onDone();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card pad className="inbox-setup" style={{ marginBottom: 12 }}>
      <div className="row between wrap">
        <h2 className="row" style={{ margin: 0, fontSize: 13.5 }}><span className={`dot ${errors.length ? 'bad-dot' : 'good-dot'}`} /> {errors.length ? 'DM check has a problem' : 'New DMs checked every minute'}</h2>
        <Btn kind="ghost" size="sm" onClick={() => setMore(!more)}>{more ? 'Hide details' : 'How it works'}</Btn>
      </div>
      {more && <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
        {status.accounts.map((a) => (
          <Pill key={a.id} tone={a.check_error ? 'bad' : a.checked_at ? 'good' : ''} title={a.check_error || ''}>
            <span className="dot" />@{a.username} · {a.check_error ? 'check failed' : `checked ${ago(a.checked_at)}`}
          </Pill>
        ))}
      </div>}
      {errors.length > 0 && <Notice tone="bad" className="small" style={{ marginTop: 10 }}>@{errors[0].username}: {errors[0].check_error}</Notice>}
      {more && (
        <div className="small" style={{ marginTop: 12 }}>
          <p style={{ marginTop: 0 }}>Postroom checks every Instagram account for new DMs every minute and new comments every 3 minutes, then runs your Automations on anything new (never on old messages). Replies you send here go out from the account.</p>
          <ol className="setup-steps">
            <li>On each Instagram account (phone app): <b>Settings → Messages and story replies → Message controls → Connected tools → Allow access to messages</b>. Without it that account's DMs stay empty.</li>
            <li>
              Optional, later — <b>instant mode</b> (no 1-minute delay): needs your Meta business portfolio verified and the Meta app published. Then:{' '}
              <Btn size="sm" disabled={busy} onClick={subscribe}>{busy ? <Spinner /> : 'Switch on instant mode'}</Btn>
              <div className="field" style={{ marginTop: 8 }}><label>Webhook callback URL (already registered)</label><CopyField value={status.webhook_url} /></div>
            </li>
          </ol>
          <p className="tiny faint" style={{ margin: 0 }}>Instagram only lets you reply within 24 hours of the person's last message.{config.ai ? '' : ' Add a Claude API key in Settings to have Claude draft replies.'}</p>
        </div>
      )}
    </Card>
  );
}

function Thread({ id, onChanged }) {
  const { toast, config } = useApp();
  const { data: t, loading, reload } = useAsync(() => api(`inbox/threads/${id}`), [id]);
  // new messages show up in the open chat by themselves (every 5 s while the app is on screen)
  useEffect(() => {
    const tick = setInterval(() => { if (document.visibilityState === 'visible') reload({ quiet: true }); }, 5000);
    return () => clearInterval(tick);
  }, [id]);
  const [text, setText] = useState('');
  const [guidance, setGuidance] = useState('');
  const [busy, setBusy] = useState(null);
  const endRef = useRef();
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [t?.messages?.length]);
  useEffect(() => { setText(''); }, [id]);
  if (loading && !t) return <div className="empty"><Spinner /></div>;
  if (!t) return null;
  const send = async (body) => {
    setBusy('send');
    try {
      await api(`inbox/threads/${id}/reply`, { method: 'POST', body: { text: body } });
      setText('');
      await reload();
      onChanged();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const draft = async () => {
    setBusy('draft');
    try {
      const r = await api(`inbox/threads/${id}/draft`, { method: 'POST', body: { guidance } });
      setText(r.text);
      await reload();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  const left = t.window_ends_at ? new Date(t.window_ends_at) - Date.now() : -1;
  return (
    <div className="thread">
      <div className="thread-head">
        <Avatar src={t.profile_pic} name={t.username || '?'} size={36} />
        <div className="grow">
          <b>{t.username ? `@${t.username}` : t.name || 'Instagram user'}</b>
          <div className="tiny muted">to @{t.account_username}</div>
        </div>
        {left > 0
          ? <Pill tone="good" title="Instagram allows replies for 24h after their last message">Reply window: {Math.max(1, Math.round(left / 3600e3))}h left</Pill>
          : <Pill title="Instagram allows replies only within 24h of their last message">Reply window closed</Pill>}
        {t.username && <Btn kind="ghost" size="sm" iconOnly href={`https://www.instagram.com/${t.username}/`} target="_blank" rel="noreferrer" aria-label="Open profile"><Icon name="external" size={15} /></Btn>}
      </div>
      <div className="messages">
        {t.messages.map((m) => (
          <div key={m.id} className={`bubble ${m.direction}`}>
            {m.text || <i className="faint">[{(m.attachments?.[0]?.type) || 'attachment'}]</i>}
            <span className="meta">{fmtDateTime(m.created_at)}{m.source === 'auto' ? ' · auto-reply' : m.source === 'comment' ? ' · comment → DM' : ''}</span>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {t.draft_text && text !== t.draft_text && (
        <Notice tone="info" style={{ margin: '0 12px 8px' }}>
          <Icon name="sparkle" size={16} />
          <div className="grow"><b>Claude suggested:</b> {t.draft_text}</div>
          <Btn size="sm" onClick={() => setText(t.draft_text)}>Use</Btn>
          <Btn kind="ghost" size="sm" onClick={() => api(`inbox/threads/${id}/draft`, { method: 'DELETE' }).then(reload)}>Discard</Btn>
        </Notice>
      )}
      <div className="composer">
        {config.ai && (
          <div className="row" style={{ marginBottom: 6 }}>
            <TextField style={{ minHeight: 32, padding: '4px 10px' }} placeholder="Optional guidance for Claude, e.g. offer 10% off" value={guidance} onChange={(e) => setGuidance(e.currentTarget.value)} />
            <Btn size="sm" disabled={busy} onClick={draft}>{busy === 'draft' ? <Spinner /> : <Icon name="sparkle" size={14} />} Draft</Btn>
          </div>
        )}
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <TextBox style={{ minHeight: 44 }} placeholder={left > 0 || !config.meta_dms ? 'Write a reply…' : 'Reply window closed — Instagram allows replies within 24h of their last message'} disabled={left <= 0 && config.meta_dms} value={text} onChange={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) send(text); }} />
          {config.meta_dms
            ? <Btn kind="primary" disabled={!text.trim() || busy || left <= 0} onClick={() => send(text)}>{busy === 'send' ? <Spinner /> : <Icon name="send" size={16} />} Send</Btn>
            : <Btn kind="primary" disabled={!text.trim()} onClick={() => { copyAndOpen(text.trim(), t.username ? `https://ig.me/m/${t.username}` : 'https://www.instagram.com/direct/inbox/'); toast(`Message copied. Paste it in your chat with @${t.username || 'them'} in Instagram.`); }}><Icon name="copy" size={16} /> Copy &amp; open Instagram</Btn>}
        </div>
        <span className="tiny faint">{text.length}/1000 · ⌘↵ to send</span>
      </div>
    </div>
  );
}

function Messages({ status }) {
  const { accounts, toast } = useApp();
  const ig = accounts.filter((a) => a.platform === 'instagram' && a.status === 'active');
  const [acct, setAcct] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const threads = useAsync(() => api('inbox/threads', { query: { account_id: acct || null, q } }), [acct, q]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') threads.reload({ quiet: true }); }, 8000);
    const back = () => { if (document.visibilityState === 'visible') threads.reload({ quiet: true }); }; // coming back to the app
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', back); };
  }, [acct, q]);
  const sync = async () => {
    setSyncing(true);
    try {
      const r = await api('inbox/sync', { method: 'POST', body: { account_id: acct || null } });
      const err = r.find((x) => x.error);
      toast(err ? `Sync: ${err.error}` : `Synced ${r.reduce((n, x) => n + (x.messages || 0), 0)} messages`, err ? 'bad' : '');
      threads.reload();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setSyncing(false);
    }
  };
  const list = threads.data || [];
  return (
    <div className={`inbox ${open ? 'has-open' : ''}`}>
      <Card className="thread-list">
        <div className="col" style={{ gap: 8, padding: 10, borderBottom: '1px solid var(--line)' }}>
          <div className="row">
            <TextField placeholder="Search…" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
            <Btn iconOnly title="Pull recent conversations from Instagram" onClick={sync} disabled={syncing}>{syncing ? <Spinner /> : <Icon name="refresh" size={16} />}</Btn>
          </div>
          {ig.length > 1 && (
            <div className="filters">
              <Chip on={!acct} onClick={() => setAcct('')}>All</Chip>
              {ig.map((a) => <Chip key={a.id} on={acct === a.id} onClick={() => setAcct(a.id)}><Avatar src={a.profile_picture_url} name={a.username} size={16} /> @{a.username}</Chip>)}
            </div>
          )}
        </div>
        {threads.loading && !threads.data ? <div className="empty"><Spinner /></div> : !list.length ? (
          <Empty icon="inbox" title="No conversations yet">{status.verify_token_set ? 'New DMs appear here. Tap ↻ to pull recent conversations.' : 'Finish the DM setup above, then new DMs appear here.'}</Empty>
        ) : list.map((t) => (
          <button key={t.id} className={`thread-row ${open === t.id ? 'on' : ''}`} onClick={() => setOpen(t.id)}>
            <Avatar src={t.profile_pic} name={t.username || '?'} size={36} />
            <div className="grow" style={{ minWidth: 0, textAlign: 'left' }}>
              <div className="row between"><b className="ellipsis small">{t.username ? `@${t.username}` : t.name || 'Instagram user'}</b><span className="tiny faint">{t.last_message_at ? relTime(t.last_message_at) : ''}</span></div>
              <div className="tiny ellipsis" style={{ color: t.unread ? 'var(--text)' : 'var(--text-2)', fontWeight: t.unread ? 600 : 400 }}>{t.last_direction === 'out' ? 'You: ' : ''}{t.last_text || ''}</div>
              <div className="tiny faint">to @{t.account_username}{t.draft_text ? ' · ✨ draft' : ''}</div>
            </div>
            {t.unread > 0 && <span className="badge">{t.unread}</span>}
          </button>
        ))}
      </Card>
      <Card className="thread-pane">
        {open ? (
          <>
            <Btn kind="ghost" size="sm" className="back-btn" onClick={() => setOpen(null)}><Icon name="chevL" size={14} /> All conversations</Btn>
            <Thread id={open} onChanged={threads.reload} />
          </>
        ) : <Empty icon="inbox" title="Pick a conversation">Replies go out from the Instagram account that received the DM.</Empty>}
      </Card>
    </div>
  );
}

const REPLY = { draft: ['Draft ready', 'info'], needs_you: ['Needs you', 'warn'], sent: ['Replied', 'good'], skipped: ['Skipped', ''] };

function CommentCard({ c, onChange }) {
  const { toast, config } = useApp();
  const viaApp = (c.platform || 'instagram') !== 'youtube' && !config?.meta_live;
  const [text, setText] = useState(c.reply_draft || '');
  const [busy, setBusy] = useState(null);
  const [guide, setGuide] = useState('');
  useEffect(() => setText(c.reply_draft || ''), [c.id, c.reply_draft]);
  const act = async (kind, fn, msg) => {
    setBusy(kind);
    try { await fn(); toast(msg); onChange(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); }
  };
  const open = c.reply_status === 'draft' || c.reply_status === 'needs_you';
  const [lbl, cls] = REPLY[c.reply_status] || [c.rule_id ? 'Automation' : 'Not drafted', ''];
  const profile = c.platform === 'youtube' ? (c.from_id ? `https://www.youtube.com/channel/${c.from_id}` : null) : c.username ? `https://www.instagram.com/${c.username}/` : null;
  return (
    <Card pad className="col" style={{ gap: 8 }}>
      <div className="row wrap small" style={{ gap: 6 }}>
        <PfMark platform={c.platform || 'instagram'} size={15} />
        <b>{profile ? <a href={profile} target="_blank" rel="noreferrer">{c.platform === 'youtube' ? c.username : `@${c.username}`}</a> : c.username || 'someone'}</b>
        <span className="faint">on {c.post_url ? <a href={c.post_url} target="_blank" rel="noreferrer">{c.post_title || 'your post'}</a> : (c.post_title || 'your post')} · @{c.account_username} · {relTime(c.created_at)}</span>
        <span className="grow" />
        <Pill tone={cls}>{lbl}</Pill>
      </div>
      <div style={{ fontSize: 15 }}>{c.text}</div>
      {c.reply_note && <div className="tiny" style={{ color: c.reply_status === 'needs_you' ? 'var(--warn)' : 'var(--text-3)' }}>{c.reply_note}</div>}
      {c.reply_status === 'sent' && <div className="small muted">↳ {c.reply_sent_text} <span className="faint">· {relTime(c.replied_at)}</span></div>}
      {open && (
        <>
          <TextBox style={{ minHeight: 60 }} value={text} placeholder="Write your reply…" onChange={(e) => setText(e.currentTarget.value)} aria-label="Reply" />
          <div className="row wrap" style={{ gap: 6 }}>
            {viaApp
              ? <Btn kind="primary" size="sm" disabled={!text.trim()} onClick={() => { copyAndOpen(text.trim(), c.post_url || profile); toast(`Reply copied. Paste it under the comment in ${appName(c.platform)}.`); }}><Icon name="copy" size={14} /> Copy &amp; open {appName(c.platform)}</Btn>
              : <Btn kind="primary" size="sm" disabled={!!busy || !text.trim()} onClick={() => act('send', () => api(`inbox/comments/${c.id}/reply`, { method: 'POST', body: { text } }), 'Reply posted')}>{busy === 'send' ? <Spinner /> : <Icon name="send" size={14} />} Post reply</Btn>}
            <Btn size="sm" disabled={!!busy} onClick={() => act('skip', () => api(`inbox/comments/${c.id}/skip`, { method: 'POST' }), 'Skipped')}>Skip</Btn>
            <span className="grow" />
            <TextField style={{ maxWidth: 220, height: 32 }} placeholder="Guidance, e.g. funnier" value={guide} onChange={(e) => setGuide(e.currentTarget.value)} />
            <Btn kind="ghost" size="sm" disabled={!!busy} onClick={() => act('redraft', () => api(`inbox/comments/${c.id}/redraft`, { method: 'POST', body: { guidance: guide } }), 'New draft')}>{busy === 'redraft' ? <Spinner /> : <Icon name="sparkle" size={14} />} Rewrite</Btn>
          </div>
        </>
      )}
    </Card>
  );
}

function Comments() {
  const { toast } = useApp();
  const [view, setView] = useState('review');
  const { data, loading, reload } = useAsync(() => api('inbox/comments', { query: { review: view === 'review', limit: 150 } }), [view]);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    try { const r = await api('inbox/comments/check', { method: 'POST' }); toast(r.drafted ? `${r.drafted} new repl${r.drafted === 1 ? 'y' : 'ies'} drafted` : 'No new comments'); await reload(); } catch (e) { toast(e.message, 'bad'); } finally { setChecking(false); }
  };
  return (
    <>
      <div className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <Seg value={view} onChange={setView} options={[{ value: 'review', label: 'To review' }, { value: 'all', label: 'All comments' }]} />
        <span className="grow" />
        <Btn size="sm" disabled={checking} onClick={check}>{checking ? <Spinner /> : <Icon name="refresh" size={14} />} Check now</Btn>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>New comments on Instagram and YouTube get a reply drafted by Claude in the brand's voice. <b>Nothing is posted until you tap Post reply.</b> Switch it on or off per account in Accounts → brand kit.</p>
      {loading && !data ? <Spinner /> : !data?.length
        ? <Card><Empty icon="list" title={view === 'review' ? 'Nothing to review' : 'No comments yet'}>{view === 'review' ? 'New comments show up here with a suggested reply within a few minutes.' : 'Comments on your posts appear here.'}</Empty></Card>
        : <div className="col" style={{ gap: 10 }}>{data.map((c) => <CommentCard key={c.id} c={c} onChange={reload} />)}</div>}
    </>
  );
}

const EMPTY_RULE = { kind: 'comment_keyword', name: '', account_id: '', keywords: '', match: 'contains', reply_text: '', public_reply_text: '', media_external_id: '', enabled: true, follow_gate: false, link_text: '' };

function RuleForm({ initial, onSaved, onCancel }) {
  const { accounts, toast } = useApp();
  const ig = accounts.filter((a) => a.platform === 'instagram');
  const [r, setR] = useState({ ...EMPTY_RULE, ...initial, keywords: (initial?.keywords || []).join?.(', ') ?? initial?.keywords ?? '' });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setR((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...r, account_id: r.account_id || null, media_external_id: r.media_external_id || null, public_reply_text: r.public_reply_text || null, link_text: r.follow_gate ? r.link_text : null };
      if (initial?.id) await api(`inbox/rules/${initial.id}`, { method: 'PATCH', body });
      else await api('inbox/rules', { method: 'POST', body });
      toast('Automation saved');
      onSaved();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card pad className="col" style={{ gap: 12 }}>
      <Seg value={r.kind} onChange={(v) => set('kind', v)} options={Object.entries(KIND).map(([k, v]) => ({ value: k, label: v.label }))} />
      <span className="small muted">{KIND[r.kind].hint}</span>
      <div className="grid2">
        <TextField label="Name" placeholder="e.g. Free guide" value={r.name || ''} onChange={(e) => set('name', e.currentTarget.value)} />
        <div className="field"><label>Account</label>
          <select className="select" value={r.account_id || ''} onChange={(e) => set('account_id', e.currentTarget.value)}>
            <option value="">All Instagram accounts</option>
            {ig.map((a) => <option key={a.id} value={a.id}>@{a.username}</option>)}
          </select>
        </div>
      </div>
      {r.kind !== 'welcome' && (
        <div className="grid2">
          <TextField label="Keywords (comma-separated)" placeholder="LINK, guide, price" value={r.keywords} onChange={(e) => set('keywords', e.currentTarget.value)} />
          <div className="field"><label>Match</label>
            <select className="select" value={r.match} onChange={(e) => set('match', e.currentTarget.value)}>
              <option value="contains">Message contains a keyword</option>
              <option value="exact">Message is exactly a keyword</option>
              <option value="any">Any {r.kind === 'comment_keyword' ? 'comment' : 'message'}</option>
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <div className="row between"><label>DM to send</label><span className="counter">{(r.reply_text || '').length}/1000</span></div>
        <TextBox style={{ minHeight: 90 }} placeholder="Hey {username}! Here's the link you asked for: …" value={r.reply_text} onChange={(e) => set('reply_text', e.currentTarget.value)} />
        <span className="tiny faint">Use {'{username}'} to insert their handle.</span>
      </div>
      {r.kind === 'comment_keyword' && (
        <>
          <TextField label="Public reply under the comment (optional)" placeholder="Sent you a DM 📩" value={r.public_reply_text || ''} onChange={(e) => set('public_reply_text', e.currentTarget.value)} />
          <TextField label="Only on this post/reel ID (optional)" placeholder="Leave empty for all posts" value={r.media_external_id || ''} onChange={(e) => set('media_external_id', e.currentTarget.value)} />
          <Toggle checked={!!r.follow_gate} onChange={(v) => set('follow_gate', v)} label="Follow to unlock: send the link only after they follow" />
          {r.follow_gate && (
            <div className="field">
              <div className="row between"><label>Message with the link (sent once they follow)</label><span className="counter">{(r.link_text || '').length}/1000</span></div>
              <TextBox style={{ minHeight: 80 }} placeholder="Thanks for the follow! 🙌 Here's the link: https://…" value={r.link_text || ''} onChange={(e) => set('link_text', e.currentTarget.value)} />
              <span className="tiny faint">The first DM should ask them to follow {'{account}'} and reply. When they reply, Postroom checks the follow with Instagram, then sends this.</span>
            </div>
          )}
          <span className="tiny faint">Instagram allows one private DM per comment, within 7 days of the comment.</span>
        </>
      )}
      <Toggle checked={r.enabled} onChange={(v) => set('enabled', v)} label="On" />
      <div className="row"><Btn kind="primary" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save automation'}</Btn><Btn kind="ghost" onClick={onCancel}>Cancel</Btn></div>
    </Card>
  );
}

function Automations() {
  const { toast, config } = useApp();
  const { data, loading, reload } = useAsync(() => api('inbox/rules'), []);
  const [editing, setEditing] = useState(null);
  const toggle = async (rule) => {
    try {
      await api(`inbox/rules/${rule.id}`, { method: 'PATCH', body: { enabled: !rule.enabled } });
      reload();
    } catch (e) {
      toast(e.message, 'bad');
    }
  };
  const del = async (rule) => {
    if (!confirm(`Delete "${rule.name || KIND[rule.kind].label}"?`)) return;
    await api(`inbox/rules/${rule.id}`, { method: 'DELETE' });
    reload();
  };
  if (editing) return <RuleForm initial={editing === 'new' ? null : editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />;
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row"><Btn kind="primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> New automation</Btn><span className="small muted">Welcome messages, keyword auto-replies and Comment → DM.</span></div>
      {!config.meta_dms && <div className="cm-note"><Icon name="alert" size={14} /> Paused: automatic DMs need Meta's approval for messaging (App Review), so they would not reach people yet. Replies in chats use Copy &amp; open in the meantime.</div>}
      {loading ? <Spinner /> : !data?.length ? (
        <Card><Empty icon="sparkle" title="No automations yet">Try a Comment → DM: anyone who comments “LINK” on a reel gets your link in their DMs.</Empty></Card>
      ) : data.map((r) => (
        <Card pad className="row wrap" key={r.id} style={{ alignItems: 'flex-start' }}>
          <div className="grow" style={{ minWidth: 220 }}>
            <div className="row"><b>{r.name || KIND[r.kind].label}</b><Pill>{KIND[r.kind].label}</Pill>{r.created_by === 'claude' && <Pill><Icon name="sparkle" size={12} /> Claude</Pill>}</div>
            <div className="small muted" style={{ marginTop: 4 }}>
              {r.account_username ? `@${r.account_username}` : 'All accounts'}
              {r.kind !== 'welcome' && (r.match === 'any' ? ' · any message' : ` · ${r.match === 'exact' ? 'exactly' : 'contains'}: ${r.keywords.join(', ')}`)}
            </div>
            <div className="small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>“{r.reply_text}”</div>
            {r.public_reply_text && <div className="tiny muted" style={{ marginTop: 4 }}>Public reply: “{r.public_reply_text}”</div>}
            {r.follow_gate && <div className="tiny muted" style={{ marginTop: 4 }}>After they follow: “{r.link_text}”</div>}
            <div className="tiny faint" style={{ marginTop: 4 }}>{r.hits} sent{r.last_hit_at ? ` · last ${relTime(r.last_hit_at)}` : ''}</div>
          </div>
          <div className="row">
            <Toggle checked={r.enabled} onChange={() => toggle(r)} label={r.enabled ? 'On' : 'Off'} />
            <Btn kind="ghost" size="sm" onClick={() => setEditing(r)}>Edit</Btn>
            <Btn kind="ghost" size="sm" danger iconOnly aria-label="Delete" onClick={() => del(r)}><Icon name="trash" size={14} /></Btn>
          </div>
        </Card>
      ))}
    </div>
  );
}

export default function Inbox({ params }) {
  const [tab, setTab] = useState(params.tab || 'messages');
  const status = useAsync(() => api('inbox/status'), []);
  return (
    <>
      <div className="page-head">
        <h1>Inbox</h1>
        <div className="grow" />
        <Seg value={tab} onChange={setTab} options={[{ value: 'messages', label: 'Messages' }, { value: 'comments', label: 'Comments' }, { value: 'automations', label: 'Automations' }]} />
      </div>
      {status.data && tab === 'messages' && <SetupCard status={status.data} onDone={status.reload} />}
      {tab === 'messages' && status.data && <Messages status={status.data} />}
      {tab === 'comments' && <CommentsList compact />}
      {tab === 'automations' && <Automations />}
    </>
  );
}
