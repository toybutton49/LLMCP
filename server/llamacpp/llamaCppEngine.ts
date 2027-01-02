// Built-In llama.cpp Core Discovery, Tool Schema Formatter & Honest Engineering Diagnostics
import type { CallableToolSchema } from '../../src/tools';
import { LocalProviderId } from '../../src/utils/workspaceTypes';
import { deduplicateExactModelIds, getModelComparisonStem, isAuxiliaryOrEmbeddingModel, resolveCanonicalModelId } from '../../src/utils/modelIdResolver';
import { sanitizeLoopbackEndpoint } from '../../src/utils/endpointSecurity';
import {
  LocalDatabaseSchema,
  getLocalDbRelativePath,
  normalizeBranding,
  scanLocalFilesystemModels
} from '../../server-db';
import { GENERATION_DEFAULTS, GGUF_SCAN_COPY, TTS_DEFAULTS } from '../../src/data/runtimeDefaults';
import { APP_ENV } from '../config/env';
import { resolveLlamaRuntimeBaseUrl } from './llamaRouter';
import { modelSupportsVision } from '../models/visionProjectors';
import { pickDefaultChatModelId, pickDefaultNomicModelId } from '../../src/utils/defaultModelSelection';

/**
 * Converts enabled tool schemas into llama.cpp OpenAI-compatible `tools` format.
 * Only tools explicitly enabled for the turn are passed to the model.
 */
export function toLlamaCppTools(schemas: CallableToolSchema[]) {
  return schemas.map((s) => {
    const props: Record<string, { type: string; description: string }> = {};
    for (const [k, v] of Object.entries(s.parameters.properties)) {
      props[k] = {
        type: v.type.toLowerCase(),
        description: v.description
      };
    }
    return {
      type: 'function',
      function: {
        name: s.name,
        description: s.description,
        parameters: {
          type: 'object',
          properties: props,
          required: s.parameters.required
        }
      }
    };
  });
}

export const toLocalOpenAiTools = toLlamaCppTools;

/**
 * Discovers local .gguf reasoning and embedding models exclusively in ./models
 * and probes the local llama.cpp server loopback endpoint (`http://127.0.0.1:8080/v1/models`).
 */
