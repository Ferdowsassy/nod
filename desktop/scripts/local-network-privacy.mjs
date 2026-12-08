/** Shared macOS Local Network privacy strings for packaged and dev Electron apps. */

export const localNetworkUsageDescription =
  'Nod needs local network access to reach AI servers on your LAN (for example Ollama).';

/** Declared so macOS can present Local Network consent for LAN HTTP services. */
export const localNetworkBonjourServices = ['_http._tcp.'];

export function localNetworkExtendInfo() {
  return {
    NSLocalNetworkUsageDescription: localNetworkUsageDescription,
    NSBonjourServices: localNetworkBonjourServices,
  };
}
