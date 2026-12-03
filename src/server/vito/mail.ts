import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { flag } from './env.ts';
import { stageDraft, type VitoDraft, type VitoInbound } from './drafts.ts';

function mailLive() {
  const mode = (process.env.VITO_MAIL || '').trim().toLowerCase();
  return mode === 'imap' || mode === '1' || mode === 'true' || mode === 'live';
}

function requireMailConfig() {
  const user = process.env.VITO_MAIL_USER || '';
  const password = process.env.VITO_MAIL_PASSWORD || '';
  const address = process.env.VITO_MAIL_ADDRESS || user;
  if (!mailLive()) {
    return { live: false as const, user, address, reason: 'VITO_MAIL is not set to imap' };
  }
  if (!user || !password) {
    return {
      live: false as const,
      user,
      address,
      reason: 'missing VITO_MAIL_USER or VITO_MAIL_PASSWORD',
    };
  }
  return {
    live: true as const,
    user,
    password,
    address,
    imapHost: process.env.VITO_MAIL_IMAP_HOST || 'mail.your-server.de',
    imapPort: Number(process.env.VITO_MAIL_IMAP_PORT || 143),
    smtpHost: process.env.VITO_MAIL_SMTP_HOST || 'mail.your-server.de',
    smtpPort: Number(process.env.VITO_MAIL_SMTP_PORT || 587),
  };
}

function allowlisted(recipient: string) {
  const allowed = (process.env.VITO_MAIL_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!allowed.length) return false;
  return allowed.includes(
    String(recipient || '')
      .trim()
      .toLowerCase(),
  );
}

export function mailStatus() {
  const cfg = requireMailConfig();
  return {
    live: cfg.live,
    configured: Boolean(cfg.user && process.env.VITO_MAIL_PASSWORD),
    address: cfg.address || null,
    imapHost: cfg.imapHost || process.env.VITO_MAIL_IMAP_HOST || null,
    smtpHost: cfg.smtpHost || process.env.VITO_MAIL_SMTP_HOST || null,
    allowlistConfigured: Boolean((process.env.VITO_MAIL_ALLOWLIST || '').trim()),
    reason: 'reason' in cfg ? cfg.reason : null,
  };
}

async function withImap<T>(
  fn: (client: ImapFlow, cfg: ReturnType<typeof requireMailConfig>) => Promise<T>,
) {
  const cfg = requireMailConfig();
  if (!cfg.live) throw new Error(('reason' in cfg && cfg.reason) || 'Mail is not live.');
  const client = new ImapFlow({
    host: cfg.imapHost!,
    port: cfg.imapPort!,
    secure: cfg.imapPort === 993,
    auth: { user: cfg.user, pass: cfg.password! },
    logger: false,
    tls: { rejectUnauthorized: true },
  });
  await client.connect();
  try {
    return await fn(client, cfg);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

function textFromSource(source: { text?: string; html?: string } | Buffer | false | undefined) {
  if (!source || typeof source === 'boolean') return '';
  if (Buffer.isBuffer(source)) return source.toString('utf8').slice(0, 8000);
  if (typeof source.text === 'string' && source.text.trim()) return source.text;
  if (typeof source.html === 'string' && source.html.trim()) {
    return source.html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

export async function syncInbound(limit = 40): Promise<VitoInbound[]> {
  return withImap(async (client) => {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const messages: VitoInbound[] = [];
      const mailbox = client.mailbox as { exists?: number } | false | undefined;
      const exists = mailbox && typeof mailbox === 'object' ? Number(mailbox.exists || 0) : 0;
      const start = Math.max(1, exists - limit + 1);
      for await (const msg of client.fetch(`${start}:*`, {
        envelope: true,
        source: true,
        uid: true,
      })) {
        const from = msg.envelope?.from?.[0];
        const to = msg.envelope?.to?.[0];
        const id = (msg.envelope?.messageId || '').replace(/^<|>$/g, '') || `uid-${msg.uid}`;
        messages.push({
          id,
          uid: msg.uid,
          date: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : null,
          subject: msg.envelope?.subject || '(no subject)',
          from: from?.address || '',
          fromName: from?.name || '',
          to: to?.address || '',
          inReplyTo: (msg.envelope?.inReplyTo || '').replace(/^<|>$/g, '') || null,
          body: textFromSource(msg.source as { text?: string; html?: string } | Buffer),
        });
      }
      return messages.reverse();
    } finally {
      lock.release();
    }
  });
}

export async function sendApproved(draft: VitoDraft, confirm: string) {
  if (confirm !== 'Approve+Send') {
    throw new Error('Send refused: confirm must be exactly "Approve+Send".');
  }
  if (!draft || draft.status !== 'staged') {
    throw new Error('Only staged drafts can be sent.');
  }
  if (!allowlisted(draft.to)) {
    throw new Error('Recipient is not on VITO_MAIL_ALLOWLIST.');
  }
  const cfg = requireMailConfig();
  if (!cfg.live) {
    return {
      ok: true,
      simulated: true,
      reason: ('reason' in cfg && cfg.reason) || 'mail_disabled',
      messageId: `simulated-${draft.id}`,
    };
  }
  const transport = nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpPort === 465,
    auth: { user: cfg.user, pass: cfg.password },
  });
  const info = await transport.sendMail({
    from: cfg.address,
    to: draft.to,
    subject: draft.subject,
    text: draft.body,
    inReplyTo: draft.inReplyTo || undefined,
    headers: {
      'X-Vito-Desk-Key': draft.id,
      'X-Vito-Approve-Send': '1',
    },
  });
  return {
    ok: true,
    simulated: false,
    messageId: info.messageId || `smtp-${draft.id}`,
  };
}

export function maybeAutoDraft(inbound: VitoInbound[]) {
  if (!flag('VITO_AUTO_DRAFT', true)) return [];
  const created = [];
  for (const message of inbound) {
    if (!message.from || !message.subject) continue;
    const subject = message.subject.toLowerCase().startsWith('re:')
      ? message.subject
      : `Re: ${message.subject}`;
    const body = [
      `Hello${message.fromName ? ` ${message.fromName}` : ''},`,
      '',
      'Thank you for your message. We are checking yacht availability and will confirm details shortly.',
      '',
      'Best regards,',
      'Vito Nautika booking desk',
      '',
      '---',
      'Customer wrote:',
      message.body?.slice(0, 1200) || '(empty body)',
    ].join('\n');
    created.push(
      stageDraft({
        to: message.from,
        subject,
        body,
        threadId: message.id,
        inReplyTo: message.id,
        source: 'auto-draft',
      }),
    );
  }
  return created;
}
