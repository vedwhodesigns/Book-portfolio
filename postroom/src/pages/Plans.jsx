import { useState } from 'react';
import { api, relTime } from '../api.js';
import { useApp, useAsync, Empty, Spinner, Icon, Btn, Card } from '../ui.jsx';
import { PostRow } from './Queue.jsx';

export default function Plans() {
  const { openPost, toast, refresh, bump, config, go } = useApp();
  const { data, loading, reload } = useAsync(() => api('plans'), [bump]);
  const [busy, setBusy] = useState(null);
  const act = async (id, what) => {
    setBusy(id);
    try {
      const r = await api(`plans/${id}/${what}`, { method: 'POST' });
      toast(what === 'approve' ? `Approved — ${r.scheduled} post(s) scheduled` : 'Plan discarded');
      refresh();
      reload();
    } catch (e) {
      toast(e.message, 'bad');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="page-head">
        <h1>Approvals</h1>
        <span className="sub">Posts Claude proposed. Nothing goes out until you approve.</span>
      </div>
      {loading ? <Spinner /> : !data?.length ? (
        <Card>
          <Empty icon="sparkle" title="Nothing waiting for approval" action={config.mcp_url ? <Btn onClick={() => go('settings')}>How to connect Claude</Btn> : null}>
            Connect Claude to Postroom (Settings → Claude) and ask it to plan your week, e.g. "Plan 5 reels for next week from my library and cross-post them to TikTok and YouTube Shorts."
          </Empty>
        </Card>
      ) : (
        <div className="col" style={{ gap: 16 }}>
          {data.map((b) => (
            <Card key={b.id}>
              <div className="row wrap plan-head">
                <div className="grow">
                  <div className="row wrap" style={{ gap: '0 8px' }}><Icon name="sparkle" size={16} /><b>{b.title}</b><span className="tiny faint">{b.posts.length} posts · {relTime(b.created_at)} by {b.created_by}</span></div>
                  {b.note && <div className="small muted" style={{ marginTop: 4 }}>{b.note}</div>}
                </div>
                <Btn disabled={busy === b.id} onClick={() => act(b.id, 'discard')}>Discard</Btn>
                <Btn kind="primary" disabled={busy === b.id} onClick={() => act(b.id, 'approve')}>{busy === b.id ? <Spinner /> : <Icon name="check" size={16} />} Approve & schedule</Btn>
              </div>
              <div className="list">{b.posts.map((p) => <PostRow key={p.id} p={p} onOpen={openPost} />)}</div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
