// Minimal GGUF header reader used to classify model files by their declared metadata instead of their filenames.
import fs from 'fs';

export type GgufRole = 'chat' | 'embedding' | 'projector';

export interface GgufMetadata {
  architecture: string;
  name: string;
  hasPooling: boolean;
  keys: string[];
}

const MAX_KEYS = 4096;
const MAX_CACHE_ENTRIES = 64;
const CHUNK = 1 << 16;
const FIXED_SIZES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const TYPE_UINT32 = 4;
const TYPE_STRING = 8;
const TYPE_ARRAY = 9;
const GGUF_MAGIC = 0x46554747;

interface CachedGgufEntry {
  size: number;
  mtimeMs: number;
  isLfsPointer?: boolean;
  hasMeta?: boolean;
  meta?: GgufMetadata | null;
}

const ggufCache = new Map<string, CachedGgufEntry>();

export function clearGgufMetadataCache(): void {
  ggufCache.clear();
}

function getStatEntry(filePath: string): { stat: fs.Stats; cached?: CachedGgufEntry } | null {
  try {
    const stat = fs.statSync(filePath);
    const cached = ggufCache.get(filePath);
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      ggufCache.delete(filePath);
      ggufCache.set(filePath, cached);
      return { stat, cached };
    }
    return { stat };
  } catch {
    ggufCache.delete(filePath);
    return null;
  }
}

function saveCacheEntry(filePath: string, entry: CachedGgufEntry): void {
  ggufCache.delete(filePath);
  ggufCache.set(filePath, entry);
  if (ggufCache.size > MAX_CACHE_ENTRIES) {
    const oldest = ggufCache.keys().next().value;
    if (oldest) ggufCache.delete(oldest);
  }
}

export function assertNotLfsPointer(filePath: string): void {
  const state = getStatEntry(filePath);
  if (state?.cached && typeof state.cached.isLfsPointer === 'boolean') {
    if (state.cached.isLfsPointer) {
      throw new Error(`Model weights have not been fetched: "${filePath}" is a Git LFS pointer. Run git lfs pull in the LLMCP directory, then retry.`);
    }
    return;
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = state?.stat ?? fs.fstatSync(fd);
    const header = Buffer.alloc(128);
    const length = fs.readSync(fd, header, 0, header.length, 0);
    const isLfs = header.subarray(0, length).toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1');
    saveCacheEntry(filePath, {
      ...(state?.cached ?? {}),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      isLfsPointer: isLfs
    });
    if (isLfs) {
      throw new Error(`Model weights have not been fetched: "${filePath}" is a Git LFS pointer. Run git lfs pull in the LLMCP directory, then retry.`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

class FileReader {
  private buf = Buffer.alloc(0);
  private start = 0;
  pos = 0;
  constructor(private readonly fd: number, private readonly size: number) {}

  private view(len: number): Buffer {
    if (!Number.isSafeInteger(len) || len < 0 || this.pos + len > this.size) throw new Error('GGUF truncated');
    if (this.pos < this.start || this.pos + len > this.start + this.buf.length) {
      const want = Math.min(Math.max(len, CHUNK), this.size - this.pos);
      const next = Buffer.alloc(want);
      fs.readSync(this.fd, next, 0, want, this.pos);
      this.buf = next;
      this.start = this.pos;
    }
    return this.buf.subarray(this.pos - this.start, this.pos - this.start + len);
  }

  u32(): number {
    const v = this.view(4).readUInt32LE(0);
    this.pos += 4;
    return v;
  }

  u64(): number {
    const v = Number(this.view(8).readBigUInt64LE(0));
    if (!Number.isSafeInteger(v)) throw new Error('GGUF integer exceeds supported range');
    this.pos += 8;
    return v;
  }

  skip(n: number): void {
    if (!Number.isSafeInteger(n) || n < 0 || this.pos + n > this.size) throw new Error('GGUF truncated');
    this.pos += n;
  }

  string(): string {
    const len = this.u64();
    if (len > 1 << 20) {
      this.skip(len);
      return '';
    }
    const s = this.view(len).toString('utf8');
    this.pos += len;
    return s;
  }
}

function skipValue(r: FileReader, type: number): void {
  if (type === TYPE_STRING) {
    r.skip(r.u64());
    return;
  }
  if (type === TYPE_ARRAY) {
    const elemType = r.u32();
    const count = r.u64();
    const fixed = FIXED_SIZES[elemType];
    if (fixed) {
      r.skip(fixed * count);
      return;
    }
    for (let i = 0; i < count; i++) skipValue(r, elemType);
    return;
  }
  const size = FIXED_SIZES[type];
  if (!size) throw new Error(`Unknown GGUF value type ${type}`);
  r.skip(size);
}

export function readGgufMetadata(filePath: string): GgufMetadata | null {
  const state = getStatEntry(filePath);
  if (state?.cached?.hasMeta) {
    return state.cached.meta
      ? { ...state.cached.meta, keys: state.cached.meta.keys.slice() }
      : null;
  }
  let fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = state?.stat ?? fs.fstatSync(fd);
    const r = new FileReader(fd, stat.size);
    if (r.u32() !== GGUF_MAGIC) {
      saveCacheEntry(filePath, {
        ...(state?.cached ?? {}),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        hasMeta: true,
        meta: null
      });
      return null;
    }
    const version = r.u32();
    if (version !== 2 && version !== 3) return null;
    r.u64();
    const kvCount = Math.min(r.u64(), MAX_KEYS);
    const meta: GgufMetadata = { architecture: '', name: '', hasPooling: false, keys: [] };
    for (let i = 0; i < kvCount; i++) {
      const key = r.string();
      const type = r.u32();
      meta.keys.push(key);
      if (key === 'general.architecture' && type === TYPE_STRING) meta.architecture = r.string();
      else if (key === 'general.name' && type === TYPE_STRING) meta.name = r.string();
      else if (key.endsWith('.pooling_type') && type === TYPE_UINT32) {
        meta.hasPooling = true;
        r.skip(4);
      } else skipValue(r, type);
    }
    saveCacheEntry(filePath, {
      ...(state?.cached ?? {}),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      hasMeta: true,
      meta
    });
    return { ...meta, keys: meta.keys.slice() };
  } catch {
    return null;
  } finally {
    if (fd >= 0) fs.closeSync(fd);
  }
}

export function isGgufFileBusy(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    fs.closeSync(fd);
    return false;
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
    return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
  }
}

/** Returns null when the file has no readable GGUF metadata so callers can fall back. */
export function classifyGgufRole(filePath: string): GgufRole | null {
  const meta = readGgufMetadata(filePath);
  if (!meta || !meta.architecture) return null;
  if (meta.architecture === 'clip' || meta.keys.some((k) => k.startsWith('clip.'))) return 'projector';
  if (meta.hasPooling) return 'embedding';
  return 'chat';
}
