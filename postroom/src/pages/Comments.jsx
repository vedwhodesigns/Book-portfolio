// Comments: the fast reply queue. Every new comment on Instagram/YouTube with a short suggested reply;
// tap Send (or edit first), Skip, or Rewrite. Nothing posts until you tap.
import { useState, useEffect, useRef } from 'react';
import { api, relTime, fmtDate, fmtTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Empty, PfMark, Avatar, PF, copyAndOpen, appName, Btn, Card, Chip, Seg, TextBox, More } from '../ui.jsx';

const VIEWS = [['review', 'To reply'], ['sent', 'Replied'], ['all', 'All']];

const Thumb = ({ src }) => {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  return src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} /> : <span className="ph" />;
};
/** "Today, 8:55 am": with two videos a day the time tells them apart. */
const posted = (d) => {
  if (!d) return '';
  const day = fmtDate(d);
  const label = day === fmtDate(new Date()) ? 'Today' : day === fmtDate(new Date(Date.now() - 86400e3)) ? 'Yesterday' : day;
  return `${label}, ${fmtTime(d)}`;
};

/** What Claude knows about one video when it writes the replies; the owner can correct it. */
function AboutVideo({ video, waiting, onRewritten }) {
  const { toast } = useApp();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(null);
  const load = async () => {
    try { const r = await api('inbox/comments/video-brief', { query: { video } }); setInfo(r); setText(r.about || ''); }
    catch (e) { toast(e.message, 'bad'); }
  };
  useEffect(() => { setOpen(false); setInfo(null); setText(''); }, [video]);
  useEffect(() => { if (open && !info) load(); }, [open, video]);
  const save = async () => {
    setBusy('save');
    try { const r = await api('inbox/comments/video-brief', { method: 'POST', body: { video, about: text } }); setInfo(r); setText(r.about || ''); toast('Saved. New replies on this video use it'); }
    catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); }
  };
  const rewrite = async () => {
    if (!confirm(`Write the ${waiting} waiting suggestion${waiting === 1 ? '' : 's'} on this video again? Nothing is sent.`)) return;
    setBusy('rewrite');
    try { const r = await api('inbox/comments/draft-all', { method: 'POST', body: { video, redo: true } }); toast(`${r.drafted} written again`); await onRewritten(); }
    catch (e) { toast(e.message, 'bad'); } finally { setBusy(null); }
  };
  const changed = info && text.trim() !== (info.about || '').trim();
  const FROM = { owner: 'Written by you.', plan: 'Written when the post was planned.', watched: 'Claude wrote this by going through the video.' };
  return (
    <Card className="cm-about">
      <button type="button" className="cm-about-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="sparkle" size={15} /><span className="grow">About this video</span><span className="tiny faint">{open ? 'Hide' : 'What Claude knows'}</span>
      </button>
      {open && (!info ? <Spinner /> : !info.editable ? <p className="small muted">This post isn't in Postroom, so Claude only sees the comment.</p> : (
        <>
          <p className="tiny muted">{info.about ? FROM[info.source] : 'Nothing yet: Claude has only the caption. Add the story, facts and quiz answer here.'} It is only used to write replies.</p>
          <TextBox rows={9} value={text} aria-label="About this video" placeholder="What the video says, the facts, and the right quiz answer…" onChange={(e) => setText(e.currentTarget.value)} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Btn size="sm" kind="primary" disabled={!changed || !!busy} onClick={save}>{busy === 'save' ? <Spinner /> : null} Save</Btn>
            {waiting > 0 && <Btn size="sm" disabled={changed || !!busy} title={changed ? 'Save first' : ''} onClick={rewrite}>{busy === 'rewrite' ? <Spinner /> : <Icon name="sparkle" size={14} />} Rewrite {waiting} suggestion{waiting === 1 ? '' : 's'}</Btn>}
          </div>
        </>
      ))}
    </Card>
  );
}

