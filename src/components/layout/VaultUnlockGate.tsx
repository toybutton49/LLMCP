import React, { useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
import { LlmcpLogo } from './LlmcpLogo';
import type { WorkspaceBranding } from '../../utils/workspaceTypes';

interface VaultUnlockGateProps {
  branding: WorkspaceBranding;
  onUnlock: (passphrase: string) => Promise<void>;
}

export const VaultUnlockGate: React.FC<VaultUnlockGateProps> = ({ branding, onUnlock }) => {
  const [passphrase, setPassphrase] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = passphrase.trim();
    if (clean.length < 4 || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      await onUnlock(clean);
      setPassphrase('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Invalid local vault passphrase.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-screen flex items-center justify-center bg-zinc-950 text-zinc-100 p-4">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900/70 p-6 space-y-5 shadow-2xl">
        <div className="flex items-center gap-3">
          <LlmcpLogo size="md" variant="mark" />
          <div className="min-w-0">
            <h1 className="text-base font-heading font-semibold text-zinc-100 truncate">
              {branding.appName || 'LLMCP'} Vault Locked
            </h1>
            <p className="text-xs text-zinc-400">
              Enter your local master passphrase to unlock workspace access.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="vault-unlock-passphrase"
              className="flex items-center gap-1.5 text-xs font-medium text-zinc-300"
            >
              <Lock className="w-3.5 h-3.5 text-accent" />
              <span>Master Passphrase</span>
            </label>
            <input
              id="vault-unlock-passphrase"
              type="password"
              autoFocus
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder="Enter passphrase (min 4 chars)"
              disabled={submitting}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus-accent"
            />
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              {errorMessage}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || passphrase.trim().length < 4}
            className="w-full px-4 py-2.5 rounded-lg bg-accent text-zinc-950 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Unlock className="w-3.5 h-3.5" />
            <span>{submitting ? 'Unlocking Vault...' : 'Unlock Local Vault'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
