import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "../store";

const directions = ["North", "NorthEast", "East", "SouthEast", "South", "SouthWest", "West", "NorthWest"] as const;

export default function WindowResizeHandles({ disabled }: { disabled: boolean }) {
  if (disabled) return null;
  return <>{directions.map(direction => <div key={direction} aria-hidden="true" data-window-resize={direction} className="window-resize-handle" onPointerDown={event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    void getCurrentWindow().startResizeDragging(direction).catch(reason => useStore.getState().toast(String(reason), "error"));
  }} />)}</>;
}
