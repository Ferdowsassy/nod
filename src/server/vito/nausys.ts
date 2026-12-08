import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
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

export type FleetPeriod = {
  start: string;
  end: string;
  status: string;
  currency: string;
  totalForEntirePeriod: number | null;
  listPrice: number | null;
};

export type FleetYacht = {
  id: string;
  name: string;
  matchingPeriods: number;
  periods: FleetPeriod[];
  buildYear?: number | null;
  berthsTotal?: number | null;
  cabins?: number | null;
};

export type FleetSearchResult = {
  source: string;
  live: boolean;
  checked: string;
  start?: string;
  end?: string;
  query: string;
  yachts: FleetYacht[];
  writes_blocked: true;
  note?: string;
  fallback?: string;
  live_error?: string;
};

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

function companyId() {
  const value = (process.env.NAUSYS_COMPANY_ID || '').trim();
  if (!/^\d+$/.test(value)) throw new Error('NAUSYS_COMPANY_ID must be a numeric company id.');
  return Number(value);
}

function toEu(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Expected YYYY-MM-DD, got ${iso}`);
  return `${match[3]}.${match[2]}.${match[1]}`;
}

function toIso(value: unknown, fallback?: string) {
  if (!value) return fallback || null;
  const text = String(value).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const eu = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(text);
  if (eu) return `${eu[3]}-${eu[2]}-${eu[1]}`;
  return fallback || text;
}

function num(value: unknown) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function credentialsBody(extra?: Record<string, unknown>) {
  const username = process.env.NAUSYS_USERNAME || '';
  const password = process.env.NAUSYS_PASSWORD || '';
  if (!username || !password) throw new Error('NauSYS credentials are not configured.');
  if (!extra) return { username, password };
  return {
    credentials: { username, password },
    resultsPerPage: 50,
    resultsPage: 0,
    ...extra,
  };
}

async function liveRead(group: string, endpoint: string, extra?: Record<string, unknown>) {
  allow(group, endpoint);
  const status = nausysStatus();
  if (!status.live) {
    throw new Error('NauSYS live reads are disabled. Set VITO_NAUSYS=live with credentials.');
  }
  // NauSYS path order is group/version/endpoint (not version/group).
  const url = `https://${HOST}${BASE}/${group}/${VERSION}/${endpoint}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(credentialsBody(extra)),
  });
  if (!response.ok) {
    throw new Error(`NauSYS read failed with HTTP ${response.status}.`);
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (data && typeof data === 'object' && data.status != null && data.status !== 'OK') {
    throw new Error(`NauSYS read failed: ${String(data.status)}`);
  }
  return data;
}

function wordpressPath() {
  const root =
    process.env.VITO_WORDPRESS || resolve(homedir(), 'Documents/Vitonautica/local/wordpress');
  return resolve(root, 'wp-content/uploads/vito_prices_data.json');
}

function wordpressSnapshot(): {
  fleet: Record<string, { name?: string; prices?: Array<Record<string, unknown>> }>;
  modified: string | null;
} {
  const path = wordpressPath();
  if (!existsSync(path)) return { fleet: {}, modified: null };
  try {
    const fleet = JSON.parse(readFileSync(path, 'utf8')) as Record<
      string,
      { name?: string; prices?: Array<Record<string, unknown>> }
    >;
    return {
      fleet,
      modified: new Date(statSync(path).mtimeMs).toISOString(),
    };
  } catch {
    return { fleet: {}, modified: null };
  }
}

function wordpressNames() {
  const { fleet } = wordpressSnapshot();
  const names: Record<string, string> = {};
  for (const [id, yacht] of Object.entries(fleet)) {
    if (yacht?.name) names[String(id)] = yacht.name;
  }
  return names;
}

function periodRow(
  start: string,
  end: string,
  total: number | null,
  status: string,
  currency = 'EUR',
  listPrice: number | null = null,
): FleetPeriod {
  return {
    start,
    end,
    status,
    currency: (currency || 'EUR').toUpperCase(),
    totalForEntirePeriod: total,
    listPrice,
  };
}

export async function listYachtsLive() {
  const data = (await liveRead('catalogue', `yachts/${companyId()}`)) as {
    yachts?: Array<Record<string, unknown>>;
  };
  const yachts = (data.yachts || []).map((item) => ({
    id: String(item.id ?? ''),
    name: String(item.name || ''),
    modelId: item.yachtModelId ?? null,
    buildYear: num(item.buildYear),
    cabins: num(item.cabins),
    berthsTotal: num(item.berthsTotal),
  }));
  return {
    source: 'Nausys live',
    live: true as const,
    checked: new Date().toISOString(),
    yachts,
  };
}

export async function freeYachtsLive(start: string, end: string) {
  const data = (await liveRead('yachtReservation', 'freeYachtsSearch', {
    periodFrom: toEu(start),
    periodTo: toEu(end),
  })) as { freeYachtsInPeriod?: Array<Record<string, unknown>> };
  const yachts = (data.freeYachtsInPeriod || []).map((item) => {
    const price = (item.price || {}) as Record<string, unknown>;
    return {
      id: String(item.yachtId ?? ''),
      start: toIso(item.periodFrom, start) || start,
      end: toIso(item.periodTo, end) || end,
      status: String(item.status || 'available'),
      listPrice: num(price.priceListPrice),
      clientPrice: num(price.clientPrice),
      currency: String(price.currency || 'EUR'),
      deposit: num(price.depositAmount),
    };
  });
  return {
    source: 'Nausys live',
    live: true as const,
    checked: new Date().toISOString(),
    start,
    end,
    yachts,
  };
}

