// Centralized defaults for engine, hardware, memory embeddings, memory probing, telemetry, and storage.
// All runtime modules read saved workspace settings or environment variables first, using these only as defaults.

import type { MemoryEmbeddingConfig } from '../utils/workspaceTypes';

export const RUNTIME_DEFAULTS = {
  bindHost: '0.0.0.0',
  uiPort: 3000,
  minPort: 1024,
  maxPort: 65535,
  llamaCppBaseUrl: 'http://127.0.0.1:8080',
  modelsDir: './models',
  localDbPath: '.local-data/llmcp-db.json',
  vectorDbFileName: 'octo-vector-db.json',
  defaultSessionId: 'session_default_1',
  maxJsonPayloadBytes: 10 * 1024 * 1024,
  maxWorkspacePayloadBytes: 64 * 1024 * 1024
} as const;

// Local GGUF discovery stays inside the LLMCP models folder. Nested publisher/repo layouts need depth 4.
export const GGUF_SCAN_DEFAULTS = {
  maxDepth: 4
} as const;

export const GGUF_SCAN_COPY = {
  locationsLabel: 'the LLMCP models folder',
  scanAction: 'Scan local GGUF folders',
  refreshAction: 'Refresh local models'
} as const;

// Vision stays bounded for 8 GB VRAM: projector on CPU, one resized image, capped image tokens.
export const VISION_DEFAULTS = {
  maxImagesPerTurn: 1,
  maxUploadBytes: 6 * 1024 * 1024,
  maxEdgePx: 1280,
  jpegQuality: 85,
  imageTokenEstimate: 768,
  imageMaxTokens: 768,
  mmprojOffload: false,
  defaultImagePrompt: 'Describe this image.',
  imageIdChars: 32
} as const;

export const GENERATION_DEFAULTS = {
  // llama.cpp streams: allow slow prompt processing/model loads, then fail only on silence.
  streamFirstResponseTimeoutMs: 300_000,
  streamIdleTimeoutMs: 120_000,
  temperature: 0.7,
  minTemperature: 0,
  maxTemperature: 1.5,
  topP: 0.9,
  minTopP: 0.1,
  maxTopP: 1.0,
  maxTokens: 2048,
  minMaxTokens: 128,
  maxMaxTokens: 8192,
  repeatPenalty: 1.1,
  minRepeatPenalty: 1.0,
  maxRepeatPenalty: 2.0,
  thinkingEnabled: true,
  webSearchEnabled: true,
  reasoningEffort: 'medium' as const,
  thinkingBudget: 1024,
  minThinkingBudget: 128,
  maxThinkingBudget: 8192,
  reasoningAnswerReserveTokens: 128,
  reasoningEffortRatios: { low: 0.35, medium: 0.65, high: 1 },
  // English prose averages about three words per four tokens; used to tell the model its answer length in words.
  approxWordsPerToken: 0.75,
  temperatureStep: 0.05,
  topPStep: 0.05,
  repeatPenaltyStep: 0.05,
  tokenSliderStep: 64,
  modelTtlSeconds: 1800,
  maxModelTtlSeconds: 86400,
  // Unload-timeout presets in seconds; 0 loads on demand and unloads after each reply.
  modelTtlOptions: [0, 10, 20, 30, 60, 300, 600, 900, 1800, 3600, 7200, 14400, 43200, 86400],
  maxToolRounds: 4,
  maxToolCallsPerRound: 12,
  toolResultContextTokens: 2048,
  safetyReserveTokens: 500,
  minGenerationTokens: 64,
  minHistoryWindowTokens: 512,
  calibrationSampleMaxChars: 4000
} as const;

export const HARDWARE_DEFAULTS = {
  contextSize: 8192,
  minContextSize: 512,
  maxContextSize: 32768,
  gpuLayers: -1,
  minGpuLayers: -1,
  maxGpuLayers: 128,
  flashAttention: true,
  threads: 8,
  minThreads: 1,
  maxThreads: 64,
  routerMaxLoadedModels: 1,
  routerProbeTimeoutMs: 3000,
  routerStartupTimeoutMs: 30000,
  routerDiscoveryTimeoutMs: 15000,
  routerLoadTimeoutMs: 180000,
  routerUnloadTimeoutMs: 60000,
  routerFallbackPortAttempts: 20
} as const;

