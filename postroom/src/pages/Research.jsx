import { useState, useEffect } from 'react';
import { api, fmtNum, fmtDur, relTime } from '../api.js';
import { useApp, useAsync, Icon, Seg, Empty, Spinner, PfMark, CopyField, Btn, Card, Chip, Notice, Pill, TextField } from '../ui.jsx';
import { Drawer } from '../overlays.jsx';

const SOURCE = { 'ig-research': { label: 'Instagram research', pf: 'instagram' }, youtube: { label: 'YouTube channel', pf: 'youtube' }, 'instagram-api': { label: 'Instagram account', pf: 'instagram' }, 'video-lab': { label: 'Videos you sent for analysis', pf: 'youtube' } };

function Section({ title, children }) {
  if (!children) return null;
  return (
    <div>
      <div className="label" style={{ marginBottom: 6 }}>{title}</div>
      <div className="small" style={{ lineHeight: 1.55 }}>{children}</div>
    </div>
  );
}
const KV = ({ k, v }) => (v ? <div><b>{k}:</b> {v}</div> : null);

const LESSON_AREAS = [['scripting', 'Scripting'], ['visuals', 'Visuals'], ['music_and_sound', 'Music & sound'], ['editing_and_pacing', 'Editing & pacing'], ['hook', 'Hook'], ['packaging', 'Packaging']];

