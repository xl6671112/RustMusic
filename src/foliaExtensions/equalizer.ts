import { useStore } from "../store";

type Mod = { id: string };
type Mode = { kind: string; id: string };
type Write = { kind: "mode"; mode: Mode } | { kind: "curve"; gains: readonly number[] };
type Origin = { kind: "user" | "host" | "mod"; modId: string | null };
type Curve = { modId: string; gains: number[]; base: number[] };

const bands = Object.freeze([31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((frequency, index) => (
  Object.freeze({ frequency, shape: index === 0 ? "lowshelf" as const : index === 9 ? "highshelf" as const : "peaking" as const })
)));
const presets: Readonly<Record<string, readonly number[]>> = Object.freeze({
  flat: Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
  vocal: Object.freeze([-2, -1, 0, 2, 4, 4, 3, 1, 0, -1]),
});
const same = (left: readonly number[], right: readonly number[]) => left.length === right.length && left.every((value, index) => value === right[index]);
const modeGains = (mode: Mode) => mode.kind === "preset" && Object.prototype.hasOwnProperty.call(presets, mode.id) ? presets[mode.id] : null;
const panelOpen = () => { const state = useStore.getState(); return state.view === "settings" && !state.nowPlayingOpen; };

/** The original Folium service remains responsible for permissions and write limits. */
export function createEqualizerSource(onChange?: (payload: { state: ReturnType<typeof getState>; origin: Origin }) => void) {
  let curve: Curve | null = null;
  let writing = false;
  let disposed = false;
  let pending = false;
  let origin: Origin = { kind: "host", modId: null };

  function getState() {
    const state = useStore.getState();
    const preset = Object.keys(presets).find(id => same(presets[id], state.eqGains));
    return Object.freeze({
      enabled: state.eqEnabled,
      mode: Object.freeze(curve ? { kind: "mod", modId: curve.modId } : preset ? { kind: "preset", id: preset } : { kind: "rustmusic", id: "manual" }),
      gains: Object.freeze([...state.eqGains]), bands, minGain: -12, maxGain: 12,
      hostPlaysAudio: !!state.current,
      writable: !disposed && !panelOpen(),
    });
  }

  let signature = JSON.stringify(getState());
  function changed(nextOrigin: Origin) {
    if (!pending || nextOrigin.kind !== "host") origin = nextOrigin;
    if (pending || disposed || !onChange) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (disposed) return;
      const state = getState(), next = JSON.stringify(state);
      if (next === signature) return;
      signature = next;
      onChange({ state, origin: Object.freeze({ ...origin }) });
    });
  }

  function apply(gains: readonly number[]) {
    writing = true;
    try { const state = useStore.getState(); state.setEq([...gains], state.eqEnabled); }
    finally { writing = false; }
  }

  function release(modId: string) {
    if (curve?.modId !== modId) return false;
    const base = curve.base;
    curve = null;
    apply(base);
    changed({ kind: "mod", modId });
    return true;
  }

  const off = useStore.subscribe((state, previous) => {
    if (writing) return;
    const gainsChanged = !same(state.eqGains, previous.eqGains);
    // Toggling EQ preserves its curve; editing it transfers ownership to the user.
    const touchedCurve = state.eqGains !== previous.eqGains && state.eqEnabled === previous.eqEnabled;
    if (gainsChanged || touchedCurve) curve = null;
    if (gainsChanged || touchedCurve || state.eqEnabled !== previous.eqEnabled) changed({ kind: "user", modId: null });
    else if (state.view !== previous.view || state.nowPlayingOpen !== previous.nowPlayingOpen || !!state.current !== !!previous.current) changed({ kind: "host", modId: null });
  });

  function wouldChange(mod: Mod, write: Write) {
    if (disposed) return false;
    if (write.kind === "mode") {
      const gains = modeGains(write.mode);
      return !!gains && (!!curve || !same(gains, useStore.getState().eqGains));
    }
    const gains = normalize(write.gains);
    return curve?.modId !== mod.id || !same(curve.gains, gains);
  }

  return {
    getState,
    isWritable: () => !disposed && !panelOpen(),
    hasMode: (mode: Mode) => modeGains(mode) !== null,
    wouldChange,
    write(mod: Mod, write: Write) {
      if (disposed || panelOpen() || !wouldChange(mod, write)) return false;
      if (write.kind === "mode") {
        const gains = modeGains(write.mode);
        if (!gains) return false;
        curve = null;
        apply(gains);
      } else {
        const gains = normalize(write.gains);
        curve = { modId: mod.id, gains, base: curve?.base ?? [...useStore.getState().eqGains] };
        apply(gains);
      }
      changed({ kind: "mod", modId: mod.id });
      return true;
    },
    releaseCurve: (mod: Mod) => !disposed && release(mod.id),
    syncMods(mods: readonly { id: string; enabled: boolean; status?: string }[]) {
      if (curve && !mods.some(mod => mod.id === curve!.modId && mod.enabled && mod.status !== "skipped")) release(curve.modId);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      off();
      if (curve) release(curve.modId);
    },
  };
}

function normalize(gains: readonly number[]) {
  if (!Array.isArray(gains) || gains.length < 1 || gains.length > bands.length) throw new TypeError("invalid-arguments: gains must contain 1-10 numbers");
  for (let index = 0; index < gains.length; index++) if (typeof gains[index] !== "number" || !Number.isFinite(gains[index])) throw new TypeError("invalid-arguments: gains must be finite numbers");
  return bands.map((_, index) => Math.round(Math.max(-12, Math.min(12, gains[index] ?? 0)) * 10) / 10 || 0);
}
