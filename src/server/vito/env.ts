import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dataRoot } from '../config.ts';

function loadEnvFile(path: string) {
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
  loadEnvFile(resolve(process.cwd(), '.env.local'));
  if (
    ['1', 'true', 'yes', 'on'].includes((process.env.VITO_LOAD_ALAI_ENV || '').trim().toLowerCase())
  ) {
    loadEnvFile(resolve(process.cwd(), '../ALAI/.env.local'));
  }
}

export function flag(name: string, fallback = false) {
  const raw = (process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on', 'live', 'imap'].includes(raw);
}

export function vitoDataDir() {
  return resolve(dataRoot, 'vito');
}
