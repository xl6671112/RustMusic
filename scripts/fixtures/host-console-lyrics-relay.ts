import { emit } from "@tauri-apps/api/event";
import { useStore } from "../../src/store";
import { pushDesktopLyrics, resetDesktopLyricsFrame } from "../../src/store/util";

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
await useStore.getState().init();
useStore.setState({
  current: { id: null, kind: "url", path: "fixture.wav", title: "Relay song", artist: "Fixture", album: "", cover: "", durationMs: 30000, nid: null, qid: null, kgid: null, quality: null, liked: false },
  lyrics: { synced: true, lines: [{ timeMs: 0, text: "First line" }, { timeMs: 5000, text: "Second line" }] },
  playing: true, playSeq: 1, pos: 1000, dur: 30000, speed: 1, desktopLyricsOn: false,
});
resetDesktopLyricsFrame();
Object.assign(window, {
  relayFixture: {
    state: () => useStore.getState(),
    patch: useStore.setState,
    push: async () => { await pushDesktopLyrics(useStore.getState()); await settle(); },
    event: async (name: string, payload: unknown = null) => { await emit(name, payload); await settle(); },
    action: async (name: "seek" | "setSpeed" | "setLyricOffsetMs" | "setLyricsAltMode", value: never) => { useStore.getState()[name](value); await settle(); },
  },
});
