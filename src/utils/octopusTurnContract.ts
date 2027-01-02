import type { ReasoningEffortLevel } from './workspaceTypes';

export const OCTOPUS_TURN_SCHEMA_VERSION = '1.0';
export const OCTOPUS_TURN_KIND = 'octopus_turn';

export interface OctopusTurnThinking {
  enabled: true;
  effort: ReasoningEffortLevel;
}

export interface OctopusTurnBudgets {
  contextWindowTokens: number | null;
  activeContextBudgetTokens: number | null;
  responseLimitTokens: number;
  thinkingCapTokens: number;
  contextPressure: OctopusTurnContextPressure | null;
}

export interface OctopusTurnContextPressure {
  usedTokens: number;
  usedPercent: number;
  thresholdPercent: number;
  pressure: 'normal' | 'high';
  pressureAdjusted: boolean;
  compactedMessageCount: number;
}

export interface OctopusTurnClock {
  localDate: string;
  dayOfWeek: string;
  localTime: string;
  timezone: string;
  utcOffset: string;
  isoTimestamp: string;
}

export interface OctopusTurnDirective {
  category: string;
  key: string;
  fact: string;
  promptType: 'system' | 'user' | null;
}

export interface OctopusTurnToolResult {
  tool: string;
  input: string;
  output: string;
}

export interface OctopusTurnWebSearch {
  enabled: true;
}

export interface OctopusTurn {
  readonly schemaVersion: typeof OCTOPUS_TURN_SCHEMA_VERSION;
  readonly kind: typeof OCTOPUS_TURN_KIND;
  sessionId: string;
  modelId: string;
  userPrompt: string;
  thinking: OctopusTurnThinking | null;
  budgets: OctopusTurnBudgets;
  clock: OctopusTurnClock;
  directives: OctopusTurnDirective[];
  omittedDirectiveCount: number;
  retrievedMemory: string | null;
  compactedSummary: string | null;
  tools: string[];
  webSearch: OctopusTurnWebSearch | null;
  toolResults: OctopusTurnToolResult[] | null;
}

const requiredKeys = [
  'schemaVersion',
  'kind',
  'sessionId',
  'modelId',
  'userPrompt',
  'budgets',
  'clock',
  'directives',
  'tools'
];

const optionalKeys = [
  'thinking',
  'omittedDirectiveCount',
  'retrievedMemory',
  'compactedSummary',
  'webSearch',
  'toolResults'
];

const budgetKeys = [
  'contextWindowTokens',
  'activeContextBudgetTokens',
  'responseLimitTokens',
  'thinkingCapTokens',
  'contextPressure'
];

const pressureKeys = [
  'usedTokens',
  'usedPercent',
  'thresholdPercent',
  'pressure',
  'pressureAdjusted',
  'compactedMessageCount'
];

const clockKeys = [
  'localDate',
  'dayOfWeek',
  'localTime',
  'timezone',
  'utcOffset',
  'isoTimestamp'
];

const thinkingKeys = ['enabled', 'effort'];
const directiveKeys = ['category', 'key', 'fact', 'promptType'];
const toolResultKeys = ['tool', 'input', 'output'];
const webSearchKeys = ['enabled'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyAllowedKeys(
  value: Record<string, unknown>,
  required: string[],
  optional: string[]
): boolean {
  const keys = Object.keys(value);
  for (const key of keys) {
    if (!required.includes(key) && !optional.includes(key)) return false;
  }
  return required.every((key) => Object.hasOwn(value, key));
}

function hasExactKeys(value: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function sealOctopusTurn(value: OctopusTurn): OctopusTurn {
  Object.defineProperty(value, 'schemaVersion', { writable: false });
  Object.defineProperty(value, 'kind', { writable: false });
  Object.seal(value.budgets);
  if (value.budgets.contextPressure) Object.seal(value.budgets.contextPressure);
  Object.seal(value.clock);
  if (value.thinking) Object.seal(value.thinking);
  if (value.webSearch) Object.seal(value.webSearch);
  for (const directive of value.directives) Object.seal(directive);
  if (value.toolResults) {
    for (const result of value.toolResults) Object.seal(result);
  }
  return Object.seal(value);
}

function parseThinking(value: unknown): OctopusTurnThinking | null {
  if (value === undefined || value === null) return null;
  if (
    !isRecord(value) ||
    !hasExactKeys(value, thinkingKeys) ||
    value.enabled !== true ||
    (value.effort !== 'low' && value.effort !== 'medium' && value.effort !== 'high')
  ) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return { enabled: true, effort: value.effort };
}

function parsePressure(value: unknown): OctopusTurnContextPressure | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !hasExactKeys(value, pressureKeys) ||
    !isNonNegativeNumber(value.usedTokens) ||
    !isNonNegativeNumber(value.usedPercent) ||
    !isNonNegativeNumber(value.thresholdPercent) ||
    (value.pressure !== 'normal' && value.pressure !== 'high') ||
    typeof value.pressureAdjusted !== 'boolean' ||
    !isNonNegativeNumber(value.compactedMessageCount)
  ) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return {
    usedTokens: value.usedTokens,
    usedPercent: value.usedPercent,
    thresholdPercent: value.thresholdPercent,
    pressure: value.pressure,
    pressureAdjusted: value.pressureAdjusted,
    compactedMessageCount: value.compactedMessageCount
  };
}

