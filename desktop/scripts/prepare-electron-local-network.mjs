import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  localNetworkBonjourServices,
  localNetworkUsageDescription,
} from './local-network-privacy.mjs';
import { run } from './release-tools.mjs';

const electronApp = join(
  dirname(fileURLToPath(import.meta.resolve('electron'))),
  'dist',
  'Electron.app',
);

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function plistCommand(plist, command) {
  await run('/usr/libexec/PlistBuddy', ['-c', command, plist]);
}

async function readUsageDescription(plist) {
  try {
    return await run(
      '/usr/bin/plutil',
      ['-extract', 'NSLocalNetworkUsageDescription', 'raw', '-o', '-', plist],
      { output: 'stdout' },
    );
  } catch {
    return null;
  }
}

async function readBonjourServices(plist) {
  try {
    const raw = await run(
      '/usr/bin/plutil',
      ['-extract', 'NSBonjourServices', 'json', '-o', '-', plist],
      { output: 'stdout' },
    );
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sameServices(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}

/**
 * Ensure the unpacked Electron.app declares Local Network usage so macOS 15+
 * can show System Settings → Privacy & Security → Local Network and the consent prompt.
 * Idempotent: skips codesign when the keys are already present.
 */
export async function prepareElectronLocalNetwork(application = electronApp) {
  if (process.platform !== 'darwin') return { skipped: true, reason: 'not-darwin' };
  const plist = join(application, 'Contents', 'Info.plist');
  if (!(await exists(plist))) return { skipped: true, reason: 'missing-electron-app' };

  let changed = false;
  const description = await readUsageDescription(plist);
  if (description !== localNetworkUsageDescription) {
    if (description == null) {
      await plistCommand(
        plist,
        `Add :NSLocalNetworkUsageDescription string ${localNetworkUsageDescription}`,
      );
    } else {
      await plistCommand(
        plist,
        `Set :NSLocalNetworkUsageDescription ${localNetworkUsageDescription}`,
      );
    }
    changed = true;
  }

  const services = await readBonjourServices(plist);
  if (!sameServices(services, localNetworkBonjourServices)) {
    if (services != null) await plistCommand(plist, 'Delete :NSBonjourServices');
    await plistCommand(plist, 'Add :NSBonjourServices array');
    for (const [index, service] of localNetworkBonjourServices.entries()) {
      await plistCommand(plist, `Add :NSBonjourServices:${index} string ${service}`);
    }
    changed = true;
  }

  if (!changed) return { skipped: true, reason: 'already-configured', application };

  // Ad-hoc re-sign so TCC tracks the mutated bundle (dev Electron is already ad-hoc).
  await run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', application], {
    timeout: 10 * 60_000,
  });
  await run('/usr/bin/codesign', ['--verify', '--deep', application]);
  return { changed: true, application };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await prepareElectronLocalNetwork();
  if (result.skipped) console.log(`Electron Local Network privacy: ${result.reason}`);
  else console.log(`Electron Local Network privacy prepared: ${result.application}`);
}
