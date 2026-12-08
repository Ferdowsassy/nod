import { listDrafts, listInbound, type VitoDraft, type VitoInbound } from './drafts.ts';
import { readableEmailPreview } from './mime-text.ts';

export type VitoThread = {
  id: string;
  contact: string;
  contactName: string;
  subject: string;
  lastInboundAt: string | null;
  lastInboundPreview: string;
  inboundCount: number;
  drafts: Array<{
    id: string;
    status: VitoDraft['status'];
    source: string;
    createdAt: string;
    sentAt: string | null;
  }>;
  stagedCount: number;
  sentCount: number;
  latestInboundId: string | null;
};

function normSubject(subject: string) {
  return subject
    .replace(/^(re|fw|fwd)\s*:\s*/gi, '')
    .trim()
    .toLowerCase();
}

function threadKey(contact: string, subject: string) {
  return `${contact.trim().toLowerCase()}::${normSubject(subject)}`;
}

/** Prefer readable message text when stored inbound still includes raw MIME / Base64. */
export function readableBodyPreview(raw: string, max = 280) {
  return readableEmailPreview(raw, max);
}

export function listThreads(): VitoThread[] {
  const inbound = listInbound(200);
  const drafts = listDrafts();
  const map = new Map<
    string,
    {
      contact: string;
      contactName: string;
      subject: string;
      messages: VitoInbound[];
      drafts: VitoDraft[];
    }
  >();

  for (const message of inbound) {
    const contact = message.from || 'unknown';
    const key = threadKey(contact, message.subject || '(no subject)');
    const row = map.get(key) || {
      contact,
      contactName: message.fromName || '',
      subject: message.subject || '(no subject)',
      messages: [],
      drafts: [],
    };
    if (!row.contactName && message.fromName) row.contactName = message.fromName;
    if (!normSubject(row.subject).includes(normSubject(message.subject || '')) && message.subject)
      row.subject = message.subject;
    row.messages.push(message);
    map.set(key, row);
  }

  for (const draft of drafts) {
    const contact = draft.to || 'unknown';
    const key = threadKey(contact, draft.subject || '(no subject)');
    const row = map.get(key) || {
      contact,
      contactName: '',
      subject: draft.subject || '(no subject)',
      messages: [],
      drafts: [],
    };
    row.drafts.push(draft);
    map.set(key, row);
  }

  const threads: VitoThread[] = [...map.entries()].map(([id, row]) => {
    const messages = [...row.messages].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || '')),
    );
    const latest = messages[0];
    const linked = [...row.drafts].sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')),
    );
    return {
      id,
      contact: row.contact,
      contactName: row.contactName,
      subject: row.subject.replace(/^(re|fw|fwd)\s*:\s*/i, '') || row.subject,
      lastInboundAt: latest?.date || null,
      lastInboundPreview: readableBodyPreview(latest?.body || '', 280),
      inboundCount: messages.length,
      drafts: linked.map((d) => ({
        id: d.id,
        status: d.status,
        source: d.source,
        createdAt: d.createdAt,
        sentAt: d.sentAt,
      })),
      stagedCount: linked.filter((d) => d.status === 'staged').length,
      sentCount: linked.filter((d) => d.status === 'sent').length,
      latestInboundId: latest?.id || null,
    };
  });

  return threads.sort((a, b) =>
    String(b.lastInboundAt || b.drafts[0]?.createdAt || '').localeCompare(
      String(a.lastInboundAt || a.drafts[0]?.createdAt || ''),
    ),
  );
}