export async function freeYachtsMock(start: string, end: string) {
  return {
    source: 'Simulated · Nausys fixture',
    live: false as const,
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
      {
        id: '47417067',
        name: 'Yolo',
        berths: 10,
        priceFrom: 1726.62,
        currency: 'EUR',
      },
    ],
    writes_blocked: true as const,
  };
}

/** Back-compat for Booking / tools: period search summary. */
export async function freeYachtsSearch(start: string, end: string) {
  const status = nausysStatus();
  if (!status.live) return freeYachtsMock(start, end);
  try {
    const free = await freeYachtsLive(start, end);
    return {
      ...free,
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

function wordpressSearch(query: string, start = '', end = ''): FleetSearchResult {
  const { fleet, modified } = wordpressSnapshot();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const yachts: FleetYacht[] = [];
  for (const [yachtId, yacht] of Object.entries(fleet)) {
    const name = yacht.name || '';
    if (words.length && !words.every((word) => name.toLowerCase().includes(word))) continue;
    const periods: FleetPeriod[] = [];
    for (const p of yacht.prices || []) {
      const fromRaw = String(p.from || '');
      const toRaw = String(p.to || '');
      const a = toIso(fromRaw);
      const z = toIso(toRaw);
      if (!a || !z) continue;
      if ((start && a !== start) || (end && z !== end)) continue;
      periods.push(
        periodRow(
          a,
          z,
          num(p.vito_price),
          p.option ? 'option' : p.available ? 'available' : 'unavailable',
        ),
      );
    }
    yachts.push({
      id: String(yachtId),
      name,
      matchingPeriods: periods.length,
      periods: query || start || end ? periods.slice(0, 5) : [],
    });
  }
  return {
    source: 'WordPress · vito_prices_data.json',
    live: false,
    checked: modified || new Date().toISOString(),
    start: start || undefined,
    end: end || undefined,
    query,
    yachts,
    writes_blocked: true,
  };
}

function matchesQuery(name: string, words: string[]) {
  if (!words.length) return true;
  const lower = name.toLowerCase();
  return words.every((word) => lower.includes(word));
}

async function liveFleetSearch(
  query: string,
  start = '',
  end = '',
): Promise<FleetSearchResult | null> {
  const status = nausysStatus();
  if (!status.live) return null;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  try {
    const catalogue = await listYachtsLive();
    const names = { ...wordpressNames() };
    for (const item of catalogue.yachts) {
      if (item.id && item.name) names[item.id] = item.name;
    }

    if (start && end) {
      const free = await freeYachtsLive(start, end);
      const byId = new Map(free.yachts.filter((row) => row.id).map((row) => [row.id, row]));
      const candidates: FleetYacht[] = [];
      const seen = new Set<string>();
      for (const [yachtId, name] of Object.entries(names)) {
        if (!matchesQuery(name, words)) continue;
        const row = byId.get(yachtId);
        const periods = row
          ? [
              periodRow(
                row.start,
                row.end,
                row.clientPrice,
                'available',
                row.currency,
                row.listPrice,
              ),
            ]
          : [periodRow(start, end, null, 'unavailable')];
        candidates.push({
          id: yachtId,
          name,
          matchingPeriods: periods.length,
          periods: periods.slice(0, 5),
        });
        seen.add(yachtId);
      }
      for (const [yachtId, row] of byId) {
        if (seen.has(yachtId)) continue;
        const name = names[yachtId] || `NauSYS yacht ${yachtId}`;
        if (!matchesQuery(name, words)) continue;
        candidates.push({
          id: yachtId,
          name,
          matchingPeriods: 1,
          periods: [
            periodRow(
              row.start,
              row.end,
              row.clientPrice,
              'available',
              row.currency,
              row.listPrice,
            ),
          ],
        });
      }
      return {
        source: 'Nausys live',
        live: true,
        checked: free.checked,
        start,
        end,
        query,
        yachts: candidates,
        writes_blocked: true,
        fallback: 'WordPress · vito_prices_data.json',
      };
    }

    const yachts: FleetYacht[] = [];
    for (const item of catalogue.yachts) {
      const name = names[item.id] || item.name || '';
      if (!matchesQuery(name, words)) continue;
      yachts.push({
        id: item.id,
        name,
        matchingPeriods: 0,
        periods: [],
        buildYear: item.buildYear,
        berthsTotal: item.berthsTotal,
        cabins: item.cabins,
      });
    }
    return {
      source: 'Nausys live',
      live: true,
      checked: catalogue.checked,
      query,
      yachts,
      writes_blocked: true,
      fallback: 'WordPress · vito_prices_data.json',
    };
  } catch (error) {
    return {
      ...wordpressSearch(query, start, end),
      live_error: error instanceof Error ? error.message : String(error),
      note: 'Live NauSYS read failed; using WordPress export. Writes remain blocked.',
    };
  }
}

/** Prefer live NauSYS free-yacht / catalogue; fall back to WordPress price export. Never writes. */
export async function searchFleet(query: string, start = '', end = ''): Promise<FleetSearchResult> {
  const live = await liveFleetSearch(query, start, end);
  if (live) return live;
  const cached = wordpressSearch(query, start, end);
  const status = nausysStatus();
  if (status.enabled && !status.configured) {
    cached.note = `NauSYS missing ${status.missing.join(', ')}; used WordPress export.`;
  } else if (!status.enabled) {
    cached.note = 'NauSYS live off; used WordPress export (cached prices, not live occupancy).';
  }
  return cached;
}

export function formatMoney(amount: number | null | undefined, currency = 'EUR') {
  if (amount == null || !Number.isFinite(amount)) return null;
  try {
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: currency || 'EUR',
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}
