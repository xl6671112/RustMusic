import { RectangleHorizontal, RectangleVertical } from "lucide-react";
import type { LyricsOrientation } from "../lyricsOrientation";

export default function LyricsOrientationSettings({ value = "landscape", disabled, onChange }: {
  value?: LyricsOrientation; disabled?: boolean; onChange: (orientation: LyricsOrientation) => void;
}) {
  return <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--ink-2)]">
    <span>画布方向</span>
    <div role="radiogroup" aria-label="歌词画布方向" className="inline-flex overflow-hidden rounded-md border border-[var(--line)]">
      {([ ["landscape", "横屏 16:9", RectangleHorizontal], ["portrait", "竖屏 9:16", RectangleVertical] ] as const).map(([orientation, label, Icon]) => <button
        key={orientation} type="button" role="radio" aria-checked={value === orientation} aria-label={label} disabled={disabled}
        className={"inline-flex h-9 items-center gap-1.5 px-3 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] disabled:opacity-50 " + (value === orientation ? "bg-[var(--accent-dim)] text-[var(--accent)]" : "bg-[var(--shade)]")}
        onClick={() => onChange(orientation)}><Icon size={15}/>{label}</button>)}
    </div>
  </div>;
}