export const MEMORY_EMBEDDING_DEFAULTS = {
  /** Quiet period after a workspace save before Nomic embeds newly archived turns and directives. */
  pendingIndexDelayMs: 1500,
  embeddingModel: '',
  embeddingDimensions: 768,
  minEmbeddingDimensions: 64,
  maxEmbeddingDimensions: 768,
  // Nomic v1.5 Matryoshka sizes; vectors are truncated to the selected size.
  dimensionOptions: [768, 512, 256, 128, 64],
  embeddingBatchSize: 512,
  minEmbeddingBatchSize: 512,
  maxEmbeddingBatchSize: 2048,
  embeddingBatchSizeOptions: [512, 1024, 1536, 2048],
  // Tokens kept free inside each physical batch for the embedder's [CLS]/[SEP] markers.
  specialTokenReserve: 4,
  normalizeEmbeddings: true,
  hybridDenseWeight: 0.65,
  hybridDenseWeightStep: 0.05,
  minScore: 0.28,
  minScoreStep: 0.01,
  legacyPreNomicMinScore: 0.08,
  legacyStrictMinScore: 0.45,
  minAllowedScore: 0.01,
  maxAllowedScore: 0.8
} as const;

export function createDefaultMemoryEmbeddingConfig(): MemoryEmbeddingConfig {
  return {
    embeddingModel: MEMORY_EMBEDDING_DEFAULTS.embeddingModel,
    embeddingDimensions: MEMORY_EMBEDDING_DEFAULTS.embeddingDimensions,
    embeddingBatchSize: MEMORY_EMBEDDING_DEFAULTS.embeddingBatchSize,
    normalizeEmbeddings: MEMORY_EMBEDDING_DEFAULTS.normalizeEmbeddings,
    hybridDenseWeight: MEMORY_EMBEDDING_DEFAULTS.hybridDenseWeight,
    minScore: MEMORY_EMBEDDING_DEFAULTS.minScore
  };
}

/** Every active directive applies; past this many prompt tokens the most important ones are injected and the rest are probe-able. */
export const MEMORY_DIRECTIVE_DEFAULTS = {
  promptTokenBudget: 600,
  defaultImportance: 3,
  // Nomic document-to-document cosine at or above this flags a directive as a near-duplicate on save.
  duplicateSimilarity: 0.9,
  reindexPollMs: 1000
} as const;

export const MEMORY_PROBE_DEFAULTS = {
  /** Fixed by the application: user-tunable relevance can silently break long-term recall. */
  minCosineScore: 0.28,
  topK: 4,
  automaticTopK: 8,
  automaticMaxTokens: 800,
  directiveTopK: 12,
  userTopK: 8,
  userTopKOptions: [3, 5, 8, 10, 15, 20],
  maxTopK: 20,
  maxQueryChars: 2000,
  // Room for topK dense full-size records (maxEmbeddedRecordChars, about 650 tokens with header);
  // memoryProbeLimitForRound still lowers it whenever the reply would lose room.
  maxTokens: 2600,
  hybridDenseWeight: 0.65,
  // Hit multiplier per importance rating 1-5. Rating 1 marks requests and recollections that hold
  // no new information; ratings 2-5 only break ties, so a highly rated but weakly related record
  // cannot outrank a clearly closer semantic match.
  importanceMultipliers: [0.9, 0.98, 1, 1.03, 1.06] as const,
  // Hits at least this similar (Nomic cosine) to a higher-ranked hit yield their slot to distinct records.
  duplicateSimilarity: 0.9,
  relativeFloorRatio: 0.65,
  maxEmbeddedRecordChars: 1800,
  recordChunkOverlapChars: 120,
  recordChunkSize: 2000
} as const;

export const TELEMETRY_DEFAULTS = {
  contextPressureThresholdPercent: 90,
  contextPressureBudgetRatio: 0.75,
  vramPressureThresholdPercent: 90,
  vramPressureContextRatio: 0.75,
  gpuSampleIntervalMs: 1000,
  offloadBatchSize: 32,
  offloadRetryDelayMs: 15000,
  routerPollIntervalMs: 5000
} as const;

// Evicted chat turns are compacted into a bounded extractive summary. The chat model is not called.
export const CONTEXT_SUMMARY_DEFAULTS = {
  maxSummaryChars: 1800,
  minSummaryChars: 160,
  userTurnWeight: 3,
  assistantTurnWeight: 1,
  minUserTurnChars: 96,
  maxUserTurnChars: 420,
  minAssistantTurnChars: 40,
  maxAssistantTurnChars: 140,
  ellipsis: ' ... '
} as const;

