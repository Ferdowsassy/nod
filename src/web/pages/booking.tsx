import { useEffect, useState } from 'react';
import { Button, Loading, Notice } from '../components/ui';
import { usePageData } from '../hooks/use-page-data';
import { api } from '../lib/api';
import { productTitle, vitoProduct } from '../../shared/vito-product';
import './booking.css';

type VitoStatus = {
  mail: {
    live: boolean;
    on?: boolean;
    label?: string;
    configured: boolean;
    address: string | null;
    reason: string | null;
  };
  poll?: {
    poll_seconds: number;
    poll_enabled: boolean;
    poll_running: boolean;
    last_poll_at: string | null;
    last_imported: number;
    last_error: string | null;
  };
  nausys: { live: boolean; mode: string; writes_blocked: boolean };
  drafts: { staged: number; sent: number; rejected: number };
  inbound?: { count: number };
  model?: { default: string; provider: string; note: string };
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

  useEffect(() => {
    const handle = window.setInterval(() => {
      void refreshAll();
    }, 20_000);
    return () => window.clearInterval(handle);
  }, []);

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

  const mailOn = Boolean(status.data?.mail.live || status.data?.mail.on);
  const staged = drafts.data?.drafts ?? [];
  const messages = inbound.data?.messages ?? [];

  return (
    <div className="content-page secondary-page booking-page" data-analytics-private>
      <header className="page-heading">
        <h1 className="page-title">{vitoProduct.bookingLabel}</h1>
        <p className="page-subtitle">
          Inbound customer mail and staged drafts for {vitoProduct.fullName}. Chat never free-sends
          — only Approve+Send here.
        </p>
      </header>

      {status.data && (
        <div className="booking-status-row" role="status">
          <span className={`booking-status-chip ${mailOn ? 'is-on' : 'is-off'}`}>
            Mail {mailOn ? 'on' : 'off'}
          </span>
          <span className="booking-status-chip">
            Inbound {status.data.inbound?.count ?? messages.length}
          </span>
          <span className="booking-status-chip">Staged {status.data.drafts.staged}</span>
          <span className="booking-status-chip">
            Poll{' '}
            {status.data.poll?.poll_enabled ? `every ${status.data.poll.poll_seconds}s` : 'off'}
          </span>
          <span className="booking-status-chip">
            NauSYS {status.data.nausys.live ? 'live read' : 'mock'} · writes blocked
          </span>
        </div>
      )}

      <div className="booking-toolbar">
        <Button onClick={() => void syncMail()} disabled={busy}>
          Sync inbound mail
        </Button>
        <Button variant="outline" onClick={() => void refreshAll()} disabled={busy}>
          Refresh
        </Button>
        {status.data?.poll?.last_poll_at && (
          <span className="booking-pill">
            Last poll {status.data.poll.last_poll_at}
            {status.data.poll.last_error ? ` · ${status.data.poll.last_error}` : ''}
          </span>
        )}
      </div>
      {banner && <Notice kind="info">{banner}</Notice>}
      {status.error && <Notice>Could not load desk status. {status.error}</Notice>}
      {!status.data && !status.error && <Loading />}
      {status.data && !mailOn && (
        <Notice>
          Mail is off. Set `VITO_LOAD_ALAI_ENV=1` or `VITO_MAIL=imap` with credentials, then restart
          Nod.
        </Notice>
      )}

      <section className="booking-section" aria-label="Staged drafts">
        <h2>Staged drafts ({staged.length})</h2>
        {!drafts.data ? (
          <Loading />
        ) : staged.length === 0 ? (
          <p className="booking-empty">No staged drafts. Sync mail or ask chat to stage a reply.</p>
        ) : (
          staged.map((draft) => (
            <article key={draft.id} className="booking-card">
              <div className="booking-meta">
                <code className="booking-id">{draft.id}</code> · {draft.to} · {draft.subject} ·{' '}
                <span>{draft.source}</span>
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
        <h2>Recent inbound ({messages.length})</h2>
        {!inbound.data ? (
          <Loading />
        ) : messages.length === 0 ? (
          <p className="booking-empty">No inbound yet. Configure IMAP and sync.</p>
        ) : (
          messages.slice(0, 12).map((message) => (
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
