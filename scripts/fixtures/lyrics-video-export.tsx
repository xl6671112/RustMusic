import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import LyricsVideoExport from "../../src/components/LyricsVideoExport";
import { initial } from "../../src/obsLyricsPresets";
import { useStore } from "../../src/store";
import "../../src/index.css";

useStore.setState({ current: { id: 1, kind: "track", path: "C:/music/example.mp3", title: "测试:歌曲", artist: "", album: "", cover: "", durationMs: 180000, liked: false } });

function Fixture() {
  const [mounted, setMounted] = useState(true);
  const [settings, setSettings] = useState(initial);
  return <main style={{ maxWidth: 850, margin: "auto", padding: 16 }}>
    <button onClick={() => setMounted(value => !value)}>{mounted ? "离开设置" : "返回设置"}</button>
    <button onClick={() => setSettings({ ...initial, preset: "pv-tool", pv: { template: "blueBold", palette: { text: "#c12345" } } })}>编辑未保存风格</button>
    {mounted && <LyricsVideoExport settings={settings}/>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
