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
  crm?: {
    baseUrl: string;
    configured: boolean;
    sendMode: string;
    offerNumberPlaceholder: string;
  };
  drafts: { staged: number; sent: number; rejected: number };
  inbound?: { count: number };
  threads?: { count: number };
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
  kind?: 'mail' | 'crm-offer';
  crmOffer?: {
    boatName: string;
    lang: string;
    offerNumber: string;
    customerId: number;
    html?: string;
  } | null;
  sentAt?: string | null;
  createdAt?: string;
};

type CrmBoat = { id: string; name: string; active: boolean };

type VitoThread = {
  id: string;
  contact: string;
  contactName: string;
  subject: string;
  lastInboundAt: string | null;
  lastInboundPreview: string;
  inboundCount: number;
  drafts: Array<{
    id: string;
    status: string;
    source: string;
    createdAt: string;
    sentAt: string | null;
  }>;
  stagedCount: number;
  sentCount: number;
  latestInboundId: string | null;
};

function formatWhen(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function Booking() {
  const status = usePageData<VitoStatus>('/api/vito/status');
  const drafts = usePageData<{ drafts: VitoDraft[] }>('/api/vito/drafts?status=staged');
  const sent = usePageData<{ drafts: VitoDraft[] }>('/api/vito/drafts?status=sent');
  const threads = usePageData<{ threads: VitoThread[] }>('/api/vito/threads');
  const boats = usePageData<{ boats: CrmBoat[]; offerNumberPlaceholder: string }>(
    '/api/vito/crm/boats',
  );
  const [banner, setBanner] = useState<string | null>(null);
  const [bannerKind, setBannerKind] = useState<'info' | 'error'>('info');
  const [busy, setBusy] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [offerLang, setOfferLang] = useState<'de' | 'en'>('en');
  const [offerBoatId, setOfferBoatId] = useState('');
  const [offerNumber, setOfferNumber] = useState('PENDING-NAUSYS');
  const [offerText, setOfferText] = useState('');
  const [offerCustomerId, setOfferCustomerId] = useState('1');
  const [offerCustomerName, setOfferCustomerName] = useState('Alex Rivera');
  const [offerCustomerEmail, setOfferCustomerEmail] = useState('alex.rivera@example.test');
  const [previewDraftId, setPreviewDraftId] = useState<string | null>(null);

  useEffect(() => {
    const previous = document.title;
    document.title = productTitle(vitoProduct.bookingLabel);
    return () => {
      document.title = previous;
    };
  }, []);

  async function refreshAll() {
    await Promise.all([
      status.refresh(),
      drafts.refresh(),
      sent.refresh(),
      threads.refresh(),
      boats.refresh(),
    ]);
  }

  useEffect(() => {
    const first = boats.data?.boats?.[0];
    if (first && !offerBoatId) setOfferBoatId(first.id);
  }, [boats.data, offerBoatId]);

  async function stageCrmOffer(threadId?: string | null) {
    setBusy(true);
    setBanner(null);
    try {
      const result = await api<{
        draft: VitoDraft;
        note?: string;
      }>('/api/vito/crm/offers', {
        method: 'POST',
        body: JSON.stringify({
          customerId: Number(offerCustomerId),
          customerEmail: offerCustomerEmail,
          customerName: offerCustomerName,
          boatId: offerBoatId,
          lang: offerLang,
          offerNumber: offerNumber.trim() || undefined,
          text: offerText.trim() || undefined,
          threadId: threadId || undefined,
        }),
      });
      setBannerKind('info');
      setBanner(result.note || `CRM offer staged (${result.draft.id.slice(0, 8)}).`);
      setPreviewDraftId(result.draft.id);
      await refreshAll();
    } catch (error) {
      setBannerKind('error');
      setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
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
      setBannerKind('info');
      setBanner(`Imported ${result.imported}, auto-drafts ${result.autoDrafts}.`);
      await refreshAll();
    } catch (error) {
      setBannerKind('error');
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
      setBannerKind('info');
      setBanner(`Sent ${result.send.messageId}${result.send.simulated ? ' (simulated)' : ''}.`);
      await refreshAll();
    } catch (error) {
      setBannerKind('error');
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
      setBannerKind('info');
      setBanner('Draft rejected.');
      await refreshAll();
    } catch (error) {
      setBannerKind('error');
      setBanner(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const mailOn = Boolean(status.data?.mail.live || status.data?.mail.on);
  const staged = drafts.data?.drafts ?? [];
  const sentDrafts = sent.data?.drafts ?? [];
  const threadRows = threads.data?.threads ?? [];
  const selected = threadRows.find((row) => row.id === selectedThreadId) || threadRows[0] || null;

  useEffect(() => {
    if (!selectedThreadId && threadRows[0]) setSelectedThreadId(threadRows[0].id);
  }, [threadRows, selectedThreadId]);

  useEffect(() => {
    if (!selected) return;
    if (selected.contact) setOfferCustomerEmail(selected.contact);
    if (selected.contactName) setOfferCustomerName(selected.contactName);
  }, [selected?.id]);

  const loadFailed = Boolean(status.error || drafts.error || sent.error || threads.error);

  return (
    <div className="content-page secondary-page booking-page" data-analytics-private>
      <header className="page-heading">
        <h1 className="page-title">{vitoProduct.bookingLabel}</h1>
        <p className="page-subtitle">
          Contacts, inbound threads, and staged drafts for {vitoProduct.fullName}. Chat never
          free-sends — only Approve+Send here.
        </p>
      </header>

      {status.data && (
        <div className="booking-status-row" role="status">
          <span className={`booking-status-chip ${mailOn ? 'is-on' : 'is-off'}`}>
            Mail {mailOn ? 'on' : 'off'}
          </span>
          <span className="booking-status-chip">
            Threads {status.data.threads?.count ?? threadRows.length}
          </span>
          <span className="booking-status-chip">Inbound {status.data.inbound?.count ?? 0}</span>
          <span className="booking-status-chip">Staged {status.data.drafts.staged}</span>
          <span className="booking-status-chip">Sent {status.data.drafts.sent}</span>
          <span className="booking-status-chip">
            Poll{' '}
            {status.data.poll?.poll_enabled ? `every ${status.data.poll.poll_seconds}s` : 'off'}
          </span>
          <span className="booking-status-chip">
            NauSYS {status.data.nausys.live ? 'live read' : 'mock'} · writes blocked
          </span>
          <span className="booking-status-chip">
            CRM {status.data.crm?.configured ? status.data.crm.baseUrl : 'not configured'} · send{' '}
            {status.data.crm?.sendMode || 'simulate'}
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
            Last poll {formatWhen(status.data.poll.last_poll_at)}
            {status.data.poll.last_error ? ` · ${status.data.poll.last_error}` : ''}
          </span>
        )}
      </div>

      {banner && <Notice kind={bannerKind}>{banner}</Notice>}
      {loadFailed && (
        <Notice>
          Could not load Booking data
          {[status.error, drafts.error, sent.error, threads.error].filter(Boolean).join(' · ')}.
          Open Nod from the access link, then Refresh.
        </Notice>
      )}
      {!status.data && !status.error && <Loading />}
      {status.data && !mailOn && (
        <Notice>
          Mail is off. Set `VITO_LOAD_ALAI_ENV=1` or `VITO_MAIL=imap` with credentials, then restart
          Nod.
          {status.data.mail.reason ? ` (${status.data.mail.reason})` : ''}
        </Notice>
      )}

      <section className="booking-section" aria-label="Contact threads">
        <h2>Threads ({threadRows.length})</h2>
        {threads.error ? (
          <p className="booking-empty booking-error">Threads failed to load. {threads.error}</p>
        ) : !threads.data ? (
          <Loading />
        ) : threadRows.length === 0 ? (
          <p className="booking-empty">
            No contact threads yet. Sync inbound mail when IMAP is on, or wait for the poller.
          </p>
        ) : (
          <div className="booking-threads">
            <ul className="booking-thread-list" aria-label="Contacts">
              {threadRows.map((thread) => {
                const active = selected?.id === thread.id;
                return (
                  <li key={thread.id}>
                    <button
                      type="button"
                      className={`booking-thread-item ${active ? 'is-active' : ''}`}
                      onClick={() => setSelectedThreadId(thread.id)}
                    >
                      <span className="booking-thread-who">
                        {thread.contactName || thread.contact}
                      </span>
                      <span className="booking-thread-subject">{thread.subject}</span>
                      <span className="booking-thread-meta">
                        {thread.inboundCount} inbound · {thread.stagedCount} staged ·{' '}
                        {thread.sentCount} sent
                        {thread.lastInboundAt ? ` · ${formatWhen(thread.lastInboundAt)}` : ''}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {selected && (
              <article className="booking-thread-detail">
                <div className="booking-meta">
                  <strong>{selected.contactName || selected.contact}</strong>
                  {selected.contactName ? ` · ${selected.contact}` : ''}
                </div>
                <h3 className="booking-thread-heading">{selected.subject}</h3>
                <p className="booking-thread-preview">
                  {selected.lastInboundPreview || 'No inbound preview yet.'}
                </p>
                <div className="booking-draft-links">
                  <h4>Linked drafts</h4>
                  {selected.drafts.length === 0 ? (
                    <p className="booking-empty">No drafts linked to this thread yet.</p>
                  ) : (
                    <ul>
                      {selected.drafts.map((draft) => (
                        <li key={draft.id}>
                          <code className="booking-id">{draft.id.slice(0, 8)}</code>
                          <span
                            className={`booking-status-chip booking-draft-status is-${draft.status}`}
                          >
                            {draft.status}
                          </span>
                          <span>
                            {draft.source}
                            {draft.sentAt
                              ? ` · sent ${formatWhen(draft.sentAt)}`
                              : ` · ${formatWhen(draft.createdAt)}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </article>
            )}
          </div>
        )}
      </section>

      <section className="booking-section" aria-label="CRM Offer">
        <h2>CRM Offer</h2>
        <p className="booking-empty">
          Same path as CRM customer → Offer tab: builds the Vitonautika wrapper HTML (yacht snippet
          + extras tables) via CRM <code>build-offer</code>, then Approve+Send calls{' '}
          <code>send-offer</code>. Paste the NauSYS option/booking number after you create it
          manually (default <code>{boats.data?.offerNumberPlaceholder || 'PENDING-NAUSYS'}</code>).
          Nod never writes NauSYS. Send mode stays{' '}
          <code>{status.data?.crm?.sendMode || 'simulate'}</code> unless you flip{' '}
          <code>VITO_CRM_SEND=live</code>.
        </p>
        {boats.error ? (
          <p className="booking-empty booking-error">Boats failed to load. {boats.error}</p>
        ) : !boats.data ? (
          <Loading />
        ) : (
          <div className="booking-offer-form">
            <label>
              Boat
              <select
                value={offerBoatId}
                onChange={(event) => setOfferBoatId(event.target.value)}
                disabled={busy}
              >
                {boats.data.boats.map((boat) => (
                  <option key={boat.id} value={boat.id}>
                    {boat.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Language
              <select
                value={offerLang}
                onChange={(event) => setOfferLang(event.target.value === 'de' ? 'de' : 'en')}
                disabled={busy}
              >
                <option value="en">EN</option>
                <option value="de">DE</option>
              </select>
            </label>
            <label>
              NauSYS option / booking #
              <input
                value={offerNumber}
                onChange={(event) => setOfferNumber(event.target.value)}
                placeholder={boats.data.offerNumberPlaceholder || 'PENDING-NAUSYS'}
                disabled={busy}
              />
            </label>
            <label>
              Customer id
              <input
                value={offerCustomerId}
                onChange={(event) => setOfferCustomerId(event.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              Name
              <input
                value={offerCustomerName}
                onChange={(event) => setOfferCustomerName(event.target.value)}
                disabled={busy}
              />
            </label>
            <label>
              Email
              <input
                value={offerCustomerEmail}
                onChange={(event) => setOfferCustomerEmail(event.target.value)}
                disabled={busy}
              />
            </label>
            <label className="booking-offer-text">
              Offer text (dates, price, extras notes)
              <textarea
                value={offerText}
                onChange={(event) => setOfferText(event.target.value)}
                rows={4}
                placeholder="Leave blank to use CRM default DE/EN body text"
                disabled={busy}
              />
            </label>
            <Button
              onClick={() => void stageCrmOffer(selected?.latestInboundId || selected?.id || null)}
              disabled={busy || !offerBoatId}
            >
              Stage CRM Offer
            </Button>
          </div>
        )}
      </section>

      <section className="booking-section" aria-label="Staged drafts">
        <h2>Staged drafts ({staged.length})</h2>
        {drafts.error ? (
          <p className="booking-empty booking-error">
            Staged drafts failed to load. {drafts.error}
          </p>
        ) : !drafts.data ? (
          <Loading />
        ) : staged.length === 0 ? (
          <p className="booking-empty">
            Queue clear. New inbound will stage a charter-style reply for review — nothing sends
            until you Approve+Send.
          </p>
        ) : (
          staged.map((draft) => (
            <article key={draft.id} className="booking-card">
              <div className="booking-meta">
                <code className="booking-id">{draft.id}</code> · {draft.to} · {draft.subject} ·{' '}
                <span>{draft.source}</span>
                {draft.kind === 'crm-offer' && (
                  <span className="booking-status-chip">
                    CRM Offer · {draft.crmOffer?.lang?.toUpperCase()} ·{' '}
                    {draft.crmOffer?.boatName || 'boat'} · #{draft.crmOffer?.offerNumber}
                  </span>
                )}
              </div>
              {draft.kind === 'crm-offer' && draft.crmOffer?.html ? (
                <div className="booking-offer-preview">
                  <div className="booking-offer-preview-bar">
                    <span>CRM HTML template preview</span>
                    <Button
                      variant="outline"
                      onClick={() => setPreviewDraftId((id) => (id === draft.id ? null : draft.id))}
                      disabled={busy}
                    >
                      {previewDraftId === draft.id ? 'Hide preview' : 'Show preview'}
                    </Button>
                  </div>
                  <pre>{draft.body}</pre>
                  {previewDraftId === draft.id && (
                    <iframe
                      title={`CRM offer ${draft.id}`}
                      className="booking-offer-iframe"
                      sandbox=""
                      srcDoc={draft.crmOffer.html}
                    />
                  )}
                </div>
              ) : (
                <pre>{draft.body}</pre>
              )}
              <div className="booking-actions">
                <Button onClick={() => void approve(draft.id)} disabled={busy}>
                  Approve+Send
                  {draft.kind === 'crm-offer' ? ' (CRM)' : ''}
                </Button>
                <Button variant="outline" onClick={() => void reject(draft.id)} disabled={busy}>
                  Reject
                </Button>
              </div>
            </article>
          ))
        )}
      </section>

      <section className="booking-section" aria-label="Sent drafts">
        <h2>Sent ({sentDrafts.length})</h2>
        {sent.error ? (
          <p className="booking-empty booking-error">Sent drafts failed to load. {sent.error}</p>
        ) : !sent.data ? (
          <Loading />
        ) : sentDrafts.length === 0 ? (
          <p className="booking-empty">No sent drafts yet. Approve+Send moves items here.</p>
        ) : (
          sentDrafts.slice(0, 12).map((draft) => (
            <article key={draft.id} className="booking-card booking-card-sent">
              <div className="booking-meta">
                <span className="booking-status-chip booking-draft-status is-sent">sent</span>{' '}
                <code className="booking-id">{draft.id}</code> · {draft.to} · {draft.subject}
                {draft.sentAt ? ` · ${formatWhen(draft.sentAt)}` : ''}
              </div>
              <pre>{draft.body.slice(0, 600)}</pre>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
