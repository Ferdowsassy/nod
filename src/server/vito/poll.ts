import { mailStatus } from './mail.ts';

const DEFAULT_POLL_SECONDS = 45;
const MIN_POLL_SECONDS = 15;
const MAX_POLL_SECONDS = 600;

export function pollIntervalSeconds() {
  if (!('VITO_MAIL_POLL_SECONDS' in process.env)) return DEFAULT_POLL_SECONDS;
  const raw = (process.env.VITO_MAIL_POLL_SECONDS || '').trim();
  if (!raw) return DEFAULT_POLL_SECONDS;
  if (['off', 'false', 'no', 'disabled'].includes(raw.toLowerCase())) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(MIN_POLL_SECONDS, Math.min(MAX_POLL_SECONDS, Math.trunc(value)));
}

export function createMailPoller(sync: () => Promise<{ imported: number }>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let lastAt: string | null = null;
  let lastImported = 0;
  let lastError: string | null = null;
  let inFlight = false;

  async function tick() {
    if (stopped || inFlight) return;
    const interval = pollIntervalSeconds();
    if (!interval || !mailStatus().live) return;
    inFlight = true;
    try {
      const result = await sync();
      lastAt = new Date().toISOString();
      lastImported = result.imported;
      lastError = null;
    } catch (error) {
      lastAt = new Date().toISOString();
      lastError = error instanceof Error ? error.message : String(error);
    } finally {
      inFlight = false;
    }
  }

  function schedule() {
    if (stopped) return;
    const interval = pollIntervalSeconds();
    if (!interval || !mailStatus().live) {
      timer = setTimeout(schedule, 15_000);
      return;
    }
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, interval * 1000);
  }

  return {
    start() {
      if (running) return;
      running = true;
      stopped = false;
      void tick().finally(schedule);
    },
    async stop() {
      stopped = true;
      running = false;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
    status() {
      const interval = pollIntervalSeconds();
      return {
        poll_seconds: interval,
        poll_enabled: Boolean(interval && mailStatus().live),
        poll_running: running && !stopped,
        last_poll_at: lastAt,
        last_imported: lastImported,
        last_error: lastError,
      };
    },
  };
}

export type MailPoller = ReturnType<typeof createMailPoller>;
