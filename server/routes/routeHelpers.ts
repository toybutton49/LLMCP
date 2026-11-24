import type { Request, Response, NextFunction } from 'express';
import { sanitizeJsonObject } from '../../src/utils/endpointSecurity';

export type AsyncExpressHandler = (req: Request, res: Response) => Promise<void>;

export function asyncRoute(fn: AsyncExpressHandler) {
  return (req: Request, res: Response, next?: NextFunction): void => {
    void fn(req, res).catch((err) => {
      if (next) next(err);
      else throw err;
    });
  };
}

export function isPlainObjectBody(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isOptionalObjectBody(value: unknown): value is Record<string, unknown> | undefined {
  return value === undefined || isPlainObjectBody(value);
}

export function sanitizeObjectBody<T extends object>(input: unknown): T | null {
  if (!isPlainObjectBody(input)) return null;
  return sanitizeJsonObject(input as T);
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}
