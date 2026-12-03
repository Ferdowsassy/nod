import { spawn } from 'node:child_process';
import { flag } from './env.mjs';

/**
 * Optional headed Chromium helper for multi-step web work.
 * Prefer Nod's built-in agent-browser when Nod is running.
 * This adapter only opens a URL for operator evidence when VITO_BROWSER=1.
 */
export function browserStatus() {
  return {
    enabled: flag('VITO_BROWSER', false),
    headless: flag('VITO_BROWSER_HEADLESS', true),
    note: 'Prefer Nod browser tools. This helper only opens a URL when enabled.',
  };
}

export async function openUrl(url) {
  if (!flag('VITO_BROWSER', false)) {
    return { ok: false, reason: 'VITO_BROWSER is off' };
  }
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) {
    throw new Error('Only http(s) URLs are allowed.');
  }
  const headed = !flag('VITO_BROWSER_HEADLESS', true);
  // MacOS open for headed evidence; never auto-submit forms.
  if (process.platform === 'darwin' && headed) {
    await new Promise((resolve, reject) => {
      const child = spawn('open', [target], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('exit', (code) =>
        code === 0 ? resolve() : reject(new Error(`open exited ${code}`)),
      );
    });
    return { ok: true, opened: target, headed: true };
  }
  return {
    ok: false,
    reason: 'Use Nod agent-browser for scripted steps; helper open is macOS-headed only.',
    url: target,
  };
}
