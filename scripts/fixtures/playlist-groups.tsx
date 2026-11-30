import React from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import Sidebar from "../../src/components/Sidebar";
import { useStore } from "../../src/store";
import { applyTheme, applyUiTheme, type UiTheme } from "../../src/theme";
import type { Playlist } from "../../src/types";

const playlist = (id: number, name: string, remoteKind?: string): Playlist => ({
  id, name, remoteKind, entries: [], trackIds: [], cover: "", createdAt: 0,
});
const playlists = [
  playlist(1, "Renamed remote list", "netease"),
  playlist(2, "QQ first", "qq"),
  playlist(3, "NetEase second", "netease"),
  playlist(4, "Local mixed list"),
  playlist(5, "KuGou first", "kugou"),
  playlist(6, "Unknown platform", "future-provider"),
];
useStore.setState({ playlists, ready: true, view: "library" });
const root = createRoot(document.getElementById("root")!);
Object.assign(window, {
  __playlistStore: useStore,
  __renderSidebar: (theme: UiTheme = "standard") => {
    applyUiTheme(theme);
    applyTheme("dark");
    useStore.setState({ uiTheme: theme });
    root.render(<div style={{ height: "100vh", display: "flex" }}><Sidebar /></div>);
  },
});
(window as any).__renderSidebar();
