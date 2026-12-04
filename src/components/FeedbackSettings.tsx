import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Loader2, MessageSquare, Send, X } from "lucide-react";
import { useI18n } from "../i18n";

export default function FeedbackSettings({ className = "" }: { className?: string }) {
  const { tr } = useI18n();
  const [kind, setKind] = useState<"bug" | "suggestion">("bug");
  const [description, setDescription] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState<"export" | "submit" | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const working = useRef(false);
  const run = async (action: "export" | "submit") => {
    if (working.current) return;
    working.current = true;
    setBusy(action);
    setMessage("");
    setFailed(false);
    try {
      if (action === "export") {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const path = await save({ title: tr("导出脱敏诊断", "Export diagnostic report"), defaultPath: "RustMusic-diagnostics.json", filters: [{ name: "JSON", extensions: ["json"] }] });
        if (!path) return;
        await invoke("export_diagnostics", { path });
        setMessage(tr("诊断已导出", "Diagnostic report exported"));
      } else {
        const result = await invoke<{ id: number; status: string }>("submit_feedback", { kind, description, contact });
        setMessage(tr(`已收到反馈，编号 ${result.id}`, `Feedback received. Reference ${result.id}`));
        setDescription("");
      }
    } catch (error) {
      setFailed(true);
      setMessage(String(error));
    } finally { working.current = false; setBusy(null); }
  };
  const valid = Array.from(description.trim()).length >= 10 && Array.from(description).length <= 6000 && Array.from(contact).length <= 200;
  return <section className={className} aria-label={tr("反馈问题", "Feedback")}>
    <h3 className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink)]"><MessageSquare size={16} />{tr("反馈问题", "Feedback")}</h3>
    <fieldset className="mt-4 flex flex-wrap gap-4 text-[13px]" disabled={busy !== null}>
      <legend className="sr-only">{tr("反馈类型", "Feedback type")}</legend>
      <label className="flex items-center gap-2"><input type="radio" name="feedback-kind" value="bug" checked={kind === "bug"} onChange={() => setKind("bug")} />{tr("报告 Bug", "Report a bug")}</label>
      <label className="flex items-center gap-2"><input type="radio" name="feedback-kind" value="suggestion" checked={kind === "suggestion"} onChange={() => setKind("suggestion")} />{tr("意见建议", "Suggestion")}</label>
    </fieldset>
    <label className="mt-4 block text-[12px] text-[var(--ink-2)]">{tr("详细描述", "Description")}
      <textarea value={description} onChange={e => setDescription(e.target.value)} disabled={busy !== null} rows={5} maxLength={12000} className="mt-2 w-full resize-y rounded-md border border-[var(--line)] bg-[var(--bg)] p-3 text-[13px] text-[var(--ink)]" placeholder={tr("请描述出现问题的步骤、预期结果和实际情况（10 至 6000 字）", "Describe the steps, expected result and what happened (10 to 6000 characters)")} />
    </label>
    <label className="mt-3 block text-[12px] text-[var(--ink-2)]">{tr("联系方式（可选）", "Contact (optional)")}
      <input value={contact} onChange={e => setContact(e.target.value)} disabled={busy !== null} maxLength={200} className="mt-2 w-full rounded-md border border-[var(--line)] bg-[var(--bg)] p-2 text-[13px] text-[var(--ink)]" />
    </label>
    <p className="mt-3 text-[12px] leading-relaxed text-[var(--ink-3)]">{kind === "bug" ? tr("提交 Bug 时会附带脱敏诊断：版本、运行环境、近期错误和启动日志。不会上传帐号凭据、歌曲或配置原文。", "Bug reports include redacted diagnostics: version, environment, recent errors and startup logs. Account credentials, music and raw settings are excluded.") : tr("意见建议只提交描述和可选联系方式，不附带日志。", "Suggestions include your description and optional contact details, without logs.")}</p>
    <div className="mt-4 flex flex-wrap gap-2">
      <button type="button" className="btn-secondary flex items-center gap-2" disabled={busy !== null} onClick={() => void run("export")}>{busy === "export" ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}{tr("导出诊断", "Export diagnostics")}</button>
      <button type="button" className="btn-primary flex items-center gap-2" disabled={!valid || busy !== null} onClick={() => void run("submit")}>{busy === "submit" ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}{tr("提交反馈", "Send feedback")}</button>
    </div>
    {message && <p role={failed ? "alert" : "status"} className={`mt-3 break-words text-[12px] ${failed ? "text-red-500" : "text-[var(--ink-2)]"}`}>{message}</p>}
  </section>;
}

export function DiagnosticsRecovery() {
  const { tr } = useI18n();
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let active = true;
    void invoke<{ previousAbnormalExit: boolean }>("get_diagnostics_status").then(value => { if (active) setVisible(value.previousAbnormalExit); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!visible) return null;
  return <>
    <aside className="fixed bottom-24 right-4 z-[90] flex max-w-[calc(100vw-2rem)] flex-wrap items-center gap-3 rounded-md border border-[var(--line)] bg-[var(--bg)] p-3 text-[12px] text-[var(--ink)] shadow-lg" aria-label={tr("退出恢复", "Session recovery")}>
      <span>{tr("上次播放器未正常退出", "The previous session ended unexpectedly")}</span>
      <button type="button" className="btn-secondary" onClick={() => setOpen(true)}>{tr("诊断与反馈", "Diagnostics and feedback")}</button>
      <button type="button" className="p-1" title={tr("关闭提示", "Dismiss")} aria-label={tr("关闭提示", "Dismiss")} onClick={() => { void invoke("dismiss_diagnostics_recovery").then(() => setVisible(false)).catch(() => setVisible(false)); }}><X size={16} /></button>
    </aside>
    {open && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label={tr("诊断与反馈", "Diagnostics and feedback")} className="relative max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-lg bg-[var(--bg)] p-6 text-[var(--ink)] shadow-xl" onClick={e => e.stopPropagation()}>
        <button type="button" ref={close} className="absolute right-3 top-3 p-1" title={tr("关闭", "Close")} aria-label={tr("关闭", "Close")} onClick={() => setOpen(false)}><X size={18} /></button>
        <FeedbackSettings />
      </div>
    </div>}
  </>;
}
