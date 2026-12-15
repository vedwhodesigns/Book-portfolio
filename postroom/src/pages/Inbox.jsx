import { useState, useEffect, useRef } from 'preact/hooks';
import { api, relTime, fmtDateTime } from '../api.js';
import { useApp, useAsync, Icon, Seg, Empty, Spinner, Avatar, CopyField, Toggle, PfMark, copyAndOpen, appName } from '../ui.jsx';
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
    <section class="card pad inbox-setup" style={{ marginBottom: 12 }}>
      <div class="row between wrap">
        <h2 class="row" style={{ margin: 0, fontSize: 13.5 }}><span class={`dot ${errors.length ? 'bad-dot' : 'good-dot'}`} /> {errors.length ? 'DM check has a problem' : 'New DMs checked every minute'}</h2>
        <button class="btn ghost sm" onClick={() => setMore(!more)}>{more ? 'Hide details' : 'How it works'}</button>
      </div>
      {more && <div class="row wrap" style={{ gap: 8, marginTop: 10 }}>
        {status.accounts.map((a) => (
          <span key={a.id} class={`pill ${a.check_error ? 'bad' : a.checked_at ? 'good' : ''}`} title={a.check_error || ''}>
            <span class="dot" />@{a.username} · {a.check_error ? 'check failed' : `checked ${ago(a.checked_at)}`}
          </span>
        ))}
      </div>}
      {errors.length > 0 && <div class="notice bad small" style={{ marginTop: 10 }}>@{errors[0].username}: {errors[0].check_error}</div>}
      {more && (
        <div class="small" style={{ marginTop: 12 }}>
          <p style={{ marginTop: 0 }}>Postroom checks every Instagram account for new DMs every minute and new comments every 3 minutes, then runs your Automations on anything new (never on old messages). Replies you send here go out from the account.</p>
          <ol class="setup-steps">
            <li>On each Instagram account (phone app): <b>Settings → Messages and story replies → Message controls → Connected tools → Allow access to messages</b>. Without it that account's DMs stay empty.</li>
            <li>
              Optional, later — <b>instant mode</b> (no 1-minute delay): needs your Meta business portfolio verified and the Meta app published. Then:{' '}
              <button class="btn sm" disabled={busy} onClick={subscribe}>{busy ? <Spinner /> : 'Switch on instant mode'}</button>
              <div class="field" style={{ marginTop: 8 }}><label>Webhook callback URL (already registered)</label><CopyField value={status.webhook_url} /></div>
            </li>
          </ol>
          <p class="tiny faint" style={{ margin: 0 }}>Instagram only lets you reply within 24 hours of the person's last message.{config.ai ? '' : ' Add a Claude API key in Settings to have Claude draft replies.'}</p>
        </div>
      )}
    </section>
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
  if (loading && !t) return <div class="empty"><Spinner /></div>;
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
    <div class="thread">
      <div class="thread-head">
        <Avatar src={t.profile_pic} name={t.username || '?'} size={36} />
        <div class="grow">
          <b>{t.username ? `@${t.username}` : t.name || 'Instagram user'}</b>
          <div class="tiny muted">to @{t.account_username}</div>
        </div>
        {left > 0
          ? <span class="pill good" title="Instagram allows replies for 24h after their last message">Reply window: {Math.max(1, Math.round(left / 3600e3))}h left</span>
          : <span class="pill" title="Instagram allows replies only within 24h of their last message">Reply window closed</span>}
        {t.username && <a class="btn ghost sm icon" href={`https://www.instagram.com/${t.username}/`} target="_blank" rel="noreferrer" aria-label="Open profile"><Icon name="external" size={15} /></a>}
      </div>
      <div class="messages">
        {t.messages.map((m) => (
          <div key={m.id} class={`bubble ${m.direction}`}>
            {m.text || <i class="faint">[{(m.attachments?.[0]?.type) || 'attachment'}]</i>}
            <span class="meta">{fmtDateTime(m.created_at)}{m.source === 'auto' ? ' · auto-reply' : m.source === 'comment' ? ' · comment → DM' : ''}</span>
          </div>
        ))}
        <div ref={endRef} />
      </div>
      {t.draft_text && text !== t.draft_text && (
        <div class="notice info" style={{ margin: '0 12px 8px' }}>
          <Icon name="sparkle" size={16} />
          <div class="grow"><b>Claude suggested:</b> {t.draft_text}</div>
          <button class="btn sm" onClick={() => setText(t.draft_text)}>Use</button>
          <button class="btn ghost sm" onClick={() => api(`inbox/threads/${id}/draft`, { method: 'DELETE' }).then(reload)}>Discard</button>
        </div>
      )}
      <div class="composer">
        {config.ai && (
          <div class="row" style={{ marginBottom: 6 }}>
            <input class="input" style={{ minHeight: 32, padding: '4px 10px' }} placeholder="Optional guidance for Claude, e.g. offer 10% off" value={guidance} onInput={(e) => setGuidance(e.currentTarget.value)} />
            <button class="btn sm" disabled={busy} onClick={draft}>{busy === 'draft' ? <Spinner /> : <Icon name="sparkle" size={14} />} Draft</button>
          </div>
        )}
        <div class="row" style={{ alignItems: 'flex-end' }}>
          <textarea class="textarea" style={{ minHeight: 44 }} placeholder={left > 0 || !config.meta_live ? 'Write a reply…' : 'Reply window closed — Instagram allows replies within 24h of their last message'} disabled={left <= 0 && config.meta_live} value={text} onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) send(text); }} />
          {config.meta_live
            ? <button class="btn primary" disabled={!text.trim() || busy || left <= 0} onClick={() => send(text)}>{busy === 'send' ? <Spinner /> : <Icon name="send" size={16} />} Send</button>
            : <button class="btn primary" disabled={!text.trim()} onClick={() => { copyAndOpen(text.trim(), t.username ? `https://ig.me/m/${t.username}` : 'https://www.instagram.com/direct/inbox/'); toast(`Message copied. Paste it in your chat with @${t.username || 'them'} in Instagram.`); }}><Icon name="copy" size={16} /> Copy &amp; open Instagram</button>}
        </div>
        <span class="tiny faint">{text.length}/1000 · ⌘↵ to send</span>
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
    <div class={`inbox ${open ? 'has-open' : ''}`}>
      <div class="thread-list card">
        <div class="col" style={{ gap: 8, padding: 10, borderBottom: '1px solid var(--line)' }}>
          <div class="row">
            <input class="input" placeholder="Search…" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
            <button class="btn icon" title="Pull recent conversations from Instagram" onClick={sync} disabled={syncing}>{syncing ? <Spinner /> : <Icon name="refresh" size={16} />}</button>
          </div>
          {ig.length > 1 && (
            <div class="filters">
              <button class={`chip-filter ${!acct ? 'on' : ''}`} onClick={() => setAcct('')}>All</button>
              {ig.map((a) => <button key={a.id} class={`chip-filter ${acct === a.id ? 'on' : ''}`} onClick={() => setAcct(a.id)}><Avatar src={a.profile_picture_url} name={a.username} size={16} /> @{a.username}</button>)}
            </div>
          )}
        </div>
        {threads.loading && !threads.data ? <div class="empty"><Spinner /></div> : !list.length ? (
          <Empty icon="inbox" title="No conversations yet">{status.verify_token_set ? 'New DMs appear here. Tap ↻ to pull recent conversations.' : 'Finish the DM setup above, then new DMs appear here.'}</Empty>
        ) : list.map((t) => (
          <button key={t.id} class={`thread-row ${open === t.id ? 'on' : ''}`} onClick={() => setOpen(t.id)}>
            <Avatar src={t.profile_pic} name={t.username || '?'} size={36} />
            <div class="grow" style={{ minWidth: 0, textAlign: 'left' }}>
              <div class="row between"><b class="ellipsis small">{t.username ? `@${t.username}` : t.name || 'Instagram user'}</b><span class="tiny faint">{t.last_message_at ? relTime(t.last_message_at) : ''}</span></div>
              <div class="tiny ellipsis" style={{ color: t.unread ? 'var(--text)' : 'var(--text-2)', fontWeight: t.unread ? 600 : 400 }}>{t.last_direction === 'out' ? 'You: ' : ''}{t.last_text || ''}</div>
              <div class="tiny faint">to @{t.account_username}{t.draft_text ? ' · ✨ draft' : ''}</div>
            </div>
            {t.unread > 0 && <span class="badge">{t.unread}</span>}
          </button>
        ))}
      </div>
      <div class="thread-pane card">
        {open ? (
          <>
            <button class="btn ghost sm back-btn" onClick={() => setOpen(null)}><Icon name="chevL" size={14} /> All conversations</button>
            <Thread id={open} onChanged={threads.reload} />
          </>
        ) : <Empty icon="inbox" title="Pick a conversation">Replies go out from the Instagram account that received the DM.</Empty>}
      </div>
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
    <div class="card pad col" style={{ gap: 8 }}>
      <div class="row wrap small" style={{ gap: 6 }}>
        <PfMark platform={c.platform || 'instagram'} size={15} />
        <b>{profile ? <a href={profile} target="_blank" rel="noreferrer">{c.platform === 'youtube' ? c.username : `@${c.username}`}</a> : c.username || 'someone'}</b>
        <span class="faint">on {c.post_url ? <a href={c.post_url} target="_blank" rel="noreferrer">{c.post_title || 'your post'}</a> : (c.post_title || 'your post')} · @{c.account_username} · {relTime(c.created_at)}</span>
        <span class="grow" />
        <span class={`pill ${cls}`}>{lbl}</span>
      </div>
      <div style={{ fontSize: 15 }}>{c.text}</div>
      {c.reply_note && <div class="tiny" style={{ color: c.reply_status === 'needs_you' ? 'var(--warn)' : 'var(--text-3)' }}>{c.reply_note}</div>}
      {c.reply_status === 'sent' && <div class="small muted">↳ {c.reply_sent_text} <span class="faint">· {relTime(c.replied_at)}</span></div>}
      {open && (
        <>
          <textarea class="textarea" style={{ minHeight: 60 }} value={text} placeholder="Write your reply…" onInput={(e) => setText(e.currentTarget.value)} aria-label="Reply" />
          <div class="row wrap" style={{ gap: 6 }}>
            {viaApp
              ? <button class="btn primary sm" disabled={!text.trim()} onClick={() => { copyAndOpen(text.trim(), c.post_url || profile); toast(`Reply copied. Paste it under the comment in ${appName(c.platform)}.`); }}><Icon name="copy" size={14} /> Copy &amp; open {appName(c.platform)}</button>
              : <button class="btn primary sm" disabled={!!busy || !text.trim()} onClick={() => act('send', () => api(`inbox/comments/${c.id}/reply`, { method: 'POST', body: { text } }), 'Reply posted')}>{busy === 'send' ? <Spinner /> : <Icon name="send" size={14} />} Post reply</button>}
            <button class="btn sm" disabled={!!busy} onClick={() => act('skip', () => api(`inbox/comments/${c.id}/skip`, { method: 'POST' }), 'Skipped')}>Skip</button>
            <span class="grow" />
            <input class="input" style={{ maxWidth: 220, height: 32 }} placeholder="Guidance, e.g. funnier" value={guide} onInput={(e) => setGuide(e.currentTarget.value)} />
            <button class="btn ghost sm" disabled={!!busy} onClick={() => act('redraft', () => api(`inbox/comments/${c.id}/redraft`, { method: 'POST', body: { guidance: guide } }), 'New draft')}>{busy === 'redraft' ? <Spinner /> : <Icon name="sparkle" size={14} />} Rewrite</button>
          </div>
        </>
      )}
    </div>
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
      <div class="row wrap" style={{ gap: 8, marginBottom: 10 }}>
        <Seg value={view} onChange={setView} options={[{ value: 'review', label: 'To review' }, { value: 'all', label: 'All comments' }]} />
        <span class="grow" />
        <button class="btn sm" disabled={checking} onClick={check}>{checking ? <Spinner /> : <Icon name="refresh" size={14} />} Check now</button>
      </div>
      <p class="small muted" style={{ marginTop: 0 }}>New comments on Instagram and YouTube get a reply drafted by Claude in the brand's voice. <b>Nothing is posted until you tap Post reply.</b> Switch it on or off per account in Accounts → brand kit.</p>
      {loading && !data ? <Spinner /> : !data?.length
        ? <div class="card"><Empty icon="list" title={view === 'review' ? 'Nothing to review' : 'No comments yet'}>{view === 'review' ? 'New comments show up here with a suggested reply within a few minutes.' : 'Comments on your posts appear here.'}</Empty></div>
        : <div class="col" style={{ gap: 10 }}>{data.map((c) => <CommentCard key={c.id} c={c} onChange={reload} />)}</div>}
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
    <div class="card pad col" style={{ gap: 12 }}>
      <Seg value={r.kind} onChange={(v) => set('kind', v)} options={Object.entries(KIND).map(([k, v]) => ({ value: k, label: v.label }))} />
      <span class="small muted">{KIND[r.kind].hint}</span>
      <div class="grid2">
        <div class="field"><label>Name</label><input class="input" placeholder="e.g. Free guide" value={r.name || ''} onInput={(e) => set('name', e.currentTarget.value)} /></div>
        <div class="field"><label>Account</label>
          <select class="select" value={r.account_id || ''} onChange={(e) => set('account_id', e.currentTarget.value)}>
            <option value="">All Instagram accounts</option>
            {ig.map((a) => <option key={a.id} value={a.id}>@{a.username}</option>)}
          </select>
        </div>
      </div>
      {r.kind !== 'welcome' && (
        <div class="grid2">
          <div class="field"><label>Keywords (comma-separated)</label><input class="input" placeholder="LINK, guide, price" value={r.keywords} onInput={(e) => set('keywords', e.currentTarget.value)} /></div>
          <div class="field"><label>Match</label>
            <select class="select" value={r.match} onChange={(e) => set('match', e.currentTarget.value)}>
              <option value="contains">Message contains a keyword</option>
              <option value="exact">Message is exactly a keyword</option>
              <option value="any">Any {r.kind === 'comment_keyword' ? 'comment' : 'message'}</option>
            </select>
          </div>
        </div>
      )}
      <div class="field">
        <div class="row between"><label>DM to send</label><span class="counter">{(r.reply_text || '').length}/1000</span></div>
        <textarea class="textarea" style={{ minHeight: 90 }} placeholder="Hey {username}! Here's the link you asked for: …" value={r.reply_text} onInput={(e) => set('reply_text', e.currentTarget.value)} />
        <span class="tiny faint">Use {'{username}'} to insert their handle.</span>
      </div>
      {r.kind === 'comment_keyword' && (
        <>
          <div class="field"><label>Public reply under the comment (optional)</label><input class="input" placeholder="Sent you a DM 📩" value={r.public_reply_text || ''} onInput={(e) => set('public_reply_text', e.currentTarget.value)} /></div>
          <div class="field"><label>Only on this post/reel ID (optional)</label><input class="input" placeholder="Leave empty for all posts" value={r.media_external_id || ''} onInput={(e) => set('media_external_id', e.currentTarget.value)} /></div>
          <Toggle checked={!!r.follow_gate} onChange={(v) => set('follow_gate', v)} label="Follow to unlock: send the link only after they follow" />
          {r.follow_gate && (
            <div class="field">
              <div class="row between"><label>Message with the link (sent once they follow)</label><span class="counter">{(r.link_text || '').length}/1000</span></div>
              <textarea class="textarea" style={{ minHeight: 80 }} placeholder="Thanks for the follow! 🙌 Here's the link: https://…" value={r.link_text || ''} onInput={(e) => set('link_text', e.currentTarget.value)} />
              <span class="tiny faint">The first DM should ask them to follow {'{account}'} and reply. When they reply, Postroom checks the follow with Instagram, then sends this.</span>
            </div>
          )}
          <span class="tiny faint">Instagram allows one private DM per comment, within 7 days of the comment.</span>
        </>
      )}
      <Toggle checked={r.enabled} onChange={(v) => set('enabled', v)} label="On" />
      <div class="row"><button class="btn primary" disabled={busy} onClick={save}>{busy ? <Spinner /> : 'Save automation'}</button><button class="btn ghost" onClick={onCancel}>Cancel</button></div>
    </div>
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
    <div class="col" style={{ gap: 12 }}>
      <div class="row"><button class="btn primary" onClick={() => setEditing('new')}><Icon name="plus" size={16} /> New automation</button><span class="small muted">Welcome messages, keyword auto-replies and Comment → DM.</span></div>
      {!config.meta_live && <div class="cm-note"><Icon name="alert" size={14} /> Paused: Meta hasn't approved Postroom yet, so automatic DMs would be hidden from the people they're sent to. They start again once the Meta app is Live (Settings → Meta app is Live).</div>}
      {loading ? <Spinner /> : !data?.length ? (
        <div class="card"><Empty icon="sparkle" title="No automations yet">Try a Comment → DM: anyone who comments “LINK” on a reel gets your link in their DMs.</Empty></div>
      ) : data.map((r) => (
        <div class="card pad row wrap" key={r.id} style={{ alignItems: 'flex-start' }}>
          <div class="grow" style={{ minWidth: 220 }}>
            <div class="row"><b>{r.name || KIND[r.kind].label}</b><span class="pill">{KIND[r.kind].label}</span>{r.created_by === 'claude' && <span class="pill"><Icon name="sparkle" size={12} /> Claude</span>}</div>
            <div class="small muted" style={{ marginTop: 4 }}>
              {r.account_username ? `@${r.account_username}` : 'All accounts'}
              {r.kind !== 'welcome' && (r.match === 'any' ? ' · any message' : ` · ${r.match === 'exact' ? 'exactly' : 'contains'}: ${r.keywords.join(', ')}`)}
            </div>
            <div class="small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>“{r.reply_text}”</div>
            {r.public_reply_text && <div class="tiny muted" style={{ marginTop: 4 }}>Public reply: “{r.public_reply_text}”</div>}
            {r.follow_gate && <div class="tiny muted" style={{ marginTop: 4 }}>After they follow: “{r.link_text}”</div>}
            <div class="tiny faint" style={{ marginTop: 4 }}>{r.hits} sent{r.last_hit_at ? ` · last ${relTime(r.last_hit_at)}` : ''}</div>
          </div>
          <div class="row">
            <Toggle checked={r.enabled} onChange={() => toggle(r)} label={r.enabled ? 'On' : 'Off'} />
            <button class="btn ghost sm" onClick={() => setEditing(r)}>Edit</button>
            <button class="btn ghost sm danger icon" aria-label="Delete" onClick={() => del(r)}><Icon name="trash" size={14} /></button>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Inbox({ params }) {
  const [tab, setTab] = useState(params.tab || 'messages');
  const status = useAsync(() => api('inbox/status'), []);
  return (
    <>
      <div class="page-head">
        <h1>Inbox</h1>
        <div class="grow" />
        <Seg value={tab} onChange={setTab} options={[{ value: 'messages', label: 'Messages' }, { value: 'comments', label: 'Comments' }, { value: 'automations', label: 'Automations' }]} />
      </div>
      {status.data && tab === 'messages' && <SetupCard status={status.data} onDone={status.reload} />}
      {tab === 'messages' && status.data && <Messages status={status.data} />}
      {tab === 'comments' && <CommentsList compact />}
      {tab === 'automations' && <Automations />}
    </>
  );
}
