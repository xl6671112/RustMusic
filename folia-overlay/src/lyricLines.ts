/// <reference lib="es2022.intl" />
type Word = { text: string; startTime: number; endTime: number };
type Line = { id: string; fullText: string; startTime: number; endTime: number; words: Word[]; translation?: string; romanization?: string };

type Input = {
  trackKey?: string | null;
  durationMs?: number;
  settings?: { lyricTimeline?: string };
  lyrics?: { synced?: boolean; lines?: {
    timeMs: number | null; text: string; trans?: string; roman?: string;
    words?: { startMs: number; endMs: number; text: string }[];
  }[] } | null;
};

function graphemes(text: string): string[] {
  if (typeof Intl.Segmenter === "function") {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(x => x.segment);
  }
  return Array.from(text);
}

export function toFoliaLines(input: Input): Line[] {
  const source = (input.lyrics?.lines ?? []).filter(line => line.text.trim());
  if (!source.length) return [];
  const duration = Math.max(1, input.durationMs ?? 0);
  const useSplit = input.settings?.lyricTimeline === "split" || !input.lyrics?.synced || source.some(line => line.timeMs == null);
  const lineStarts = source.map((line, index) => useSplit ? duration * index / source.length : Math.max(0, line.timeMs ?? 0));
  return source.map((line, index) => {
    const startMs = lineStarts[index];
    const endMs = lineStarts[index + 1] ?? Math.max(startMs + 1, duration);
    let words: Word[];
    if (line.words?.length) {
      words = line.words.map(word => ({
        text: word.text,
        startTime: (useSplit ? startMs + Math.max(0, Math.min(1, (word.startMs - (line.timeMs ?? startMs)) / Math.max(1, endMs - startMs))) * (endMs - startMs) : word.startMs) / 1000,
        endTime: (useSplit ? startMs + Math.max(0, Math.min(1, (word.endMs - (line.timeMs ?? startMs)) / Math.max(1, endMs - startMs))) * (endMs - startMs) : word.endMs) / 1000,
      }));
    } else {
      const chars = graphemes(line.text);
      const span = Math.max(1, endMs - startMs);
      words = chars.map((text, i) => ({ text, startTime: (startMs + span * i / chars.length) / 1000, endTime: (startMs + span * (i + 1) / chars.length) / 1000 }));
    }
    return { id: `${input.trackKey ?? "track"}:${index}`, fullText: line.text, startTime: startMs / 1000, endTime: endMs / 1000, words, translation: line.trans, romanization: line.roman };
  });
}
