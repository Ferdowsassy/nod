import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { flag } from './env.ts';
import { stageDraft, type VitoDraft, type VitoInbound } from './drafts.ts';
import { readableBodyPreview } from './threads.ts';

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

function decodeQuotedPrintable(value: string) {
  return value
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function extractTextFromRfc822(raw: string) {
  const plain = raw.match(
    /Content-Type:\s*text\/plain[^\n]*\n(?:[\w-]+:[^\n]*\n)*\r?\n([\s\S]*?)(?=\r?\n--|\r?\nContent-Type:|$)/i,
  );
  if (plain?.[1]) return decodeQuotedPrintable(plain[1]).trim();
  const html = raw.match(
    /Content-Type:\s*text\/html[^\n]*\n(?:[\w-]+:[^\n]*\n)*\r?\n([\s\S]*?)(?=\r?\n--|\r?\nContent-Type:|$)/i,
  );
  if (html?.[1]) {
    return decodeQuotedPrintable(html[1])
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

function textFromSource(source: { text?: string; html?: string } | Buffer | false | undefined) {
  if (!source || typeof source === 'boolean') return '';
  if (Buffer.isBuffer(source)) {
    const raw = source.toString('utf8').slice(0, 120_000);
    return extractTextFromRfc822(raw) || raw.slice(0, 8000);
  }
  if (typeof source.text === 'string' && source.text.trim()) return source.text;
  if (typeof source.html === 'string' && source.html.trim()) {
    return source.html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return '';
}

function textFromBodyParts(parts: Map<string, Buffer> | undefined) {
  if (!parts) return '';
  for (const key of ['TEXT', '1.1', '1', '0']) {
    const buf = parts.get(key);
    if (!buf) continue;
    const raw = buf.toString('utf8');
    const extracted = extractTextFromRfc822(raw);
    if (extracted) return extracted;
    const cleaned = decodeQuotedPrintable(raw)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned && !/^Return-Path:|^Received:/m.test(cleaned)) return cleaned.slice(0, 8000);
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
        bodyParts: ['TEXT', '1.1', '1'],
      })) {
        const from = msg.envelope?.from?.[0];
        const to = msg.envelope?.to?.[0];
        const id = (msg.envelope?.messageId || '').replace(/^<|>$/g, '') || `uid-${msg.uid}`;
        const body =
          textFromBodyParts(msg.bodyParts) ||
          textFromSource(msg.source as { text?: string; html?: string } | Buffer);
        messages.push({
          id,
          uid: msg.uid,
          date: msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : null,
          subject: msg.envelope?.subject || '(no subject)',
          from: from?.address || '',
          fromName: from?.name || '',
          to: to?.address || '',
          inReplyTo: (msg.envelope?.inReplyTo || '').replace(/^<|>$/g, '') || null,
          body,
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

function extractCharterHints(text: string) {
  const yacht = text.match(
    /\b([A-Z][A-Za-z0-9 .'-]{2,40})\s*\(([^)]*\d{4}[^)]*)\)|\b(Helen Rose|Lagoon\s*\d+|Bavaria\s*[A-Z0-9]+|Bali\s*\d+|Sun Odyssey\s*[\d.]+)\b/i,
  );
  const dates =
    text.match(
      /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:\s*[-–]\s*\d{1,2})?,?\s*\d{4}\b/i,
    ) || text.match(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/);
  const guests = text.match(/\b(\d{1,2})\s*(?:guests?|pax|people|persons?)\b/i);
  return {
    yacht: yacht ? (yacht[1] || yacht[3] || '').trim() : '',
    period: dates ? dates[0] : '',
    guests: guests ? guests[1] : '',
  };
}

export function composeCharterAutoDraft(message: VitoInbound) {
  const readable = readableBodyPreview(message.body || '', 1200);
  const hints = extractCharterHints(`${message.subject}\n${readable}`);
  const greetingName = (message.fromName || '').split(/\s+/)[0] || '';
  const subject = message.subject.toLowerCase().startsWith('re:')
    ? message.subject
    : `Re: ${message.subject}`;
  const lines = [
    `Hello${greetingName ? ` ${greetingName}` : ''},`,
    '',
    'Thank you for writing to Vito Nautika.',
    hints.yacht || hints.period
      ? `We have your enquiry${hints.yacht ? ` for ${hints.yacht}` : ''}${hints.period ? ` (${hints.period})` : ''} and are checking live charter availability and options for you.`
      : 'We have your charter enquiry and are checking live availability and options for you.',
    hints.guests ? `Noted party size: ${hints.guests}.` : '',
    '',
    'We will come back shortly with availability, a clear price path, and the next booking steps. Nothing is reserved until you confirm.',
    '',
    'Best regards,',
    'Vito Nautika booking desk',
    '',
    '---',
    'Customer wrote:',
    readable || '(empty body)',
  ].filter((line, index, all) => !(line === '' && all[index - 1] === ''));
  return { subject, body: lines.join('\n') };
}

export function maybeAutoDraft(inbound: VitoInbound[]) {
  if (!flag('VITO_AUTO_DRAFT', true)) return [];
  const created = [];
  for (const message of inbound) {
    if (!message.from || !message.subject) continue;
    const draft = composeCharterAutoDraft(message);
    created.push(
      stageDraft({
        to: message.from,
        subject: draft.subject,
        body: draft.body,
        threadId: message.id,
        inReplyTo: message.id,
        source: 'auto-draft',
      }),
    );
  }
  return created;
}
