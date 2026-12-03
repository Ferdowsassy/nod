import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const i = trimmed.indexOf('=');
    if (i < 1) continue;
    const key = trimmed.slice(0, i).trim();
    let value = trimmed.slice(i + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

export function loadVitoEnv() {
  loadEnvFile(resolve(root, '.env.local'));
  loadEnvFile(resolve(root, '.env'));
  // Opt-in only: reuse ALAI desk env names/values without copying secrets into Nod.
  if (
    ['1', 'true', 'yes', 'on'].includes((process.env.VITO_LOAD_ALAI_ENV || '').trim().toLowerCase())
  ) {
    loadEnvFile(resolve(root, '../../ALAI/.env.local'));
  }
}

export function flag(name, fallback = false) {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on', 'live', 'imap'].includes(raw);
}

export function dataDir() {
  return resolve(root, process.env.VITO_DATA_DIR || './data');
}

export function deskListen() {
  return {
    host: process.env.VITO_DESK_HOST || '127.0.0.1',
    port: Number(process.env.VITO_DESK_PORT || 8787),
  };
}

export { root as vitoRoot };
