/** Decode inbound MIME/RFC822 bodies into readable plain text for desk drafts. */

function decodeQuotedPrintable(value: string) {
  return (
    value
      .replace(/=\r?\n/g, '')
      // Soft breaks that were collapsed to "= " before decode (newline → space).
      .replace(/=\s*\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      )
  );
}

function normalizeReadableText(value: string, collapseNewlines = false) {
  // Always undo soft breaks before any whitespace collapse so "=\\n" never becomes "= ".
  const cleaned = decodeQuotedPrintable(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Drop MIME residue lines that sometimes leak into body dumps.
    .replace(/--_?[A-Za-z0-9._=-]+/g, ' ')
    .replace(/Content-(?:Type|Transfer-Encoding):[^\n]*/gi, ' ');

  if (collapseNewlines) {
    return cleaned.replace(/\s+/g, ' ').trim();
  }

  return cleaned
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Display cleanup for already-mangled quotes where soft breaks became "= ". */
function stripCollapsedSoftBreakCrumbs(value: string) {
  return value.replace(/=\s+(?=\S)/g, '');
}

function normalizeCharset(charset: string | undefined) {
  const name = String(charset || 'utf-8')
    .trim()
    .toLowerCase()
    .replace(/^["']|["']$/g, '');
  if (!name || name === 'utf8') return 'utf-8';
  if (name === 'us-ascii' || name === 'ascii') return 'utf-8';
  return name;
}

function decodeBytes(bytes: Buffer, charset?: string) {
  try {
    return bytes.toString(normalizeCharset(charset) as BufferEncoding);
  } catch {
    return bytes.toString('utf8');
  }
}

function decodeTransferEncoding(body: string, encoding: string | undefined, charset?: string) {
  const enc = String(encoding || '7bit')
    .trim()
    .toLowerCase();
  const cleaned = body.replace(/\r\n/g, '\n').trim();
  if (enc === 'base64') {
    const compact = cleaned.replace(/\s+/g, '');
    if (!compact) return '';
    try {
      return decodeBytes(Buffer.from(compact, 'base64'), charset);
    } catch {
      return cleaned;
    }
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(cleaned);
  }
  return cleaned;
}

function stripHtml(html: string) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function parseHeaders(block: string) {
  const unfolded = block.replace(/\r\n[ \t]/g, ' ').replace(/\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const match = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    headers.set(match[1].toLowerCase(), match[2].trim());
  }
  return headers;
}

function contentTypeInfo(value: string | undefined) {
  const raw = String(value || '');
  const type = (raw.split(';')[0] || '').trim().toLowerCase();
  const charset = raw.match(/charset\s*=\s*"?([^";\s]+)"?/i)?.[1];
  const boundary = raw.match(/boundary\s*=\s*"?([^";]+)"?/i)?.[1];
  return { type, charset, boundary };
}

function looksLikeBase64Payload(value: string) {
  const compact = value.replace(/\s+/g, '');
  if (compact.length < 16 || compact.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return false;
  // Prefer payloads that decode to printable text.
  try {
    const decoded = Buffer.from(compact, 'base64').toString('utf8');
    if (!decoded.trim()) return false;
    const printable = decoded.replace(/[\x09\x0a\x0d\x20-\x7e]/g, '');
    return printable.length / decoded.length < 0.1;
  } catch {
    return false;
  }
}

type MimePart = { headers: Map<string, string>; body: string };

function splitMultipart(raw: string, boundary: string): MimePart[] {
  const marker = `--${boundary}`;
  const chunks = raw.split(marker).slice(1);
  const parts: MimePart[] = [];
  for (const chunk of chunks) {
    if (chunk.trim() === '--' || chunk.startsWith('--')) break;
    const normalized = chunk.replace(/^\r?\n/, '');
    const splitAt = normalized.search(/\r?\n\r?\n/);
    if (splitAt < 0) continue;
    const headerBlock = normalized.slice(0, splitAt);
    const body = normalized
      .slice(splitAt)
      .replace(/^\r?\n\r?\n/, '')
      .replace(/\r?\n$/, '');
    parts.push({ headers: parseHeaders(headerBlock), body });
  }
  return parts;
}

function decodePartBody(part: MimePart) {
  const { type, charset } = contentTypeInfo(part.headers.get('content-type'));
  const encoding = part.headers.get('content-transfer-encoding');
  const decoded = decodeTransferEncoding(part.body, encoding, charset);
  if (type === 'text/html') return stripHtml(decoded);
  return decoded.trim();
}

function extractFromParts(parts: MimePart[]): string {
  let htmlFallback = '';
  for (const part of parts) {
    const { type, boundary } = contentTypeInfo(part.headers.get('content-type'));
    if (type.startsWith('multipart/') && boundary) {
      const nested = extractFromParts(splitMultipart(part.body, boundary));
      if (nested) return nested;
      continue;
    }
    if (type === 'text/plain') {
      const text = decodePartBody(part);
      if (text) return text;
    }
    if (type === 'text/html' && !htmlFallback) {
      htmlFallback = decodePartBody(part);
    }
  }
  return htmlFallback;
}

function extractTopLevelBody(raw: string) {
  const splitAt = raw.search(/\r?\n\r?\n/);
  if (splitAt < 0) return { headers: new Map<string, string>(), body: raw };
  return {
    headers: parseHeaders(raw.slice(0, splitAt)),
    body: raw.slice(splitAt).replace(/^\r?\n\r?\n/, ''),
  };
}

/**
 * Turn a stored IMAP source / MIME body into readable plain text.
 * Handles multipart, base64, and quoted-printable (Outlook-style replies).
 */
export function extractReadableEmailText(raw: string) {
  let text = String(raw || '');
  if (!text.trim()) return '';

  const hasMimeHints =
    /Content-Type:|Content-Transfer-Encoding:|MIME-Version:|^Return-Path:|^Received:|^From:/im.test(
      text,
    );

  if (hasMimeHints) {
    const { headers, body } = extractTopLevelBody(text);
    const { type, charset, boundary } = contentTypeInfo(headers.get('content-type'));
    if (type.startsWith('multipart/') && boundary) {
      const extracted = extractFromParts(splitMultipart(body, boundary));
      if (extracted) return normalizeReadableText(extracted);
    } else if (
      type === 'text/plain' ||
      type === 'text/html' ||
      headers.has('content-transfer-encoding')
    ) {
      const decoded = decodeTransferEncoding(
        body,
        headers.get('content-transfer-encoding'),
        charset,
      );
      const readable = type === 'text/html' ? stripHtml(decoded) : decoded.trim();
      if (readable) return normalizeReadableText(readable);
    } else {
      // Nested part headers without a top-level Content-Type (common in bodyParts dumps).
      const plainMatch = text.match(
        /Content-Type:\s*text\/plain[^\n]*\n(?:[\w-]+:[^\n]*\n|\s[^\n]*\n)*\r?\n([\s\S]*?)(?=\r?\n--[\w"'+=_.-]+|\r?\nContent-Type:|$)/i,
      );
      if (plainMatch) {
        const headerBlock = text.slice(
          text.toLowerCase().indexOf('content-type: text/plain'),
          text.indexOf(plainMatch[1]),
        );
        const partHeaders = parseHeaders(headerBlock);
        const decoded = decodeTransferEncoding(
          plainMatch[1],
          partHeaders.get('content-transfer-encoding'),
          contentTypeInfo(partHeaders.get('content-type')).charset,
        ).trim();
        if (decoded) return normalizeReadableText(decoded);
      }
      const htmlMatch = text.match(
        /Content-Type:\s*text\/html[^\n]*\n(?:[\w-]+:[^\n]*\n|\s[^\n]*\n)*\r?\n([\s\S]*?)(?=\r?\n--[\w"'+=_.-]+|\r?\nContent-Type:|$)/i,
      );
      if (htmlMatch) {
        const headerBlock = text.slice(
          text.toLowerCase().indexOf('content-type: text/html'),
          text.indexOf(htmlMatch[1]),
        );
        const partHeaders = parseHeaders(headerBlock);
        const decoded = stripHtml(
          decodeTransferEncoding(
            htmlMatch[1],
            partHeaders.get('content-transfer-encoding'),
            contentTypeInfo(partHeaders.get('content-type')).charset,
          ),
        );
        if (decoded) return normalizeReadableText(decoded);
      }
    }
  }

  if (looksLikeBase64Payload(text)) {
    try {
      const decoded = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8').trim();
      if (decoded) {
        const readable = /<html|<body|<div|<p[\s>]/i.test(decoded) ? stripHtml(decoded) : decoded;
        return normalizeReadableText(readable);
      }
    } catch {
      // Keep original text when Base64 decoding fails.
    }
  }

  // Even unlabeled bodies may still carry QP soft breaks from SMTP/IMAP dumps.
  return normalizeReadableText(text);
}

/**
 * Customer-wrote quote for staged drafts: decode MIME/QP, keep line breaks,
 * strip "=" soft-break crumbs, and cap length without mashing the reply into one line.
 */
export function formatCustomerWroteText(raw: string, max = 1200) {
  const readable = stripCollapsedSoftBreakCrumbs(
    normalizeReadableText(extractReadableEmailText(raw)),
  ).trim();
  if (readable.length <= max) return readable;
  return `${readable.slice(0, max).trimEnd()}…`;
}

export function readableEmailPreview(raw: string, max = 280) {
  return normalizeReadableText(extractReadableEmailText(raw), true).slice(0, max);
}
