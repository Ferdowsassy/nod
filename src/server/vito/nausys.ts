import { flag } from './env.ts';

const HOST = 'ws.nausys.com';
const BASE = '/CBMS-external/rest';
const VERSION = 'v6';
const ALLOWED: Array<[string, RegExp]> = [
  ['catalogue', /^yachts\/\d+$/],
  ['catalogue', /^yacht\/\d+$/],
  ['catalogue', /^yachtModels$/],
  ['yachtReservation', /^freeYachtsSearch$/],
  ['yachtReservation', /^occupancy\/\d+\/\d{4}$/],
];
const BLOCKED = /(create|save|update|delete|cancel|book|confirm|modify|crewlist|invoices|sales)/i;

export function nausysStatus() {
  const missing = ['NAUSYS_USERNAME', 'NAUSYS_PASSWORD', 'NAUSYS_COMPANY_ID'].filter(
    (name) => !process.env[name],
  );
  const enabled = flag('VITO_NAUSYS', false);
  const configured = missing.length === 0;
  return {
    enabled,
    configured,
    live: enabled && configured,
    missing,
    host: HOST,
    mode: 'read-only' as const,
    writes_blocked: true as const,
  };
}

function allow(group: string, endpoint: string) {
  if (BLOCKED.test(`${group}/${endpoint}`)) {
    throw new Error(`Blocked NauSYS path: ${group}/${endpoint}`);
  }
  for (const [allowedGroup, pattern] of ALLOWED) {
    if (group === allowedGroup && pattern.test(endpoint)) return;
  }
  throw new Error(`NauSYS path not allowlisted for read-only access: ${group}/${endpoint}`);
}

async function liveRead(group: string, endpoint: string, body: unknown) {
  allow(group, endpoint);
  const status = nausysStatus();
  if (!status.live) {
    throw new Error('NauSYS live reads are disabled. Set VITO_NAUSYS=live with credentials.');
  }
  const url = `https://${HOST}${BASE}/${VERSION}/${group}/${endpoint}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`NauSYS read failed with HTTP ${response.status}.`);
  }
  return response.json();
}

export async function freeYachtsMock(start: string, end: string) {
  return {
    source: 'Simulated · Nausys fixture',
    live: false,
    checked: new Date().toISOString(),
    start,
    end,
    yachts: [
      {
        id: 'mock-41',
        name: 'Bavaria C42 · Split',
        berths: 8,
        priceFrom: 2890,
        currency: 'EUR',
      },
      {
        id: 'mock-17',
        name: 'Lagoon 40 · Trogir',
        berths: 10,
        priceFrom: 4210,
        currency: 'EUR',
      },
    ],
    writes_blocked: true as const,
  };
}

export async function freeYachtsSearch(start: string, end: string) {
  const status = nausysStatus();
  if (!status.live) return freeYachtsMock(start, end);
  const companyId = Number(process.env.NAUSYS_COMPANY_ID);
  const payload = {
    credentials: {
      username: process.env.NAUSYS_USERNAME,
      password: process.env.NAUSYS_PASSWORD,
    },
    companyId,
    periodFrom: start,
    periodTo: end,
  };
  try {
    const data = (await liveRead('yachtReservation', 'freeYachtsSearch', payload)) as object;
    return {
      source: 'Nausys live',
      live: true,
      checked: new Date().toISOString(),
      start,
      end,
      rawKeys: Object.keys(data || {}),
      writes_blocked: true as const,
    };
  } catch (error) {
    const mock = await freeYachtsMock(start, end);
    return {
      ...mock,
      live_error: error instanceof Error ? error.message : String(error),
      note: 'Live NauSYS read failed; returned mock fixture. Writes remain blocked.',
    };
  }
}
