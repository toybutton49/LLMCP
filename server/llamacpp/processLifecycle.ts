import { execFile, type ChildProcess } from 'node:child_process';

export async function stopLlamaChildProcess(
  child: ChildProcess | null,
  options: {
    errorMessage: string;
    graceMs?: number;
    totalTimeoutMs?: number;
    rejectOnFailedKill?: boolean;
  }
): Promise<void> {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  const { errorMessage, graceMs = 2500, totalTimeoutMs = 5000, rejectOnFailedKill = false } = options;
  const pid = child.pid;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(forceTimer);
      clearTimeout(failTimer);
      child.removeListener('close', onClose);
      child.removeListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onClose = () => finish();
    const onError = (error: Error) => finish(new Error(errorMessage, { cause: error }));
    const failTimer = setTimeout(() => finish(new Error(errorMessage)), totalTimeoutMs);
    const forceTimer = setTimeout(() => {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
      } else {
        try { child.kill('SIGKILL'); } catch { /* timeout reports failure */ }
      }
    }, graceMs);
    child.once('close', onClose);
    child.once('error', onError);
    try {
      if (!child.kill()) {
        if (child.exitCode !== null || child.signalCode !== null) finish();
        else if (rejectOnFailedKill) finish(new Error(errorMessage));
      }
    } catch (error) {
      if (child.exitCode !== null || child.signalCode !== null) finish();
      else finish(new Error(errorMessage, { cause: error }));
    }
  });
}
