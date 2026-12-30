// The owner's side of the private brain pages: who has a link, copy it, switch it off (api/_lib/guests.js).
import { useState } from 'react';
import { api, relTime } from '../api.js';
import { useApp, useAsync, Icon, Btn, Card, TextField } from '../ui.jsx';

export default function GuestLinks({ brand }) {
  const { toast } = useApp();
  const d = useAsync(() => api('lab/brain/guests'), []);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(null);
  const act = async (fn, said) => { setBusy(true); try { await fn(); if (said) toast(said); await d.reload({ quiet: true }); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); } };
  const copy = async (g) => { try { await navigator.clipboard.writeText(g.link); toast(`${g.name}'s link copied`); } catch { toast('Copying is blocked in this browser', 'bad'); } };
  return (
    <Card pad className="col" style={{ gap: 10 }}>
      <h2 style={{ margin: 0 }}>Private links for other creators</h2>
      <p className="small muted" style={{ margin: 0 }}>Each link opens only that creator's own test page. They can't see your numbers or each other's.</p>
      {(d.data || []).map((g) => (
        <div key={g.id} className="gl-row">
          <div style={{ minWidth: 0 }}>
            <div className="ellipsis"><b>{g.name}</b>{!g.active && <span className="tag" style={{ marginLeft: 6 }}>Off</span>}</div>
            <div className="tiny faint">{g.tests ? `${g.tests} test${g.tests === 1 ? '' : 's'}, last ${relTime(g.last_test)} · ${g.results} with real numbers · ${g.teaching} teach the brain` : 'Not used yet'}</div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            {g.active && <Btn size="sm" onClick={() => copy(g)}><Icon name="copy" size={13} /> Copy link</Btn>}
            <Btn size="sm" disabled={busy} onClick={() => act(() => api(`lab/brain/guests/${g.id}`, { method: 'PATCH', body: { active: !g.active } }), g.active ? 'Link switched off' : 'Link works again')}>{g.active ? 'Switch off' : 'Switch on'}</Btn>
            {sure === g.id
              ? <Btn size="sm" danger disabled={busy} onClick={() => act(() => api(`lab/brain/guests/${g.id}`, { method: 'DELETE' }), 'Deleted').then(() => setSure(null))}>Delete all their data</Btn>
              : <Btn size="sm" iconOnly aria-label={`Delete ${g.name}`} onClick={() => setSure(g.id)}><Icon name="trash" size={13} /></Btn>}
          </div>
        </div>
      ))}
      <form className="row" style={{ gap: 8, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); act(() => api('lab/brain/guests', { method: 'POST', body: { name, brand } }), 'Link made').then(() => setName('')); }}>
        <div className="grow"><TextField label="Name" placeholder="Creator or page" value={name} onChange={(e) => setName(e.currentTarget.value)} /></div>
        <Btn type="submit" disabled={busy || !name.trim()}>Make a link</Btn>
      </form>
    </Card>
  );
}
