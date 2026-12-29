// Change the words on a post that is already out. YouTube: saved straight to the live video. The other apps don't allow
// it, so the new text is copied and the post opened there; Postroom picks the change up by itself.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useApp, PF, Btn, Notice, Spinner, TextBox, TextField } from '../ui.jsx';

export default function LiveEdit({ post, onClose, onSaved }) {
  const { toast } = useApp();
  const [live, setLive] = useState(null); // the text as it was when Edit was opened
  const [text, setText] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const box = useRef(null);
  const app = PF[post.platform].label;

  const load = () => {
    setError(null);
    api(`posts/${post.id}/live`).then((r) => { setLive(r); setText({ title: r.title, caption: r.caption, tags: r.tags.join(', ') }); }, (e) => setError(e.message));
  };
  useEffect(load, [post.id]);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [!!text, !!error]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`posts/${post.id}/live`, { method: 'PATCH', body: { title: text.title, caption: text.caption, tags: text.tags.split(','), base: { title: live.title, caption: live.caption, tags: live.tags } } });
      toast(r.changed.length ? `Changed on ${app}` : 'Nothing was changed');
      onSaved();
    } catch (e) {
      setError(e.message); // the text stays in the box
    } finally {
      setBusy(false);
    }
  };
  // the link opens by itself (a real tap, so phones allow it); copying must not wait for anything
  const copy = () => {
    const done = () => toast(`Copied. In ${app}: ⋯ → Edit, then paste`);
    const fail = () => toast('Couldn\'t copy: select the text and copy it yourself', 'bad');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text.caption).then(done, fail); else fail();
  };
  const set = (k) => (e) => setText({ ...text, [k]: e.currentTarget.value });

  return (
    <div ref={box} className="col live-edit" style={{ gap: 12 }}>
      {error && <Notice tone="bad" action={!text && <Btn size="sm" onClick={load}>Try again</Btn>}>{error}</Notice>}
      {!text && !error && <Spinner />}
      {text && !live.editable && live.how && <Notice tone="info">{live.how}</Notice>}
      {text && live.editable && <TextField label={`Title (${text.title.length} of 100)`} value={text.title} onChange={set('title')} />}
      {text && <TextBox label={live.editable ? 'Description' : 'Caption'} rows={8} value={text.caption} onChange={set('caption')} />}
      {text && live.editable && <TextBox label="Tags, with commas between them" rows={2} value={text.tags} onChange={set('tags')} />}
      <div className="row wrap">
        {text && live.editable && <Btn kind="primary" disabled={busy} busy={busy} onClick={save}>Save on {app}</Btn>}
        {text && !live.editable && post.permalink && <Btn kind="primary" href={post.permalink} target="_blank" rel="noreferrer" onClick={copy}>Copy and open {app}</Btn>}
        <Btn kind="ghost" disabled={busy} onClick={onClose}>Close</Btn>
      </div>
    </div>
  );
}
