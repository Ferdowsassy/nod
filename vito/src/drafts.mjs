import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './env.mjs';

function storePath() {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true });
  return join(dir, 'drafts.json');
}

function readStore() {
  const path = storePath();
  if (!existsSync(path)) return { drafts: [], inbound: [] };
  return JSON.parse(readFileSync(path, 'utf8'));
}

function writeStore(store) {
  writeFileSync(storePath(), JSON.stringify(store, null, 2));
}

export function listDrafts(status) {
  const { drafts } = readStore();
  return status ? drafts.filter((d) => d.status === status) : drafts;
}

export function getDraft(id) {
  return listDrafts().find((d) => d.id === id) || null;
}

export function stageDraft({ to, subject, body, threadId, inReplyTo, source }) {
  const store = readStore();
  const draft = {
    id: randomUUID(),
    status: 'staged',
    to: String(to || '').trim(),
    subject: String(subject || '').trim(),
    body: String(body || ''),
    threadId: threadId || null,
    inReplyTo: inReplyTo || null,
    source: source || 'operator',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sentAt: null,
    messageId: null,
  };
  if (!draft.to) throw new Error('Draft needs a recipient.');
  if (!draft.subject) throw new Error('Draft needs a subject.');
  store.drafts.unshift(draft);
  writeStore(store);
  return draft;
}

export function rejectDraft(id) {
  const store = readStore();
  const draft = store.drafts.find((d) => d.id === id);
  if (!draft) throw new Error('Draft not found.');
  if (draft.status !== 'staged') throw new Error(`Draft is ${draft.status}, not staged.`);
  draft.status = 'rejected';
  draft.updatedAt = new Date().toISOString();
  writeStore(store);
  return draft;
}

export function markSent(id, messageId) {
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

export function upsertInbound(messages) {
  const store = readStore();
  const byId = new Map(store.inbound.map((m) => [m.id, m]));
  let added = 0;
  for (const message of messages) {
    if (!message?.id) continue;
    if (!byId.has(message.id)) {
      added += 1;
      byId.set(message.id, message);
    } else {
      byId.set(message.id, { ...byId.get(message.id), ...message });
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