function parseBudgets(value: unknown): OctopusTurnBudgets {
  if (!isRecord(value) || !hasExactKeys(value, budgetKeys)) {
    throw new Error('Octopus turn must use the exact structured JSON envelope.');
  }
  if (
    !(value.contextWindowTokens === null || isNonNegativeNumber(value.contextWindowTokens)) ||
    !(value.activeContextBudgetTokens === null || isNonNegativeNumber(value.activeContextBudgetTokens)) ||
    !isNonNegativeNumber(value.responseLimitTokens) ||
    !isNonNegativeNumber(value.thinkingCapTokens)
  ) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return {
    contextWindowTokens: value.contextWindowTokens,
    activeContextBudgetTokens: value.activeContextBudgetTokens,
    responseLimitTokens: value.responseLimitTokens,
    thinkingCapTokens: value.thinkingCapTokens,
    contextPressure: parsePressure(value.contextPressure)
  };
}

function parseClock(value: unknown): OctopusTurnClock {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, clockKeys) ||
    !isNonEmptyString(value.localDate) ||
    !isNonEmptyString(value.dayOfWeek) ||
    !isNonEmptyString(value.localTime) ||
    !isNonEmptyString(value.timezone) ||
    !isNonEmptyString(value.utcOffset) ||
    !isNonEmptyString(value.isoTimestamp)
  ) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return {
    localDate: value.localDate,
    dayOfWeek: value.dayOfWeek,
    localTime: value.localTime,
    timezone: value.timezone,
    utcOffset: value.utcOffset,
    isoTimestamp: value.isoTimestamp
  };
}

function parseDirectives(value: unknown): OctopusTurnDirective[] {
  if (!Array.isArray(value)) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  const directives: OctopusTurnDirective[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, directiveKeys) ||
      !isNonEmptyString(item.category) ||
      !isNonEmptyString(item.key) ||
      !isNonEmptyString(item.fact) ||
      !(item.promptType === null || item.promptType === 'system' || item.promptType === 'user')
    ) {
      throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
    }
    directives.push({
      category: item.category,
      key: item.key,
      fact: item.fact,
      promptType: item.promptType
    });
  }
  return directives;
}

function parseTools(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((tool) => isNonEmptyString(tool))) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return [...value];
}

function parseWebSearch(value: unknown): OctopusTurnWebSearch | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, webSearchKeys) || value.enabled !== true) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return { enabled: true };
}

function parseToolResults(value: unknown): OctopusTurnToolResult[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  const results: OctopusTurnToolResult[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, toolResultKeys) ||
      !isNonEmptyString(item.tool) ||
      typeof item.input !== 'string' ||
      typeof item.output !== 'string'
    ) {
      throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
    }
    results.push({ tool: item.tool, input: item.input, output: item.output });
  }
  return results;
}

export function parseOctopusTurn(value: unknown): OctopusTurn {
  if (!isRecord(value) || !hasOnlyAllowedKeys(value, requiredKeys, optionalKeys)) {
    throw new Error('Octopus turn must use the exact structured JSON envelope.');
  }
  if (
    value.schemaVersion !== OCTOPUS_TURN_SCHEMA_VERSION ||
    value.kind !== OCTOPUS_TURN_KIND ||
    !isNonEmptyString(value.sessionId) ||
    !isNonEmptyString(value.modelId) ||
    !isNonEmptyString(value.userPrompt)
  ) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  const omittedDirectiveCount =
    value.omittedDirectiveCount === undefined || value.omittedDirectiveCount === null
      ? 0
      : value.omittedDirectiveCount;
  if (!isNonNegativeNumber(omittedDirectiveCount) || !Number.isInteger(omittedDirectiveCount)) {
    throw new Error('Octopus turn contains invalid values for its structured JSON envelope.');
  }
  return sealOctopusTurn({
    schemaVersion: OCTOPUS_TURN_SCHEMA_VERSION,
    kind: OCTOPUS_TURN_KIND,
    sessionId: value.sessionId.trim(),
    modelId: value.modelId.trim(),
    userPrompt: value.userPrompt,
    thinking: parseThinking(value.thinking),
    budgets: parseBudgets(value.budgets),
    clock: parseClock(value.clock),
    directives: parseDirectives(value.directives),
    omittedDirectiveCount,
    retrievedMemory: optionalText(value.retrievedMemory),
    compactedSummary: optionalText(value.compactedSummary),
    tools: parseTools(value.tools),
    webSearch: parseWebSearch(value.webSearch),
    toolResults: parseToolResults(value.toolResults)
  });
}

export function buildOctopusTurn(params: {
  sessionId: string;
  modelId: string;
  userPrompt: string;
  thinking: OctopusTurnThinking | null;
  budgets: OctopusTurnBudgets;
  clock: OctopusTurnClock;
  directives: OctopusTurnDirective[];
  omittedDirectiveCount?: number;
  retrievedMemory?: string | null;
  compactedSummary?: string | null;
  tools: string[];
  webSearch: OctopusTurnWebSearch | null;
  toolResults?: OctopusTurnToolResult[] | null;
}): OctopusTurn {
  return parseOctopusTurn({
    schemaVersion: OCTOPUS_TURN_SCHEMA_VERSION,
    kind: OCTOPUS_TURN_KIND,
    sessionId: params.sessionId,
    modelId: params.modelId,
    userPrompt: params.userPrompt,
    thinking: params.thinking,
    budgets: params.budgets,
    clock: params.clock,
    directives: params.directives,
    omittedDirectiveCount: params.omittedDirectiveCount ?? 0,
    retrievedMemory: params.retrievedMemory ?? null,
    compactedSummary: params.compactedSummary ?? null,
    tools: params.tools,
    webSearch: params.webSearch,
    toolResults: params.toolResults ?? null
  });
}
