import { useEffect, useMemo, useRef, useState } from 'react';
import { api, putToStorage, fmtDateTime, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Empty, Seg, PfMark, Btn, Card, Notice, Pill, TextBox, TextField, Chip, Check } from '../ui.jsx';
import { Drawer, Modal } from '../overlays.jsx';
import BoardView from './Board.jsx';

const STAGES = [
  ['idea', 'Idea'], ['scripting', 'Scripting'], ['producing', 'Producing'], ['ready', 'Ready'], ['scheduled', 'Scheduled'], ['posted', 'Posted'],
];
const STAGE_LABEL = Object.fromEntries([...STAGES, ['dropped', 'Dropped']]);
const TAG_SUGGEST = ['hook', 'pacing', 'edit', 'transition', 'lighting', 'colour', 'thumbnail', 'cover', 'caption', 'font', 'sound', 'format', 'story', 'set design', 'character'];

const go = (q) => { location.hash = `#/planner?${new URLSearchParams(q)}`; };

function useBrand() {
  const [brand, setBrand] = useState(() => { try { return localStorage.getItem('pr-plan-brand') || ''; } catch { return ''; } });
  const set = (b) => { setBrand(b); try { localStorage.setItem('pr-plan-brand', b); } catch { /* private mode */ } };
  return [brand, set];
}

function BrandPicker({ brands, value, onChange, all = true }) {
  return (
    <select className="select" style={{ width: 'auto', minWidth: 170 }} value={value} onChange={(e) => onChange(e.currentTarget.value)} aria-label="Brand">
      {all && <option value="">All brands</option>}
      {!all && <option value="">No brand</option>}
      {brands.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
    </select>
  );
}

/** Upload image files as references. */
async function uploadRefs(files, { brand, mode, extra = {} }) {
  const out = [];
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    const name = `ref-${Date.now().toString(36)}-${f.name.replace(/[^\w.-]+/g, '-')}`;
    const stored = await putToStorage(name, f, mode);
    out.push(await api('planner/refs', { method: 'POST', body: { kind: 'image', url: stored.url, title: f.name.replace(/\.\w+$/, ''), brand: brand || null, ...extra } }));
  }
  return out;
}

