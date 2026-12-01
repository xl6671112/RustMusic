import { invoke } from "@tauri-apps/api/core";
import { Keyboard, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { shortcutFor } from "../host-console/effect-shortcuts";

type Action = "toggle" | "prev" | "next";
type ShortcutStatus = { action: Action; binding: string | null; active: boolean; error: string | null };
const ACTIONS = [
  { action: "toggle", zh: "播放 / 暂停", en: "Play / Pause" },
  { action: "prev", zh: "上一首", en: "Previous Track" },
  { action: "next", zh: "下一首", en: "Next Track" },
] as const;

export default function PlayerShortcutsSettings() {
  const { tr } = useI18n();
  const [rows, setRows] = useState<ShortcutStatus[] | null>(null);
  const [recording, setRecording] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    invoke<ShortcutStatus[]>("player_shortcuts_get").then(value => { if (active) setRows(value); })
      .catch(reason => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, []);

  async function save(action: Action, binding: string | null) {
    if (pending.current) return;
    setError("");
    if (binding && rows?.some(row => row.action !== action && row.binding === binding)) {
      setError(tr("该组合键已分配给其他播放器操作。", "This shortcut is assigned to another player action."));
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      setRows(await invoke<ShortcutStatus[]>("player_shortcut_set", { action, binding }));
      setRecording(null);
    } catch (reason) { setError(String(reason)); }
    finally { pending.current = false; setBusy(false); }
  }

  return <div className="mt-5 pt-4 border-t border-[var(--line)]">
    <h3 className="flex items-center gap-2 text-[13px] font-semibold mb-3"><Keyboard size={15} />{tr("全局快捷键", "Global Shortcuts")}</h3>
    <div className="flex flex-col gap-2">
      {ACTIONS.map(({ action, zh, en }) => {
        const row = rows?.find(row => row.action === action);
        const label = tr(zh, en);
        return <div key={action}>
          <div className="flex items-center gap-3">
            <label htmlFor={`player-shortcut-${action}`} className="text-[12.5px] text-[var(--ink-2)] min-w-[116px] shrink-0">{label}</label>
            <input id={`player-shortcut-${action}`} readOnly disabled={!rows || busy}
              className="h-8 min-w-0 w-56 max-w-full px-2 text-[12px] rounded-lg border border-[var(--line)] bg-[var(--shade)] text-[var(--ink)] focus:outline-none focus:border-[var(--accent)] cursor-pointer disabled:opacity-40"
              value={recording === action ? tr("按下组合键…", "Press a shortcut…") : row?.binding || tr("未设置", "Not Set")}
              onFocus={() => { setRecording(action); setError(""); }}
              onClick={() => { setRecording(action); setError(""); }}
              onBlur={() => setRecording(null)}
              onKeyDown={event => {
                if (recording !== action) return;
                if (event.key === "Tab") return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") { setRecording(null); event.currentTarget.blur(); return; }
                const binding = shortcutFor(event.nativeEvent);
                if (!binding) return;
                if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
                  setError(tr("请同时按住 Ctrl、Alt、Shift 或 Win 组合设置快捷键。", "Include Ctrl, Alt, Shift or Win in the shortcut."));
                  return;
                }
                void save(action, binding);
              }} />
            <button type="button" className="btn-ghost w-8 h-8 shrink-0 rounded-lg disabled:opacity-30" disabled={!row?.binding || busy}
              title={tr(`清除${zh}快捷键`, `Clear ${en} shortcut`)} aria-label={tr(`清除${zh}快捷键`, `Clear ${en} shortcut`)} onClick={() => void save(action, null)}><X size={14} /></button>
          </div>
          {row?.error && <p role="alert" className="text-[11.5px] text-[#e0533f] mt-1">{row.error}</p>}
        </div>;
      })}
    </div>
    {error && <p role="alert" className="text-[12px] text-[#e0533f] mt-2">{error}</p>}
  </div>;
}
