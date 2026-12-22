// Comments: the fast reply queue. Every new comment on Instagram/YouTube with a short suggested reply;
// tap Send (or edit first), Skip, or Rewrite. Nothing posts until you tap.
import { useState, useEffect, useRef } from 'preact/hooks';
import { api, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Empty, PfMark, Avatar, PF, copyAndOpen, appName } from '../ui.jsx';

const VIEWS = [['review', 'To reply'], ['sent', 'Replied'], ['all', 'All']];

function Card({ c, onDone, focus, selecting = false, selected = false, onToggle, onHandoff }) {
  const { toast, config } = useApp();
  // Meta hides replies sent through Postroom until its app is Live: then the reply is copied and sent in the app itself
  const viaApp = (c.platform || 'instagram') !== 'youtube' && !config?.meta_live;
  const [text, setText] = useState(c.reply_draft || '');
  const [busy, setBusy] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const ta = useRef();
  useEffect(() => setText(c.reply_draft || ''), [c.id, c.reply_draft]);
  useEffect(() => { // grow the box to its text
    const el = ta.current; if (!el) return;
    el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [text]);
  const open = c.reply_status === 'draft' || c.reply_status === 'needs_you' || c.reply_status == null;
  const run = async (kind, fn, msg) => {
    setBusy(kind);
    try {
      const r = await fn();
      if (kind === 'redraft') { setText(r.reply_draft || ''); toast('New suggestion'); }
      else { setLeaving(true); toast(msg); setTimeout(() => onDone(c.id), 220); }
    } catch (e) {
      toast(e.message, 'bad');
      if (e.status === 410) { setLeaving(true); setTimeout(() => onDone(c.id), 220); } // the comment was deleted
    } finally { setBusy(null); }
  };
  const profile = c.platform === 'youtube' ? (c.from_id ? `https://www.youtube.com/channel/${c.from_id}` : null)
    : c.platform === 'facebook' ? (c.from_id ? `https://www.facebook.com/${c.from_id}` : null)
    : c.username ? `https://www.instagram.com/${c.username}/` : null;
  const name = c.platform === 'instagram' || !c.platform ? `@${c.username || 'someone'}` : (c.username || 'someone');
  return (
    <article class={`cm-card card ${leaving ? 'leaving' : ''} ${selected ? 'picked' : ''}`} onClick={selecting ? () => onToggle(c.id) : undefined}>
      <div class="cm-post">
        {selecting && <input type="checkbox" class="cm-check" checked={selected} onClick={(e) => e.stopPropagation()} onChange={() => onToggle(c.id)} aria-label={`Select comment from ${name}`} />}
        {c.post_thumb ? <img src={c.post_thumb} alt="" loading="lazy" /> : <span class="ph" />}
        <span class="grow ellipsis tiny muted">{c.post_title || 'your post'}</span>
        <PfMark platform={c.platform || 'instagram'} size={14} />
        <span class="tiny faint">{c.brand || `@${c.account_username}`}</span>
      </div>
      <div class="cm-msg">
        <Avatar name={c.username || '?'} size={32} />
        <div class="cm-bubble">
          <div class="cm-who">
            {profile ? <a href={profile} target="_blank" rel="noreferrer"><b>{name}</b></a> : <b>{name}</b>}
            <span class="tiny faint">{relTime(c.created_at)}</span>
          </div>
          <p class="cm-text">{c.text || <span class="faint">(empty comment)</span>}</p>
        </div>
      </div>
      {c.reply_status === 'needs_you' && c.reply_note && !/^Held for review/.test(c.reply_note) && <div class="cm-note"><Icon name="alert" size={14} /> {c.reply_note}</div>}
      {c.reply_status !== 'sent' && c.reply_status !== 'skipped' && /^Held for review/.test(c.reply_note || '') && <div class="cm-note"><Icon name="lock" size={14} /> {c.reply_note}</div>}
      {c.reply_status === 'sent' && <div class="cm-sent"><span class="cm-reply-bubble">{c.reply_sent_text}</span><span class="tiny faint">Replied {relTime(c.replied_at)}{c.reply_note === 'Replied directly in the app' ? ` in ${c.platform === 'youtube' ? 'YouTube' : c.platform === 'facebook' ? 'Facebook' : 'Instagram'}` : ''}</span></div>}
      {c.reply_status === 'skipped' && <div class="tiny faint">Skipped{c.reply_note ? `: ${c.reply_note}` : ''}</div>}
      {open && !selecting && (
        <>
          <div class="cm-reply-label tiny faint">{c.reply_status == null && !text ? 'Your reply (a suggestion is on its way, or write your own)' : 'Your reply'}</div>
          <textarea ref={ta} class="cm-input" rows={2} value={text} placeholder="Write a short reply…" aria-label={`Reply to ${name}`}
            autoFocus={focus} onInput={(e) => setText(e.currentTarget.value)} />
          <div class="cm-actions">
            <button class="btn ghost" disabled={!!busy} onClick={() => run('skip', () => api(`inbox/comments/${c.id}/skip`, { method: 'POST' }), 'Skipped')}>Skip</button>
            <button class="btn ghost cm-redraft" disabled={!!busy} aria-label="New suggestion" title="New suggestion" onClick={() => run('redraft', () => api(`inbox/comments/${c.id}/redraft`, { method: 'POST', body: {} }))}>
              {busy === 'redraft' ? <Spinner /> : <Icon name="sparkle" size={16} />}<span class="hide-xs">Rewrite</span>
            </button>
            {viaApp ? (
              <button class="btn primary grow" disabled={!!busy || !text.trim()} onClick={() => {
                copyAndOpen(text.trim(), c.post_url || profile);
                toast(`Reply copied. Paste it under ${name}'s comment in ${appName(c.platform)}; Postroom marks it replied when you come back.`);
                onHandoff?.();
              }}>
                <Icon name="copy" size={16} /> Copy &amp; open {appName(c.platform)}
              </button>
            ) : (
              <button class="btn primary grow" disabled={!!busy || !text.trim()} onClick={() => run('send', () => api(`inbox/comments/${c.id}/reply`, { method: 'POST', body: { text } }), `Replied to ${name}`)}>
                {busy === 'send' ? <Spinner /> : <Icon name="send" size={16} />} Send
              </button>
            )}
          </div>
        </>
      )}
    </article>
  );
}

export function CommentsList({ compact = false }) {
  const { toast, refresh, accounts, config } = useApp();
  const [view, setView] = useState('review');
  const [brand, setBrand] = useState('');
  const [pf, setPf] = useState('');
  const [acct, setAcct] = useState('');
  // newest first unless you pick otherwise (remembered on this device)
  const [sort, setSortState] = useState(() => { try { return localStorage.getItem('cm-sort') || 'new'; } catch { return 'new'; } });
  const setSort = (v) => { setSortState(v); try { localStorage.setItem('cm-sort', v); } catch { /* private mode */ } };
  const query = { limit: 200, sort, ...(view === 'review' ? { review: true } : view === 'sent' ? { status: 'sent' } : {}), ...(brand ? { brand } : {}), ...(pf ? { platform: pf } : {}), ...(acct ? { account_id: acct } : {}) };
  const { data, loading, reload } = useAsync(() => api('inbox/comments', { query }), [view, brand, pf, acct, sort]);
  // pages that can have comments, for the account filter (narrowed by the platform picked)
  const acctList = (accounts || []).filter((a) => a.status === 'active' && ['instagram', 'youtube', 'facebook'].includes(a.platform) && (!pf || a.platform === pf));
  const pfs = ['instagram', 'facebook', 'youtube'].filter((p) => (accounts || []).some((a) => a.platform === p && a.status === 'active'));
  const [gone, setGone] = useState(new Set());
  const [checking, setChecking] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState(new Set());
  useEffect(() => setGone(new Set()), [view, brand, pf, acct, data]);
  useEffect(() => { setSelecting(false); setPicked(new Set()); }, [view, brand, pf, acct]);
  const list = (data || []).filter((c) => !gone.has(c.id));
  const brands = [...new Set((data || []).map((c) => c.brand).filter(Boolean))];
  const drafts = list.filter((c) => c.reply_status === 'draft' && c.reply_draft);
  const unwritten = list.filter((c) => c.reply_status == null);
  const done = (id) => { setGone((g) => new Set(g).add(id)); refresh?.(); };

  const check = async ({ quiet = false } = {}) => {
    setChecking(true);
    try {
      const r = await api('inbox/comments/check', { method: 'POST' });
      const bits = [r.new ? `${r.new} new comment${r.new === 1 ? '' : 's'}` : '', r.replied_elsewhere ? `${r.replied_elsewhere} already replied in the app` : ''].filter(Boolean);
      if (!quiet || bits.length) toast(bits.length ? bits.join(' · ') : 'No new comments');
      await reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setChecking(false); }
  };
  // "Reply to all": Claude writes a reply for every waiting comment; nothing posts until Send
  const [writing, setWriting] = useState(false);
  const replyAll = async () => {
    setWriting(true);
    try {
      const r = await api('inbox/comments/draft-all', { method: 'POST', body: { brand: brand || null, platform: pf || null, account_id: acct || null } });
      toast(r.drafted ? `${r.drafted} repl${r.drafted === 1 ? 'y' : 'ies'} written. Check them, then Send all` : 'Nothing left to write');
      await reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setWriting(false); }
  };
  useEffect(() => { check({ quiet: true }); }, []); // opening Comments fetches new ones
  const handedOff = useRef(false);
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible' && handedOff.current) { handedOff.current = false; check({ quiet: true }); } };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  const sendable = drafts.filter((c) => c.platform === 'youtube' || config?.meta_live); // Meta replies go through the apps for now
  const metaWaiting = !config?.meta_live && list.some((c) => (c.platform || 'instagram') !== 'youtube');
  // the server fetches new comments every 5 minutes; while this screen is open the list follows by itself
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') reload({ quiet: true }); }, 30000);
    return () => clearInterval(t);
  }, [view, brand, pf, acct, sort]);
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clearable = list.filter((c) => c.reply_status !== 'sent' && c.reply_status !== 'skipped');
  const clear = async (ids) => {
    const n = ids ? ids.length : clearable.length;
    if (!n) return;
    const scope = [acct ? (acctList.find((a) => a.id === acct)?.username || 'this account') : brand, pf ? PF[pf]?.label : ''].filter(Boolean).join(' · ');
    if (!confirm(ids ? `Clear ${n} selected comment${n === 1 ? '' : 's'}? They won't get a reply.` : `Clear all ${n} comment${n === 1 ? '' : 's'} waiting${scope ? ` (${scope})` : ''}? They won't get a reply.`)) return;
    setBulk(true);
    try {
      const r = await api('inbox/comments/clear', { method: 'POST', body: ids ? { ids } : { all: true, brand: brand || null, platform: pf || null, account_id: acct || null } });
      setGone((g) => { const x = new Set(g); for (const c of (ids ? list.filter((c) => ids.includes(c.id)) : clearable)) x.add(c.id); return x; });
      setPicked(new Set()); setSelecting(false);
      toast(`Cleared ${r.cleared} comment${r.cleared === 1 ? '' : 's'}`); refresh?.();
    } catch (e) { toast(e.message, 'bad'); } finally { setBulk(false); }
  };
  const sendAll = async () => {
    if (!confirm(`Send all ${sendable.length} suggested replies as they are?`)) return;
    setBulk(true);
    let ok = 0;
    for (const c of sendable) {
      try { await api(`inbox/comments/${c.id}/reply`, { method: 'POST', body: { text: c.reply_draft } }); ok++; setGone((g) => new Set(g).add(c.id)); } catch (e) { if (e.status === 410) setGone((g) => new Set(g).add(c.id)); toast(`${c.username}: ${e.message}`, 'bad'); }
    }
    setBulk(false); toast(`Sent ${ok} repl${ok === 1 ? 'y' : 'ies'}`); refresh?.();
  };

  return (
    <div class="cm">
      <div class="cm-bar">
        <div class="seg" role="tablist">
          {VIEWS.map(([v, l]) => <button key={v} role="tab" aria-selected={view === v} class={view === v ? 'on' : ''} onClick={() => setView(v)}>{l}{v === 'review' && view === 'review' && list.length ? ` · ${list.length}` : ''}</button>)}
        </div>
        <span class="grow" />
        {clearable.length > 0 && !selecting && <button class="btn sm ghost" onClick={() => setSelecting(true)}>Select</button>}
        {clearable.length > 0 && !selecting && <button class="btn sm ghost" disabled={bulk} onClick={() => clear(null)}>Clear all</button>}
        <select class="select sm" style={{ width: 'auto' }} aria-label="Order" value={sort} onChange={(e) => setSort(e.currentTarget.value)}>
          <option value="new">Newest first</option>
          <option value="old">Oldest first</option>
          <option value="needs_you">Needs you first</option>
        </select>
        <button class="btn icon" aria-label="Check for new comments" onClick={() => check()} disabled={checking}>{checking ? <Spinner /> : <Icon name="refresh" size={17} />}</button>
      </div>
      {pfs.length > 1 && (
        <div class="scroll-chips" aria-label="Platform">
          <button class={`chip-filter ${!pf ? 'on' : ''}`} onClick={() => { setPf(''); setAcct(''); }}>All platforms</button>
          {pfs.map((p) => <button key={p} class={`chip-filter ${pf === p ? 'on' : ''}`} onClick={() => { setPf(p); setAcct(''); }}><PfMark platform={p} size={14} />{PF[p].label}</button>)}
        </div>
      )}
      {acctList.length > 1 && (
        <div class="scroll-chips" aria-label="Account">
          <button class={`chip-filter ${!acct ? 'on' : ''}`} onClick={() => setAcct('')}>All accounts</button>
          {acctList.map((a) => <button key={a.id} class={`chip-filter ${acct === a.id ? 'on' : ''}`} onClick={() => setAcct(a.id)}><Avatar src={a.profile_picture_url} name={a.username} platform={pf ? null : a.platform} size={18} />{a.platform === 'facebook' ? a.name || a.username : `@${a.username}`}</button>)}
        </div>
      )}
      {brands.length > 1 && !acct && (
        <div class="scroll-chips">
          <button class={`chip-filter ${!brand ? 'on' : ''}`} onClick={() => setBrand('')}>All</button>
          {brands.map((b) => <button key={b} class={`chip-filter ${brand === b ? 'on' : ''}`} onClick={() => setBrand(b)}>{b}</button>)}
        </div>
      )}
      {selecting && (
        <div class="cm-select-bar card">
          <b>{picked.size} selected</b>
          <button class="btn sm ghost" onClick={() => setPicked(picked.size === clearable.length ? new Set() : new Set(clearable.map((c) => c.id)))}>{picked.size === clearable.length ? 'Select none' : 'Select all'}</button>
          <span class="grow" />
          <button class="btn sm ghost" onClick={() => { setSelecting(false); setPicked(new Set()); }}>Cancel</button>
          <button class="btn sm danger" disabled={!picked.size || bulk} onClick={() => clear([...picked])}>{bulk ? <Spinner /> : <Icon name="trash" size={14} />} Clear{picked.size ? ` ${picked.size}` : ''}</button>
        </div>
      )}
      {metaWaiting && view === 'review' && (
        <div class="cm-note" style={{ marginBottom: 10 }}><Icon name="alert" size={14} /> Replies are set to <b>Copy &amp; open</b>: tap it, paste the reply in Instagram / Facebook and send it there. To send from Postroom again: Settings → Replies.</div>
      )}
      {view === 'review' && unwritten.length > 0 && !selecting && (
        <button class="btn block cm-all" disabled={writing || bulk} onClick={replyAll}>{writing ? <Spinner /> : <Icon name="sparkle" size={15} />} {writing ? 'Writing replies…' : `Reply to all ${unwritten.length}`}</button>
      )}
      {view === 'review' && sendable.length > 0 && !selecting && (
        <button class="btn block primary cm-all" disabled={bulk || writing} onClick={sendAll}>{bulk ? <Spinner /> : <Icon name="send" size={15} />} Send all {sendable.length} {sendable.length === 1 ? 'reply' : 'replies'}{sendable.length < drafts.length ? ' (YouTube)' : ''}</button>
      )}
      {loading && !data ? <div class="empty"><Spinner /></div> : !list.length ? (
        <div class="card"><Empty icon="inbox" title={view === 'review' ? "You're all caught up" : 'Nothing here yet'}>{view === 'review' ? 'Tap refresh to fetch new comments. Replies you already made in the apps are picked up too.' : 'Comments on your posts show up here.'}</Empty></div>
      ) : (
        <div class="cm-list">{list.map((c, i) => {
          const can = c.reply_status !== 'sent' && c.reply_status !== 'skipped';
          return <Card key={c.id} c={c} onDone={done} focus={!compact && i === 0 && false} selecting={selecting && can} selected={picked.has(c.id)} onToggle={toggle} onHandoff={() => { handedOff.current = true; }} />;
        })}</div>
      )}
      {!compact && <p class="tiny faint" style={{ textAlign: 'center', margin: '14px 0 0' }}>Reply to all writes replies in each brand's voice. Nothing posts until you tap Send.</p>}
    </div>
  );
}

export default function Comments() {
  return (
    <>
      <div class="page-head"><h1>Comments</h1></div>
      <CommentsList />
    </>
  );
}
