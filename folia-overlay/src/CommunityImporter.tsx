import React, { useEffect, useRef, useState } from "react";
import { inspectCommunityPackage } from "./community";

export default function CommunityImporter() {
  const origin = useRef<string | undefined>(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let request: { id: string; result: ReturnType<typeof inspectCommunityPackage> } | undefined;
    const receive = async (event: MessageEvent) => {
      if (event.source !== parent || event.data?.type !== "folia-community-inspect" || typeof event.data.requestId !== "string") return;
      if (origin.current !== undefined && event.origin !== origin.current) return;
      origin.current = event.origin;
      const requestId = event.data.requestId;
      try {
        if (request && request.id !== requestId) throw new Error("检查窗口正在处理另一个模组");
        request ??= { id: requestId, result: inspectCommunityPackage(event.data.package) };
        const modes = await request.result;
        if (active) parent.postMessage({ type: "folia-community-inspected", requestId, modes }, event.origin);
      } catch (problem) {
        const message = problem instanceof Error ? problem.message : String(problem);
        if (active) { setError(message); parent.postMessage({ type: "folia-community-inspected", requestId, modes: [], error: message }, event.origin); }
      }
    };
    window.addEventListener("message", receive);
    parent.postMessage({ type: "folia-community-importer-ready" }, "*");
    return () => { active = false; window.removeEventListener("message", receive); };
  }, []);
  return error ? <p role="alert">{error}</p> : null;
}