export const AUXILIARY_SERVER_DEFAULTS = {
  maxCpuThreads: 8,
  httpThreads: 2,
  embeddingContextSize: 8192,
  // Keep the CPU Nomic server warm between chat turns so each reply does not pay a reload.
  embeddingIdleMs: 120000,
  startupTimeoutMs: 90000,
  requestTimeoutMs: 300000,
  maxResponseBytes: 4 * 1024 * 1024,
  maxIndexChunks: 10000
} as const;

export const TTS_DEFAULTS = {
  modelId: 'Kokoro-82M-v1.0-ONNX',
  dtype: 'q8' as const,
  voice: 'af_heart',
  speed: 1.0,
  minSpeed: 0.7,
  maxSpeed: 1.5,
  maxInputChars: 4000,
  chunkTargetChars: 240,
  // Kokoro on CPU synthesizes at roughly 0.7x real time, so a short opening chunk starts audio quickly
  // and each later chunk may grow by up to this factor while the previous one is still playing.
  firstChunkChars: 100,
  minChunkChars: 40,
  chunkGrowthFactor: 1.25,
  // Voice unloads after this many idle seconds so Kokoro never holds CPU memory between replies.
  idleTtlSeconds: 10,
  maxIdleTtlSeconds: 3600
} as const;

export const WEB_SEARCH_DEFAULTS = {
  searchResults: 6,
  pagesToRead: 4,
  pageFetchChars: 12000,
  pageFetchTimeoutMs: 4500,
  ddgsStartupTimeoutMs: 20000,
  ddgsSearchTimeoutMs: 20000,
  // One search per entry; later entries are retries. DDGS "auto" can drop in-flight engines when
  // another engine errors first, and single engines are often rate-limited, so retries rotate
  // through explicit pairs of the most consistently reachable engines.
  ddgsBackendAttempts: ['auto', 'brave', 'mojeek', 'yahoo', 'grokipedia', 'wikipedia'],
  passageTargetChars: 420,
  excerptChars: 640,
  contextTopK: 4,
  maxQueryChars: 200,
  // Questions about live readings rank passages that carry numbers and units higher.
  liveMeasurementTerms: [
    'weather', 'temperature', 'forecast', 'humidity', 'wind', 'rain', 'snow', 'air quality',
    'price', 'stock', 'exchange rate', 'traffic'
  ],
  measurementSymbols: ['°', '%', '$', '€', '£', 'mph', 'km/h', 'kph'],
  measurementBonus: 0.3,
  liveTriggerTerms: ['weather', 'forecast'],
  relativeTimeTerms: [
    'today', 'tonight', 'right now', 'currently', 'current', 'latest',
    'this morning', 'this afternoon', 'this evening', 'this week', 'this weekend'
  ],
  // Words that point back to the subject of the previous user turn.
  referentialTerms: ['there', 'here', 'it', 'that', 'this', 'them', 'they', 'those', 'he', 'she', 'his', 'her'],
  followUpStopWords: [
    'what', 'whats', 'what\'s', 'is', 'the', 'a', 'an', 'in', 'on', 'at', 'of', 'for', 'to', 'and', 'or',
    'how', 'about', 'tell', 'me', 'please', 'can', 'you', 'do', 'does', 'now', 'today', 'current', 'currently'
  ]
} as const;

// A new chat is named by the chat model from its first exchange, in the same request while the model is loaded.
export const CHAT_TITLE_DEFAULTS = {
  maxTokens: 24,
  temperature: 0.2,
  maxWords: 7,
  maxChars: 60,
  maxInputChars: 1200,
  timeoutMs: 20_000,
  instruction: 'Write a short, specific title (3 to 7 words) for the chat below. Name its actual subject. ' +
    'Reply with the title only: no quotes, no markdown, no trailing punctuation.'
} as const;

export const CHAT_NOTICES = {
  responseTokenLimitReached:
    'The response reached the Maximum Response Tokens limit and was cut off. Raise the limit in Settings for longer answers.'
} as const;

// Hugging Face is used only to search and download local GGUF weights. Inference stays on llama.cpp.
export const HUGGINGFACE_DEFAULTS = {
  apiOrigin: 'https://huggingface.co',
  searchLimit: 20,
  maxSearchQueryChars: 120,
  maxRepoIdChars: 200,
  maxFilePathChars: 240,
  maxRevisionChars: 80,
  catalogTimeoutMs: 20_000,
  maxRedirects: 8,
  recommendedMemoryRepoId: 'nomic-ai/nomic-embed-text-v1.5-GGUF',
  recommendedMemoryFileName: 'nomic-embed-text-v1.5.Q8_0.gguf',
  recommendedMemoryRevision: 'main'
} as const;
