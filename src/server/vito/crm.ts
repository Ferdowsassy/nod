import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadVitoEnv } from './env.ts';

export type CrmBoat = {
  id: string;
  name: string;
  active: boolean;
};

export type CrmBuiltOffer = {
  subject: string;
  html: string;
  bodyFragment: string;
  style: string;
  head: string;
  foot: string;
};

export type CrmOfferInput = {
  customerId: number;
  customerEmail: string;
  customerName: string;
  boatId: string;
  lang: 'de' | 'en';
  text?: string;
  /** Placeholder until NauSYS issues a real number — never written to NauSYS. */
  offerNumber?: string;
  folder?: string;
};

type CookieJar = Map<string, string>;

const OFFER_NUMBER_PLACEHOLDER = 'PENDING-NAUSYS';

function crmBaseUrl() {
  return (process.env.VITO_CRM_BASE_URL || 'http://127.0.0.1:8085').replace(/\/$/, '');
}

function crmSendMode(): 'live' | 'simulate' {
  const raw = (process.env.VITO_CRM_SEND || 'simulate').trim().toLowerCase();
  return raw === 'live' ? 'live' : 'simulate';
}

/** Local test recipient override for CRM offers (From stays bookingtest SMTP). */
export function crmTestTo(): string | null {
  const to = (process.env.VITO_CRM_TEST_TO || '').trim();
  return to || null;
}

export function crmOfferRecipient(preferred: string): string {
  return crmTestTo() || preferred;
}

export function crmStatus() {
  loadVitoEnv();
  const baseUrl = crmBaseUrl();
  const user = (process.env.VITO_CRM_USER || '').trim();
  const configured = Boolean(baseUrl && user && (process.env.VITO_CRM_PASSWORD || '').length > 0);
  return {
    baseUrl,
    configured,
    sendMode: crmSendMode(),
    testTo: crmTestTo(),
    user: user || null,
    offerNumberPlaceholder: OFFER_NUMBER_PLACEHOLDER,
    note: 'CRM Offer-tab path: build-offer (wrapper + yacht + extras) then send-offer. Paste NauSYS option/booking # manually. No NauSYS writes.',
  };
}

function boatsDir() {
  const configured = (process.env.VITO_CRM_BOATS_DIR || '').trim();
  if (configured) return resolve(configured);
  const fallbacks = [
    resolve(process.cwd(), '../crm-vitonautika/uploads-empty/boats'),
    resolve(process.cwd(), '../crm-vitonautika/uploads/boats'),
    '/Users/ferdows/Documents/crm-vitonautika/uploads-empty/boats',
    '/Users/ferdows/Documents/crm-vitonautika/uploads/boats',
  ];
  return fallbacks.find((path) => existsSync(path)) || null;
}

export function listCrmBoats(): CrmBoat[] {
  loadVitoEnv();
  const root = boatsDir();
  if (!root) return [];
  const boats: CrmBoat[] = [];
  for (const name of readdirSync(root)) {
    const indexPath = join(root, name, 'index.json');
    if (!existsSync(indexPath)) continue;
    try {
      const info = JSON.parse(readFileSync(indexPath, 'utf8')) as {
        name?: string;
        active?: boolean;
      };
      if (!info.active) continue;
      boats.push({
        id: name,
        name: String(info.name || name),
        active: true,
      });
    } catch {
      // Skip bad product folders.
    }
  }
  return boats.sort((a, b) => a.name.localeCompare(b.name));
}

function defaultOfferText(lang: 'de' | 'en') {
  const root = boatsDir();
  if (root) {
    const path = join(root, `offer-text-${lang}.txt`);
    if (existsSync(path)) return readFileSync(path, 'utf8').trim();
  }
  return lang === 'de'
    ? 'Im Anschluss findest Du unser Charter-Angebot für die ausgewählte(n) Yacht(en).'
    : 'Please find below our charter offer for the selected yacht(s).';
}

