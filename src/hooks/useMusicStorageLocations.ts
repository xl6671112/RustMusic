import { useEffect, useState } from "react";
import { api } from "../api";
import type { MusicStorageLocation } from "../libraryFolders";

export function useMusicStorageLocations(refreshKey: unknown, enabled = true) {
  const [locations, setLocations] = useState<MusicStorageLocation[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    void api.storageLocationsGet().then(value => {
      if (!disposed) { setLocations(value); setError(""); }
    }).catch(reason => { if (!disposed) { setLocations(null); setError(String(reason)); } });
    return () => { disposed = true; };
  }, [refreshKey, enabled]);
  return { locations, error };
}