export async function discoverInstalledModels(localDb: LocalDatabaseSchema): Promise<{
  ggufModels: string[];
  embeddingModels: string[];
  octoHeartModel: string | null;
  llamaCppReachable: boolean;
  liveChatModels: string[];
}> {
  const llamaUrl = resolveLlamaRuntimeBaseUrl(sanitizeLoopbackEndpoint(
    localDb.engineSettings.llamaCppBaseUrl,
    APP_ENV.llamaCppBaseUrl
  ));

  const {
    ggufModels: diskModels,
    chatIds,
    nonChatIds,
    embeddingModels: diskEmbeddingModels,
    octoHeartModel
  } = scanLocalFilesystemModels();
  const chatStems = new Set(chatIds.map(getModelComparisonStem));
  const nonChatStems = new Set(nonChatIds.map(getModelComparisonStem));
  const isNonChatLive = (id: string): boolean => {
    const stem = getModelComparisonStem(id);
    if (nonChatStems.has(stem)) return true;
    return !chatStems.has(stem) && isAuxiliaryOrEmbeddingModel(id);
  };

  const liveModels: string[] = [];
  const loadedChatModels: string[] = [];
  const liveEmbeddingModels: string[] = [];
  let llamaCppReachable = false;

  try {
    const endpoint = llamaUrl.endsWith('/v1') ? `${llamaUrl}/models` : `${llamaUrl}/v1/models`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(1000)
    });
    if (resp.ok) {
      llamaCppReachable = true;
      const json = (await resp.json()) as { data?: Array<{ id?: string; type?: string; status?: { value?: string } }> };
      for (const m of json.data || []) {
        if (m.id && typeof m.id === 'string') {
          const rawId = m.id.trim();
          const lastSep = Math.max(rawId.lastIndexOf('/'), rawId.lastIndexOf('\\'));
          const normalizedLive =
            rawId.includes('\\') || rawId.toLowerCase().endsWith('.gguf')
              ? (lastSep >= 0 ? rawId.slice(lastSep + 1) : rawId)
              : rawId;
          if (m.type === 'embeddings' || (isNonChatLive(normalizedLive) && !normalizedLive.toLowerCase().includes('mmproj'))) {
            liveEmbeddingModels.push(normalizedLive);
          } else if (!isNonChatLive(normalizedLive)) {
            liveModels.push(normalizedLive);
            if (!m.status || m.status.value === 'loaded') loadedChatModels.push(normalizedLive);
          }
        }
      }
    }
  } catch {
    // llama-server daemon not currently listening on port
  }

  // Runtime cache entries are diagnostic only. A selectable model must still exist in a scanned local folder.
  const ggufModels = deduplicateExactModelIds(diskModels, () => false);

  const embeddingModels = Array.from(
    new Set([...diskEmbeddingModels, ...liveEmbeddingModels])
  );

  localDb.engineSettings.customGgufModels = ggufModels;
  if (ggufModels.length > 0) {
    const resolved = resolveCanonicalModelId(
      localDb.engineSettings.activeModelId,
      ggufModels
    );
    localDb.engineSettings.activeModelId = pickDefaultChatModelId(ggufModels, resolved);
  } else {
    localDb.engineSettings.activeModelId = '';
  }

  if (localDb.memoryEmbeddingConfig) {
    const currentEmbed = (localDb.memoryEmbeddingConfig.embeddingModel || '').trim();
    const nextEmbed = pickDefaultNomicModelId(embeddingModels, currentEmbed);
    if (nextEmbed) localDb.memoryEmbeddingConfig.embeddingModel = nextEmbed;
  }

  return {
    ggufModels,
    embeddingModels,
    octoHeartModel,
    llamaCppReachable,
    liveChatModels: loadedChatModels
  };
}

export async function resolveLiveLlamaCppModelId(
  baseUrl: string,
  requestedModel: string
): Promise<string> {
  const cleanReq = String(requestedModel || '').trim();
  const targetStem = getModelComparisonStem(cleanReq);
  try {
    let trimmed = sanitizeLoopbackEndpoint(baseUrl, APP_ENV.llamaCppBaseUrl);
    while (trimmed.endsWith('/')) {
      trimmed = trimmed.slice(0, -1);
    }
    const endpoint = trimmed.endsWith('/v1') ? `${trimmed}/models` : `${trimmed}/v1/models`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(800)
    });
    if (resp.ok) {
      const json = (await resp.json()) as { data?: Array<{ id?: string; type?: string }> };
      const candidates = (json.data || [])
        .filter((m) => m.type !== 'embeddings' && typeof m.id === 'string' && m.id.trim() && !isAuxiliaryOrEmbeddingModel(m.id))
        .map((m) => m.id!.trim());
      if (candidates.length > 0) {
        const exact = candidates.find((id) => id === cleanReq);
        if (exact) return exact;
        if (targetStem) {
          const stemMatch = candidates.find((id) => getModelComparisonStem(id) === targetStem);
          if (stemMatch) return stemMatch;
        }
      }
    }
  } catch {
    // Fall back to requestedModel
  }
  return cleanReq;
}

