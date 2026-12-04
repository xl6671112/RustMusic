import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { CloudDownload, Download, FolderOpen, Loader2, Power, RefreshCw, X } from "lucide-react";
import catalog from "../../folia-overlay/community-catalog.json";
import { foliaExtensionCall, readFoliaCommunityPackages, readFoliaExtensionState, type FoliaCommunityMode, type FoliaCommunityPackage, type FoliaExtensionMod, type FoliaExtensionStatus, type FoliaMarketCatalog, type FoliaMarketMod } from "../foliaCommunity";
import { useStore } from "../store";

const origin = "http://127.0.0.1:17842";
const authorName = (author: FoliaMarketMod["author"]) => typeof author === "string" ? author : author?.name || "";
const fileSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
type Inspection = { requestId: string; package: FoliaCommunityPackage };
type RuntimeProgress = { phase: string; current: number; total: number; message: string };
const categoryName = (category: string) => ({ visualizer: "歌词效果", lyrics: "歌词", theme: "主题", platform: "音乐平台", tool: "工具", utility: "实用工具", ai: "AI 工具", audio: "音频", background: "背景", data: "数据", interface: "界面", playback: "播放控制", sample: "示例", system: "系统", other: "其他" }[category] || category);
const extensionState = (mod: FoliaExtensionMod) => mod.error ? `加载失败：${mod.error}` : mod.trustStale ? "文件已变化，请重新启用" : !mod.enabled ? "已安装 · 未启用" : mod.status === "loaded" ? "已启用" : `已启用 · ${mod.status || "等待加载"}`;

