import { flag } from './env.mjs';

const HOST = 'ws.nausys.com';
const BASE = '/CBMS-external/rest';
const VERSION = 'v6';
const ALLOWED = [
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
    mode: 'read-only',
    writes_blocked: true,
  };
}

function allow(group, endpoint) {
  if (BLOCKED.test(`${group}/${endpoint}`)) {
    throw new Error(`Blocked NauSYS path: ${group}/${endpoint}`);
  }
  for (const [allowedGroup, pattern] of ALLOWED) {
    if (group === allowedGroup && pattern.test(endpoint)) return;
  }
  throw new Error(`NauSYS path not allowlisted for read-only access: ${group}/${endpoint}`);
}

async function liveRead(group, endpoint, body) {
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

export async function freeYachtsMock({ start, end }) {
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
  };
}

export async function freeYachtsSearch({ start, end }) {
  const status = nausysStatus();
  if (!status.live) return freeYachtsMock({ start, end });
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
    const data = await liveRead('yachtReservation', 'freeYachtsSearch', payload);
    return {
      source: 'Nausys live',
      live: true,
      checked: new Date().toISOString(),
      start,
      end,
      rawKeys: Object.keys(data || {}),
      writes_blocked: true,
    };
  } catch (error) {
    const mock = await freeYachtsMock({ start, end });
    return {
      ...mock,
      live_error: error.message || String(error),
      note: 'Live NauSYS read failed; returned mock fixture. Writes remain blocked.',
    };
  }
}
