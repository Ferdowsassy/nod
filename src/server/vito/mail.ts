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
import { extractReadableEmailText, formatCustomerWroteText } from './mime-text.ts';
import { formatMoney, searchFleet, type FleetSearchResult, type FleetYacht } from './nausys.ts';
import {
  draftCustomerReplyWithModel,
  fallbackCustomerReply,
  type DraftFacts,
} from './reply-guidance.ts';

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
  if (Buffer.isBuffer(source)) {
    const raw = source.toString('utf8').slice(0, 120_000);
    return extractReadableEmailText(raw).slice(0, 8000) || raw.slice(0, 8000);
  }
  if (typeof source.text === 'string' && source.text.trim()) {
    return extractReadableEmailText(source.text).slice(0, 8000) || source.text.slice(0, 8000);
  }
  if (typeof source.html === 'string' && source.html.trim()) {
    return extractReadableEmailText(source.html).slice(0, 8000);
  }
  return '';
}

function textFromBodyParts(parts: Map<string, Buffer> | undefined) {
  if (!parts) return '';
  for (const key of ['TEXT', '1.1', '1', '0']) {
    const buf = parts.get(key);
    if (!buf) continue;
    const extracted = extractReadableEmailText(buf.toString('utf8'));
    if (extracted && !/^Return-Path:|^Received:/m.test(extracted)) return extracted.slice(0, 8000);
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

function expandYear(year: number) {
  if (year >= 100) return year;
  return year >= 70 ? 1900 + year : 2000 + year;
}

function isoFromParts(day: number, month: number, year: number): string | null {
  const fullYear = expandYear(year);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${fullYear}-${pad2(month)}-${pad2(day)}`;
}

/** Customer reply above quoted history (for skipper/crew intent). */
export function customerReplyPortion(text: string) {
  const raw = String(text || '').replace(/\r\n/g, '\n');
  const cut = raw.search(
    /\n(?:On .+? wrote:|Am .+? geschrieben:|From:\s|Sent:\s|-----Original Message-----|________________________________|Von:\s)/i,
  );
  return (cut >= 0 ? raw.slice(0, cut) : raw).trim();
}

function parseEuroDateRange(text: string): { start: string; end: string } | null {
  // 11.09.2027 - 18.09.2027  |  11.09.2027–18.09.2027  |  11.09. to 18.09.2027
  const full = text.match(
    /\b(\d{1,2})\.(\d{1,2})\.(\d{2,4})\s*(?:[-–]|to|bis)\s*(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/i,
  );
  if (full) {
    const start = isoFromParts(Number(full[1]), Number(full[2]), Number(full[3]));
    const end = isoFromParts(Number(full[4]), Number(full[5]), Number(full[6]));
    if (start && end) return { start, end };
  }
  // 11.-18.09.27  |  05.-12.06.2026  |  11.-18.09.2027
  const compact = text.match(/\b(\d{1,2})\.-(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/);
  if (compact) {
    const start = isoFromParts(Number(compact[1]), Number(compact[3]), Number(compact[4]));
    const end = isoFromParts(Number(compact[2]), Number(compact[3]), Number(compact[4]));
    if (start && end) return { start, end };
  }
  // From 11.09. to 18.09.2027 (year only on end).
  const partial = text.match(
    /\b(?:from|vom)?\s*(\d{1,2})\.(\d{1,2})\.?\s*(?:[-–]|to|bis)\s*(\d{1,2})\.(\d{1,2})\.(\d{2,4})\b/i,
  );
  if (partial) {
    const year = Number(partial[5]);
    const start = isoFromParts(Number(partial[1]), Number(partial[2]), year);
    const end = isoFromParts(Number(partial[3]), Number(partial[4]), year);
    if (start && end) return { start, end };
  }
  return null;
}

function parseIsoDate(text: string): string | null {
  const euro = parseEuroDateRange(text);
  if (euro) return euro.start;

  // 5 to 12 June 2027 — before single-day named matches so "12 June" is not taken as start.
  const fromToNamed = text.match(
    /\b(?:from\s+)?(\d{1,2})\s+(?:to|bis|-|–)\s+(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/i,
  );
  if (fromToNamed) {
    const month = MONTHS[fromToNamed[3].toLowerCase()];
    const day = Number(fromToNamed[1]);
    const year = Number(fromToNamed[4]);
    if (month && day >= 1 && day <= 31) return `${year}-${pad2(month)}-${pad2(day)}`;
  }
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
  const dotted = text.match(/\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/);
  if (dotted) {
    return isoFromParts(Number(dotted[1]), Number(dotted[2]), Number(dotted[3]));
  }
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  return iso ? iso[0] : null;
}

function parseEndDate(text: string, start: string | null): string | null {
  const euro = parseEuroDateRange(text);
  if (euro) return euro.end;

  const fromToNamed = text.match(
    /\b(?:from\s+)?(\d{1,2})\s+(?:to|bis|-|–)\s+(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{4})\b/i,
  );
  if (fromToNamed) {
    const month = MONTHS[fromToNamed[3].toLowerCase()];
    const endDay = Number(fromToNamed[2]);
    const year = Number(fromToNamed[4]);
    if (month && endDay >= 1 && endDay <= 31) return `${year}-${pad2(month)}-${pad2(endDay)}`;
  }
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

function detectExtras(text: string) {
  const reply = customerReplyPortion(text);
  const source = reply || text;
  const skipperDenied = /\bskipper\s*requested\s*:\s*(nein|no|false|0)\b/i.test(source);
  const skipper =
    !skipperDenied &&
    /\b(with\s+skipper|incl(?:uding|\.)?\s+skipper|need(?:s)?\s+a?\s*skipper|skipper\s+requested\s*:\s*(ja|yes|true|1)|skipper!!!?|want(?:s)?\s+a?\s*skipper)\b/i.test(
      source,
    );
  const hostess = /\bhostess\b/i.test(source);
  const crew = /\b(?:crew|skipper|hostess)\b/i.test(source) && (skipper || hostess);
  return { skipper, hostess, crew: crew || skipper || hostess };
}

function extractYachtName(text: string) {
  // Prefer explicit charter/book phrasing over bare subject yacht names.
  const known =
    text.match(
      /\b(?:book|reserv(?:e|ing)?|charter(?:ing)?)\s+([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\b(?:\s+from|\s+for|\s+for\s+one|\s*$)/i,
    ) ||
    text.match(
      /\b(?:Charter Offer|offer for|Buchungsanfrage|Booking Request)\s*:?\s*([A-Za-z][A-Za-z0-9 .'-]{1,40}?)\s*(?:\(|$|-|–)/i,
    ) ||
    text.match(/\bYacht:\s*([^\n<]+)/i) ||
    text.match(
      /\b(Helen Rose|Yolo|Follow the Sun|Contessa di Mare|Isla Bonita|Panda(?:\s*II)?|Manta Maris|Aruna di Mare|Atlantic|Lagoon\s*\d+|Bavaria\s*[A-Z0-9]+|Bali\s*\d+|Oceanis\s*[\d.]+|Sun Odyssey\s*[\d.]+)\b/i,
    ) ||
    text.match(/\b([A-Z][A-Za-z0-9 .'-]{2,40})\s*\(([^)]*\d{4}[^)]*)\)/);
  if (!known) return '';
  return (known[1] || '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[–-]\s*Lagoon.*$/i, '')
    .replace(/[.,;:!?]+$/, '')
    .trim();
}

export function extractCharterHints(text: string) {
  const yacht = extractYachtName(text);
  const start = parseIsoDate(text);
  const end = parseEndDate(text, start);
  const guests = text.match(
    /\b(\d{1,2})(?:\s*[-–]\s*\d{1,2})?\s*(?:guests?|pax|people|persons?|Personen)\b/i,
  );
  const extras = detectExtras(text);
  const periodLabel =
    start && end
      ? `${start} → ${end}`
      : text.match(
          /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:\s*[-–]\s*\d{1,2})?,?\s*\d{4}\b/i,
        )?.[0] ||
        text.match(/\b\d{1,2}\.-\d{1,2}\.\d{1,2}\.\d{2,4}\b/)?.[0] ||
        text.match(/\b\d{1,2}\.\d{1,2}\.\d{2,4}\s*[-–]\s*\d{1,2}\.\d{1,2}\.\d{2,4}\b/)?.[0] ||
        '';
  return {
    yacht,
    start,
    end,
    period: periodLabel,
    guests: guests ? guests[1] : '',
    skipper: extras.skipper,
    hostess: extras.hostess,
    crew: extras.crew,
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
  return lines;
}

export async function composeCharterAutoDraft(message: VitoInbound) {
  // Deterministic facts: decode quote, inherit yacht/dates from subject+body, live NauSYS lookup.
  const quote = formatCustomerWroteText(message.body || '', 1200);
  const parseText = `${message.subject}\n${extractReadableEmailText(message.body || '')}`;
  const hints = extractCharterHints(parseText);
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
        'Yacht name and preferred charter dates are still unclear from the message; live availability was not checked yet.',
      ];

  const facts: DraftFacts = {
    customerName: greetingName,
    subject,
    customerText: quote || customerReplyPortion(parseText) || '(empty body)',
    yacht: yacht?.name || hints.yacht || '',
    start: hints.start || '',
    end: hints.end || '',
    guests: hints.guests || '',
    skipper: Boolean(hints.skipper),
    hostess: Boolean(hints.hostess),
    findings,
    liveSource: result?.source || '',
    live: Boolean(result?.live),
  };

  // Model writes the customer-facing reply from facts + few-shot guidance; fallback stays factual only.
  const customerFacing = (await draftCustomerReplyWithModel(facts)) || fallbackCustomerReply(facts);

  const operator = result
    ? `source=${result.source}; live=${result.live}; yacht=${yacht?.name || 'not found'}; period=${hints.start || '?'}→${hints.end || '?'}; skipper=${hints.skipper ? 'yes' : 'no'}; checked=${result.checked}${result.note ? `; note=${result.note}` : ''}${result.live_error ? `; live_error=${result.live_error}` : ''}`
    : 'no lookup run (missing yacht/dates)';

  const body = [
    customerFacing.trim(),
    '',
    '---',
    'Customer wrote:',
    quote || '(empty body)',
    '',
    '---',
    'Desk lookup (operator):',
    operator,
  ].join('\n');

  return {
    subject,
    body,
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
