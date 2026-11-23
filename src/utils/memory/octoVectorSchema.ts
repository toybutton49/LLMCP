/**
 * Fixed structure of the Octo vector database file. Record values are mutable, but every
 * record is serialized with exactly these keys (absent values are written as null) and
 * anything that does not match is rejected instead of being silently persisted.
 */
import type {
  VectorDbFileSchema,
  VectorDbRecord,
  VectorRecordOriginRole,
  VectorRecordType
} from './octoVectorTypes';

export const VECTOR_DB_FILE_VERSION = 3;

export const VECTOR_DB_FILE_KEYS = ['version', 'embeddingModel', 'dimensions', 'updatedAt', 'records'] as const;

export const VECTOR_RECORD_KEYS = [
  'cuid', 'sourceKey', 'recordType', 'originRole', 'sessionId', 'sessionTitle', 'role', 'title', 'text',
  'embeddingVector', 'embeddingModel', 'embeddingRevision', 'embeddingHash', 'embeddingNormalized',
  'pinned', 'importance', 'sourceActive', 'createdAt', 'updatedAt'
] as const satisfies ReadonlyArray<keyof VectorDbRecord>;

type VectorRecordKey = (typeof VECTOR_RECORD_KEYS)[number];
// Compile-time guarantee that the key list covers every VectorDbRecord field.
type MissingRecordKeys = Exclude<keyof VectorDbRecord, VectorRecordKey>;
const recordKeysAreComplete: MissingRecordKeys extends never ? true : never = true;
void recordKeysAreComplete;

const RECORD_TYPES: readonly VectorRecordType[] = ['conversation_turn', 'memory_directive'];
const ORIGIN_ROLES: readonly VectorRecordOriginRole[] = ['persistent_rule', 'user', 'tool_verified', 'assistant_synthesis'];
const MESSAGE_ROLES = ['user', 'assistant', 'tool'] as const;

export class VectorSchemaError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VectorSchemaError';
  }
}

function fail(sourceKey: unknown, detail: string): never {
  throw new VectorSchemaError(`Vector record ${typeof sourceKey === 'string' ? sourceKey : '(unknown)'} ${detail}`);
}

function optionalString(raw: Record<string, unknown>, key: VectorRecordKey): string | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') fail(raw.sourceKey, `field "${key}" must be a string`);
  return value;
}

function requiredString(raw: Record<string, unknown>, key: VectorRecordKey): string {
  const value = raw[key];
  if (typeof value !== 'string' || !value.trim()) fail(raw.sourceKey, `field "${key}" must be a nonempty string`);
  return value;
}

function optionalBoolean(raw: Record<string, unknown>, key: VectorRecordKey): boolean | undefined {
  const value = raw[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') fail(raw.sourceKey, `field "${key}" must be a boolean`);
  return value;
}

/** Validates a record against the fixed schema and returns it with only the schema's keys. */
export function validateVectorRecord(raw: unknown): VectorDbRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new VectorSchemaError('Vector record must be a JSON object');
  }
  const record = raw as Record<string, unknown>;
  const allowed = new Set<string>(VECTOR_RECORD_KEYS);
  const unknownKeys = Object.keys(record).filter((key) => !allowed.has(key));
  if (unknownKeys.length > 0) fail(record.sourceKey, `has fields outside the schema: ${unknownKeys.join(', ')}`);

  const recordType = record.recordType as VectorRecordType;
  if (!RECORD_TYPES.includes(recordType)) fail(record.sourceKey, `has unsupported recordType "${String(record.recordType)}"`);
  const originRole = record.originRole as VectorRecordOriginRole;
  if (!ORIGIN_ROLES.includes(originRole)) fail(record.sourceKey, `has unsupported originRole "${String(record.originRole)}"`);
  const role = optionalString(record, 'role');
  if (role !== undefined && !(MESSAGE_ROLES as readonly string[]).includes(role)) fail(record.sourceKey, `has unsupported role "${role}"`);

  const vector = record.embeddingVector;
  if (vector !== undefined && vector !== null &&
      (!Array.isArray(vector) || !vector.every((value) => typeof value === 'number' && Number.isFinite(value)))) {
    fail(record.sourceKey, 'field "embeddingVector" must be an array of finite numbers');
  }
  const importance = record.importance;
  if (importance !== undefined && importance !== null && (typeof importance !== 'number' || !Number.isFinite(importance))) {
    fail(record.sourceKey, 'field "importance" must be a finite number');
  }
  if (typeof record.sourceActive !== 'boolean') fail(record.sourceKey, 'field "sourceActive" must be a boolean');
  if (typeof record.title !== 'string') fail(record.sourceKey, 'field "title" must be a string');

  return {
    cuid: requiredString(record, 'cuid'),
    sourceKey: requiredString(record, 'sourceKey'),
    recordType,
    originRole,
    sessionId: optionalString(record, 'sessionId'),
    sessionTitle: optionalString(record, 'sessionTitle'),
    role: role as VectorDbRecord['role'],
    title: record.title,
    text: requiredString(record, 'text'),
    embeddingVector: Array.isArray(vector) ? (vector as number[]).slice() : undefined,
    embeddingModel: optionalString(record, 'embeddingModel'),
    embeddingRevision: optionalString(record, 'embeddingRevision'),
    embeddingHash: optionalString(record, 'embeddingHash'),
    embeddingNormalized: optionalBoolean(record, 'embeddingNormalized'),
    pinned: optionalBoolean(record, 'pinned'),
    importance: typeof importance === 'number' ? importance : undefined,
    sourceActive: record.sourceActive,
    createdAt: requiredString(record, 'createdAt'),
    updatedAt: requiredString(record, 'updatedAt')
  };
}

/** Serializes a validated record with every schema key present, in schema order. */
export function serializeVectorRecord(record: VectorDbRecord): Record<VectorRecordKey, unknown> {
  const valid = validateVectorRecord(record);
  const out = {} as Record<VectorRecordKey, unknown>;
  for (const key of VECTOR_RECORD_KEYS) out[key] = valid[key] ?? null;
  return out;
}

export function validateVectorFileHeader(parsed: unknown): Omit<VectorDbFileSchema, 'records'> & { records: unknown[] } {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VectorSchemaError('Vector database file must be a JSON object');
  }
  const file = parsed as Record<string, unknown>;
  if (!Array.isArray(file.records)) throw new VectorSchemaError('Vector database file must contain a records array');
  if (typeof file.version !== 'number') throw new VectorSchemaError('Vector database file must declare a numeric version');
  if (file.version === VECTOR_DB_FILE_VERSION) {
    const allowed = new Set<string>(VECTOR_DB_FILE_KEYS);
    const unknownKeys = Object.keys(file).filter((key) => !allowed.has(key));
    if (unknownKeys.length > 0) {
      throw new VectorSchemaError(`Vector database file has fields outside the schema: ${unknownKeys.join(', ')}`);
    }
  }
  return {
    version: file.version,
    embeddingModel: typeof file.embeddingModel === 'string' ? file.embeddingModel : null,
    dimensions: typeof file.dimensions === 'number' ? file.dimensions : 0,
    updatedAt: typeof file.updatedAt === 'string' ? file.updatedAt : '',
    records: file.records
  };
}
