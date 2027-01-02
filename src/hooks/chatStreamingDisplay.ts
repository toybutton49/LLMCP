export function createStreamingDisplayScheduler(
  setStreamingText: (value: string) => void,
  readText: () => string
) {
  let rafHandle: number | null = null;
  let pendingDisplayUpdate = false;

  const flushStreamingDisplay = () => {
    rafHandle = null;
    if (!pendingDisplayUpdate) return;
    pendingDisplayUpdate = false;
    setStreamingText(readText());
  };

  const scheduleStreamingDisplay = () => {
    pendingDisplayUpdate = true;
    if (rafHandle !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      rafHandle = requestAnimationFrame(flushStreamingDisplay);
    } else {
      flushStreamingDisplay();
    }
  };

  const cancelStreamingDisplaySchedule = () => {
    if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafHandle);
    }
    rafHandle = null;
    pendingDisplayUpdate = false;
  };

  return {
    scheduleStreamingDisplay,
    cancelStreamingDisplaySchedule
  };
}
