import { parseBodianLyrics } from '../_third_party/folia-web/src/utils/lyrics/bodianLyrics';
import { parseQishuiLyrics } from '../_third_party/folia-web/src/services/onlineMusic/qishui/qishuiLyrics';

// Keep Folia's lyric parsing, converting only its seconds-based result into the player's milliseconds.
export function lyricsPayload(provider: 'bodian' | 'qishui', raw: unknown) {
  const result = provider === 'bodian' ? parseBodianLyrics(raw as Parameters<typeof parseBodianLyrics>[0]) : parseQishuiLyrics(raw);
  const lyrics = result.lyrics;
  return {
    synced: Boolean(lyrics?.lines.length),
    source: provider === 'bodian' ? '波点' : '汽水音乐',
    lines: (lyrics?.lines || []).map(line => ({
      timeMs: Math.max(0, Math.round(line.startTime * 1000)), text: line.fullText,
      ...(lyrics?.isWordByWord && line.words.length ? { words: line.words.map(word => ({
        startMs: Math.max(0, Math.round(word.startTime * 1000)),
        endMs: Math.max(0, Math.round(word.endTime * 1000)), text: word.text,
      })) } : {}),
      ...(line.translation ? { trans: line.translation } : {}),
      ...(line.romanization ? { roman: line.romanization } : {}),
    })),
  };
}
