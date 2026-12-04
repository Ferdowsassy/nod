import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vitoDataDir } from './env.ts';

export type VitoCrmOfferMeta = {
  folder: string;
  customerId: number;
  boatId: string;
  boatName: string;
  lang: 'de' | 'en';
  offerNumber: string;
  html: string;
};

export type VitoDraft = {
  id: string;
  status: 'staged' | 'sent' | 'rejected';
  to: string;
  subject: string;
  body: string;
  threadId: string | null;
  inReplyTo: string | null;
  source: string;
  /** Default mail reply; crm-offer sends via CRM send-offer after Approve+Send. */
  kind?: 'mail' | 'crm-offer';
  crmOffer?: VitoCrmOfferMeta | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  messageId: string | null;
};

export type VitoInbound = {
  id: string;
  uid?: number;
  date: string | null;
  subject: string;
  from: string;
  fromName: string;
  to: string;
  inReplyTo: string | null;
  body: string;
};

type Store = { drafts: VitoDraft[]; inbound: VitoInbound[] };

function storePath() {
  const dir = vitoDataDir();
  mkdirSync(dir, { recursive: true });
  return join(dir, 'drafts.json');
}

function readStore(): Store {
  const path = storePath();
  if (!existsSync(path)) return { drafts: [], inbound: [] };
  return JSON.parse(readFileSync(path, 'utf8')) as Store;
}

function writeStore(store: Store) {
  writeFileSync(storePath(), JSON.stringify(store, null, 2));
}

export function listDrafts(status?: string) {
  const { drafts } = readStore();
  return status ? drafts.filter((d) => d.status === status) : drafts;
}

export function getDraft(id: string) {
  return listDrafts().find((d) => d.id === id) || null;
}

export function stageDraft(input: {
  to: string;
  subject: string;
  body: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  source?: string;
  kind?: 'mail' | 'crm-offer';
  crmOffer?: VitoCrmOfferMeta | null;
}) {
  const store = readStore();
  const kind = input.kind || (input.crmOffer ? 'crm-offer' : 'mail');
  const draft: VitoDraft = {
    id: randomUUID(),
    status: 'staged',
    to: String(input.to || '').trim(),
    subject: String(input.subject || '').trim(),
    body: String(input.body || ''),
    threadId: input.threadId || null,
    inReplyTo: input.inReplyTo || null,
    source: input.source || 'operator',
    kind,
    crmOffer: kind === 'crm-offer' ? input.crmOffer || null : null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sentAt: null,
    messageId: null,
  };
  if (!draft.to) throw new Error('Draft needs a recipient.');
  if (!draft.subject) throw new Error('Draft needs a subject.');
  if (draft.kind === 'crm-offer' && !draft.crmOffer?.html) {
    throw new Error('CRM offer draft needs built HTML from CRM.');
  }
  store.drafts.unshift(draft);
  writeStore(store);
  return draft;
}

export function rejectDraft(id: string) {
  const store = readStore();
  const draft = store.drafts.find((d) => d.id === id);
  if (!draft) throw new Error('Draft not found.');
  if (draft.status !== 'staged') throw new Error(`Draft is ${draft.status}, not staged.`);
  draft.status = 'rejected';
  draft.updatedAt = new Date().toISOString();
  writeStore(store);
  return draft;
}

/** Replace body/subject of a staged draft in place (used to upgrade auto-drafts after lookup). */
export function updateStagedDraft(
  id: string,
  patch: { subject?: string; body?: string; source?: string },
) {
  const store = readStore();
  const draft = store.drafts.find((d) => d.id === id);
  if (!draft) throw new Error('Draft not found.');
  if (draft.status !== 'staged') throw new Error(`Draft is ${draft.status}, not staged.`);
  if (patch.subject != null) draft.subject = String(patch.subject).trim();
  if (patch.body != null) draft.body = String(patch.body);
  if (patch.source != null) draft.source = String(patch.source);
  draft.updatedAt = new Date().toISOString();
  writeStore(store);
  return draft;
}

export function findStagedAutoDraftForThread(threadId: string) {
  return (
    listDrafts('staged').find((d) => d.source === 'auto-draft' && d.threadId === threadId) || null
  );
}

export function markSent(id: string, messageId: string) {
  const store = readStore();
  const draft = store.drafts.find((d) => d.id === id);
  if (!draft) throw new Error('Draft not found.');
  if (draft.status !== 'staged') throw new Error(`Draft is ${draft.status}, not staged.`);
  draft.status = 'sent';
  draft.sentAt = new Date().toISOString();
  draft.updatedAt = draft.sentAt;
  draft.messageId = messageId || `local-${id}`;
  writeStore(store);
  return draft;
}

export function upsertInbound(messages: VitoInbound[]) {
  const store = readStore();
  const byId = new Map(store.inbound.map((m) => [m.id, m]));
  let added = 0;
  for (const message of messages) {
    if (!message?.id) continue;
    if (!byId.has(message.id)) {
      added += 1;
      byId.set(message.id, message);
    } else {
      byId.set(message.id, { ...byId.get(message.id)!, ...message });
    }
  }
  store.inbound = [...byId.values()].sort((a, b) =>
    String(b.date || '').localeCompare(String(a.date || '')),
  );
  writeStore(store);
  return { count: store.inbound.length, added };
}

export function listInbound(limit = 50) {
  return readStore().inbound.slice(0, limit);
}