function readSetCookies(headers: Headers): string[] {
  const anyHeaders = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') return anyHeaders.getSetCookie();
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function parseSetCookie(headers: Headers, jar: CookieJar) {
  for (const line of readSetCookies(headers)) {
    const part = line.split(';')[0];
    const i = part.indexOf('=');
    if (i < 1) continue;
    jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
}

function cookieHeader(jar: CookieJar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function crmLogin(): Promise<CookieJar> {
  const user = (process.env.VITO_CRM_USER || '').trim();
  const password = process.env.VITO_CRM_PASSWORD || '';
  if (!user || !password) {
    throw new Error('CRM login missing: set VITO_CRM_USER and VITO_CRM_PASSWORD.');
  }
  const jar: CookieJar = new Map();
  const body = new URLSearchParams({
    username: user,
    password,
    login: '1',
  });
  const response = await fetch(`${crmBaseUrl()}/login.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  });
  parseSetCookie(response.headers, jar);
  // Follow one redirect if present (login 302 → /customers/)
  const location = response.headers.get('location');
  if (location && jar.size) {
    const next = location.startsWith('http') ? location : `${crmBaseUrl()}${location}`;
    const follow = await fetch(next, {
      headers: { Cookie: cookieHeader(jar) },
      redirect: 'manual',
    });
    parseSetCookie(follow.headers, jar);
  }
  if (!jar.size) {
    throw new Error(`CRM login failed (${response.status}).`);
  }
  return jar;
}

async function crmPostForm(
  jar: CookieJar,
  path: string,
  form: URLSearchParams,
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${crmBaseUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: cookieHeader(jar),
    },
    body: form,
    redirect: 'manual',
  });
  parseSetCookie(response.headers, jar);
  return { status: response.status, text: await response.text() };
}

export async function buildCrmOffer(input: CrmOfferInput): Promise<CrmBuiltOffer> {
  loadVitoEnv();
  const lang = input.lang === 'de' ? 'de' : 'en';
  const folder = input.folder || 'boats';
  const offerNumber =
    (input.offerNumber || OFFER_NUMBER_PLACEHOLDER).trim() || OFFER_NUMBER_PLACEHOLDER;
  const text = (input.text || defaultOfferText(lang)).trim();
  const jar = await crmLogin();
  const form = new URLSearchParams();
  form.set('offer[lang]', lang);
  form.append('offer[product][]', input.boatId);
  form.set('offer[number]', offerNumber);
  form.set('offer[receiver]', input.customerName);
  form.set('offer[receiver_mail]', input.customerEmail);
  form.set('offer[text]', text);
  const { status, text: raw } = await crmPostForm(
    jar,
    `/build-offer.php?folder=${encodeURIComponent(folder)}`,
    form,
  );
  if (status >= 400) {
    throw new Error(`CRM build-offer HTTP ${status}: ${raw.slice(0, 240)}`);
  }
  let parsed: {
    subject?: string;
    body?: string;
    head?: string;
    foot?: string;
    style?: string;
    error?: string;
  };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`CRM build-offer returned non-JSON: ${raw.slice(0, 240)}`);
  }
  if (parsed.error || !parsed.body || !parsed.subject) {
    throw new Error(parsed.error || 'CRM build-offer missing body/subject.');
  }
  const head = parsed.head || '';
  const foot = parsed.foot || '';
  const bodyFragment = parsed.body;
  return {
    subject: parsed.subject,
    bodyFragment,
    style: parsed.style || '',
    head,
    foot,
    html: `${head}${bodyFragment}${foot}`,
  };
}

export async function sendCrmOffer(input: {
  folder: string;
  customerId: number;
  receiverMail: string;
  subject: string;
  html: string;
}) {
  loadVitoEnv();
  if (crmSendMode() !== 'live') {
    return {
      ok: true,
      simulated: true,
      reason: 'vito_crm_send_simulate',
      messageId: `crm-simulated-${Date.now()}`,
    };
  }
  const jar = await crmLogin();
  const form = new URLSearchParams();
  form.set('offer[receiver_mail]', crmOfferRecipient(input.receiverMail));
  form.set('offer[subject]', input.subject);
  form.set('offer[body]', input.html);
  const path = `/send-offer.php?folder=${encodeURIComponent(input.folder)}&customer_id=${input.customerId}`;
  const { status, text: raw } = await crmPostForm(jar, path, form);
  let parsed: { success?: boolean; error?: string } = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`CRM send-offer non-JSON (HTTP ${status}): ${raw.slice(0, 240)}`);
  }
  if (!parsed.success) {
    throw new Error(parsed.error || `CRM send-offer failed (HTTP ${status}).`);
  }
  return {
    ok: true,
    simulated: false,
    messageId: `crm-send-${Date.now()}`,
  };
}

export { OFFER_NUMBER_PLACEHOLDER };