function Lessons({ t, brand }) {
  const [area, setArea] = useState('scripting');
  const L = Array.isArray(t.lessons) ? Object.fromEntries(LESSON_AREAS.map(([k]) => [k, t.lessons.filter((x) => x.area === k)])) : (t.lessons || {});
  const fb = t.for_brand || {};
  useEffect(() => { if (!(L[area]?.length)) { const first = LESSON_AREAS.find(([k]) => L[k]?.length); if (first) setArea(first[0]); } }, [t]);
  const list = L[area] || [];
  return (
    <div className="lab-lessons">
      <div className="label" style={{ marginBottom: 6 }}>Learnings{brand ? ` for ${brand}` : ''}</div>
      <div className="scroll-chips">{LESSON_AREAS.filter(([k]) => L[k]?.length).map(([k, l]) => <Chip key={k} on={area === k} onClick={() => setArea(k)}>{l} <span className="faint">{L[k].length}</span></Chip>)}</div>
      <div className="col" style={{ gap: 8 }}>
        {list.map((x, i) => (
          <div key={i} className="lab-lesson">
            <b>{x.lesson}</b>
            {x.evidence && <div className="tiny faint">{x.evidence}</div>}
            {x.how_to_apply && <div className="small">→ {x.how_to_apply}</div>}
          </div>
        ))}
      </div>
      {fb.next_video_idea && (
        <div className="lab-next">
          <div className="label">Next video for {fb.brand || brand}</div>
          <div className="small"><b>{fb.next_video_idea}</b></div>
          {fb.hook_line && <div className="small"><b>Hook:</b> {fb.hook_line}</div>}
          {fb.script_outline?.length > 0 && <ol className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>{fb.script_outline.map((x, i) => <li key={i}>{x}</li>)}</ol>}
          {fb.visual_plan && <div className="small"><b>Visuals:</b> {fb.visual_plan}</div>}
          {fb.music_plan && <div className="small"><b>Music:</b> {fb.music_plan}</div>}
          {fb.do?.length > 0 && <div className="small"><b>Do:</b> {fb.do.join('; ')}</div>}
          {fb.dont?.length > 0 && <div className="small"><b>Don't:</b> {fb.dont.join('; ')}</div>}
        </div>
      )}
    </div>
  );
}

/** Everything Video Lab learned for one channel, ready to paste into that channel's chat. */
function LearningsDrawer({ onClose }) {
  const { accounts, toast } = useApp();
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [brand, setBrand] = useState(brands[0] || '');
  const { data, loading } = useAsync(() => (brand ? api('research/learnings', { query: { brand, limit: 10 } }) : Promise.resolve(null)), [brand]);
  const copy = async () => { try { await navigator.clipboard.writeText(data.markdown); toast(`Copied. Paste it into the ${brand} chat`); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <Drawer onClose={onClose} title="Learnings by channel" foot={data?.videos ? <Btn kind="primary" onClick={copy}><Icon name="copy" size={16} /> Copy all for {brand} chat</Btn> : null}>
      <div className="col" style={{ gap: 12 }}>
        <div className="scroll-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => setBrand(b)}>{b}</Chip>)}</div>
        <p className="tiny faint" style={{ margin: 0 }}>In that channel's Claude chat you can also say "pull the latest Video Lab learnings" (Postroom connector).</p>
        {loading ? <Spinner /> : !data ? null : !data.videos ? <Empty icon="layers" title={`Nothing for ${brand} yet`}>Analyse a video for {brand} and its learnings collect here.</Empty> : <pre className="lab-md">{data.markdown}</pre>}
      </div>
    </Drawer>
  );
}

function ResearchDrawer({ id, onClose }) {
  const { go, toast, accounts } = useApp();
  const [busy, setBusy] = useState(false);
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [brand, setBrand] = useState('');
  const [progress, setProgress] = useState('');
  const saveRef = async (r) => {
    const tags = prompt('Save as a reference. Tags (comma separated), e.g. hook, pacing, thumbnail:', 'hook');
    if (tags === null) return;
    try {
      await api('planner/refs', { method: 'POST', body: { research_post_id: r.id, tags, note: typeof r.teardown?.hook === 'string' ? r.teardown.hook : null } });
      toast('Saved to Planner → References');
    } catch (e) { toast(e.message, 'bad'); }
  };
  const { data: r, loading, reload } = useAsync(() => api(`research/posts/${id}`), [id]);
  useEffect(() => { if (r?.brand && !brand) setBrand(r.brand); }, [r?.brand]);
  const analyze = async () => {
    if (!brand) { toast('Choose which channel this is for first', 'bad'); return; }
    setBusy(true);
    try {
      const h = await api(`research/posts/${id}/handoff`);
      const blocks = h.missing_blocks || [];
      let done = 0;
      if (blocks.length) setProgress(`Reading the 12 fps frames: 0/${blocks.length}`);
      const queue = [...blocks];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) { const from = queue.shift(); await api(`research/posts/${id}/seconds`, { method: 'POST', body: { from } }); setProgress(`Reading the 12 fps frames: ${++done}/${blocks.length}`); }
      }));
      setProgress(`Writing the learnings for ${brand}…`);
      await api(`research/posts/${id}/analyze`, { method: 'POST', body: { brand } });
      await reload();
      toast(`Learnings ready for ${brand}`);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); setProgress(''); }
  };
  const copyHandoff = async (share = false) => {
    try {
      const h = await api(`research/posts/${id}/handoff`);
      if (share && navigator.share) await navigator.share({ title: `Video Lab → ${h.brand}`, text: h.markdown });
      else { await navigator.clipboard.writeText(h.markdown); toast(`Copied. Paste it into the ${h.brand} chat`); }
    } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'bad'); }
  };
  const [showTx, setShowTx] = useState(false);
  if (loading || !r) return <Drawer onClose={onClose} title="Research"><Spinner /></Drawer>;
  const t = r.teardown || {};
  const m = r.measure || {};
  return (
    <Drawer
      onClose={onClose}
      title={<div className="row"><PfMark platform={r.platform} size={22} /><div className="col" style={{ gap: 0 }}><b>@{r.author}</b><span className="tiny muted">{r.type} · {r.project}</span></div></div>}
      foot={
        <>
          <Btn kind="primary" onClick={() => { onClose(); go(`compose?idea=${r.id}`); }}><Icon name="sparkle" size={16} /> Make a post like this</Btn>
          <Btn onClick={() => saveRef(r)}><Icon name="board" size={16} /> Save as reference</Btn>
          {r.url && <Btn href={r.url} target="_blank" rel="noreferrer"><Icon name="external" size={16} /> Open original</Btn>}
        </>
      }
    >
      <div className="col" style={{ gap: 16 }}>
        <div className="row" style={{ alignItems: 'flex-start', gap: 14 }}>
          {r.thumb_url && <img src={r.thumb_url} alt="" style={{ width: 120, borderRadius: 12, objectFit: 'cover', aspectRatio: '4/5' }} />}
          <div className="acct-card grow" style={{ padding: 0 }}>
            <div className="stats" style={{ gridTemplateColumns: '1fr 1fr' }}>
              <div className="stat"><b className="num">{fmtNum(r.views)}</b><span>views</span></div>
              <div className="stat"><b className="num">{fmtNum(r.likes)}</b><span>likes</span></div>
              <div className="stat"><b className="num">{fmtNum(r.comments)}</b><span>comments</span></div>
              <div className="stat"><b className="num">{m.cuts_per_10_seconds != null ? m.cuts_per_10_seconds.toFixed?.(1) ?? m.cuts_per_10_seconds : '—'}</b><span>cuts / 10s</span></div>
            </div>
            <div className="tiny faint" style={{ marginTop: 6 }}>{r.posted_at ? `Posted ${relTime(r.posted_at)}` : ''}{r.duration_s ? ` · ${fmtDur(Number(r.duration_s))}` : ''}{r.model ? ` · teardown by ${r.model}` : ''}</div>
          </div>
        </div>

        {m.frames ? (
          <div className="lab-box">
            <div className="label">Which channel is this for?</div>
            <div className="scroll-chips">
              {brands.map((b) => <Chip key={b} on={brand === b} onClick={() => setBrand(b)} disabled={busy}>{b}</Chip>)}
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Btn kind="primary" disabled={busy || !brand} onClick={analyze}>{busy ? <Spinner /> : <Icon name="sparkle" size={15} />} {r.teardown && r.brand === brand ? 'Analyse again' : brand ? `Analyse for ${brand}` : 'Choose a channel'}</Btn>
              {r.teardown && r.brand && !busy && <Btn onClick={() => copyHandoff(false)}><Icon name="copy" size={15} /> Copy for {r.brand} chat</Btn>}
              {r.teardown && r.brand && !busy && typeof navigator !== 'undefined' && navigator.share && <Btn iconOnly aria-label="Share" onClick={() => copyHandoff(true)}><Icon name="send" size={15} /></Btn>}
            </div>
            {busy && <div className="tiny faint">{progress || 'Starting…'} This takes 1–3 minutes.</div>}
            <div className="tiny faint">{[m.frames.seconds?.length ? `${m.frames.seconds.filter((x) => x.fps === 12).length} s at 12 fps` : 'old grab: no 12 fps frames (grab it again)', m.sound?.tool ? 'soundtrack heard by earshot' : m.sound?.note ? `sound: ${m.sound.note}` : null, m.transcript_source ? `words from ${m.transcript_source}` : r.transcript ? 'words from captions' : 'no transcript'].filter(Boolean).join(' · ')}</div>
          </div>
        ) : !r.teardown && <Notice tone="info"><Icon name="sparkle" size={16} /><span>No breakdown yet. On your computer run <code>node postroom.mjs grab {r.url || '<link>'}</code> — it downloads the video, measures it and has Claude break it down.</span></Notice>}

        {t.lessons && <Lessons t={t} brand={r.brand} />}
        {t.idea && <Section title="Idea"><KV k="Topic" v={t.idea.topic} /><KV k="Angle" v={t.idea.angle} /><KV k="Format" v={t.idea.format} /><KV k="Why it works" v={t.idea.why_it_works} /></Section>}
        {t.hook && (
          <Section title={`Hook${t.hook.hook_type ? ` · ${t.hook.hook_type}` : ''}`}>
            <KV k="Said" v={t.hook.first_3s_spoken && `"${t.hook.first_3s_spoken}"`} /><KV k="On screen" v={t.hook.first_3s_onscreen_text} /><KV k="Visual" v={t.hook.first_3s_visual} /><KV k="Why it stops the scroll" v={t.hook.why_it_stops_scroll} />
          </Section>
        )}
        {t.script?.structure?.length > 0 && (
          <Section title={`Structure${t.script.words_per_minute ? ` · ${t.script.words_per_minute} wpm` : ''}`}>
            <ol style={{ margin: 0, paddingLeft: 18 }}>{t.script.structure.map((b, i) => <li key={i}><b>{b.beat}</b> <span className="faint">{b.start}–{b.end}</span> — {b.summary}</li>)}</ol>
            {t.script.cta && <div style={{ marginTop: 6 }}><b>CTA:</b> {t.script.cta}</div>}
          </Section>
        )}
        {t.visuals && <Section title="Visuals"><KV k="Look" v={t.visuals.look} /><KV k="Colour & light" v={t.visuals.color_and_light} /><KV k="Composition" v={t.visuals.composition} /><KV k="Text style" v={t.visuals.text_style} /><KV k="Motion graphics" v={t.visuals.motion_graphics} /></Section>}
        {t.edit && <Section title="Edit"><KV k="Pacing" v={t.edit.pacing_notes} /><KV k="Captions" v={t.edit.caption_style} /><KV k="Graphics" v={t.edit.graphics_and_motion?.join(', ')} /></Section>}
        {t.sound && <Section title="Sound"><KV k="Music" v={t.sound.music && [t.sound.music.genre_and_mood, t.sound.music.mood, t.sound.music.genre, t.sound.music.instruments, t.sound.music.bpm_and_key, t.sound.music.energy_curve].filter(Boolean).join(' · ')} /><KV k="On the cuts" v={t.sound.music?.sync_with_cuts} /><KV k="SFX" v={t.sound.sfx?.join(', ')} /><KV k="Voice" v={typeof t.sound.voice === 'string' ? t.sound.voice : t.sound.voice && [t.sound.voice.tone, t.sound.voice.pace].filter(Boolean).join(' · ')} /><KV k="Mix" v={t.sound.mix_notes} /></Section>}
        {t.replicate?.recipe_steps?.length > 0 && (
          <Section title={`Recipe${t.replicate.difficulty ? ` · ${t.replicate.difficulty}` : ''}`}>
            <ol style={{ margin: 0, paddingLeft: 18 }}>{t.replicate.recipe_steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
            {t.replicate.how_it_clicks_adaptation && <div style={{ marginTop: 6 }}><b>Your adaptation:</b> {t.replicate.how_it_clicks_adaptation}</div>}
          </Section>
        )}
        {t.retention && <Section title="Retention"><KV k="Why people keep watching" v={t.retention.why_people_keep_watching} /><KV k="Where they probably drop" v={t.retention.where_people_probably_drop} /><KV k="Ending / loop" v={t.retention.loop_or_ending} /></Section>}
        {t.packaging && <Section title="Packaging"><KV k="Title" v={t.packaging.title} /><KV k="Thumbnail / cover" v={t.packaging.thumbnail_or_cover} /><KV k="Caption" v={t.packaging.caption} /></Section>}
        {m.frames && (
          <Section title="Frames">
            <div className="col" style={{ gap: 8 }}>
              {m.frames.seconds?.length > 0 && (
                <details><summary className="tiny faint">Every second at 12 fps ({m.frames.seconds.length} sheets)</summary>
                  <div className="lab-strip">{m.frames.seconds.map((x) => <a key={x.url} href={x.url} target="_blank" rel="noreferrer"><img src={x.url} alt="" loading="lazy" /><span>{Math.floor(x.start / 60)}:{String(Math.floor(x.start % 60)).padStart(2, '0')}</span></a>)}</div>
                </details>
              )}
              {[['hook', 'First 3 seconds'], ['shots', 'One frame per shot'], ['overview', 'Whole video']].map(([k, l]) => m.frames[k] && (
                <a key={k} href={m.frames[k]} target="_blank" rel="noreferrer"><div className="tiny faint">{l}</div><img src={m.frames[k]} alt={l} loading="lazy" style={{ width: '100%', borderRadius: 8, border: '1px solid var(--line)' }} /></a>
              ))}
            </div>
          </Section>
        )}
        {m.shot_count != null && m.frames && <Section title="Measured"><span className="faint">{[`${m.shot_count} shots`, m.cuts_per_10_seconds != null && `${m.cuts_per_10_seconds} cuts / 10s`, m.avg_shot_seconds != null && `avg shot ${m.avg_shot_seconds}s`, m.first_cut_seconds != null && `first cut at ${m.first_cut_seconds}s`, m.cuts_in_first_3_seconds != null && `${m.cuts_in_first_3_seconds} cuts in first 3s`, m.first_sound_seconds != null && `sound from ${m.first_sound_seconds}s`, m.integrated_lufs != null && `${m.integrated_lufs} LUFS`, m.width && `${m.width}×${m.height}`].filter(Boolean).join(' · ')}</span></Section>}
        {!m.frames && (m.integrated_lufs != null || m.bpm) && <Section title="Measured"><span className="faint">{[m.shot_count && `${m.shot_count} shots`, m.cuts_in_first_3_seconds != null && `${m.cuts_in_first_3_seconds} cuts in first 3s`, m.integrated_lufs != null && `${m.integrated_lufs} LUFS`, m.bpm && `${Math.round(m.bpm)} BPM`].filter(Boolean).join(' · ')}</span></Section>}
        {r.caption && <Section title="Caption"><div style={{ whiteSpace: 'pre-wrap' }}>{r.caption}</div></Section>}
        {r.transcript && (
          <div>
            <Btn kind="ghost" size="sm" onClick={() => setShowTx(!showTx)}>{showTx ? 'Hide' : 'Show'} transcript</Btn>
            {showTx && <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{r.transcript}</div>}
          </div>
        )}
      </div>
    </Drawer>
  );
}

