import {
  SpeechProviderError,
  type LocalSpeechControls,
  type SpeechProvider,
} from '../ports/speech.ts';
import type { ProviderUsageEvent } from '../ports/provider-usage.ts';
import { modelServiceError } from './model-error.ts';
import { appPages } from '../shared/app-links.ts';
import { shorten } from '../shared/text.ts';

export interface SpeechRouterInput {
  openAISpeech: SpeechProvider;
  openRouterSpeech: SpeechProvider;
  openRouterTranscription: {
    configured: boolean;
    transcribe(
      audio: { bytes: Uint8Array; mimeType: string; name: string },
      signal?: AbortSignal,
      report?: (usage: ProviderUsageEvent) => void,
    ): Promise<string>;
  };
  elevenLabsSpeech: SpeechProvider;
  localSpeech: SpeechProvider & LocalSpeechControls;
  selectedVoice(): Promise<string | null>;
}

export function createSpeechRouter({
  openAISpeech,
  openRouterSpeech,
  openRouterTranscription,
  elevenLabsSpeech,
  localSpeech,
  selectedVoice,
}: SpeechRouterInput): SpeechProvider {
  return {
    ...openAISpeech,
    get defaultVoice() {
      return openRouterSpeech.configured
        ? openRouterSpeech.defaultVoice
        : openAISpeech.configured
          ? openAISpeech.defaultVoice
          : elevenLabsSpeech.configured
            ? elevenLabsSpeech.defaultVoice
            : localSpeech.defaultVoice;
    },
    get configured() {
      return (
        openRouterSpeech.configured ||
        openAISpeech.configured ||
        elevenLabsSpeech.configured ||
        localSpeech.configured
      );
    },
    get transcriptionConfigured() {
      return (
        openAISpeech.configured ||
        openRouterTranscription.configured ||
        elevenLabsSpeech.configured ||
        localSpeech.transcriptionConfigured === true
      );
    },
    get voices() {
      return [
        ...(elevenLabsSpeech.configured ? (elevenLabsSpeech.voices ?? []) : []),
        ...(openRouterSpeech.configured ? (openRouterSpeech.voices ?? []) : []),
        ...(openAISpeech.configured ? (openAISpeech.voices ?? []) : []),
        ...(localSpeech.configured ? (localSpeech.voices ?? []) : []),
      ];
    },
    refreshVoices: (signal, force) => elevenLabsSpeech.refreshVoices!(signal, force),
    synthesize: (text, signal, report, options) => {
      const selected = options?.voice?.startsWith('local:')
        ? localSpeech
        : options?.voice?.startsWith('elevenlabs-direct:')
          ? elevenLabsSpeech
          : options?.voice?.startsWith('openai:')
            ? openAISpeech
            : options?.voice
              ? openRouterSpeech
              : openRouterSpeech.configured
                ? openRouterSpeech
                : openAISpeech.configured
                  ? openAISpeech
                  : elevenLabsSpeech.configured
                    ? elevenLabsSpeech
                    : localSpeech;
      return selected.synthesize(text, signal, report, options);
    },
    transcribe: async (audio, signal, report) => {
      const voice = await selectedVoice();
      const local = voice?.startsWith('local:');
      signal?.throwIfAborted();
      return local
        ? localSpeech.transcribe!(audio, signal, report)
        : voice?.startsWith('elevenlabs-direct:')
          ? elevenLabsSpeech.transcribe!(audio, signal, report)
          : openAISpeech.configured
            ? openAISpeech.transcribe!(audio, signal, report)
            : openRouterTranscription.configured
              ? openRouterTranscription.transcribe(audio, signal, report)
              : elevenLabsSpeech.configured
                ? elevenLabsSpeech.transcribe!(audio, signal, report)
                : localSpeech.transcribe!(audio, signal, report);
    },
  };
}

export async function readSpeechResponse(
  response: Response,
  limit: number,
  provider = 'The voice service',
  secrets: string[] = [],
) {
  if (!response.ok || !response.body) {
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      throw new SpeechProviderError(
        response.status === 401
          ? `${provider} needs to be reconnected. Open ${appPages['/settings/voice']}.`
          : `${provider} did not allow this audio request. Check the connection’s speech permissions.`,
      );
    }
    const failure = await modelServiceError(response, provider, secrets);
    throw new SpeechProviderError(
      response.status === 429
        ? `${provider} rate-limited this request${failure.reason ? `: ${shorten(failure.reason, 300)}` : '.'}`
        : response.status === 402
          ? `${failure.message} Check its credits.`
          : failure.message,
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks);
      size += part.value.length;
      if (size > limit) throw new Error('The speech response is too large.');
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