export default function FoliaModMarket({ className }: { className?: string }) {
  const [market, setMarket] = useState<FoliaMarketCatalog>({ mods: [] });
  const [local, setLocal] = useState<FoliaCommunityPackage[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [extensions, setExtensions] = useState<FoliaExtensionMod[]>([]);
  const [host, setHost] = useState<FoliaExtensionStatus | null>(null);
  const [runtimeProgress, setRuntimeProgress] = useState<RuntimeProgress | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<{ resolve: (modes: FoliaCommunityMode[]) => void; reject: (error: Error) => void; timer: number }>();
  const busy = useRef(false);
  const inspectionRef = useRef(inspection);
  inspectionRef.current = inspection;

  async function refreshExtensions() {
    try {
      const next = await readFoliaExtensionState();
      setHost(next.status); setExtensions(next.mods);
    } catch (error) { setHost(current => ({ available: current?.available ?? false, enabled: current?.enabled ?? false, running: current?.running ?? false, error: String(error) })); }
  }
  async function refresh() {
    setLoading(true);
    try {
      setLocal(await readFoliaCommunityPackages());
      setMarket(await invoke<FoliaMarketCatalog>("fetch_folia_community_market"));
      await refreshExtensions();
      setStatus("");
    } catch (error) { setStatus(`读取模组市场失败：${String(error)}`); }
    finally { setLoading(false); }
  }
  const sendInspection = () => {
    if (inspectionRef.current) frame.current?.contentWindow?.postMessage({ type: "folia-community-inspect", ...inspectionRef.current }, origin);
  };
  useEffect(() => {
    void refresh();
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "folia-community-importer-ready") { sendInspection(); return; }
      if (event.data?.type !== "folia-community-inspected" || event.data.requestId !== inspectionRef.current?.requestId || !pending.current) return;
      const request = pending.current;
      pending.current = undefined;
      window.clearTimeout(request.timer);
      setInspection(null);
      if (event.data.error) request.reject(new Error(String(event.data.error)));
      else if (!Array.isArray(event.data.modes) || !event.data.modes.length) request.reject(new Error("该模组没有可用的歌词样式"));
      else request.resolve(event.data.modes);
    };
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      if (pending.current) {
        window.clearTimeout(pending.current.timer);
        pending.current.reject(new Error("模组导入已关闭"));
        pending.current = undefined;
      }
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    const unlisten = listen<RuntimeProgress>("folia-extension-runtime-install-progress", event => {
      if (!disposed) setRuntimeProgress(event.payload);
    });
    const changed = () => { void refreshExtensions(); };
    window.addEventListener("folia-extensions-changed", changed);
    return () => { disposed = true; void unlisten.then(stop => stop()); window.removeEventListener("folia-extensions-changed", changed); };
  }, []);

  const inspect = (pack: FoliaCommunityPackage) => new Promise<FoliaCommunityMode[]>((resolve, reject) => {
    pending.current = { resolve, reject, timer: window.setTimeout(() => {
      pending.current = undefined; setInspection(null); reject(new Error("读取模组超时，请确认该包是 Folia 歌词模组"));
    }, 30000) };
    setInspection({ requestId: crypto.randomUUID(), package: pack });
  });
  async function install(id?: string) {
    if (busy.current) return;
    busy.current = true;
    try {
      let path: string | undefined;
      if (!id) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const selected = await open({ multiple: false, title: "导入 Folia 社区原始模组包", filters: [{ name: "Folia 模组 ZIP", extensions: ["zip"] }] });
        if (typeof selected !== "string") return;
        path = selected;
      }
      setActive(id || "local"); setStatus(id ? "正在下载并校验模组…" : "正在读取模组包…");
      const pack = await invoke<FoliaCommunityPackage>(id ? "install_folia_community_market_package" : "import_folia_community_package", id ? { id } : { path });
      setStatus(`正在检查“${pack.name}”的歌词样式…`);
      const modes = (await inspect(pack)).map(mode => ({ ...mode, moduleUrl: pack.moduleUrl, hash: pack.hash }));
      await invoke("register_folia_community_modes", { hash: pack.hash, modes });
      setLocal(await readFoliaCommunityPackages());
      window.dispatchEvent(new Event("folia-community-changed"));
      setStatus(`“${pack.name}”已安装，可在网页歌词中选择`);
    } catch (error) { setStatus(`模组安装失败：${String(error)}`); }
    finally { busy.current = false; setActive(""); }
  }
  async function extensionAction(action: () => Promise<unknown>, success: string, id: string) {
    if (busy.current) return;
    busy.current = true; setActive(id); setStatus("正在处理社区扩展…");
    try {
      const result = await action();
      if (result && typeof result === "object" && "ok" in result && result.ok === false) throw new Error("error" in result ? String(result.error) : "扩展操作失败");
      await refreshExtensions();
      window.dispatchEvent(new Event("folia-extensions-changed"));
      setStatus(success);
    } catch (error) { setStatus(`社区扩展操作失败：${String(error)}`); await refreshExtensions(); }
    finally { busy.current = false; setActive(""); }
  }
  async function importExtension() {
    if (busy.current) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ multiple: false, title: "导入 Folia 原始扩展包", filters: [{ name: "Folia 模组 ZIP", extensions: ["zip"] }] });
    if (typeof path === "string") await extensionAction(() => foliaExtensionCall("installModFromZip", [path]), "扩展已安装，请确认权限后启用", "extension-local");
  }
  async function installRuntime() {
    if (busy.current) return;
    busy.current = true; setActive("runtime"); setRuntimeProgress({ phase: "catalog", current: 0, total: 0, message: "正在读取组件信息…" });
    try {
      const result = await invoke<{ installed: boolean }>("install_folia_extension_runtime");
      if (!result.installed) throw new Error("组件未安装完成");
      setStatus("社区扩展组件已安装"); await refreshExtensions();
      window.dispatchEvent(new Event("folia-extensions-changed"));
    } catch (error) { setStatus(`社区扩展组件安装未完成：${String(error)}`); }
    finally { busy.current = false; setActive(""); }
  }
  function useMode(mode: string) {
    useStore.setState({ view: "settings", viewParam: 0, search: "", nowPlayingOpen: false, pendingSettingsSection: "settings-web-lyrics", pendingFoliaCommunityMode: mode });
  }
  const installedModes = (id: string) => local.find(pack => pack.packageId === id && pack.modes.length)?.modes ?? catalog.modes.filter(mode => mode.packageId === id);
  const categories = [...new Set(market.mods.map(mod => mod.category || "visualizer"))].sort();
  const visible = market.mods.filter(mod => (!category || (mod.category || "visualizer") === category) && `${mod.name} ${mod.description} ${authorName(mod.author)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const available = new Set(market.mods.map(mod => mod.id));
  const localOnly = local.filter(pack => pack.modes.length && !available.has(pack.packageId) && (!category || category === "visualizer") && pack.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const extensionOnly = extensions.filter(mod => !available.has(mod.id) && (!category || category === "other") && `${mod.name} ${mod.description || ""}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const button = "btn-secondary inline-flex shrink-0 items-center gap-1.5 !px-3 !py-2 text-[12px] disabled:opacity-50";
  return <section className={className} aria-label="模组市场">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-[14px] font-semibold"><CloudDownload size={17} />模组市场</h3>
      <div className="flex items-center gap-2">
        <button type="button" className={button} disabled={!!active} onClick={() => void install()}><FolderOpen size={14} />导入歌词包</button>
        <button type="button" className={button} disabled={!!active || !host?.available} onClick={() => void importExtension()}><FolderOpen size={14} />导入扩展包</button>
        <button type="button" className={button} disabled={loading || !!active} title="刷新模组市场" aria-label="刷新模组市场" onClick={() => void refresh()}><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></button>
      </div>
    </div>
    <div className="mt-4 flex flex-wrap gap-2">
      <input type="search" aria-label="搜索模组" placeholder="搜索模组、作者" className="h-9 min-w-0 flex-1 rounded-md border border-[var(--line)] bg-[var(--shade)] px-3 text-[12px]" value={query} onChange={event => setQuery(event.target.value)} />
      <select aria-label="模组分类" className="h-9 max-w-full rounded-md border border-[var(--line)] bg-[var(--shade)] px-2 text-[12px]" value={category} onChange={event => setCategory(event.target.value)}><option value="">全部分类</option>{categories.map(value => <option key={value} value={value}>{categoryName(value)}</option>)}</select>
    </div>
    {host && <div className="mt-3 flex flex-wrap items-center gap-2 border-b border-[var(--line)] pb-3">
      <span className="text-[12px] text-[var(--ink-2)]">社区扩展组件：{host.running ? "已运行" : host.available ? "已安装" : "未安装"}</span>
      {!host.available && <button type="button" className={button} disabled={!!active} onClick={() => void installRuntime()}><Download size={14} />安装社区扩展组件</button>}
      {host.available && !host.running && <button type="button" className={button} disabled={!!active} onClick={() => void extensionAction(() => foliaExtensionCall("listMods"), "已加载扩展列表", "host")}><Power size={14} />加载已安装扩展</button>}
      {active === "runtime" && <button type="button" className={button} onClick={() => void invoke("cancel_folia_extension_runtime_install").catch(error => setStatus(String(error)))}><X size={14} />取消安装</button>}
      {active === "runtime" && runtimeProgress && <div className="basis-full text-[12px] text-[var(--ink-2)]" role="status">{runtimeProgress.message}{runtimeProgress.total > 0 && <progress className="mt-2 block w-full" max={runtimeProgress.total} value={runtimeProgress.current} />}</div>}
      {host.error && <p className="basis-full break-words text-[12px] text-red-500">{host.error}</p>}
    </div>}
    {status && <p role="status" className="mt-3 break-words text-[12px] text-[var(--ink-2)]">{status}</p>}
    {market.lastError && <p className="mt-2 text-[11px] text-[var(--ink-3)]">后台最近一次同步未完成，当前显示上次可用的模组。</p>}
    {!loading && !market.mods.length && <p className="mt-4 text-[12px] text-[var(--ink-3)]">暂无可下载的模组</p>}
    <div className="mt-3 divide-y divide-[var(--line)]">
      {visible.map(mod => {
        if (mod.runtime === "extension") {
          const saved = extensions.find(entry => entry.id === mod.id);
          const installed = saved?.version === mod.version;
          return <article key={mod.id} className="flex min-w-0 flex-wrap items-center gap-3 py-4">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1"><h4 className="break-words text-[13px] font-medium">{mod.name}</h4><span className="text-[11px] text-[var(--ink-3)]">v{mod.version} · {categoryName(mod.category || "other")} · {fileSize(mod.size)}</span></div>
              <p className="mt-1 break-words text-[12px] leading-relaxed text-[var(--ink-2)]">{mod.description}</p>
              <p className="mt-1 break-words text-[11px] text-[var(--ink-3)]">{authorName(mod.author)}{mod.license ? ` · ${mod.license}` : ""}</p>
              {saved && <p className={`mt-1 break-words text-[12px] ${saved.error ? "text-red-500" : "text-[var(--ink-2)]"}`}>{extensionState(saved)}</p>}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {(mod.folium ?? 1) > 1 ? <span className="max-w-60 text-[11px] text-[var(--ink-3)]">需要 Folium {mod.folium}，当前社区扩展组件暂不支持</span> : !host?.available ? <span className="text-[11px] text-[var(--ink-3)]">需要社区扩展组件</span> : <>
                {!installed && <button type="button" className={button} disabled={!!active} onClick={() => void extensionAction(() => invoke("install_folia_extension_market_package", { id: mod.id }), `“${mod.name}”已安装，请确认权限后启用`, mod.id)}>{active === mod.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}{saved ? "更新" : "安装"}</button>}
                {saved && <button type="button" className={button} disabled={!!active} onClick={() => void extensionAction(() => foliaExtensionCall("setModEnabled", [mod.id, !saved.enabled]), `“${mod.name}”${saved.enabled ? "已停用" : "启用请求已处理"}`, mod.id)}><Power size={14} />{saved.enabled ? "停用" : "启用"}</button>}
              </>}
            </div>
          </article>;
        }
        const saved = local.find(pack => pack.packageId === mod.id);
        const bundled = catalog.packages.find(pack => pack.id === mod.id && pack.sha256 === mod.sha256);
        const installed = Boolean(saved?.modes.length && saved.hash === mod.sha256) || !!bundled;
        const modes = installedModes(mod.id);
        return <article key={mod.id} className="flex min-w-0 flex-wrap items-center gap-3 py-4">
          <div className="min-w-0 flex-1 basis-56">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1"><h4 className="break-words text-[13px] font-medium">{mod.name}</h4><span className="text-[11px] text-[var(--ink-3)]">v{mod.version} · {fileSize(mod.size)}</span></div>
            <p className="mt-1 break-words text-[12px] leading-relaxed text-[var(--ink-2)]">{mod.description}</p>
            <p className="mt-1 break-words text-[11px] text-[var(--ink-3)]">{authorName(mod.author)}{mod.license ? ` · ${mod.license}` : ""}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {installed && <span className="text-[11px] text-[var(--ink-3)]">{saved?.modes.length ? "已安装" : "已内置"}</span>}
            {!installed && <button type="button" className={button} disabled={!!active} onClick={() => void install(mod.id)}>{active === mod.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}{saved ? "更新" : "安装"}</button>}
            {modes.length > 0 && <button type="button" className={button} onClick={() => useMode(modes[0].mode)}>使用</button>}
          </div>
        </article>;
      })}
      {localOnly.map(pack => <article key={pack.hash} className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0"><h4 className="break-words text-[13px] font-medium">{pack.name}</h4><p className="mt-1 text-[11px] text-[var(--ink-3)]">v{pack.version} · 本地导入</p></div>{pack.modes[0] && <button type="button" className={button} onClick={() => useMode(pack.modes[0].mode)}>使用</button>}</article>)}
      {extensionOnly.map(mod => <article key={mod.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0"><h4 className="break-words text-[13px] font-medium">{mod.name}</h4><p className="mt-1 break-words text-[11px] text-[var(--ink-3)]">v{mod.version} · {extensionState(mod)}</p></div><button type="button" className={button} disabled={!!active} onClick={() => void extensionAction(() => foliaExtensionCall("setModEnabled", [mod.id, !mod.enabled]), `“${mod.name}”启停请求已处理`, mod.id)}><Power size={14} />{mod.enabled ? "停用" : "启用"}</button></article>)}
    </div>
    {inspection && <iframe key={inspection.requestId} ref={frame} hidden title="Folia 模组安装检查" src={`${origin}/folia#community-import`} onLoad={sendInspection} />}
  </section>;
}
