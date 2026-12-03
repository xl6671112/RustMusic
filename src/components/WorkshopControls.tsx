import type { Config } from "../obsLyricsPresets";

export default function WorkshopControls({value,onChange}:{value:Config;onChange:(values:Config["customHtmlValues"])=>void}) {
  if(!value.workshopFile||!value.workshopControls?.length)return null;
  return <details className="mt-4 border-t border-[var(--line)] pt-3">
    <summary className="cursor-pointer text-[12px] font-medium text-[var(--ink-2)]">作品设置</summary>
    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">{value.workshopControls.map(setting=><label key={setting.id} className="min-w-0 text-[11px] text-[var(--ink-2)]">{setting.label}
      {setting.type==="color"?<input aria-label={setting.label} type="color" className="mt-2 block h-8 w-full" value={String(value.customHtmlValues[setting.id]??setting.defaultValue)} onChange={event=>onChange({...value.customHtmlValues,[setting.id]:event.target.value})}/>:<><span className="float-right text-[var(--ink-3)]">{value.customHtmlValues[setting.id]??setting.defaultValue}</span><input aria-label={setting.label} type="range" className="mt-2 w-full accent-[var(--accent)]" min={setting.min} max={setting.max} step={setting.step} value={Number(value.customHtmlValues[setting.id]??setting.defaultValue)} onChange={event=>onChange({...value.customHtmlValues,[setting.id]:+event.target.value})}/></>}
    </label>)}</div>
  </details>;
}
