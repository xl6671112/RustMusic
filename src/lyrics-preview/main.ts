import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Config } from "../obsLyricsPresets";
import { lyricsPreviewUrl } from "../lyricsPreview";
import "./preview.css";

const frame = document.createElement("iframe");
frame.title = "独立歌词实时预览";
document.body.append(frame);
let settings: Config | null = null, frameKey = "", received = false;
const postSettings = () => {
  if (settings) frame.contentWindow?.postMessage({ type: "obs-preview-settings", settings }, "http://127.0.0.1:17842");
};
function update(next: Config) {
  settings = next;
  document.body.dataset.orientation = next.canvasOrientation;
  const url = lyricsPreviewUrl(next), key = `${url}:${next.workshopFile ?? ""}`;
  if (key !== frameKey) { frameKey = key; frame.src = url; }
  else postSettings();
}
frame.addEventListener("load", postSettings);
window.addEventListener("message", event => {
  if (event.origin === "http://127.0.0.1:17842" && event.source === frame.contentWindow && event.data?.type === "folia-tuning-defaults") {
    void emitTo("main", "lyrics-preview-defaults", event.data.defaults);
  }
});
void (async () => {
  const off = await listen<Config>("lyrics-preview-settings", ({ payload }) => { received = true; update(payload); });
  window.addEventListener("pagehide", () => { off(); frame.remove(); }, { once: true });
  const initial = await invoke<Config | null>("get_lyrics_preview_settings");
  if (!received && initial) update(initial);
})().catch(error => {
  frame.remove();
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = `加载预览失败：${String(error)}`;
  document.body.append(message);
});