function ChannelAnalysis({ a }) {
  return (
    <div className="col" style={{ gap: 12, marginTop: 10 }}>
      <p className="small" style={{ margin: 0 }}>{a.summary}</p>
      {a.positioning && <Section title="Positioning">{a.positioning}</Section>}
      {a.content_pillars?.length > 0 && (
        <Section title="Content pillars">
          <ul className="tight" style={{ margin: 0 }}>{a.content_pillars.map((x, i) => <li key={i}><b>{x.pillar}</b> <span className="faint">· {x.share_of_posts} · median {x.median_views}</span>{x.examples?.length ? <div className="faint">{x.examples.slice(0, 3).join(' · ')}</div> : null}</li>)}</ul>
        </Section>
      )}
      <div className="grid2">
        <Section title="What performs">{a.what_performs?.length ? <ul className="tight" style={{ margin: 0 }}>{a.what_performs.map((x, i) => <li key={i}><b>{x.pattern}</b> <span className="muted">— {x.evidence}</span></li>)}</ul> : null}</Section>
        <Section title="What flops">{a.what_flops?.length ? <ul className="tight" style={{ margin: 0 }}>{a.what_flops.map((x, i) => <li key={i}><b>{x.pattern}</b> <span className="muted">— {x.evidence}</span></li>)}</ul> : null}</Section>
      </div>
      <div className="grid2">
        {a.titles_and_packaging && <Section title="Titles & packaging">{a.titles_and_packaging}</Section>}
        {a.hooks && <Section title="Hooks">{a.hooks}</Section>}
        {a.formats_and_length && <Section title="Formats & length">{a.formats_and_length}</Section>}
        {a.cadence && <Section title="Cadence">{a.cadence}</Section>}
      </div>
      {a.opportunities_for_us?.length > 0 && (
        <Section title="Opportunities for us">
          <ol style={{ margin: 0, paddingLeft: 18 }}>{a.opportunities_for_us.map((x, i) => <li key={i}><b>{x.idea}</b> <Pill>{x.for_brand}</Pill><div className="muted">{x.why}</div></li>)}</ol>
        </Section>
      )}
      {a.caveats && <p className="tiny faint" style={{ margin: 0 }}><b>Keep in mind:</b> {a.caveats}</p>}
    </div>
  );
}

