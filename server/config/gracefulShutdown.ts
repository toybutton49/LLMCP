export interface GracefulShutdownOptions {
  onBeforeClose?: () => void;
  closeServer: () => Promise<void>;
  cleanupTasks: Array<() => void | Promise<void>>;
  timeoutMs?: number;
  onExit: (code: number) => void;
  onError?: (error: unknown) => void;
}

export function createGracefulShutdownHandler(options: GracefulShutdownOptions): (signal: string) => Promise<void> {
  let activeShutdown: Promise<void> | null = null;
  const timeoutMs = Math.max(100, options.timeoutMs ?? 5000);

  return (signal: string): Promise<void> => {
    if (activeShutdown) return activeShutdown;

    activeShutdown = (async () => {
      let exitCode = 0;
      const forceTimer = setTimeout(() => {
        options.onExit(1);
      }, timeoutMs);
      forceTimer.unref?.();

      try {
        options.onBeforeClose?.();
        const serverClosePromise = options.closeServer().catch((err: unknown) => {
          exitCode = 1;
          options.onError?.(err);
        });
        const cleanupResults = await Promise.allSettled(
          options.cleanupTasks.map((task) => Promise.resolve().then(task))
        );
        for (const result of cleanupResults) {
          if (result.status === 'rejected') {
            exitCode = 1;
            options.onError?.(result.reason);
          }
        }
        await serverClosePromise;
      } catch (error) {
        exitCode = 1;
        options.onError?.(error);
      } finally {
        clearTimeout(forceTimer);
        void signal;
        options.onExit(exitCode);
      }
    })();

    return activeShutdown;
  };
}