const SELF_SIZING = !!window.CSS?.supports?.('field-sizing', 'content');
function CommentCard({ c, onDone, focus, selecting = false, selected = false, onToggle, onHandoff }) {
  const { toast, config } = useApp();
  // Meta hides replies sent through Postroom until its app is Live: then the reply is copied and sent in the app itself
  const viaApp = (c.platform || 'instagram') !== 'youtube' && !config?.meta_live;
  const [text, setText] = useState(c.reply_draft || '');
  const [busy, setBusy] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const ta = useRef();
  useEffect(() => setText(c.reply_draft || ''), [c.id, c.reply_draft]);
  useEffect(() => { // grow the box to its text (newer browsers do it themselves: .cm-input in styles.css)
    const el = ta.current; if (!el || SELF_SIZING) return;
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
    <article className={`cm-card card ${leaving ? 'leaving' : ''} ${selected ? 'picked' : ''}`} onClick={selecting ? () => onToggle(c.id) : undefined}>
      <div className="cm-msg">
        {selecting && <input type="checkbox" className="cm-check" checked={selected} onClick={(e) => e.stopPropagation()} onChange={() => onToggle(c.id)} aria-label={`Select comment from ${name}`} />}
        <Avatar name={c.username || '?'} size={32} />
        <div className="cm-bubble">
          <div className="cm-who">
            {profile ? <a href={profile} target="_blank" rel="noreferrer"><b>{name}</b></a> : <b>{name}</b>}
            <span className="tiny faint">{relTime(c.created_at)}</span>
            <PfMark platform={c.platform || 'instagram'} size={14} />
          </div>
          <p className="cm-text">{c.text || <span className="faint">(empty comment)</span>}</p>
        </div>
      </div>
      {c.reply_status === 'needs_you' && c.reply_note && !/^Held for review/.test(c.reply_note) && <div className="cm-note"><Icon name="alert" size={14} /> {c.reply_note}</div>}
      {c.reply_status !== 'sent' && c.reply_status !== 'skipped' && /^Held for review/.test(c.reply_note || '') && <div className="cm-note"><Icon name="lock" size={14} /> {c.reply_note}</div>}
      {c.reply_status === 'sent' && <div className="cm-sent"><span className="cm-reply-bubble">{c.reply_sent_text}</span><span className="tiny faint">Replied {relTime(c.replied_at)}{c.reply_note === 'Replied directly in the app' ? ` in ${c.platform === 'youtube' ? 'YouTube' : c.platform === 'facebook' ? 'Facebook' : 'Instagram'}` : ''}</span></div>}
      {c.reply_status === 'skipped' && <div className="tiny faint">Skipped{c.reply_note ? `: ${c.reply_note}` : ''}</div>}
      {open && !selecting && (
        <>
          <div className="cm-reply-label tiny faint">{c.reply_status == null && !text ? 'Your reply (a suggestion is on its way, or write your own)' : 'Your reply'}</div>
          <TextBox inputRef={ta} className="cm-input" rows={2} value={text} placeholder="Write a short reply…" aria-label={`Reply to ${name}`}
            autoFocus={focus} onChange={(e) => setText(e.currentTarget.value)} />
          <div className="cm-actions">
            <Btn kind="ghost" disabled={!!busy} onClick={() => run('skip', () => api(`inbox/comments/${c.id}/skip`, { method: 'POST' }), 'Skipped')}>Skip</Btn>
            <Btn kind="ghost" className="cm-redraft" disabled={!!busy} aria-label="New suggestion" title="New suggestion" onClick={() => run('redraft', () => api(`inbox/comments/${c.id}/redraft`, { method: 'POST', body: {} }))}>
              {busy === 'redraft' ? <Spinner /> : <Icon name="sparkle" size={16} />}<span className="hide-xs">Rewrite</span>
            </Btn>
            {viaApp ? (
              <Btn kind="primary" className="grow" disabled={!!busy || !text.trim()} onClick={() => {
                copyAndOpen(text.trim(), c.post_url || profile);
                toast(`Reply copied. Paste it under ${name}'s comment in ${appName(c.platform)}; Postroom marks it replied when you come back.`);
                onHandoff?.();
              }}>
                <Icon name="copy" size={16} /> Copy &amp; open {appName(c.platform)}
              </Btn>
            ) : (
              <Btn kind="primary" className="grow" disabled={!!busy || !text.trim()} onClick={() => run('send', () => api(`inbox/comments/${c.id}/reply`, { method: 'POST', body: { text } }), `Replied to ${name}`)}>
                {busy === 'send' ? <Spinner /> : <Icon name="send" size={16} />} Send
              </Btn>
            )}
          </div>
        </>
      )}
    </article>
  );
}

const PAGE = 10; // comment cards added at a time
export function CommentsList({ compact = false }) {
  const { toast, refresh, accounts, config } = useApp();
  const [view, setView] = useState('review');
  const [brand, setBrand] = useState('');
  const [pf, setPf] = useState('');
  const [acct, setAcct] = useState('');
  const [video, setVideo] = useState(''); // one video's comments only (the same video on every app)
  // newest first unless you pick otherwise (remembered on this device)
  const [sort, setSortState] = useState(() => { try { return localStorage.getItem('cm-sort') || 'new'; } catch { return 'new'; } });
  const setSort = (v) => { setSortState(v); try { localStorage.setItem('cm-sort', v); } catch { /* private mode */ } };
  const query = { limit: 200, sort, ...(view === 'review' ? { review: true } : view === 'sent' ? { status: 'sent' } : {}), ...(brand ? { brand } : {}), ...(pf ? { platform: pf } : {}), ...(acct ? { account_id: acct } : {}) };
  const { data, loading, reload: reloadList } = useAsync(() => api('inbox/comments', { query: { ...query, ...(video ? { video } : {}) } }), [view, brand, pf, acct, sort, video]);
  // every video with comments for these filters, newest first
  const { data: vids, reload: reloadVids } = useAsync(() => api('inbox/comments/videos', { query }), [view, brand, pf, acct]);
  const reload = (o) => Promise.all([reloadList(o), reloadVids({ quiet: true })]);
  // pages that can have comments, for the account filter (narrowed by the platform picked)
  const acctList = (accounts || []).filter((a) => a.status === 'active' && ['instagram', 'youtube', 'facebook'].includes(a.platform) && (!pf || a.platform === pf));
  const pfs = ['instagram', 'facebook', 'youtube'].filter((p) => (accounts || []).some((a) => a.platform === p && a.status === 'active'));
  const [gone, setGone] = useState(new Set());
  const [checking, setChecking] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState(new Set());
  useEffect(() => setGone(new Set()), [view, brand, pf, acct, video, data]);
  useEffect(() => { setSelecting(false); setPicked(new Set()); }, [view, brand, pf, acct, video]);
  useEffect(() => setVideo(''), [view, brand, pf, acct]);
  const list = (data || []).filter((c) => !gone.has(c.id));
  // newest video first, its comments together under it
  const groups = [];
  for (const c of list) {
    let g = groups.find((x) => x.key === c.video_key);
    if (!g) groups.push(g = { key: c.video_key, title: c.video_title, thumb: c.video_thumb, at: c.video_published_at, brand: c.brand, items: [] });
    g.items.push(c);
  }
  groups.sort((a, b) => new Date(b.at || b.items[0].created_at) - new Date(a.at || a.items[0].created_at));
  // cards are added as you scroll towards them, so a long list opens as fast as a short one
  const [shown, setShown] = useState(PAGE);
  useEffect(() => setShown(PAGE), [view, brand, pf, acct, video, sort]);
  const shownGroups = [];
  let room = shown;
  for (const g of groups) { if (room <= 0) break; shownGroups.push({ ...g, total: g.items.length, items: g.items.slice(0, room) }); room -= g.items.length; }
  const total = Math.max(0, (vids || []).reduce((n, v) => n + v.count, 0) - (data || []).filter((c) => gone.has(c.id)).length);
  const picking = (vids || []).find((v) => v.key === video);
  const goneIn = (key) => (data || []).filter((c) => gone.has(c.id) && c.video_key === key).length; // just handled, not recounted yet
  const brands = [...new Set((vids || []).map((v) => v.brand).filter(Boolean))];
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
      const r = await api('inbox/comments/draft-all', { method: 'POST', body: { brand: brand || null, platform: pf || null, account_id: acct || null, video: video || null } });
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
  }, [view, brand, pf, acct, sort, video]);
  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clearable = list.filter((c) => c.reply_status !== 'sent' && c.reply_status !== 'skipped');
  const clear = async (ids) => {
    const n = ids ? ids.length : clearable.length;
    if (!n) return;
    const scope = [video ? `“${picking?.title || 'this video'}”` : '', acct ? (acctList.find((a) => a.id === acct)?.username || 'this account') : brand, pf ? PF[pf]?.label : ''].filter(Boolean).join(' · ');
    if (!confirm(ids ? `Clear ${n} selected comment${n === 1 ? '' : 's'}? They won't get a reply.` : `Clear all ${n} comment${n === 1 ? '' : 's'} waiting${scope ? ` (${scope})` : ''}? They won't get a reply.`)) return;
    setBulk(true);
    try {
      const r = await api('inbox/comments/clear', { method: 'POST', body: ids ? { ids } : { all: true, brand: brand || null, platform: pf || null, account_id: acct || null, video: video || null } });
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
    <div className="cm">
      <div className="cm-bar">
        <Seg label="Show" value={view} onChange={setView} options={VIEWS.map(([v, l]) => ({ value: v, label: `${l}${v === 'review' && view === 'review' && total ? ` · ${total}` : ''}` }))} />
        <span className="grow" />
        {clearable.length > 0 && !selecting && <Btn size="sm" kind="ghost" onClick={() => setSelecting(true)}>Select</Btn>}
        {clearable.length > 0 && !selecting && <Btn size="sm" kind="ghost" disabled={bulk} onClick={() => clear(null)}>Clear all</Btn>}
        <select className="select sm" style={{ width: 'auto' }} aria-label="Order" value={sort} onChange={(e) => setSort(e.currentTarget.value)}>
          <option value="new">Newest first</option>
          <option value="old">Oldest first</option>
          <option value="needs_you">Needs you first</option>
        </select>
        <Btn iconOnly aria-label="Check for new comments" onClick={() => check()} disabled={checking}>{checking ? <Spinner /> : <Icon name="refresh" size={17} />}</Btn>
      </div>
      {pfs.length > 1 && (
        <div className="scroll-chips" aria-label="Platform">
          <Chip on={!pf} onClick={() => { setPf(''); setAcct(''); }}>All platforms</Chip>
          {pfs.map((p) => <Chip key={p} on={pf === p} onClick={() => { setPf(p); setAcct(''); }}><PfMark platform={p} size={14} />{PF[p].label}</Chip>)}
        </div>
      )}
      {acctList.length > 1 && (
        <div className="scroll-chips" aria-label="Account">
          <Chip on={!acct} onClick={() => setAcct('')}>All accounts</Chip>
          {acctList.map((a) => <Chip key={a.id} on={acct === a.id} onClick={() => setAcct(a.id)}><Avatar src={a.profile_picture_url} name={a.username} platform={pf ? null : a.platform} size={18} />{a.platform === 'facebook' ? a.name || a.username : `@${a.username}`}</Chip>)}
        </div>
      )}
      {brands.length > 1 && !acct && (
        <div className="scroll-chips">
          <Chip on={!brand} onClick={() => setBrand('')}>All</Chip>
          {brands.map((b) => <Chip key={b} on={brand === b} onClick={() => setBrand(b)}>{b}</Chip>)}
        </div>
      )}
      {(vids || []).length > 1 && (
        <div className="cm-videos" role="group" aria-label="Video">
          <button className={`cm-video all ${!video ? 'on' : ''}`} aria-pressed={!video} onClick={() => setVideo('')}><b>All videos</b><span className="tiny muted">{total} comment{total === 1 ? '' : 's'}</span></button>
          {vids.map((v) => {
            const n = Math.max(0, v.count - goneIn(v.key));
            return (
              <button key={v.key} className={`cm-video ${video === v.key ? 'on' : ''}`} aria-pressed={video === v.key} title={v.title} onClick={() => setVideo(video === v.key ? '' : v.key)}>
                <Thumb src={v.thumb} />
                <span className="cm-video-text"><b>{v.title}</b><span className="tiny muted">{posted(v.published_at)}</span></span>
                <span className="cm-count" aria-label={`${n} comments`}>{n}</span>
              </button>
            );
          })}
        </div>
      )}
      {video && <AboutVideo video={video} waiting={list.filter((c) => c.reply_status === 'draft' || c.reply_status === 'needs_you').length} onRewritten={reload} />}
      {selecting && (
        <Card className="cm-select-bar">
          <b>{picked.size} selected</b>
          <Btn size="sm" kind="ghost" onClick={() => setPicked(picked.size === clearable.length ? new Set() : new Set(clearable.map((c) => c.id)))}>{picked.size === clearable.length ? 'Select none' : 'Select all'}</Btn>
          <span className="grow" />
          <Btn size="sm" kind="ghost" onClick={() => { setSelecting(false); setPicked(new Set()); }}>Cancel</Btn>
          <Btn size="sm" danger disabled={!picked.size || bulk} onClick={() => clear([...picked])}>{bulk ? <Spinner /> : <Icon name="trash" size={14} />} Clear{picked.size ? ` ${picked.size}` : ''}</Btn>
        </Card>
      )}
      {metaWaiting && view === 'review' && (
        <div className="cm-note" style={{ marginBottom: 10 }}><Icon name="alert" size={14} /> Replies are set to <b>Copy &amp; open</b>: tap it, paste the reply in Instagram / Facebook and send it there. To send from Postroom again: Settings → Replies.</div>
      )}
      {view === 'review' && unwritten.length > 0 && !selecting && (
        <Btn block className="cm-all" disabled={writing || bulk} onClick={replyAll}>{writing ? <Spinner /> : <Icon name="sparkle" size={15} />} {writing ? 'Writing replies…' : `Reply to all ${unwritten.length}`}</Btn>
      )}
      {view === 'review' && sendable.length > 0 && !selecting && (
        <Btn block kind="primary" className="cm-all" disabled={bulk || writing} onClick={sendAll}>{bulk ? <Spinner /> : <Icon name="send" size={15} />} Send all {sendable.length} {sendable.length === 1 ? 'reply' : 'replies'}{sendable.length < drafts.length ? ' (YouTube)' : ''}</Btn>
      )}
      {loading && !data ? <div className="empty"><Spinner /></div> : !list.length ? (
        <Card><Empty icon="inbox" title={view === 'review' ? "You're all caught up" : 'Nothing here yet'}>{view === 'review' ? 'Tap refresh to fetch new comments. Replies you already made in the apps are picked up too.' : 'Comments on your posts show up here.'}</Empty></Card>
      ) : (
        <>{shownGroups.map((g) => (
          <section className="cm-group" key={g.key} aria-label={g.title}>
            <button type="button" className="cm-group-head" title={video ? 'Show all videos' : 'Only this video'} onClick={() => setVideo(video ? '' : g.key)}>
              <Thumb src={g.thumb} />
              <span className="cm-video-text"><b>{g.title}</b><span className="tiny muted">{[posted(g.at), `${g.total} comment${g.total === 1 ? '' : 's'}`, brands.length > 1 ? g.brand : ''].filter(Boolean).join(' · ')}</span></span>
              <span className="tiny cm-only">{video ? 'All videos' : 'Only this'}</span>
            </button>
            <div className="cm-list">{g.items.map((c) => {
              const can = c.reply_status !== 'sent' && c.reply_status !== 'skipped';
              return <CommentCard key={c.id} c={c} onDone={done} focus={false} selecting={selecting && can} selected={picked.has(c.id)} onToggle={toggle} onHandoff={() => { handedOff.current = true; }} />;
            })}</div>
          </section>
        ))}
        <More left={list.length - shown} onMore={() => setShown((n) => n + PAGE)} /></>
      )}
      {!compact && <p className="tiny faint" style={{ textAlign: 'center', margin: '14px 0 0' }}>Reply to all writes replies in each brand's voice. Nothing posts until you tap Send.</p>}
    </div>
  );
}

export default function Comments() {
  return (
    <>
      <div className="page-head"><h1>Comments</h1></div>
      <CommentsList />
    </>
  );
}
