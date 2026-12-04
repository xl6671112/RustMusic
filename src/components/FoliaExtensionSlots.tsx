import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getExtensionSnapshot, subscribeExtensions, mountExtensionSurface, mountExtensionSlot, type ExtensionSurface } from "../foliaExtensions/controller";

export function FoliaProgressSlot({ slot, className }: { slot: "progress.leading" | "progress.trailing" | "progress.track" | "player.stage.back" | "player.stage.front" | "app.overlay"; className?: string }) {
  const state = useSyncExternalStore(subscribeExtensions, getExtensionSnapshot);
  const container = useRef<HTMLDivElement>(null);
  const active = state.running && state.slots.includes(slot);
  useEffect(() => {
    if (!active || !container.current) return;
    return mountExtensionSlot(container.current, slot);
  }, [active, slot]);
  return active ? <div ref={container} className={className || (slot === "progress.track" || slot === "app.overlay" || slot.startsWith("player.stage.") ? "absolute inset-0 pointer-events-none" : "flex shrink-0 items-center")} data-folium-slot={slot} /> : null;
}

export default function FoliaExtensionSlots({ surface }: { surface: ExtensionSurface }) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    if (!container.current) return;
    try { return mountExtensionSurface(container.current, surface); }
    catch (error) { setError(String(error)); }
  }, [surface.kind, surface.id]);
  return <div className="folia-extension-surface min-w-0 flex-1" data-folium-part="community-extension">
    {error && <p role="alert" className="px-4 py-3 text-[12px] text-red-400 break-words">{error}</p>}
    <div ref={container} className="min-h-[360px] min-w-0" />
  </div>;
}
