import { useStore } from "../store";
import { coverSrc } from "../api";
import { acquireFxWanted, getFxFrame, subscribeFxFrames } from "../fx";
import { extensionTheme } from "./actions";

type Line = { startTime?: number };

export function createStageSource(readLines: () => unknown[]) {
  const lyricTime = () => { const state = useStore.getState(); return (state.pos + state.lyricOffsetMs) / 1000; };
  const lineIndex = () => {
    const lines = readLines() as Line[], time = lyricTime();
    let low = 0, high = lines.length - 1, found = -1;
    while (low <= high) { const mid = (low + high) >>> 1; if ((lines[mid].startTime ?? Infinity) <= time) { found = mid; low = mid + 1; } else high = mid - 1; }
    return found;
  };
  return {
    acquire: acquireFxWanted,
    getAudio: getFxFrame,
    subscribeAudio: subscribeFxFrames,
    currentTime: {
      get: lyricTime,
      on: (_event: string, listener: (seconds: number) => void) => useStore.subscribe((state, previous) => {
        if (state.pos !== previous.pos || state.lyricOffsetMs !== previous.lyricOffsetMs) listener(lyricTime());
      }),
    },
    getSnapshot() {
      const state = useStore.getState(), theme = extensionTheme();
      return {
        lines: readLines(), duration: state.dur / 1000, currentLineIndex: lineIndex(), paused: !state.playing,
        theme, isDaylight: theme.isDaylight, songTitle: state.current?.title ?? null,
        songArtist: state.current?.artist ?? null, songAlbum: state.current?.album || null,
        seed: state.current ? `${state.current.kind}:${state.current.path || state.current.id}:${state.playSeq}` : null,
        coverUrl: state.current?.cover ? coverSrc(state.current.cover) : null,
        staticMode: false, isPreviewMode: true,
        showText: true, lyricsFontScale: state.lyricsFontScale, showSubtitleTranslation: state.lyricsShowTrans,
        subtitleContentMode: state.lyricsShowTrans ? state.lyricsAltMode === "romanization" ? "romanization" : "translation" : "none",
      };
    },
    subscribe(listener: () => void) {
      let previousLine = lineIndex();
      return useStore.subscribe((state, previous) => {
        const currentLine = lineIndex();
        if (currentLine !== previousLine || state.current !== previous.current || state.playSeq !== previous.playSeq || state.lyrics !== previous.lyrics || state.dur !== previous.dur || state.playing !== previous.playing || state.theme !== previous.theme || state.accent !== previous.accent || state.lyricsFontScale !== previous.lyricsFontScale || state.lyricsShowTrans !== previous.lyricsShowTrans || state.lyricsAltMode !== previous.lyricsAltMode) listener();
        previousLine = currentLine;
      });
    },
  };
}
