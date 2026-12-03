import { useState } from 'react';
import { Button, Loading, Notice } from '../components/ui';
import { usePageData } from '../hooks/use-page-data';
import { api } from '../lib/api';
import { productTitle, vitoProduct } from '../../shared/vito-product';
import { useEffect } from 'react';
import './booking.css';

type VitoStatus = {
  mail: {
    live: boolean;
    configured: boolean;
    address: string | null;
    reason: string | null;
  };
  nausys: { live: boolean; mode: string; writes_blocked: boolean };
  drafts: { staged: number; sent: number; rejected: number };
  hardRules: string[];
};

type VitoDraft = {
  id: string;
  to: string;
  subject: string;
  body: string;
  source: string;
  status: string;
};

type VitoMessage = {
  id: string;
  from: string;
  subject: string;
  date: string | null;
  body: string;
};

export function Booking() {
  const status = usePageData<VitoStatus>('/api/vito/status');
  const drafts = usePageData<{ drafts: VitoDraft[] }>('/api/vito/drafts?status=staged');
  const inbound = usePageData<{ messages: VitoMessage[] }>('/api/vito/inbound');
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const previous = document.title;
    document.title = productTitle(vitoProduct.bookingLabel);
    return () => {
      document.title = previous;
    };
  }, []);

  async function refreshAll() {
    await Promise.all([status.refresh(), drafts.refresh(), inbound.refresh()]);
  }

  async function syncMail() {
    setBusy(true);
    setBanner(null);
    try {
      const result = await api<{ imported: number; autoDrafts: number }>('/api/vito/sync', {
        method: 'POST',
        body: '{}',
      });
      setBanner(`Imported ${result.imported}, auto-drafts ${result.autoDrafts}.`);
      await refreshAll();
    } catch (error) {
      setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function approve(id: string) {
    setBusy(true);
    setBanner(null);
    try {
      const result = await api<{ send: { messageId: string; simulated?: boolean } }>(
        `/api/vito/drafts/${id}/approve-send`,
        { method: 'POST', body: JSON.stringify({ confirm: 'Approve+Send' }) },
      );
      setBanner(`Sent ${result.send.messageId}${result.send.simulated ? ' (simulated)' : ''}.`);
      await refreshAll();
    } catch (error) {
      setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function reject(id: string) {
    setBusy(true);
    try {
      await api(`/api/vito/drafts/${id}/reject`, {
        method: 'POST',
        body: '{}',
      });
      await refreshAll();
    } catch (error) {
      setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="content-page secondary-page booking-page" data-analytics-private>
      <header className="page-heading">
        <h1 className="page-title">{vitoProduct.bookingLabel}</h1>
        <p className="page-subtitle">
          Staged customer drafts for {vitoProduct.fullName}. Send only after Approve+Send.
        </p>
      </header>
      <div className="booking-toolbar">
        <Button onClick={() => void syncMail()} disabled={busy}>
          Sync inbound mail
        </Button>
        <Button variant="outline" onClick={() => void refreshAll()} disabled={busy}>
          Refresh
        </Button>
        {status.data && (
          <span className="booking-pill">
            mail:{status.data.mail.live ? 'live' : 'off'} · nausys:
            {status.data.nausys.live ? 'live' : 'mock'} · staged:{status.data.drafts.staged}
          </span>
        )}
      </div>
      {banner && <Notice kind="info">{banner}</Notice>}
      {status.error && <Notice>Could not load desk status. {status.error}</Notice>}
      {!status.data && !status.error && <Loading />}
      <section className="booking-section" aria-label="Staged drafts">
        <h2>Staged drafts</h2>
        {!drafts.data ? (
          <Loading />
        ) : drafts.data.drafts.length === 0 ? (
          <p className="booking-empty">No staged drafts. Sync mail or ask chat to stage a reply.</p>
        ) : (
          drafts.data.drafts.map((draft) => (
            <article key={draft.id} className="booking-card">
              <div className="booking-meta">
                {draft.to} · {draft.subject} · <span>{draft.source}</span>
              </div>
              <pre>{draft.body}</pre>
              <div className="booking-actions">
                <Button onClick={() => void approve(draft.id)} disabled={busy}>
                  Approve+Send
                </Button>
                <Button variant="outline" onClick={() => void reject(draft.id)} disabled={busy}>
                  Reject
                </Button>
              </div>
            </article>
          ))
        )}
      </section>
      <section className="booking-section" aria-label="Recent inbound">
        <h2>Recent inbound</h2>
        {!inbound.data ? (
          <Loading />
        ) : inbound.data.messages.length === 0 ? (
          <p className="booking-empty">No inbound yet. Configure IMAP and sync.</p>
        ) : (
          inbound.data.messages.slice(0, 12).map((message) => (
            <article key={message.id} className="booking-card">
              <div className="booking-meta">
                {message.from} · {message.subject} · {message.date || ''}
              </div>
              <pre>{(message.body || '').slice(0, 500)}</pre>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
