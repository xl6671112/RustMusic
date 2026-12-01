import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { Config } from "../obsLyricsPresets";
import { PV_STYLES, type PvPalette } from "../pvSettings";
import LyricsFontPicker from "./LyricsFontPicker";

const paletteLabels: Record<keyof PvPalette, string> = { background: "背景色", text: "文字色", primary: "主色", secondary: "辅色", accent: "点缀色" };

export default function PvSettings({ value, disabled = false, onChange }: { value: Config; disabled?: boolean; onChange: (settings: Partial<Config>) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [catalog, setCatalog] = useState<{ id: string; palette: PvPalette; speed: number }[]>([]);
  const [catalogError, setCatalogError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const panelId = useId();
  const pv = value.pv ?? { template: "blueBold" };
  const original = catalog.find(style => style.id === pv.template);
  const originalPalette = original?.palette;
  const palette = originalPalette ? { ...originalPalette, ...pv.palette } : undefined;
  const control = "min-w-0 h-9 rounded-lg border border-[var(--line)] bg-[var(--shade)] px-2.5 text-[12px] text-[var(--ink)] disabled:opacity-50";
  useEffect(() => {
    let disposed = false;
    setCatalogError("");
    void fetch("http://127.0.0.1:17842/pv-assets/catalog.json").then(response => {
      if (!response.ok) throw new Error("PV catalog unavailable");
      return response.json();
    }).then(items => {
      if (!Array.isArray(items)) throw new Error("PV catalog invalid");
      if (!disposed) setCatalog(items);
    }).catch(() => { if (!disposed) setCatalogError("无法读取原版配色"); });
    return () => { disposed = true; };
  }, [catalogAttempt]);
  return <div className="mt-4 min-w-0 border-t border-[var(--line)] pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-[12px] font-semibold text-[var(--ink)]">PV Tool · {PV_STYLES.find(([id]) => id === pv.template)?.[1] ?? "蓝色冲击"}</h4>
      <button type="button" className={control + " inline-flex items-center gap-1.5"} aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(open => !open)}>{expanded ? <ChevronUp size={14}/> : <ChevronDown size={14}/>} {expanded ? "收起设置" : "展开设置"}</button>
    </div>
    {expanded && <fieldset id={panelId} disabled={disabled} className="mt-3 min-w-0 space-y-4 disabled:opacity-50">
      <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--ink-2)]">
        <label className="flex items-center gap-2"><input type="checkbox" checked={pv.background === true} onChange={event => onChange({ pv: { ...pv, background: event.target.checked } })}/>显示背景</label>
        <label className="flex items-center gap-2">动画速度<input aria-label="PV 动画速度" type="number" className={control + " w-20"} min="0.1" max="4" step="0.1" value={pv.speed ?? original?.speed ?? 1} onChange={event => { const speed = event.target.valueAsNumber; if (Number.isFinite(speed) && speed >= 0.1 && speed <= 4) onChange({ pv: { ...pv, speed } }); }}/></label>
      </div>
      {palette && <div className="grid grid-cols-2 gap-3 text-[11px] text-[var(--ink-2)] sm:grid-cols-3">{(Object.keys(paletteLabels) as (keyof PvPalette)[]).map(key => <label key={key} className="min-w-0">{paletteLabels[key]}<input aria-label={`PV ${paletteLabels[key]}`} type="color" className={control + " mt-1.5 block w-full !p-1"} value={palette[key].slice(0, 7)} onChange={event => onChange({ pv: { ...pv, ...(key === "background" ? { background: true } : {}), palette: { ...pv.palette, [key]: event.target.value } } })}/></label>)}</div>}
      {catalogError && <div role="status" className="flex items-center gap-2 text-[12px] text-[var(--ink-2)]">{catalogError}<button type="button" className={control} onClick={() => setCatalogAttempt(attempt => attempt + 1)}>重试</button></div>}
      <LyricsFontPicker value={value} disabled={disabled} onChange={font => onChange({ ...font, pv: { ...pv, font: undefined } })}/>
    </fieldset>}
  </div>;
}