function YoutubeLookup({ onDone }) {
  const { toast, accounts } = useApp();
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  const hasYt = accounts.some((a) => a.platform === 'youtube' && a.status === 'active');
  const go = async () => {
    setBusy(true);
    try {
      const r = await api('research/youtube', { method: 'POST', body: { channel: v } });
      toast(`Analysed ${r.name}: ${r.videos} videos`);
      setV('');
      onDone(r.project_id);
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row" style={{ flex: '1 1 300px', maxWidth: 460 }}>
      <TextField placeholder={hasYt ? 'YouTube @handle or link' : 'Connect YouTube to look up channels'} disabled={!hasYt} value={v} onChange={(e) => setV(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && v && go()} />
      <Btn disabled={!v || busy || !hasYt} onClick={go}>{busy ? <Spinner /> : <PfMark platform="youtube" size={16} />} Analyse</Btn>
    </div>
  );
}

export default function Research({ params = {} }) {
  const { config, toast, accounts } = useApp();
  const projects = useAsync(() => api('research/projects'), []);
  const [pid, setPid] = useState(params.project || null);
  const [tab, setTab] = useState('library');
  const [f, setF] = useState({ q: '', author: '', hook_type: '', sort: 'views' });
  const [open, setOpen] = useState(params.post || null);
  const [chBusy, setChBusy] = useState(false);
  const [showLearn, setShowLearn] = useState(false);
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [chBrand, setChBrand] = useState('');
  useEffect(() => { if (!pid && projects.data?.length) setPid(projects.data[0].id); }, [projects.data]);
  const ov = useAsync(() => (pid ? api(`research/projects/${pid}`) : Promise.resolve(null)), [pid]);
  const posts = useAsync(() => (pid ? api('research/posts', { query: { project_id: pid, ...f, limit: 120 } }) : Promise.resolve([])), [pid, JSON.stringify(f)]);
  const analyzeChannel = async () => {
    setChBusy(true);
    try { await api(`research/projects/${pid}/analyze`, { method: 'POST', body: { brand: chBrand || null } }); await ov.reload(); toast('Claude analysed the channel'); } catch (e) { toast(e.message, 'bad'); } finally { setChBusy(false); }
  };

  const head = (
    <>
    {showLearn && <LearningsDrawer onClose={() => setShowLearn(false)} />}
    <div className="page-head">
      <h1>Research</h1>
      <Pill tone="info">Extension</Pill>
      <span className="sub">Understand any niche or account, then turn what works into your own posts.</span>
      <div className="grow" />
      <Btn onClick={() => setShowLearn(true)}><Icon name="sparkle" size={15} /> Learnings</Btn>
      <YoutubeLookup onDone={(id) => { projects.reload(); setPid(id); }} />
    </div>
    </>
  );

  if (projects.loading) return <>{head}<Spinner /></>;
  if (!projects.data?.length) {
    return (
      <>
        {head}
        <Card pad>
          <Empty icon="layers" title="No research yet">
            Paste a YouTube @handle above to analyse any channel right now, or push Instagram research from the ig-research toolkit on your Mac.
          </Empty>
          <div className="divider" />
          <h2>Connect the ig-research toolkit</h2>
          <ol className="setup-steps">
            <li>{config.research?.key_set ? <>Your <code>RESEARCH_KEY</code> is set in Vercel. ✓</> : <>Add <code>RESEARCH_KEY</code> (any long random string) in Vercel → Environment Variables and redeploy.</>}</li>
            <li>On your Mac, in <code>postroom/extensions/ig-research</code>: <code>npm install</code>.</li>
            <li>Set <code>POSTROOM_URL</code> and <code>POSTROOM_RESEARCH_KEY</code> in your shell, run a scrape, then <code>npm run push -- &lt;project&gt;</code>.</li>
          </ol>
          {config.research && <div style={{ marginTop: 10, maxWidth: 560 }}><div className="label" style={{ marginBottom: 4 }}>Ingest URL</div><CopyField value={config.research.ingest_url} /></div>}
        </Card>
      </>
    );
  }

  const o = ov.data;
  const p = o?.project;
  return (
    <>
      {head}
      <div className="row wrap" style={{ marginBottom: 14 }}>
        {projects.data.map((x) => (
          <Chip key={x.id} on={pid === x.id} onClick={() => setPid(x.id)}>
            <PfMark platform={SOURCE[x.source]?.pf || 'instagram'} size={16} /> {x.name} <span className="faint">{x.posts}</span>
          </Chip>
        ))}
      </div>
      {!o ? <Spinner /> : (
        <>
          <div className="kpis four">
            <Card className="kpi"><div className="k">Posts studied</div><div className="v num">{fmtNum(o.stats.posts)}</div><span className="tiny faint">{p.niche || SOURCE[p.source]?.label}</span></Card>
            <Card className="kpi"><div className="k">{p.source === 'youtube' ? 'Subscribers' : 'Creators'}</div><div className="v num">{fmtNum(p.source === 'youtube' ? p.meta.subscribers : o.stats.creators)}</div><span className="tiny faint">{p.scraped_at ? `Updated ${relTime(p.scraped_at)}` : ''}</span></Card>
            <Card className="kpi"><div className="k">Median views</div><div className="v num">{fmtNum(o.stats.median_views)}</div><span className="tiny faint">median likes {fmtNum(o.stats.median_likes)}</span></Card>
            <Card className="kpi"><div className="k">Teardowns</div><div className="v num">{o.stats.teardowns}</div><span className="tiny faint">{o.hooks[0]?.hook_type ? `Best hook: ${o.hooks[0].hook_type}` : 'Hook, script, edit & sound breakdowns'}</span></Card>
          </div>

          {p.source !== 'video-lab' && (
            <Card pad style={{ marginBottom: 14 }}>
              <div className="row wrap" style={{ gap: 8 }}>
                <h2 className="row grow" style={{ margin: 0, gap: 6 }}><Icon name="sparkle" size={16} /> Channel analysis</h2>
                {p.meta?.analyzed_at && <span className="tiny faint">{relTime(p.meta.analyzed_at)}{p.meta.analysis_brand ? ` · for ${p.meta.analysis_brand}` : ''}</span>}
                <select className="select" style={{ width: 'auto' }} value={chBrand} onChange={(e) => setChBrand(e.currentTarget.value)} aria-label="For brand"><option value="">For: all our brands</option>{brands.map((b) => <option key={b} value={b}>{b}</option>)}</select>
                <Btn kind="primary" size="sm" disabled={chBusy || o.stats.posts < 3} onClick={analyzeChannel}>{chBusy ? <Spinner /> : <Icon name="sparkle" size={14} />} {p.meta?.analysis ? 'Analyse again' : 'Analyse this channel'}</Btn>
              </div>
              {chBusy && <p className="tiny faint">Claude is reading every post — about a minute…</p>}
              {p.meta?.analysis ? <ChannelAnalysis a={p.meta.analysis} /> : <p className="small muted" style={{ marginBottom: 0 }}>Claude reads every post's numbers (and any video breakdowns) and tells you what this channel does, what works, what flops and what we can borrow. For the deepest read, run <code>node postroom.mjs grab {p.source === 'youtube' ? `https://www.youtube.com/${p.name}` : `https://www.instagram.com/${p.name.replace(/^@/, '')}/`}</code> on your computer: it also downloads and breaks down the top videos.</p>}
            </Card>
          )}

          <div className="cal-toolbar">
            <Seg value={tab} onChange={setTab} options={[{ value: 'library', label: 'Library' }, { value: 'creators', label: 'Creators' }, { value: 'hooks', label: 'Hooks & formats' }]} />
            <div className="grow" />
            {tab === 'library' && (
              <>
                <TextField style={{ width: 220 }} placeholder="Search captions, transcripts…" value={f.q} onChange={(e) => setF({ ...f, q: e.currentTarget.value })} />
                {o.creators.length > 1 && <select className="select" style={{ width: 170 }} value={f.author} onChange={(e) => setF({ ...f, author: e.currentTarget.value })}><option value="">All creators</option>{o.creators.map((c) => <option key={c.author} value={c.author}>@{c.author}</option>)}</select>}
                {o.hooks.length > 0 && <select className="select" style={{ width: 170 }} value={f.hook_type} onChange={(e) => setF({ ...f, hook_type: e.currentTarget.value })}><option value="">All hooks</option>{o.hooks.filter((h) => h.hook_type).map((h) => <option key={h.hook_type} value={h.hook_type}>{h.hook_type}</option>)}</select>}
                <Seg value={f.sort} onChange={(v) => setF({ ...f, sort: v })} options={[{ value: 'views', label: 'Views' }, { value: 'likes', label: 'Likes' }, { value: 'recent', label: 'Recent' }, { value: 'pace', label: 'Pace' }]} />
              </>
            )}
          </div>

          {tab === 'library' && (posts.loading && !posts.data ? <Spinner /> : !posts.data?.length ? <Card><Empty icon="layers" title="Nothing matches">Try clearing the filters.</Empty></Card> : (
            <div className="lib-grid">
              {posts.data.map((r) => (
                <button key={r.id} className="lib-item" style={{ border: 0, padding: 0, cursor: 'pointer', textAlign: 'left' }} onClick={() => setOpen(r.id)}>
                  {r.thumb_url ? <img src={r.thumb_url} alt="" loading="lazy" /> : <span />}
                  {r.hook_type && <Pill style={{ position: 'absolute', top: 8, left: 8, background: 'rgb(0 0 0 / .6)', color: '#fff' }}>{r.hook_type}</Pill>}
                  <div className="info">
                    <div style={{ minWidth: 0 }}>
                      <div className="ellipsis" style={{ fontWeight: 650 }}>@{r.author}</div>
                      <div className="ellipsis">{r.topic || r.hook_line || (r.caption || '').split('\n')[0]}</div>
                    </div>
                    <div style={{ textAlign: 'right', flex: 'none' }}>
                      <div style={{ fontWeight: 700 }}>{fmtNum(r.views ?? r.likes)}</div>
                      <div style={{ opacity: 0.8 }}>{r.views != null ? 'views' : 'likes'}</div>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ))}

          {tab === 'creators' && (
            <Card className="table-wrap">
              <table className="table">
                <thead><tr><th>Creator</th><th className="r">Posts</th><th className="r">Median views</th><th className="r">Best</th><th className="r">Avg likes</th><th>Top hook</th></tr></thead>
                <tbody>
                  {o.creators.map((c) => (
                    <tr key={c.author} style={{ cursor: 'pointer' }} onClick={() => { setF({ ...f, author: c.author }); setTab('library'); }}>
                      <td><b>@{c.author}</b></td><td className="r">{c.posts}</td><td className="r">{fmtNum(c.median_views)}</td><td className="r">{fmtNum(c.best_views)}</td><td className="r">{fmtNum(c.avg_likes)}</td><td>{c.top_hook ? <Pill>{c.top_hook}</Pill> : <span className="faint">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          {tab === 'hooks' && (
            <div className="an-grid">
              <Card pad>
                <h2>Hook types by median views</h2>
                {!o.hooks.length ? <p className="small muted">Hooks come from teardowns. Run <code>npm run teardown</code> in ig-research and push again.</p> : o.hooks.map((h) => (
                  <div className="hbar" key={h.hook_type || 'none'} style={{ gridTemplateColumns: '150px 1fr 90px' }}>
                    <span className="small ellipsis">{h.hook_type || 'Unlabelled'}</span>
                    <span className="track"><span className="fill" style={{ display: 'block', width: `${(h.median_views / Math.max(1, o.hooks[0].median_views || 1)) * 100}%`, background: 'var(--series-total)' }} /></span>
                    <span className="small num" style={{ textAlign: 'right' }}><b>{fmtNum(h.median_views)}</b> <span className="faint">· {h.posts}</span></span>
                  </div>
                ))}
              </Card>
              <Card pad>
                <h2>Formats</h2>
                {!o.formats.length ? <p className="small muted">No teardowns yet.</p> : (
                  <table className="table"><tbody>{o.formats.map((x) => <tr key={x.format}><td>{x.format || 'Unlabelled'}</td><td className="r">{x.posts}</td></tr>)}</tbody></table>
                )}
              </Card>
            </div>
          )}
        </>
      )}
      {open && <ResearchDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