// ======================= References =======================
function RefCard({ r, onChanged, onPick, picking, boards }) {
  const { toast } = useApp();
  const [edit, setEdit] = useState(false);
  const [tags, setTags] = useState(r.tags.join(', '));
  const [note, setNote] = useState(r.note || '');
  const save = async (patch) => {
    try { await api(`planner/refs/${r.id}`, { method: 'PATCH', body: patch }); onChanged(); } catch (e) { toast(e.message, 'bad'); }
  };
  const toBoard = async (boardId) => {
    if (!boardId) return;
    try { await api(`planner/boards/${boardId}/items`, { method: 'POST', body: { kind: 'ref', ref_id: r.id } }); toast('Pinned on the board'); } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <div className={`ref-card ${picking ? 'picking' : ''}`} onClick={picking ? () => onPick(r) : undefined}>
      <div className={`ref-thumb ${r.kind === 'note' && !r.thumb_url ? 'is-note' : ''}`} style={r.kind === 'color' ? { background: r.color } : undefined}>
        {r.thumb_url ? <img src={r.thumb_url} alt="" loading="lazy" /> : r.kind === 'color' ? <span className="hex">{r.color}</span> : r.kind === 'note' ? <span className="note-txt">{r.note || r.title}</span> : <Icon name="link" size={22} />}
        {r.platform && r.platform !== 'upload' && r.platform !== 'web' && <span className="pf"><PfMark platform={r.platform} size={18} /></span>}
        {r.status === 'suggested' && <span className="sug">Suggested</span>}
      </div>
      <div className="ref-body">
        {(r.title || r.author) && <div className="small ellipsis2" style={{ fontWeight: 600 }}>{r.title || r.url}</div>}
        {r.author && <div className="tiny faint">@{r.author}</div>}
        {!edit && r.note && r.kind !== 'note' && <div className="tiny muted ellipsis2">{r.note}</div>}
        {!edit && r.tags.length > 0 && <div className="row wrap" style={{ gap: 4 }}>{r.tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>}
        {edit && (
          <div className="col" style={{ gap: 6 }} onClick={(e) => e.stopPropagation()}>
            <TextField placeholder="tags, comma separated" value={tags} onChange={(e) => setTags(e.currentTarget.value)} />
            <TextBox style={{ minHeight: 60 }} placeholder="What to take from it" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
            <div className="row"><Btn size="sm" kind="primary" onClick={() => { save({ tags, note }); setEdit(false); }}>Save</Btn><Btn size="sm" kind="ghost" onClick={() => setEdit(false)}>Cancel</Btn></div>
          </div>
        )}
        {!picking && !edit && (
          <div className="row ref-actions" onClick={(e) => e.stopPropagation()}>
            {r.status === 'suggested' ? (
              <>
                <Btn size="sm" kind="primary" onClick={() => save({ status: 'kept' })}><Icon name="check" size={14} /> Keep</Btn>
                <Btn size="sm" kind="ghost" onClick={() => api(`planner/refs/${r.id}`, { method: 'DELETE' }).then(onChanged)}>Discard</Btn>
              </>
            ) : (
              <>
                {r.url && r.kind === 'link' && <Btn size="sm" kind="ghost" iconOnly href={r.url} target="_blank" rel="noreferrer" aria-label="Open"><Icon name="external" size={14} /></Btn>}
                <Btn size="sm" kind="ghost" onClick={() => setEdit(true)}>Edit</Btn>
                {boards?.length > 0 && (
                  <select className="select sm-select" value="" onChange={(e) => toBoard(e.currentTarget.value)} aria-label="Pin on board">
                    <option value="">Pin on…</option>
                    {boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                )}
                <Btn size="sm" kind="ghost" iconOnly danger aria-label="Delete" onClick={() => confirm('Delete this reference?') && api(`planner/refs/${r.id}`, { method: 'DELETE' }).then(onChanged)}><Icon name="trash" size={14} /></Btn>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AddRefBar({ brand, onAdded, extra = {} }) {
  const { config, toast } = useApp();
  const [url, setUrl] = useState('');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef();
  const add = async (body) => {
    setBusy(true);
    try {
      const r = await api('planner/refs', { method: 'POST', body: { brand: brand || null, tags, note: note || undefined, ...extra, ...body } });
      setUrl(''); setNote(''); onAdded(r);
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const upload = async (files) => {
    setBusy(true);
    try { const rs = await uploadRefs(files, { brand, mode: config.storage.mode, extra: { tags, note: note || undefined, ...extra } }); rs.forEach(onAdded); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const isColor = /^#?[0-9a-f]{6}$/i.test(url.trim());
  return (
    <Card pad className="col" style={{ gap: 8, marginBottom: 14 }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload([...e.dataTransfer.files]); }}
      onPaste={(e) => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); upload(fs); } }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <TextField className="grow" style={{ minWidth: 220 }} placeholder="Paste an Instagram / YouTube / TikTok / web link, a #colour — or drop or paste images here" value={url} onChange={(e) => setUrl(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && url.trim() && add(isColor ? { kind: 'color', color: url.trim() } : { kind: 'link', url: url.trim() })} />
        <Btn kind="primary" disabled={busy || !url.trim()} onClick={() => add(isColor ? { kind: 'color', color: url.trim() } : { kind: 'link', url: url.trim() })}>{busy ? <Spinner /> : 'Save'}</Btn>
        <Btn disabled={busy} onClick={() => fileRef.current.click()}><Icon name="upload" size={15} /> Images</Btn>
        <Btn kind="ghost" disabled={busy || !note.trim()} onClick={() => add({ kind: 'note', note })} title="Save the note on its own">Note only</Btn>
        <input ref={fileRef} type="file" multiple accept="image/*" className="hidden" onChange={(e) => { upload([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <TextField style={{ flex: '1 1 200px' }} placeholder="Tags: hook, lighting, thumbnail…" value={tags} onChange={(e) => setTags(e.currentTarget.value)} list="ref-tags" />
        <TextField style={{ flex: '2 1 260px' }} placeholder="Why it's a good reference (optional)" value={note} onChange={(e) => setNote(e.currentTarget.value)} />
        <datalist id="ref-tags">{TAG_SUGGEST.map((t) => <option key={t} value={t} />)}</datalist>
      </div>
    </Card>
  );
}

function RefsTab({ brand, picking, onPick, ideaId }) {
  const { bump } = useApp();
  const [q, setQ] = useState('');
  const [tag, setTag] = useState('');
  const refs = useAsync(() => api('planner/refs', { query: { brand, q, tag, idea_id: ideaId, status: 'kept' } }), [brand, q, tag, ideaId, bump]);
  const sugg = useAsync(() => (picking || ideaId ? Promise.resolve([]) : api('planner/refs', { query: { brand, status: 'suggested' } })), [brand, bump]);
  const tags = useAsync(() => api('planner/tags'), [bump]);
  const boards = useAsync(() => (picking ? Promise.resolve([]) : api('planner/boards', { query: { brand } })), [brand]);
  const reload = () => { refs.reload(); sugg.reload(); tags.reload(); };
  return (
    <>
      {!picking && <AddRefBar brand={brand} onAdded={reload} extra={ideaId ? { idea_id: ideaId } : {}} />}
      {sugg.data?.length > 0 && (
        <Card pad style={{ marginBottom: 14 }}>
          <h2 className="row"><Icon name="sparkle" size={15} /> Suggested by Claude <Pill tone="info">{sugg.data.length}</Pill></h2>
          <div className="ref-grid">{sugg.data.map((r) => <RefCard key={r.id} r={r} onChanged={reload} />)}</div>
        </Card>
      )}
      <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
        <TextField style={{ maxWidth: 260 }} placeholder="Search references" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        <div className="row wrap" style={{ gap: 4 }}>
          <Chip on={!tag} onClick={() => setTag('')}>All</Chip>
          {(tags.data || []).slice(0, 18).map((t) => <Chip key={t.tag} on={tag === t.tag} onClick={() => setTag(tag === t.tag ? '' : t.tag)}>{t.tag} <span className="faint">{t.n}</span></Chip>)}
        </div>
      </div>
      {refs.loading && !refs.data ? <div className="empty"><Spinner /></div>
        : !refs.data?.length ? <Card><Empty icon="image" title="No references yet">Paste a link to a reel, Short or TikTok you like, drop in screenshots, or ask Claude to "save this as a hook reference".</Empty></Card>
        : <div className="ref-grid">{refs.data.map((r) => <RefCard key={r.id} r={r} onChanged={reload} picking={picking} onPick={onPick} boards={boards.data} />)}</div>}
    </>
  );
}

// ======================= Ideas =======================
function IdeaDrawer({ id, brands, series, onClose, onChanged }) {
  const { toast, accounts } = useApp();
  const { data: idea, reload } = useAsync(() => (id === 'new' ? Promise.resolve(null) : api(`planner/ideas/${id}`)), [id]);
  const [f, setF] = useState(null);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  useEffect(() => { if (idea) setF({ ...idea, formats: (idea.formats || []).join(', ') }); }, [idea]);
  if (!f) return <Drawer onClose={onClose} title="Idea"><Spinner /></Drawer>;
  const set = (k, v) => setF({ ...f, [k]: v });
  const save = async (extra = {}) => {
    setBusy(true);
    try {
      const body = { title: f.title, brand: f.brand || null, series_id: f.series_id || null, episode: f.episode ?? null, stage: f.stage, hook: f.hook, notes: f.notes,
        choice_a: f.choice_a, choice_b: f.choice_b, choice_result: f.choice_result, due_date: f.due_date || null, formats: f.formats, ...extra };
      await api(`planner/ideas/${id}`, { method: 'PATCH', body });
      toast('Saved'); onChanged(); reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const makeBoard = async () => {
    try {
      const b = await api('planner/boards', { method: 'POST', body: { name: f.title, brand: f.brand || null, series_id: f.series_id || null, idea_id: id } });
      onChanged(); go({ tab: 'boards', board: b.id });
    } catch (e) { toast(e.message, 'bad'); }
  };
  const attach = async (r) => {
    try { await api(`planner/refs/${r.id}`, { method: 'PATCH', body: { idea_id: id } }); setPicker(false); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const brandSeries = series.filter((s) => !f.brand || s.brand === f.brand);
  const isWwyd = /what would you do/i.test(series.find((s) => s.id === f.series_id)?.name || '') || f.choice_a || f.choice_b;
  return (
    <Drawer onClose={onClose} title={<b>{f.title || 'Idea'}</b>}
      foot={<>
        <Btn kind="primary" disabled={busy} onClick={() => save()}>{busy ? <Spinner /> : 'Save'}</Btn>
        <Btn href="#/compose"><Icon name="plus" size={15} /> New post</Btn>
        <span className="grow" />
        <Btn kind="ghost" danger iconOnly aria-label="Delete idea" onClick={() => confirm('Delete this idea?') && api(`planner/ideas/${id}`, { method: 'DELETE' }).then(() => { onChanged(); onClose(); })}><Icon name="trash" size={16} /></Btn>
      </>}>
      <div className="col" style={{ gap: 12 }}>
        <TextField label="Title" value={f.title} onChange={(e) => set('title', e.currentTarget.value)} />
        <div className="field"><label>Stage</label><Seg value={f.stage} onChange={(v) => set('stage', v)} options={[...STAGES, ['dropped', 'Dropped']].map(([v, l]) => ({ value: v, label: l }))} /></div>
        <div className="grid2">
          <div className="field"><label>Brand</label><BrandPicker brands={brands} value={f.brand || ''} onChange={(v) => set('brand', v)} all={false} /></div>
          <div className="field"><label>Series & episode</label>
            <div className="row"><select className="select" value={f.series_id || ''} onChange={(e) => set('series_id', e.currentTarget.value)}>
              <option value="">No series</option>{brandSeries.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select><input className="input" style={{ width: 70 }} type="number" min="1" placeholder="Ep" value={f.episode ?? ''} onChange={(e) => set('episode', e.currentTarget.value === '' ? null : Number(e.currentTarget.value))} /></div>
          </div>
        </div>
        <div className="grid2">
          <TextField label="Formats" placeholder="reel, short, carousel" value={f.formats} onChange={(e) => set('formats', e.currentTarget.value)} />
          <div className="field"><label>Due</label><input className="input" type="date" value={f.due_date ? String(f.due_date).slice(0, 10) : ''} onChange={(e) => set('due_date', e.currentTarget.value)} /></div>
        </div>
        <TextBox label="Hook (first 2 seconds)" style={{ minHeight: 60 }} value={f.hook || ''} onChange={(e) => set('hook', e.currentTarget.value)} />
        <TextBox label="Script / beats / shot list" style={{ minHeight: 140 }} value={f.notes || ''} onChange={(e) => set('notes', e.currentTarget.value)} />
        {isWwyd && (
          <Card pad className="col" style={{ gap: 8, background: 'var(--surface-2)' }}>
            <b className="small">What Would You Do</b>
            <div className="grid2">
              <TextField label="Choice A" value={f.choice_a || ''} onChange={(e) => set('choice_a', e.currentTarget.value)} />
              <TextField label="Choice B" value={f.choice_b || ''} onChange={(e) => set('choice_b', e.currentTarget.value)} />
            </div>
            <TextField label="What the comments chose → next episode" placeholder="e.g. A — 68% of comments" value={f.choice_result || ''} onChange={(e) => set('choice_result', e.currentTarget.value)} />
          </Card>
        )}
        {!isWwyd && <Btn size="sm" kind="ghost" style={{ alignSelf: 'flex-start' }} onClick={() => set('choice_a', ' ')}>+ Add "What would you do" choices</Btn>}

        <div className="field">
          <div className="row between"><label>Mood board</label></div>
          {f.board_id ? <Btn size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => go({ tab: 'boards', board: f.board_id })}><Icon name="layers" size={14} /> Open the board</Btn>
            : <Btn size="sm" style={{ alignSelf: 'flex-start' }} onClick={makeBoard}><Icon name="plus" size={14} /> Create a board for this idea</Btn>}
        </div>
        <div className="field">
          <div className="row between"><label>References ({idea?.refs?.length || 0})</label><Btn size="sm" kind="ghost" onClick={() => setPicker(true)}>+ From library</Btn></div>
          {idea?.refs?.length > 0 && <div className="mini-refs">{idea.refs.map((r) => (
            <a key={r.id} href={r.url || r.thumb_url || '#'} target="_blank" rel="noreferrer" className="mini-ref" title={r.title || r.note || ''} style={r.kind === 'color' ? { background: r.color } : undefined}>
              {r.thumb_url ? <img src={r.thumb_url} alt="" /> : <span className="tiny">{r.kind === 'color' ? r.color : (r.note || r.title || '').slice(0, 40)}</span>}
            </a>
          ))}</div>}
          <AddRefBar brand={f.brand} extra={{ idea_id: id }} onAdded={reload} />
        </div>
        {idea?.posts?.length > 0 && (
          <div className="field"><label>Posts</label>
            {idea.posts.map((p) => <div key={p.id} className="row small"><PfMark platform={p.platform} size={16} /> @{p.username} · {p.kind} · <b>{p.status}</b> · {fmtDateTime(p.scheduled_at)}{p.permalink && <a href={p.permalink} target="_blank" rel="noreferrer">open</a>}</div>)}
          </div>
        )}
        {idea && <p className="tiny faint" style={{ margin: 0 }}>Added by {idea.created_by} · updated {relTime(idea.updated_at)}. Postroom moves this to Scheduled and Posted by itself when posts are created from it.</p>}
        {!accounts.length && null}
      </div>
      {picker && (
        <Modal onClose={() => setPicker(false)}>
          <div className="modal-head row between"><b>Attach a reference</b><Btn kind="ghost" iconOnly onClick={() => setPicker(false)} aria-label="Close"><Icon name="x" /></Btn></div>
          <div style={{ maxHeight: '70vh', overflow: 'auto', padding: 4 }}><RefsTab brand={f.brand || ''} picking onPick={attach} /></div>
        </Modal>
      )}
    </Drawer>
  );
}

function IdeasTab({ brand, brands, series, openId, setOpenId }) {
  const { toast, bump } = useApp();
  const { data, loading, reload } = useAsync(() => api('planner/ideas', { query: { brand } }), [brand, bump]);
  const [adding, setAdding] = useState(null); // stage
  const [title, setTitle] = useState('');
  const [drag, setDrag] = useState(null);
  const [showDropped, setShowDropped] = useState(false);
  const create = async (stage) => {
    if (!title.trim()) return;
    try {
      const i = await api('planner/ideas', { method: 'POST', body: { title, stage, brand: brand || null } });
      setTitle(''); setAdding(null); reload(); setOpenId(i.id);
    } catch (e) { toast(e.message, 'bad'); }
  };
  const move = async (idea, stage) => {
    if (idea.stage === stage) return;
    try { await api(`planner/ideas/${idea.id}`, { method: 'PATCH', body: { stage } }); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const cols = showDropped ? [...STAGES, ['dropped', 'Dropped']] : STAGES;
  if (loading && !data) return <div className="empty"><Spinner /></div>;
  return (
    <>
      <div className="row wrap" style={{ marginBottom: 10 }}><span className="small muted" style={{ flex: '1 1 260px' }}>Drag cards between columns (or open one and change its stage). Postroom moves cards to Scheduled and Posted by itself.</span>
        <Check label="Show dropped" checked={showDropped} onChange={setShowDropped} /></div>
      <div className="kanban">
        {cols.map(([stage, label]) => {
          const list = (data || []).filter((i) => i.stage === stage);
          return (
            <div key={stage} className={`kcol ${drag ? 'can-drop' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag) move(drag, stage); setDrag(null); }}>
              <div className="kcol-head"><b>{label}</b><span className="faint small">{list.length}</span><span className="grow" />
                {['idea', 'scripting', 'producing', 'ready'].includes(stage) && <Btn kind="ghost" size="sm" iconOnly aria-label={`Add to ${label}`} onClick={() => { setAdding(stage); setTitle(''); }}><Icon name="plus" size={15} /></Btn>}
              </div>
              {adding === stage && (
                <div className="kcard" style={{ cursor: 'default' }}>
                  <TextField autoFocus placeholder="Idea title" value={title} onChange={(e) => setTitle(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') create(stage); if (e.key === 'Escape') setAdding(null); }} />
                  <div className="row" style={{ marginTop: 6 }}><Btn size="sm" kind="primary" onClick={() => create(stage)}>Add</Btn><Btn size="sm" kind="ghost" onClick={() => setAdding(null)}>Cancel</Btn></div>
                </div>
              )}
              {list.map((i) => (
                <div key={i.id} className="kcard" draggable onDragStart={() => setDrag(i)} onDragEnd={() => setDrag(null)} onClick={() => setOpenId(i.id)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpenId(i.id)}>
                  {i.thumb && <img className="kthumb" src={i.thumb} alt="" loading="lazy" />}
                  <div className="small" style={{ fontWeight: 600 }}>{i.title}</div>
                  <div className="row wrap tiny faint" style={{ gap: 6, marginTop: 4 }}>
                    {!brand && i.brand && <span>{i.brand}</span>}
                    {i.series_name && <span className="tag">{i.episode ? `Ep ${i.episode} · ` : ''}{i.series_name}</span>}
                    {i.refs > 0 && <span><Icon name="image" size={11} /> {i.refs}</span>}
                    {i.board_id && <span><Icon name="layers" size={11} /> board</span>}
                    {i.due_date && <span><Icon name="clock" size={11} /> {String(i.due_date).slice(5, 10)}</span>}
                    {i.post_at && <span>{fmtDateTime(i.post_at)}</span>}
                    {i.created_by === 'claude' && <Icon name="sparkle" size={11} />}
                  </div>
                  {i.choice_result && <div className="tiny" style={{ marginTop: 4 }}>Chosen: <b>{i.choice_result}</b></div>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {openId && <IdeaDrawer id={openId} brands={brands} series={series} onClose={() => setOpenId(null)} onChanged={reload} />}
    </>
  );
}

// ======================= Series =======================
function SeriesForm({ s, brands, onDone, onCancel }) {
  const { toast } = useApp();
  const [f, setF] = useState(s || { brand: brands[0]?.name || '', name: '', description: '', format: '', cadence: '', next_note: '', status: 'active' });
  const save = async () => {
    try {
      if (s?.id) await api(`planner/series/${s.id}`, { method: 'PATCH', body: f });
      else await api('planner/series', { method: 'POST', body: f });
      onDone();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const set = (k, v) => setF({ ...f, [k]: v });
  return (
    <Card pad className="col" style={{ gap: 10 }}>
      <div className="grid2">
        <div className="field"><label>Brand</label><BrandPicker brands={brands} value={f.brand} onChange={(v) => set('brand', v)} all={false} /></div>
        <TextField label="Name" value={f.name} onChange={(e) => set('name', e.currentTarget.value)} placeholder="What Would You Do" />
        <TextField label="Format" value={f.format || ''} onChange={(e) => set('format', e.currentTarget.value)} placeholder="Reel + YouTube Short" />
        <TextField label="Cadence" value={f.cadence || ''} onChange={(e) => set('cadence', e.currentTarget.value)} placeholder="Daily" />
      </div>
      <TextBox label="What it is" style={{ minHeight: 60 }} value={f.description || ''} onChange={(e) => set('description', e.currentTarget.value)} />
      <TextField label="Next episode / what the audience chose" value={f.next_note || ''} onChange={(e) => set('next_note', e.currentTarget.value)} />
      {s?.id && <div className="field"><label>Status</label><Seg value={f.status} onChange={(v) => set('status', v)} options={[{ value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'ended', label: 'Ended' }]} /></div>}
      <div className="row"><Btn kind="primary" onClick={save}>Save series</Btn><Btn kind="ghost" onClick={onCancel}>Cancel</Btn></div>
    </Card>
  );
}

function SeriesTab({ brand, brands, series, reloadSeries, openIdea }) {
  const { toast, bump } = useApp();
  const ideas = useAsync(() => api('planner/ideas', { query: { brand } }), [brand, bump]);
  const [editing, setEditing] = useState(null);
  const list = series.filter((s) => !brand || s.brand === brand);
  const addEpisode = async (s) => {
    try {
      const i = await api('planner/ideas', { method: 'POST', body: { title: `${s.name} — new episode`, series_id: s.id, brand: s.brand } });
      ideas.reload(); reloadSeries(); openIdea(i.id);
    } catch (e) { toast(e.message, 'bad'); }
  };
  const groups = [...new Set(list.map((s) => s.brand))];
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}><Btn kind="primary" onClick={() => setEditing({})}><Icon name="plus" size={15} /> New series</Btn></div>
      {editing && !editing.id && <div style={{ marginBottom: 14 }}><SeriesForm brands={brands} onDone={() => { setEditing(null); reloadSeries(); }} onCancel={() => setEditing(null)} /></div>}
      {!list.length && <Card><Empty icon="layers" title="No series yet">Group episodes into series — e.g. What Would You Do, Real Cases, Old vs New.</Empty></Card>}
      {groups.map((g) => (
        <section key={g} style={{ marginBottom: 20 }}>
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>{g}</h2>
          <div className="series-grid">
            {list.filter((s) => s.brand === g).map((s) => editing?.id === s.id
              ? <SeriesForm key={s.id} s={s} brands={brands} onDone={() => { setEditing(null); reloadSeries(); }} onCancel={() => setEditing(null)} />
              : (
                <Card key={s.id} pad className="col" style={{ gap: 8 }}>
                  <div className="row"><b className="grow">{s.name}</b><Pill tone={s.status === 'active' ? 'good' : ''}>{s.status}</Pill><Btn kind="ghost" size="sm" onClick={() => setEditing(s)}>Edit</Btn></div>
                  <div className="tiny muted">{[s.format, s.cadence, `${s.posted}/${s.episodes} posted`].filter(Boolean).join(' · ')}</div>
                  {s.description && <div className="small">{s.description}</div>}
                  {s.next_note && <Notice tone="info" className="small" style={{ padding: '7px 10px' }}><b>Next:</b>&nbsp;{s.next_note}</Notice>}
                  <div className="col" style={{ gap: 4 }}>
                    {(ideas.data || []).filter((i) => i.series_id === s.id).sort((a, b) => (a.episode || 0) - (b.episode || 0)).map((i) => (
                      <button key={i.id} className="ep-row" onClick={() => openIdea(i.id)}>
                        <span className="num faint" style={{ width: 34 }}>{i.episode ? `Ep ${i.episode}` : '—'}</span>
                        <span className="grow ellipsis">{i.title}</span>
                        {i.choice_result && <span className="tiny" title="What the comments chose">→ {i.choice_result}</span>}
                        <Pill tone={i.stage === 'posted' ? 'good' : i.stage === 'scheduled' ? 'info' : ''}>{STAGE_LABEL[i.stage]}</Pill>
                      </button>
                    ))}
                  </div>
                  <Btn size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => addEpisode(s)}><Icon name="plus" size={14} /> Episode</Btn>
                </Card>
              ))}
          </div>
        </section>
      ))}
    </>
  );
}

// ======================= Boards =======================
function BoardsTab({ brand, brands, series }) {
  const { toast, bump } = useApp();
  const { data, loading, reload } = useAsync(() => api('planner/boards', { query: { brand } }), [brand, bump]);
  const [form, setForm] = useState(null);
  const create = async () => {
    try {
      const b = await api('planner/boards', { method: 'POST', body: form });
      setForm(null); reload(); go({ tab: 'boards', board: b.id });
    } catch (e) { toast(e.message, 'bad'); }
  };
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}><Btn kind="primary" onClick={() => setForm({ name: '', brand: brand || brands[0]?.name || '', series_id: '' })}><Icon name="plus" size={15} /> New mood board</Btn></div>
      {form && (
        <Card pad className="row wrap" style={{ gap: 8, marginBottom: 14 }}>
          <TextField style={{ flex: '2 1 220px' }} autoFocus placeholder="Board name, e.g. 'WWYD — night look'" value={form.name} onChange={(e) => setForm({ ...form, name: e.currentTarget.value })} onKeyDown={(e) => e.key === 'Enter' && create()} />
          <BrandPicker brands={brands} value={form.brand} onChange={(v) => setForm({ ...form, brand: v })} all={false} />
          <select className="select" style={{ width: 'auto' }} value={form.series_id} onChange={(e) => setForm({ ...form, series_id: e.currentTarget.value })}>
            <option value="">No series</option>{series.filter((s) => !form.brand || s.brand === form.brand).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <Btn kind="primary" onClick={create} disabled={!form.name.trim()}>Create</Btn><Btn kind="ghost" onClick={() => setForm(null)}>Cancel</Btn>
        </Card>
      )}
      {loading && !data ? <div className="empty"><Spinner /></div>
        : !data?.length ? <Card><Empty icon="layers" title="No mood boards yet">A board collects the look and feel: frames you like, colours, fonts, notes and references.</Empty></Card>
        : (
          <div className="board-grid">
            {data.map((b) => (
              <button key={b.id} className="board-card" onClick={() => go({ tab: 'boards', board: b.id })}>
                <div className="board-prev">{(b.previews || []).slice(0, 4).map((p, i) => <img key={i} src={p} alt="" loading="lazy" />)}{!(b.previews || []).length && <Icon name="layers" size={26} />}</div>
                <div style={{ padding: '10px 12px', textAlign: 'left' }}>
                  <b className="small">{b.name}</b>
                  <div className="tiny faint">{[b.brand, b.series_name, `${b.items} item${b.items === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</div>
                </div>
              </button>
            ))}
          </div>
        )}
    </>
  );
}

// ======================= Page =======================
export default function Planner({ params }) {
  const tab = params.tab || 'ideas';
  const [brand, setBrand] = useBrand();
  const brands = useAsync(() => api('planner/brands'), []);
  const series = useAsync(() => api('planner/series'), []);
  const [openIdea, setOpenIdea] = useState(params.idea || null);
  if (params.board) return <BoardView id={params.board} />;
  const bs = brands.data || [];
  const openIdeaFromSeries = (id) => { go({ tab: 'ideas', idea: id }); setOpenIdea(id); };
  return (
    <>
      <div className="page-head">
        <h1>Planner</h1>
        <span className="sub">Ideas, series, mood boards and references, all in one place.</span>
        <span className="grow" />
        <BrandPicker brands={bs} value={brand} onChange={setBrand} />
      </div>
      <div className="row" style={{ marginBottom: 16 }}>
        <Seg value={tab} onChange={(v) => go({ tab: v })} options={[{ value: 'ideas', label: 'Ideas' }, { value: 'series', label: 'Series' }, { value: 'boards', label: 'Mood boards' }, { value: 'refs', label: 'References' }]} />
      </div>
      {tab === 'ideas' && <IdeasTab brand={brand} brands={bs} series={series.data || []} openId={openIdea} setOpenId={setOpenIdea} />}
      {tab === 'series' && <SeriesTab brand={brand} brands={bs} series={series.data || []} reloadSeries={series.reload} openIdea={openIdeaFromSeries} />}
      {tab === 'boards' && <BoardsTab brand={brand} brands={bs} series={series.data || []} />}
      {tab === 'refs' && <RefsTab brand={brand} />}
    </>
  );
}

export { RefsTab, uploadRefs };
