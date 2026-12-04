import { useState, useSyncExternalStore } from "react";
import { ArrowLeft, CloudDownload, Power, Puzzle, RefreshCw } from "lucide-react";
import { useStore } from "../store";
import ViewShell from "../components/ViewShell";
import FoliaModMarket from "../components/FoliaModMarket";
import FoliaExtensionSlots from "../components/FoliaExtensionSlots";
import { closeExtensionSurface, getExtensionSnapshot, refreshExtensions, selectExtensionSurface, stopFoliaExtensions, subscribeExtensions } from "../foliaExtensions/controller";

const kinds: Record<string, string> = { homeTabs: "扩展页面", playerPanelTabs: "播放器面板", commands: "操作命令", settingsSections: "扩展设置", visualizers: "歌词可视化", backgrounds: "背景效果", tunings: "效果调参" };

export default function CommunityView() {
  const uiTheme = useStore(state => state.uiTheme);
  const extension = useSyncExternalStore(subscribeExtensions, getExtensionSnapshot);
  const [tab, setTab] = useState<"market" | "extensions">("market");
  const selected = extension.selected;
  return <ViewShell uiTheme={uiTheme} header={<div className="flex flex-wrap items-center justify-between gap-3">
    <h1 className="text-2xl font-bold">社区入口</h1>
    <div role="tablist" aria-label="社区内容" className="flex items-center gap-1 border-b border-[var(--line)]">
      <button role="tab" aria-selected={tab === "market" && !selected} onClick={() => { closeExtensionSurface(); setTab("market"); }} className={`flex items-center gap-2 px-3 py-2 text-[13px] border-b-2 ${tab === "market" && !selected ? "border-[var(--accent)] text-[var(--ink)]" : "border-transparent text-[var(--ink-3)]"}`}><CloudDownload size={15} />模组市场</button>
      <button role="tab" aria-selected={tab === "extensions" || !!selected} onClick={() => { closeExtensionSurface(); setTab("extensions"); }} className={`flex items-center gap-2 px-3 py-2 text-[13px] border-b-2 ${tab === "extensions" || selected ? "border-[var(--accent)] text-[var(--ink)]" : "border-transparent text-[var(--ink-3)]"}`}><Puzzle size={15} />已启用扩展</button>
    </div>
  </div>}>
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
      {extension.error && <p role="alert" className="break-words text-[12px] text-red-400">{extension.error}</p>}
      {selected ? <section>
        <div className="flex items-center gap-3 pb-3 border-b border-[var(--line)]"><button type="button" title="返回扩展列表" className="btn-ghost p-2 rounded-md" onClick={() => { closeExtensionSurface(); setTab("extensions"); }}><ArrowLeft size={16} /></button><h2 className="text-[15px] font-semibold break-words">{selected.label}</h2><span className="ml-auto text-[11px] text-[var(--ink-3)]">{kinds[selected.kind] || selected.kind}</span></div>
        <FoliaExtensionSlots key={`${selected.kind}:${selected.id}`} surface={selected} />
      </section> : tab === "market" ? <FoliaModMarket /> : <section>
        <div className="flex items-center justify-between gap-3"><h2 className="text-[14px] font-semibold">已启用扩展</h2><div className="flex items-center gap-2">{extension.running && <button type="button" disabled={extension.busy} className="btn-secondary flex items-center gap-2 text-[12px]" onClick={() => void stopFoliaExtensions()}><Power size={14} />关闭全部扩展</button>}<button type="button" title="刷新扩展" disabled={extension.busy} className="btn-ghost p-2 rounded-md disabled:opacity-50" onClick={() => void refreshExtensions()}><RefreshCw size={15} className={extension.busy ? "animate-spin" : ""} /></button></div></div>
        {!extension.surfaces.length && <p className="py-8 text-[12px] text-[var(--ink-3)]">{extension.busy ? "正在启动社区扩展…" : extension.enabled ? "已启用的模组尚未注册可打开的页面。" : "暂无已启用扩展。"}</p>}
        <div className="divide-y divide-[var(--line)]">{extension.surfaces.map(surface => <button type="button" key={`${surface.kind}:${surface.id}`} className="w-full flex min-w-0 items-center justify-between gap-3 py-4 text-left hover:text-[var(--accent)]" onClick={() => selectExtensionSurface(surface.kind, surface.id)}><span className="min-w-0"><strong className="block text-[13px] break-words">{surface.label}</strong><span className="text-[11px] text-[var(--ink-3)]">{extension.mods.find(mod => mod.id === surface.modId)?.name || surface.modId}</span></span><span className="shrink-0 text-[11px] text-[var(--ink-3)]">{kinds[surface.kind] || surface.kind}</span></button>)}</div>
        {extension.mods.filter(mod => mod.enabled && mod.error).map(mod => <p key={mod.id} role="alert" className="mt-3 text-[12px] text-red-400 break-words">{mod.name}：{mod.error}</p>)}
      </section>}
      {!!extension.issues.length && <section className="border-t border-[var(--line)] pt-4"><h2 className="text-[13px] font-medium mb-2">扩展运行问题</h2>{extension.issues.map((issue, index) => <p key={`${issue.modId}:${issue.where}:${index}`} className="text-[12px] text-red-400 break-words py-1">{issue.modId} · {issue.where}：{issue.message}{issue.count > 1 ? ` (${issue.count})` : ""}</p>)}</section>}
    </div>
  </ViewShell>;
}
