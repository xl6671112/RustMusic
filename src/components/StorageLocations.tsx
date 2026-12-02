import { useEffect, useState } from "react";
import { ArrowRightLeft, FolderOpen, Loader2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { useStore } from "../store";

type Kind = "cache" | "downloads" | "accompaniment";
type Location = { kind: Kind; path: string; default: string };

export default function StorageLocations() {
  const { tr } = useI18n();
  const [locations, setLocations] = useState<Location[]>([]);
  const [busy, setBusy] = useState<Kind | null>(null);

  const refresh = () => api.storageLocationsGet().then(setLocations);
  useEffect(() => { void refresh().catch((error) => useStore.getState().toast(String(error), "error")); }, []);

  const migrate = async (kind: Kind) => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const target = await open({ directory: true, multiple: false, title: tr("选择新位置", "Choose a new location") });
      if (!target || typeof target !== "string") return;
      const current = locations.find((item) => item.kind === kind)?.path;
      if (target === current) return;
      const confirmed = window.confirm(tr(
        "将在所选位置创建播放器专用子文件夹并迁移已有文件。请先等待下载、扫描和伴奏处理完成；目标子文件夹必须为空。继续吗？",
        "Create a dedicated player subfolder here and move existing files? Wait for downloads, scans and accompaniment tasks to finish; the destination subfolder must be empty."
      ));
      if (!confirmed) return;
      setBusy(kind);
      await api.storageLocationMigrate(kind, target);
      await refresh();
      await useStore.getState().refreshTracks();
      await useStore.getState().refreshFolders();
      if (kind === "cache") await useStore.getState().refreshCacheBytes();
      useStore.getState().toast(tr("存储位置已迁移", "Storage location migrated"), "success");
    } catch (error) {
      useStore.getState().toast(String(error), "error");
      await refresh().catch(() => {});
      await useStore.getState().refreshTracks();
      await useStore.getState().refreshFolders();
    } finally {
      setBusy(null);
    }
  };

  const labels: Record<Kind, [string, string]> = {
    cache: ["播放缓存", "Playback cache"],
    downloads: ["下载歌曲", "Downloaded music"],
    accompaniment: ["AI 伴奏", "AI accompaniment"],
  };

  return <div className="space-y-3">
    {locations.map((location) => {
      const label = labels[location.kind];
      return <div key={location.kind} className="flex min-w-0 items-center gap-3 border-b border-[var(--line)] pb-3 last:border-0 last:pb-0">
        <span className="w-24 shrink-0 text-[12px] font-medium text-[var(--ink-2)]">{tr(...label)}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink)]" title={location.path}>{location.path}</span>
        <button type="button" className="btn-secondary !p-1.5" title={tr("打开文件夹", "Open folder")} aria-label={tr("打开文件夹", "Open folder")} onClick={() => void api.openFolder(location.path).catch((error) => useStore.getState().toast(String(error), "error"))}>
          <FolderOpen size={14} />
        </button>
        <button type="button" className="btn-secondary !py-1.5 !px-2.5 flex shrink-0 items-center gap-1.5" disabled={busy !== null} onClick={() => void migrate(location.kind)}>
          {busy === location.kind ? <Loader2 size={13} className="animate-spin" /> : <ArrowRightLeft size={13} />}
          {tr("迁移…", "Move…")}
        </button>
      </div>;
    })}
    {!locations.length && <div className="text-[12px] text-[var(--ink-3)]">{tr("正在读取存储位置…", "Loading storage locations…")}</div>}
  </div>;
}
