(() => {
  if (location.hash === "#settings") return;
  let active = true;
  let preview = false;
  let baseline;
  let timer;
  const controller = new AbortController();
  const onMessage = (event) => {
    if (event.source === parent && event.data?.type === "obs-preview-settings") preview = true;
  };
  const stop = () => {
    active = false;
    clearTimeout(timer);
    controller.abort();
    removeEventListener("message", onMessage);
  };
  const poll = async () => {
    if (!active || preview) return;
    try {
      const response = await fetch("/lyrics-playback-sequence", { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`Lyrics playback sequence: ${response.status}`);
      const sequence = await response.text();
      if (!active || preview) return;
      if (/^\d+$/.test(sequence)) {
        if (baseline !== undefined && sequence !== baseline) {
          stop();
          location.reload();
          return;
        }
        baseline = sequence;
      }
    } catch {
      // Keep the current lyrics visible while the player is temporarily unavailable.
    }
    if (active && !preview) timer = setTimeout(poll, 500);
  };
  addEventListener("message", onMessage);
  addEventListener("pagehide", stop, { once: true });
  timer = setTimeout(poll, 500);
})();
