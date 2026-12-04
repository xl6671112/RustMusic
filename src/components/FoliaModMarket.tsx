import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CloudDownload, Download, FolderOpen, Loader2, RefreshCw } from "lucide-react";
import catalog from "../../folia-overlay/community-catalog.json";
import { readFoliaCommunityPackages, type FoliaCommunityMode, type FoliaCommunityPackage, type FoliaMarketCatalog, type FoliaMarketMod } from "../foliaCommunity";
import { useStore } from "../store";

const origin = "http://127.0.0.1:17842";
const authorName = (author: FoliaMarketMod["author"]) => typeof author === "string" ? author : author?.name || "";
const fileSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
type Inspection = { requestId: string; package: FoliaCommunityPackage };

export default function FoliaModMarket({ className }: { className?: string }) {
  const [market, setMarket] = useState<FoliaMarketCatalog>({ mods: [] });
  const [local, setLocal] = useState<FoliaCommunityPackage[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const pending = useRef<{ resolve: (modes: FoliaCommunityMode[]) => void; reject: (error: Error) => void; timer: number }>();
  const busy = useRef(false);
  const inspectionRef = useRef(inspection);
  inspectionRef.current = inspection;

  async function refresh() {
    setLoading(true);
    try {
      setLocal(await readFoliaCommunityPackages());
      setMarket(await invoke<FoliaMarketCatalog>("fetch_folia_community_market"));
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
  function useMode(mode: string) {
    window.dispatchEvent(new CustomEvent("folia-community-select", { detail: mode }));
    useStore.setState({ pendingSettingsSection: "settings-web-lyrics" });
  }
  const installedModes = (id: string) => local.find(pack => pack.packageId === id && pack.modes.length)?.modes ?? catalog.modes.filter(mode => mode.packageId === id);
  const visible = market.mods.filter(mod => `${mod.name} ${mod.description} ${authorName(mod.author)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const available = new Set(market.mods.map(mod => mod.id));
  const localOnly = local.filter(pack => pack.modes.length && !available.has(pack.packageId));
  const button = "btn-secondary inline-flex shrink-0 items-center gap-1.5 !px-3 !py-2 text-[12px] disabled:opacity-50";
  return <section className={className} aria-label="模组市场">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="flex items-center gap-2 text-[14px] font-semibold"><CloudDownload size={17} />模组市场</h3>
      <div className="flex items-center gap-2">
        <button type="button" className={button} disabled={!!active} onClick={() => void install()}><FolderOpen size={14} />导入模组包</button>
        <button type="button" className={button} disabled={loading || !!active} title="刷新模组市场" aria-label="刷新模组市场" onClick={() => void refresh()}><RefreshCw size={14} className={loading ? "animate-spin" : ""} /></button>
      </div>
    </div>
    <input type="search" aria-label="搜索模组" placeholder="搜索模组、作者" className="mt-4 h-9 w-full min-w-0 rounded-md border border-[var(--line)] bg-[var(--shade)] px-3 text-[12px]" value={query} onChange={event => setQuery(event.target.value)} />
    {status && <p role="status" className="mt-3 break-words text-[12px] text-[var(--ink-2)]">{status}</p>}
    {market.lastError && <p className="mt-2 text-[11px] text-[var(--ink-3)]">后台最近一次同步未完成，当前显示上次可用的模组。</p>}
    {!loading && !market.mods.length && <p className="mt-4 text-[12px] text-[var(--ink-3)]">暂无可下载的模组</p>}
    <div className="mt-3 divide-y divide-[var(--line)]">
      {visible.map(mod => {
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
    </div>
    {inspection && <iframe key={inspection.requestId} ref={frame} hidden title="Folia 模组安装检查" src={`${origin}/folia#community-import`} onLoad={sendInspection} />}
  </section>;
}
