import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { flag } from './env.ts';
import {
  findStagedAutoDraftForThread,
  stageDraft,
  updateStagedDraft,
  type VitoDraft,
  type VitoInbound,
} from './drafts.ts';
import { formatMoney, searchFleet, type FleetSearchResult, type FleetYacht } from './nausys.ts';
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
  // CRM Offer path: send only through CRM send-offer after human Approve+Send (no Nod free-send).
  if (draft.kind === 'crm-offer') {
    const { crmStatus, sendCrmOffer } = await import('./crm.ts');
    if (!draft.crmOffer?.html) {
      throw new Error('CRM offer draft is missing built HTML.');
    }
    const crm = crmStatus();
    if (crm.sendMode === 'live' && !allowlisted(draft.to)) {
      throw new Error('Recipient is not on VITO_MAIL_ALLOWLIST (required for live CRM send).');
    }
    return sendCrmOffer({
      folder: draft.crmOffer.folder,
      customerId: draft.crmOffer.customerId,
      receiverMail: draft.to,
      subject: draft.subject,
      html: draft.crmOffer.html,
    });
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

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function addDaysIso(iso: string, days: number) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function parseIsoDate(text: string): string | null {
  const named = text.match(
    /\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/i,
  );
  if (named) {
    const day = Number(named[1]);
    const month = MONTHS[named[2].toLowerCase()];
    const year = Number(named[3]);
    if (month && day >= 1 && day <= 31) return `${year}-${pad2(month)}-${pad2(day)}`;
  }
  const namedRange = text.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?,?\s+(\d{4})\b/i,
  );
  if (namedRange) {
    const month = MONTHS[namedRange[1].toLowerCase()];
    const day = Number(namedRange[2]);
    const year = Number(namedRange[4]);
    if (month && day >= 1 && day <= 31) return `${year}-${pad2(month)}-${pad2(day)}`;
  }
  const dotted = text.match(/\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b/);
  if (dotted) {
    const day = Number(dotted[1]);
    const month = Number(dotted[2]);
    const year = Number(dotted[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${pad2(month)}-${pad2(day)}`;
    }
  }
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return iso ? iso[0] : null;
}

function parseEndDate(text: string, start: string | null): string | null {
  const range = text.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})\s*[-–]\s*(\d{1,2}),?\s+(\d{4})\b/i,
  );
  if (range) {
    const month = MONTHS[range[1].toLowerCase()];
    const endDay = Number(range[3]);
    const year = Number(range[4]);
    if (month && endDay >= 1 && endDay <= 31) return `${year}-${pad2(month)}-${pad2(endDay)}`;
  }
  if (start) return addDaysIso(start, 7);
  return null;
}

export function extractCharterHints(text: string) {
  const known =
    text.match(
      /\b(Helen Rose|Yolo|Lagoon\s*\d+|Bavaria\s*[A-Z0-9]+|Bali\s*\d+|Sun Odyssey\s*[\d.]+)\b/i,
    ) ||
    text.match(
      /\b(?:book|reserv(?:e|ing)?|charter)\s+([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\b(?:\s+from|\s+for|\s*$)/i,
    ) ||
    text.match(/\b([A-Z][A-Za-z0-9 .'-]{2,40})\s*\(([^)]*\d{4}[^)]*)\)/);
  const yacht = known
    ? (known[1] || '')
        .replace(/\s+/g, ' ')
        .replace(/[.,;:!?]+$/, '')
        .trim()
    : '';
  const start = parseIsoDate(text);
  const end = parseEndDate(text, start);
  const guests = text.match(/\b(\d{1,2})\s*(?:guests?|pax|people|persons?)\b/i);
  const periodLabel =
    start && end
      ? `${start} → ${end}`
      : text.match(
          /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:\s*[-–]\s*\d{1,2})?,?\s*\d{4}\b/i,
        )?.[0] || '';
  return {
    yacht,
    start,
    end,
    period: periodLabel,
    guests: guests ? guests[1] : '',
  };
}

function formatHumanDate(iso: string) {
  const date = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function pickBestYacht(result: FleetSearchResult, query: string): FleetYacht | null {
  const yachts = result.yachts || [];
  if (!yachts.length) return null;
  const q = query.toLowerCase();
  const exact =
    yachts.find((y) => y.name.toLowerCase() === q) ||
    yachts.find((y) => y.name.toLowerCase().startsWith(q)) ||
    yachts.find((y) => y.name.toLowerCase().includes(q));
  return exact || yachts[0];
}

function lookupSummaryLines(
  result: FleetSearchResult,
  yacht: FleetYacht | null,
  hints: ReturnType<typeof extractCharterHints>,
) {
  const lines: string[] = [];
  if (!hints.yacht && !hints.start) {
    lines.push(
      'We could not reliably parse a yacht name and charter dates from your message. Please reply with the yacht name and exact start/end dates (typically Saturday–Saturday).',
    );
    return lines;
  }
  if (!hints.yacht) {
    lines.push(
      `We noted dates${hints.period ? ` (${hints.period})` : ''}, but need the yacht name to check a specific unit.`,
    );
    return lines;
  }
  if (!hints.start || !hints.end) {
    lines.push(
      `We noted interest in ${hints.yacht}, but need a clear charter start (and end) date to check availability.`,
    );
    return lines;
  }
  if (!yacht) {
    lines.push(
      `We checked ${result.source} for “${hints.yacht}” from ${formatHumanDate(hints.start)} to ${formatHumanDate(hints.end)} and did not find a matching yacht in the fleet for that window.`,
    );
    lines.push('Please confirm the yacht spelling or suggest another unit / week.');
    return lines;
  }
  const period = yacht.periods[0];
  const money = period ? formatMoney(period.totalForEntirePeriod, period.currency) : null;
  const list = period ? formatMoney(period.listPrice, period.currency) : null;
  if (period?.status === 'available' && money) {
    lines.push(
      `For ${yacht.name}, ${formatHumanDate(period.start)}–${formatHumanDate(period.end)}: currently showing as available on ${result.source}.`,
    );
    lines.push(`Charter price for that entire period: ${money}${list ? ` (list ${list})` : ''}.`);
  } else if (period?.status === 'available') {
    lines.push(
      `For ${yacht.name}, ${formatHumanDate(period.start)}–${formatHumanDate(period.end)}: currently showing as available on ${result.source}, with price to confirm on the next step.`,
    );
  } else if (period?.status === 'unavailable') {
    lines.push(
      `For ${yacht.name}, ${formatHumanDate(hints.start)}–${formatHumanDate(hints.end)}: not free in that window on ${result.source}.`,
    );
    lines.push('We can suggest nearby weeks or alternative yachts if you want.');
  } else if (period) {
    lines.push(
      `For ${yacht.name}, ${formatHumanDate(period.start)}–${formatHumanDate(period.end)}: status “${period.status}” on ${result.source}${money ? `, indicative ${money}` : ''}.`,
    );
  } else {
    lines.push(
      `We found ${yacht.name} in the fleet (${result.source}) but need an exact charter week to quote live availability and price.`,
    );
  }
  lines.push(
    'Nothing is reserved or optioned until you confirm and we Approve+Send a booking reply from Booking.',
  );
  return lines;
}

export async function composeCharterAutoDraft(message: VitoInbound) {
  const readable = readableBodyPreview(message.body || '', 1200);
  const hints = extractCharterHints(`${message.subject}\n${readable}`);
  const greetingName = (message.fromName || '').split(/\s+/)[0] || '';
  const subject = message.subject.toLowerCase().startsWith('re:')
    ? message.subject
    : `Re: ${message.subject}`;

  let result: FleetSearchResult | null = null;
  let yacht: FleetYacht | null = null;
  if (hints.yacht || (hints.start && hints.end)) {
    result = await searchFleet(hints.yacht || '', hints.start || '', hints.end || '');
    yacht = hints.yacht ? pickBestYacht(result, hints.yacht) : result.yachts[0] || null;
  }

  const findings = result
    ? lookupSummaryLines(result, yacht, hints)
    : [
        'We have your charter enquiry. Please send the yacht name and preferred dates so we can check live availability.',
      ];

  const lines = [
    `Hello${greetingName ? ` ${greetingName}` : ''},`,
    '',
    'Thank you for writing to Vito Nautika.',
    ...findings,
    hints.guests ? `Noted party size: ${hints.guests}.` : '',
    '',
    'Next step: reply with any changes (crew/skipper, berth needs, another week). Once you confirm, we will prepare the official offer path.',
    '',
    'Best regards,',
    'Vito Nautika booking desk',
    '',
    '---',
    'Customer wrote:',
    readable || '(empty body)',
    '',
    '---',
    'Desk lookup (operator):',
    result
      ? `source=${result.source}; live=${result.live}; yacht=${yacht?.name || 'not found'}; period=${hints.start || '?'}→${hints.end || '?'}; checked=${result.checked}${result.note ? `; note=${result.note}` : ''}${result.live_error ? `; live_error=${result.live_error}` : ''}`
      : 'no lookup run (missing yacht/dates)',
  ].filter((line, index, all) => !(line === '' && all[index - 1] === ''));

  return {
    subject,
    body: lines.join('\n'),
    hints,
    result,
    yacht,
  };
}

export async function maybeAutoDraft(
  inbound: VitoInbound[],
  options?: { replaceStaged?: boolean },
) {
  if (!flag('VITO_AUTO_DRAFT', true)) return [];
  const created: VitoDraft[] = [];
  for (const message of inbound) {
    if (!message.from || !message.subject) continue;
    const composed = await composeCharterAutoDraft(message);
    const existing = findStagedAutoDraftForThread(message.id);
    if (existing && options?.replaceStaged) {
      created.push(
        updateStagedDraft(existing.id, {
          subject: composed.subject,
          body: composed.body,
          source: 'auto-draft',
        }),
      );
      continue;
    }
    if (existing) continue;
    created.push(
      stageDraft({
        to: message.from,
        subject: composed.subject,
        body: composed.body,
        threadId: message.id,
        inReplyTo: message.id,
        source: 'auto-draft',
      }),
    );
  }
  return created;
}
