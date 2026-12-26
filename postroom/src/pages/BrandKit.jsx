import { useState } from 'react';
import { api } from '../api.js';
import { useApp, Icon, Spinner, Avatar, Btn, TextBox, TextField } from '../ui.jsx';
import { Drawer, Toggle } from '../overlays.jsx';

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const FIELDS = [
  ['tone', 'Voice & tone', 'e.g. Calm, factual, suspenseful. Short sentences. Never sensational.'],
  ['audience', 'Audience', 'Who this account talks to'],
  ['cta', 'Call to action', 'e.g. Follow for the next case'],
  ['signoff', 'Sign-off line', 'Added at the end of captions, e.g. — The Crime Archives'],
  ['language', 'Language', 'e.g. English, Hinglish'],
  ['dos', 'Always do', 'Rules Claude should follow'],
  ['donts', 'Never do', 'Words, topics or styles to avoid'],
  ['notes', 'Other notes', 'Anything else: series names, recurring formats, links'],
];

/** Edit one account's brand kit and posting slots. */
export default function BrandKit({ account, onClose }) {
  const { toast, refresh } = useApp();
  const [b, setB] = useState({ ...(account.brand || {}) });
  const [sets, setSets] = useState((account.brand?.hashtag_sets || []).map((s) => ({ name: s.name, tags: s.tags.join(' ') })));
  const [slots, setSlots] = useState(account.slots?.length ? account.slots : []);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api(`accounts/${account.id}/brand`, { method: 'PATCH', body: { brand: { ...b, hashtag_sets: sets.filter((s) => s.tags.trim()) }, slots } });
      toast(`Saved brand kit for @${account.username}`);
      refresh();
      onClose();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  const setSlot = (i, patch) => setSlots(slots.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <Drawer
      onClose={onClose}
      title={<span className="row" style={{ gap: 8 }}><Avatar src={account.profile_picture_url} name={account.username} platform={account.platform} size={26} /><b>@{account.username}</b><span className="muted">brand kit & slots</span></span>}
      foot={<><Btn kind="primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : 'Save'}</Btn><Btn kind="ghost" onClick={onClose}>Cancel</Btn></>}
    >
      <div className="col" style={{ gap: 14 }}>
        <p className="small muted" style={{ margin: 0 }}>Claude follows this whenever it writes captions for @{account.username}, in the app and through the connector.</p>

        <h3 style={{ margin: '6px 0 0' }}>Posting slots</h3>
        <p className="tiny faint" style={{ margin: 0 }}>Posts set to "next free slot" fill these in order.</p>
        {slots.map((s, i) => (
          <div key={i} className="row wrap" style={{ gap: 6 }}>
            <input type="time" className="input" style={{ width: 120 }} value={s.time} onChange={(e) => setSlot(i, { time: e.currentTarget.value })} />
            {DAY.map((d, k) => {
              const on = (s.days || []).includes(k + 1);
              return <Btn key={d} type="button" size="sm" kind={on ? 'primary' : 'ghost'} style={{ minWidth: 42 }} aria-pressed={on} onClick={() => setSlot(i, { days: on ? s.days.filter((x) => x !== k + 1) : [...(s.days || []), k + 1].sort() })}>{d}</Btn>;
            })}
            <Btn type="button" kind="ghost" size="sm" iconOnly aria-label="Remove slot" onClick={() => setSlots(slots.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></Btn>
          </div>
        ))}
        <Btn type="button" size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => setSlots([...slots, { time: '19:00', days: [1, 2, 3, 4, 5, 6, 7] }])}><Icon name="plus" size={14} /> Add slot</Btn>

        <h3 style={{ margin: '10px 0 0' }}>Every upload</h3>
        {account.platform === 'instagram' && (
          <Toggle checked={!!b.defaults?.instagram_ai_label} onChange={(v) => setB({ ...b, defaults: { ...(b.defaults || {}), instagram_ai_label: v } })} label="Label as made with AI" hint="Instagram's AI info label, switched on for every post" />
        )}
        {account.platform === 'youtube' && (
          <>
            <Toggle checked={!!b.defaults?.youtube_synthetic} onChange={(v) => setB({ ...b, defaults: { ...(b.defaults || {}), youtube_synthetic: v } })} label="Altered or synthetic content" hint="YouTube's AI disclosure, switched on for every upload" />
            <Toggle checked={!!b.defaults?.link_previous_video} onChange={(v) => setB({ ...b, defaults: { ...(b.defaults || {}), link_previous_video: v } })} label="Link the previous video" hint="Each upload links the channel's last video in its description and first comment" />
          </>
        )}

        {['instagram', 'youtube'].includes(account.platform) && (
          <Toggle checked={b.defaults?.comment_replies === 'review'} onChange={(v) => setB({ ...b, defaults: { ...(b.defaults || {}), comment_replies: v ? 'review' : 'off' } })} label="Draft replies to comments" hint="Claude suggests a reply to each new comment; you approve it in Inbox → Comments before it posts" />
        )}

        <h3 style={{ margin: '10px 0 0' }}>Brand kit</h3>
        {FIELDS.map(([k, label, ph]) => (
          <div className="field" key={k}>
            <label htmlFor={`bk-${k}`}>{label}</label>
            {['tone', 'dos', 'donts', 'notes'].includes(k)
              ? <TextBox id={`bk-${k}`} style={{ minHeight: 64 }} placeholder={ph} value={b[k] || ''} onChange={(e) => setB({ ...b, [k]: e.currentTarget.value })} />
              : <TextField id={`bk-${k}`} placeholder={ph} value={b[k] || ''} onChange={(e) => setB({ ...b, [k]: e.currentTarget.value })} />}
          </div>
        ))}

        <div className="field">
          <label>Hashtag sets</label>
          {sets.map((s, i) => (
            <div key={i} className="col" style={{ gap: 4, marginBottom: 8 }}>
              <div className="row" style={{ gap: 6 }}>
                <TextField style={{ maxWidth: 180 }} placeholder="Set name" value={s.name} onChange={(e) => setSets(sets.map((x, j) => (j === i ? { ...x, name: e.currentTarget.value } : x)))} />
                <Btn type="button" kind="ghost" size="sm" iconOnly aria-label="Remove set" onClick={() => setSets(sets.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></Btn>
              </div>
              <TextBox style={{ minHeight: 52 }} placeholder="#truecrime #coldcase #mystery" value={s.tags} onChange={(e) => setSets(sets.map((x, j) => (j === i ? { ...x, tags: e.currentTarget.value } : x)))} />
            </div>
          ))}
          <Btn type="button" size="sm" style={{ alignSelf: 'flex-start' }} onClick={() => setSets([...sets, { name: sets.length ? `Set ${sets.length + 1}` : 'Default', tags: '' }])}><Icon name="plus" size={14} /> Add hashtag set</Btn>
        </div>
      </div>
    </Drawer>
  );
}
