import { useState } from "react";

export const systemDefault = "system-ui, sans-serif";
export const fontStack = (font: string) => font === systemDefault ? font : `${JSON.stringify(font)}, sans-serif`;
let fontsRequest: Promise<string[]> | undefined;
async function fetchFonts() {
  return fontsRequest ??= fetch("/system-fonts", { cache: "no-store" }).then(async response => {
    if (!response.ok) throw new Error(await response.text());
    return response.json() as Promise<string[]>;
  }).catch(error => { fontsRequest = undefined; throw error; });
}

export default function SystemFontList({ value, onChange, disabled = false, loadFonts = fetchFonts }: { value?: string; onChange: (family: string) => void | Promise<void>; disabled?: boolean; loadFonts?: () => Promise<string[]> }) {
  const [fonts, setFonts] = useState<string[]>([]), [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false), [error, setError] = useState("");
  async function openFonts() {
    if (fonts.length || loading) return;
    setLoading(true); setError("");
    try { setFonts(await loadFonts()); }
    catch (reason) { setError(`读取系统字体失败：${String(reason)}`); }
    finally { setLoading(false); }
  }
  return <details className="mt-2 min-w-0 w-full" onToggle={event => { if (event.currentTarget.open) void openFonts(); }}>
    <summary className="cursor-pointer text-[12px]">选择系统已安装字体</summary>
    <input type="search" aria-label="搜索系统字体" placeholder="搜索字体" value={search} onChange={event => setSearch(event.target.value)} disabled={disabled} className="mt-2 h-9 w-full min-w-0 rounded-md border border-current bg-transparent px-2 text-[12px]" />
    <div className="mt-2 max-h-60 overflow-y-auto rounded-md border border-current">
      {[systemDefault, ...fonts.filter(font => font.toLocaleLowerCase().includes(search.toLocaleLowerCase()))].map(font => <button key={font} type="button" className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-[12px] disabled:opacity-50" disabled={disabled} aria-pressed={value === font || value === fontStack(font) || value === "system-ui" && font === systemDefault} onClick={() => void onChange(font)}><span className="min-w-0 break-words">{font === systemDefault ? "跟随系统默认" : font}</span><span style={{ fontFamily: fontStack(font) }} className="text-[14px]">歌词预览 Aa 123</span></button>)}
      {loading && <p role="status" className="px-3 py-2 text-[12px]">正在读取系统字体…</p>}
      {error && <p role="alert" className="px-3 py-2 text-[12px]">{error}</p>}
    </div>
  </details>;
}
