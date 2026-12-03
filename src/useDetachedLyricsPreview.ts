import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Config } from "./obsLyricsPresets";

export function useDetachedLyricsPreview(settings: Config, report: (message: string) => void, available = true) {
  const [detached, setDetached] = useState(false), [busy, setBusy] = useState(false), [ready, setReady] = useState(false);
  const current = useRef(settings), mounted = useRef(false), pending = useRef(false), opened = useRef(false);
  const revision = useRef(0), sent = useRef(0), syncing = useRef(false);
  const closed = useRef(0);
  const active = useRef(available);
  active.current = available;
  current.current = settings;
  async function sync() {
    if (syncing.current || !opened.current) return;
    syncing.current = true;
    try {
      while (mounted.current && opened.current && sent.current < revision.current) {
        const next = revision.current;
        await invoke("update_lyrics_preview", { settings: current.current });
        sent.current = next;
      }
    } catch (error) {
      if (mounted.current) report(`更新独立预览失败：${String(error)}`);
    } finally { syncing.current = false; }
  }
  useEffect(() => {
    mounted.current = true;
    let disposed = false, remove: (() => void) | undefined;
    void listen("lyrics-preview-closed", () => {
      closed.current++;
      opened.current = false;
      if (mounted.current) setDetached(false);
    }).then(off => { if (!disposed) { remove = off; setReady(true); } else off(); }).catch(error => {
      if (mounted.current) report(`独立预览暂不可用：${String(error)}`);
    });
    return () => {
      disposed = true; mounted.current = false; opened.current = false; remove?.();
      void invoke("close_lyrics_preview").catch(() => {});
    };
  }, []);
  useEffect(() => { revision.current++; void sync(); }, [settings]);
  useEffect(() => { if (!available && opened.current) void toggle(false); }, [available]);
  async function toggle(enabled: boolean) {
    if (pending.current || !ready) return;
    pending.current = true; setBusy(true);
    try {
      if (enabled) {
        const beforeOpen = closed.current;
        setDetached(true);
        await invoke("open_lyrics_preview", { settings: current.current });
        if (beforeOpen !== closed.current) return;
        if (!mounted.current || !active.current) {
          await invoke("close_lyrics_preview");
          if (mounted.current) setDetached(false);
          return;
        }
        opened.current = true; revision.current++; await sync();
      } else {
        await invoke("close_lyrics_preview");
        opened.current = false;
        if (mounted.current) setDetached(false);
      }
    } catch (error) {
      if (mounted.current) { setDetached(opened.current); report(`独立预览操作失败：${String(error)}`); }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return { detached, busy: busy || !ready, toggle };
}
