import type { Request, Response, NextFunction } from 'express';
import type { LocalDatabaseSchema } from '../db/localDatabase';

function normalizeApiSubPath(rawPath: string): string {
  const queryIndex = rawPath.indexOf('?');
  return (queryIndex === -1 ? rawPath : rawPath.slice(0, queryIndex)).toLowerCase();
}

export function isVaultAllowedWhenLocked(method: string, apiSubPath: string): boolean {
  const cleanMethod = method.trim().toUpperCase();
  const cleanPath = normalizeApiSubPath(apiSubPath);
  if (cleanMethod === 'GET' && cleanPath === '/local-auth/status') return true;
  if (cleanMethod === 'POST' && cleanPath === '/local-auth/verify') return true;
  return false;
}

export function createVaultLockMiddleware(
  getLocalDb: () => Pick<LocalDatabaseSchema, 'vaultLocked' | 'vaultMasterHash'>
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const localDb = getLocalDb();
    if (!localDb.vaultLocked) {
      next();
      return;
    }
    if (isVaultAllowedWhenLocked(req.method, req.path)) {
      next();
      return;
    }
    res.status(423).json({
      error: 'Local vault is locked. Unlock the vault with your passphrase to continue.',
      code: 'VAULT_LOCKED',
      vaultLocked: true,
      hasMasterPassphrase: Boolean(localDb.vaultMasterHash)
    });
  };
}
