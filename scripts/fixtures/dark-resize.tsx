import React from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import Titlebar from "../../src/components/Titlebar";
import ToastContainer from "../../src/components/Toast";
import { Select } from "../../src/components/Select";
import { useStore } from "../../src/store";
import { ACCENTS, applyAccent, applyTheme, applyUiTheme, type UiTheme } from "../../src/theme";

const root = createRoot(document.getElementById("root")!);
function render(ui: UiTheme, mode: "light" | "dark", accent = "amber") {
  applyUiTheme(ui);
  applyTheme(mode);
  applyAccent(accent);
  useStore.setState({ uiTheme: ui, theme: mode });
  root.render(<div className="relative h-full overflow-hidden bg-[var(--bg)] p-12">
    <Titlebar />
    <h1 className="text-xl font-semibold">播放器设置</h1>
    <div className="mt-6 grid grid-cols-2 gap-6">
      <section className="glass-strong rounded-lg p-6">
        <h2 className="text-[var(--ink)]">歌词与电音助手</h2>
        <p data-contrast="secondary" className="mt-3 text-[var(--ink-2)]">当前歌曲 · 模型识别</p>
        <p data-contrast="tertiary" className="mt-3 text-[var(--ink-3)]">首次下载模型后即可离线识别</p>
        <input className="mt-3 h-9 w-full rounded-md bg-[var(--shade)] px-3 text-[var(--ink)]" placeholder="搜索歌曲或输入预设名称" />
        <select aria-label="原生选择" className="mt-3 h-9 w-full rounded-md border border-[var(--line)] px-3 text-[var(--ink)]"><option>整首歌</option><option>根据歌手计算基调</option></select>
        <div className="mt-3"><Select value="original" options={[{ value: "original", label: "原版风格" }, { value: "custom", label: "我的歌词风格" }]} onChange={() => {}} /></div>
        <button type="button" className="btn-primary mt-4">保存当前预设</button>
        <button type="button" data-accent-fill className="ml-3 rounded-md bg-[var(--accent)] px-3 py-2 text-[var(--accent-on)]">启用 MIDI</button>
      </section>
      <section className="rounded-lg p-6" style={{ backgroundColor: "#2a303a" }}>
        <p className="text-white">深色弹层</p>
        <p data-contrast="raised-tertiary" className="mt-3 text-[var(--ink-3)]">缓存位置 · 下载依赖 · 识别进度</p>
      </section>
    </div>
    <ToastContainer />
  </div>);
}
(window as any).__renderDarkResize = render;
(window as any).__accents = ACCENTS.map(accent => accent.key);
render("standard", "dark");
