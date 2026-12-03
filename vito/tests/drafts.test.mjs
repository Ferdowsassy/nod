import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'vito-drafts-'));
process.env.VITO_DATA_DIR = data;

const { stageDraft, listDrafts, rejectDraft, markSent, getDraft } =
  await import('../src/drafts.mjs');
const { sendApproved } = await import('../src/mail.mjs');

test('stage and reject draft without sending', () => {
  const draft = stageDraft({
    to: 'customer@example.com',
    subject: 'Re: Charter week',
    body: 'Draft only',
    source: 'test',
  });
  assert.equal(draft.status, 'staged');
  assert.equal(
    listDrafts('staged').some((d) => d.id === draft.id),
    true,
  );
  rejectDraft(draft.id);
  assert.equal(getDraft(draft.id).status, 'rejected');
});

test('send requires exact Approve+Send confirmation', async () => {
  const draft = stageDraft({
    to: 'customer@example.com',
    subject: 'Re: Hold',
    body: 'Body',
  });
  await assert.rejects(() => sendApproved(draft, { confirm: 'send' }), /Approve\+Send/);
  process.env.VITO_MAIL = '';
  process.env.VITO_MAIL_ALLOWLIST = 'customer@example.com';
  const result = await sendApproved(draft, { confirm: 'Approve+Send' });
  assert.equal(result.simulated, true);
  markSent(draft.id, result.messageId);
  assert.equal(getDraft(draft.id).status, 'sent');
});

test.after(() => {
  rmSync(data, { recursive: true, force: true });
});
