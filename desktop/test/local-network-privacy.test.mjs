import assert from 'node:assert/strict';
import test from 'node:test';
import {
  localNetworkBonjourServices,
  localNetworkExtendInfo,
  localNetworkUsageDescription,
} from '../scripts/local-network-privacy.mjs';

test('local network privacy strings are declared for macOS consent', () => {
  assert.match(localNetworkUsageDescription, /local network/i);
  assert.deepEqual(localNetworkBonjourServices, ['_http._tcp.']);
  assert.deepEqual(localNetworkExtendInfo(), {
    NSLocalNetworkUsageDescription: localNetworkUsageDescription,
    NSBonjourServices: localNetworkBonjourServices,
  });
});