export function formatProvidersList(
  localDb: LocalDatabaseSchema,
  discovered: {
    ggufModels: string[];
    llamaCppReachable?: boolean;
  }
) {
  const llamaUrl = resolveLlamaRuntimeBaseUrl(sanitizeLoopbackEndpoint(
    localDb.engineSettings.llamaCppBaseUrl,
    APP_ENV.llamaCppBaseUrl
  ));

  const scanLocations = GGUF_SCAN_COPY.locationsLabel;
  const rawList = discovered.ggufModels || [];
  const dedupedIds = deduplicateExactModelIds(rawList);
  const models = dedupedIds.map((id) => ({
    id,
    name: id.endsWith('.gguf') ? id : `${id}.gguf`,
    contextWindow: scanLocations,
    recommendedFor: `llama.cpp (${llamaUrl})`,
    visionReady: modelSupportsVision(id)
  }));

  const isOnline = Boolean(discovered.llamaCppReachable);

  return [
    {
      id: 'llamacpp' as LocalProviderId,
      name: 'Built-In llama.cpp (.gguf)',
      protocol: `llama.cpp Local Runtime (${llamaUrl}) · ${scanLocations}`,
      baseUrl: llamaUrl,
      configuredOnServer: isOnline,
      statusLabel: isOnline
        ? `Online (${models.length} local .gguf)`
        : `Standby (${models.length} local .gguf)`,
      models
    }
  ];
}

export function buildSettingsPayload(
  localDb: LocalDatabaseSchema,
  port: number,
  discovered?: {
    ggufModels: string[];
    embeddingModels?: string[];
    octoHeartModel?: string | null;
  }
) {
  const targetPort = localDb.engineSettings.preferredLocalPort || APP_ENV.port;
  const branding = normalizeBranding(localDb.engineSettings.branding);
  const rawModels = discovered
    ? discovered.ggufModels
    : localDb.engineSettings.customGgufModels || [];
  const ggufModels = deduplicateExactModelIds(rawModels);
  const resolvedActiveModel = resolveCanonicalModelId(
    localDb.engineSettings.activeModelId,
    ggufModels
  );

  return {
    activePort: port,
    preferredLocalPort: targetPort,
    activeProviderId: 'llamacpp' as LocalProviderId,
    activeModelId: resolvedActiveModel,
    llamaCppBaseUrl: resolveLlamaRuntimeBaseUrl(sanitizeLoopbackEndpoint(
      localDb.engineSettings.llamaCppBaseUrl,
      APP_ENV.llamaCppBaseUrl
    )),
    modelsDirectory: APP_ENV.modelsDir,
    extraGgufScanRoots: localDb.engineSettings.extraGgufScanRoots || [],
    ggufScanLocations: GGUF_SCAN_COPY.locationsLabel,
    defaultTemperature: localDb.engineSettings.defaultTemperature,
    topP: localDb.engineSettings.topP ?? GENERATION_DEFAULTS.topP,
    maxTokens: localDb.engineSettings.maxTokens ?? GENERATION_DEFAULTS.maxTokens,
    repeatPenalty: localDb.engineSettings.repeatPenalty ?? GENERATION_DEFAULTS.repeatPenalty,
    thinkingEnabled: localDb.engineSettings.thinkingEnabled ?? APP_ENV.enableThinking,
    reasoningEffort: localDb.engineSettings.reasoningEffort ?? APP_ENV.reasoningEffort,
    thinkingBudget: localDb.engineSettings.thinkingBudget ?? GENERATION_DEFAULTS.thinkingBudget,
    modelTtlSeconds: localDb.engineSettings.modelTtlSeconds ?? APP_ENV.modelTtlSeconds,
    branding,
    customGgufModels: ggufModels,
    embeddingModels: discovered?.embeddingModels || [],
    octoHeartModel: discovered?.octoHeartModel || '',
    memoryEmbeddingConfig: localDb.memoryEmbeddingConfig,
    storagePath: getLocalDbRelativePath(),
    databaseFilePath: localDb.engineSettings.databaseFilePath || getLocalDbRelativePath(),
    ttsModelId: localDb.engineSettings.ttsModelId || TTS_DEFAULTS.modelId,
    ttsVoice: localDb.engineSettings.ttsVoice || APP_ENV.ttsVoice,
    ttsSpeed: localDb.engineSettings.ttsSpeed ?? APP_ENV.ttsSpeed,
    envSource: 'defaults, environment, and saved settings'
  };
}
