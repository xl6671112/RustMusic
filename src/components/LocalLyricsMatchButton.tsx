import { Link2 } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../i18n";
import { useMusicStorageLocations } from "../hooks/useMusicStorageLocations";
import { libraryTrackSection } from "../libraryFolders";
import { useStore } from "../store";
import type { TrackMeta } from "../types";
import LocalLyricsBinding from "./LocalLyricsBinding";

export default function LocalLyricsMatchButton() {
  const { tr } = useI18n();
  const current = useStore(state => state.current);
  const tracks = useStore(state => state.tracks);
  const { locations } = useMusicStorageLocations(tracks, current?.kind === "track");
  const [matching, setMatching] = useState<TrackMeta | null>(null);
  const track = current?.kind === "track" ? tracks.find(item => item.id === current.id) : undefined;
  if (!track || !locations || libraryTrackSection(track, locations) !== "local") return null;
  return <>
    <button type="button" className="btn-ghost !h-7 !w-7 shrink-0 !rounded-md !p-0" title={tr("匹配歌词", "Match lyrics")} aria-label={tr("匹配歌词", "Match lyrics")} onClick={() => setMatching(track)}><Link2 size={14}/></button>
    {matching && <LocalLyricsBinding key={matching.id} track={matching} onClose={() => setMatching(null)}/>}
  </>;
}
