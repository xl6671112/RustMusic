import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import "./disableBrowserContextMenu";
import { initTheme } from "./theme";
import { applySkin, loadSkin } from "./skins";
import { initI18n } from "./i18n";
import { initBranding } from "./branding";
import { startLyricsWorkshopApi } from "./lyricsWorkshopApi";
import { invoke } from "@tauri-apps/api/core";
import AppErrorBoundary from "./components/AppErrorBoundary";
import { DiagnosticsRecovery } from "./components/FeedbackSettings";

import { PLATFORM } from "./platform";

initI18n();
void initBranding();
void startLyricsWorkshopApi().catch(error=>console.error("歌词工坊 API 初始化失败",error));
initTheme();
applySkin(loadSkin());
// 平台标记（CSS 按平台差异化），首屏即可用，无异步闪烁
document.documentElement.dataset.platform = PLATFORM;

window.addEventListener("error", event => {
  void invoke("record_ui_error", { message: String(event.message).slice(0, 4096), source: String(event.filename).slice(0, 512) }).catch(() => {});
});
window.addEventListener("unhandledrejection", event => {
  const reason = event.reason instanceof Error ? event.reason.message : String(event.reason);
  void invoke("record_ui_error", { message: reason.slice(0, 4096), source: "unhandledrejection" }).catch(() => {});
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary><App /></AppErrorBoundary>
    <DiagnosticsRecovery />
  </React.StrictMode>
);
