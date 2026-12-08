/**
 * Few-shot style orientation for charter auto-drafts.
 * Examples teach tone and judgment; they are not scripts or hard rules.
 */

export type DraftFacts = {
  customerName: string;
  subject: string;
  customerText: string;
  yacht: string;
  start: string;
  end: string;
  guests: string;
  skipper: boolean;
  hostess: boolean;
  findings: string[];
  liveSource: string;
  live: boolean;
};

/** Anonymized excerpts inspired by real Vito Nautika threads — orientation only. */
export const REPLY_EXAMPLES = `
## Examples of how our team handles these (orientation, not scripts)

Use these as a feel for tone, structure, and what tends to matter. Adapt freely to new situations.
Do not copy them verbatim. Do not treat them as always/never rules.

### Early inquiry (EN)
Customer asked about a week in September for ~7–8 guests, preferred a larger yacht / genoa, mentioned a past charter.
Staff replied warmly by name, thanked them for coming back, answered the boat question in plain language,
pointed at a concrete alternative in the fleet (with a yacht info link when useful), and offered to prepare
an official offer if the size looked right — short paragraphs, human sign-off by first name.

### Offer / option stage (EN)
When yacht + week were clear, staff sent a brief note: please find the offer/option for {yacht}, {dates},
often with an attachment. Validity (“option for a few days”) appeared when holding a boat mattered.
Extras the customer asked for (early check-in, grill, skipper) were acknowledged in the reply rather than ignored.

### Skipper follow-up (EN)
Customer wanted a yacht “with skipper”, asked about bathrooms/cancellation, needed more time.
Staff checked skipper availability, named the skipper when known, extended the option when asked,
and after booking confirmation noted that the skipper had been informed. Prices/availability were not invented.

### Web booking / DE
Inbound named yacht, NauSYS id, period (11.09.2027–18.09.2027), skipper yes/no, and a short note.
Staff answered in the customer’s language (German here), pointed at the attached offer, then confirmed
booking once the customer accepted — still short and personal.
`.trim();

export function buildDraftPrompt(facts: DraftFacts) {
  return [
    'You draft one customer-facing email reply for the Vito Nautika charter booking desk.',
    'The FACTS block is authoritative (parsed from mail + live NauSYS lookup). Do not invent yacht names, dates, availability, or prices beyond it.',
    'Write only the email the customer should receive — greeting through sign-off.',
    'Match the customer’s language when it is clear (EN/DE). Keep warm, concise, personal paragraphs.',
    REPLY_EXAMPLES,
    '',
    'Judgment hints (descriptive, not checklists):',
    '- Good replies usually thank the person, address what they asked, and use the live facts when useful.',
    '- If skipper/hostess/extras already appear in the facts or customer text, reflecting that tends to read better than asking again.',
    '- Official PDF offer / NauSYS option numbers are normally prepared after the desk confirms — mentioning that you can prepare an offer/option is fine when it fits; inventing option IDs, fake attachments, or placeholder staff names is not grounded in the facts.',
    '- Sign as the Vito Nautika booking desk (or a real name only if one is supplied in the facts).',
    '- Operator tooling language (Approve+Send, desk lookup lines, “Customer wrote”) does not belong in the customer email.',
    '',
    'FACTS:',
    JSON.stringify(
      {
        customerName: facts.customerName || null,
        subject: facts.subject,
        yacht: facts.yacht || null,
        start: facts.start || null,
        end: facts.end || null,
        guests: facts.guests || null,
        skipperRequested: facts.skipper,
        hostessRequested: facts.hostess,
        liveLookup: {
          source: facts.liveSource || null,
          live: facts.live,
          findings: facts.findings,
        },
      },
      null,
      2,
    ),
    '',
    'CUSTOMER MESSAGE:',
    facts.customerText || '(empty)',
  ].join('\n');
}

export function fallbackCustomerReply(facts: DraftFacts) {
  const name = facts.customerName ? ` ${facts.customerName}` : '';
  const lines = [`Dear${name},`, '', 'Thank you for your message.', ...facts.findings];
  if (facts.skipper) {
    lines.push(
      'We noted you would like a skipper; that will be treated as an extra on the official offer.',
    );
  } else if (facts.hostess) {
    lines.push(
      'We noted you asked for a hostess; that will be treated as an extra on the official offer.',
    );
  }
  if (facts.guests) lines.push(`Noted party size: ${facts.guests}.`);
  lines.push(
    '',
    'Happy to prepare an official offer/option once you confirm, or to adjust anything that is still open.',
    '',
    'Kind regards,',
    'Vito Nautika booking desk',
  );
  return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n');
}

function llmEndpoint() {
  const base =
    (process.env.OPENAI_COMPATIBLE_BASE_URL || '').replace(/\/$/, '') ||
    (process.env.OLLAMA_URL ? `${process.env.OLLAMA_URL.replace(/\/$/, '')}/v1` : '') ||
    'http://127.0.0.1:11434/v1';
  const model =
    process.env.LLM_MODEL || process.env.OLLAMA_MODEL || process.env.VITO_DRAFT_MODEL || '';
  const key = process.env.OPENAI_COMPATIBLE_API_KEY || 'ollama';
  return { base, model, key };
}

/** Ask the configured compatible model to draft the customer email; null on skip/failure. */
export async function draftCustomerReplyWithModel(facts: DraftFacts): Promise<string | null> {
  if (
    ['0', 'false', 'off', 'no'].includes((process.env.VITO_DRAFT_LLM || '1').trim().toLowerCase())
  ) {
    return null;
  }
  const { base, model, key } = llmEndpoint();
  if (!model) return null;

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Number(process.env.VITO_DRAFT_LLM_TIMEOUT_MS || 45_000),
  );
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content:
              'You are helping the Vito Nautika booking desk draft inbound email replies. Follow the user prompt. Output only the customer email body.',
          },
          { role: 'user', content: buildDraftPrompt(facts) },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = String(data.choices?.[0]?.message?.content || '')
      .replace(/^```(?:email|text|markdown)?\n?/i, '')
      .replace(/\n?```$/i, '')
      .trim();
    if (!text || /Approve\+Send|Customer wrote:|Desk lookup/i.test(text)) return null;
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
