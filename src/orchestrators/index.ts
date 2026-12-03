import { LocalProviderId, MemoryFactInput, ToolInvocationResult } from '../utils/workspaceTypes';
import { estimateTokenCount } from '../utils/tokens';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS } from '../data/runtimeDefaults';
import { WorkspaceSession, WorkspaceMessage } from '../data/seedData';
import type { VectorProbeHit, VectorProbeSummary } from '../utils/memory/octoVectorTypes';
import {
  PipelineTrace,
  StageTelemetry,
  AssembledContextOutput,
  OctopusTopologyReport
} from './types';
import { ChatOrchestrator } from './chatOrchestrator';
import { PromptIntakeOrchestrator } from './intakeOrchestrator';
import { MemoryOrchestrator } from './memoryOrchestrator';
import { ContextOrchestrator } from './contextOrchestrator';
import { ToolOrchestrator } from './toolOrchestrator';
import { InferenceOrchestrator } from './inferenceOrchestrator';
import { AnalyticsOrchestrator } from './analyticsOrchestrator';
import { StorageOrchestrator } from './storageOrchestrator';
import { LoggingOrchestrator } from './loggingOrchestrator';
import { PipelineTraceManager } from './traceManager';

export * from './types';
export * from './chatOrchestrator';
export * from './intakeOrchestrator';
export * from './memoryOrchestrator';
export * from './contextOrchestrator';
export * from './toolOrchestrator';
export * from './inferenceOrchestrator';
export * from './analyticsOrchestrator';
export * from './storageOrchestrator';
export * from './loggingOrchestrator';

export interface OrchestrateTurnOptions {
  rawPrompt: string;
  session: WorkspaceSession;
  messages: WorkspaceMessage[];
  memories: MemoryFactInput[];
  activeProviderId: LocalProviderId;
  activeModelId: string;
  maxContextTokens?: number;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  repeatPenalty?: number;
  probedMemoryContext?: string;
  probedMemoryHits?: VectorProbeHit[];
  memoryProbeSummary?: VectorProbeSummary;
  relevantMemoryIds?: string[];
  skipLocalMemoryProbe?: boolean;
}

export interface OrchestrateTurnResult {
  trace: PipelineTrace;
  resolvedPrompt: string;
  assembledContext: AssembledContextOutput;
  toolResults: ToolInvocationResult[];
  inferencePayload: {
    endpoint: string;
    protocol: 'openai-v1';
    body: Record<string, unknown> & { max_tokens: number };
  };
}

/**
 * Central Octopus Core (LLMCPOrchestrator):
 * Coordinates 9 specialized Arm Orchestrators where each Arm is the Single Source of Truth
 * for its domain (Chat, Intake, Memory, Context Window, Tools,
 * Built-In llama.cpp Inference, Usage Analytics, Storage/Fresh-Install, and Structured Logging).
 */
export class LLMCPOrchestrator {
  public chatOrchestrator: ChatOrchestrator;
  public intakeOrchestrator: PromptIntakeOrchestrator;
  public memoryOrchestrator: MemoryOrchestrator;
  public contextOrchestrator: ContextOrchestrator;
  public toolOrchestrator: ToolOrchestrator;
  public inferenceOrchestrator: InferenceOrchestrator;
  public analyticsOrchestrator: AnalyticsOrchestrator;
  public storageOrchestrator: StorageOrchestrator;
  public loggingOrchestrator: LoggingOrchestrator;

  private traceManager: PipelineTraceManager;

  constructor() {
    this.loggingOrchestrator = new LoggingOrchestrator();
    this.chatOrchestrator = new ChatOrchestrator();
    this.intakeOrchestrator = new PromptIntakeOrchestrator();
    this.memoryOrchestrator = new MemoryOrchestrator();
    this.toolOrchestrator = new ToolOrchestrator();
    this.contextOrchestrator = new ContextOrchestrator(this.toolOrchestrator);
    this.inferenceOrchestrator = new InferenceOrchestrator();
    this.analyticsOrchestrator = new AnalyticsOrchestrator();
    this.storageOrchestrator = new StorageOrchestrator();
    this.traceManager = new PipelineTraceManager();
  }

  public getLatestTrace(): PipelineTrace | null {
    return this.traceManager.getLatestTrace();
  }

  public getTraceHistory(): PipelineTrace[] {
    return this.traceManager.getTraceHistory();
  }

  public whenTracesPersisted(): Promise<void> {
    return this.traceManager.whenPersisted();
  }

  public recordTrace(trace: PipelineTrace): void {
    this.traceManager.recordTrace(trace);
  }

  public recordToolExecutionTrace(options: {
    toolName: string;
    toolId: string;
    inputSummary: string;
    outputSummary: string;
    durationMs: number;
    sessionId?: string;
    status?: StageTelemetry['status'];
    details?: Record<string, unknown>;
  }): PipelineTrace {
    return this.traceManager.recordToolExecutionTrace(options);
  }

  public subscribeTraces(listener: (trace: PipelineTrace) => void): () => void {
    return this.traceManager.subscribe(listener);
  }

  public clearTraces(): void {
    this.traceManager.clear();
  }

  /**
   * Returns the Octopus Architecture Topology:
   * - Octopus Core (Main Application Orchestrator + Built-In llama.cpp Reasoning Core)
   * - Embedding & Context Retrieval (required local model; missing model is an error)
   * - 9 Tentacle Arms (Feature Orchestrators) + Endpoint Suction Cups that execute the work.
   */
  public getOctopusTopology(): OctopusTopologyReport {
    return {
      centralOctopus: {
        name: 'LLMCPOrchestrator + llama.cpp (Octopus Main Core)',
        version: '7.0.0-octopus',
        architecture: 'Octopus Single-Source-of-Truth',
        inferenceEngine: 'llama.cpp (Built-In GGUF Loopback)',
        status: 'healthy'
      },
      mainHeart: {
        name: 'Nomic Memory & Context Retrieval',
        model: null,
        dimensions: null,
        fallbackDimensions: null,
        role: 'CPU-only Nomic embeddings index and retrieve persistent memories and archived chat turns for the internal Memory Probe.',
        suctionCups: ['POST /api/chat/stream (memory_probe)', 'GET /api/native/models'],
        status: 'healthy'
      },
      arms: [
        {
          id: 'arm_chat',
          name: 'ChatOrchestrator',
          domain: this.chatOrchestrator.domain,
          role: 'Sessions, message lifecycle, conversation branching, and <think> trace extraction.',
          suctionCups: this.chatOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_intake',
          name: 'PromptIntakeOrchestrator',
          domain: this.intakeOrchestrator.domain,
          role: 'Prompt signal normalization, control-character sanitization, and token budget pre-sizing.',
          suctionCups: this.intakeOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_memory',
          name: 'MemoryOrchestrator',
          domain: this.memoryOrchestrator.domain,
          role: 'Persistent memory rules and candidate fact extraction.',
          suctionCups: this.memoryOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_context',
          name: 'ContextOrchestrator',
          domain: this.contextOrchestrator.domain,
          role: 'Composes system prompts, persistent memory context, and token headroom budgets.',
          suctionCups: this.contextOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_tool',
          name: 'ToolOrchestrator',
          domain: this.toolOrchestrator.domain,
          role: 'Built-in web search, calculator, and system context tools.',
          suctionCups: this.toolOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_inference',
          name: 'InferenceOrchestrator',
          domain: this.inferenceOrchestrator.domain,
          role: 'Routes all AI completions exclusively to built-in llama.cpp over loopback SSE.',
          suctionCups: this.inferenceOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_analytics',
          name: 'AnalyticsOrchestrator',
          domain: this.analyticsOrchestrator.domain,
          role: 'Aggregates token throughput, latency distributions, and memory counts.',
          suctionCups: this.analyticsOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_storage',
          name: 'StorageOrchestrator',
          domain: this.storageOrchestrator.domain,
          role: 'Coordinates local persistence, JSON snapshots, and clean fresh-install resets.',
          suctionCups: this.storageOrchestrator.suctionCups,
          status: 'success'
        },
        {
          id: 'arm_logging',
          name: 'LoggingOrchestrator',
          domain: this.loggingOrchestrator.domain,
          role: 'Maintains ring-buffered structured event logs across all orchestrator arms.',
          suctionCups: this.loggingOrchestrator.suctionCups,
          status: 'success'
        }
      ]
    };
  }

  public async orchestrateTurn(options: OrchestrateTurnOptions): Promise<OrchestrateTurnResult> {
    const traceId = `trace_${Date.now()}`;
    const startedAt = new Date().toISOString();
    const startTime = performance.now();
    const stages: StageTelemetry[] = [];

    const intakeRes = this.intakeOrchestrator.normalize({
      rawText: options.rawPrompt
    });
    stages.push(intakeRes.telemetry);
    const promptToUse = intakeRes.result.normalizedText || options.rawPrompt;

    this.loggingOrchestrator.info('context', 'prompt.intake', intakeRes.telemetry.summary, {
      durationMs: intakeRes.telemetry.durationMs,
      metadata: { estimatedTokens: intakeRes.result.estimatedTokens, wasNormalized: intakeRes.result.wasNormalized }
    });

    const toolRes = await this.toolOrchestrator.dispatchForPrompt({
      prompt: promptToUse,
      enabledPluginIds: options.session.enabledPluginIds,
      webSearchEnabled: options.session.webSearchEnabled !== false,
      activeProviderId: 'llamacpp'
    });

    if (toolRes.output.executedCount > 0) {
      this.loggingOrchestrator.info('tool', 'tool.dispatched', toolRes.telemetry.summary, {
        durationMs: toolRes.telemetry.durationMs,
        metadata: { executedCount: toolRes.output.executedCount, tools: toolRes.output.results.map((r) => r.pluginName) }
      });
    } else {
      this.loggingOrchestrator.debug('tool', 'tool.schemas.prepared', toolRes.telemetry.summary, {
        durationMs: toolRes.telemetry.durationMs
      });
    }

    const contextRes = this.contextOrchestrator.assemble({
      userPrompt: promptToUse,
      session: options.session,
      historyMessages: options.messages,
      memories: options.memories,
      toolResults: toolRes.output.results,
      probedMemoryContext: options.probedMemoryContext,
      probedMemoryHits: options.probedMemoryHits,
      memoryProbeSummary: options.memoryProbeSummary,
      relevantMemoryIds: options.relevantMemoryIds,
      skipLocalMemoryProbe: options.skipLocalMemoryProbe,
      maxContextTokens: options.maxContextTokens ?? HARDWARE_DEFAULTS.contextSize,
      maxGenerationTokens: options.maxTokens ?? GENERATION_DEFAULTS.maxTokens
    });
    stages.push(contextRes.telemetry, toolRes.telemetry);
    if (contextRes.output.tokenBudget.isBudgetExceeded) {
      const { totalAssembledTokens, maxContextTokens, maxGenerationTokens } = contextRes.output.tokenBudget;
      throw new Error(`The prompt and requested response exceed the estimated context window (${totalAssembledTokens} input tokens, ${maxGenerationTokens} response tokens available, ${maxContextTokens} total). Reduce the prompt or retrieved context.`);
    }

    this.loggingOrchestrator.info('context', 'context.assembled', contextRes.telemetry.summary, {
      durationMs: contextRes.telemetry.durationMs,
      metadata: contextRes.telemetry.details
    });

    const inferencePayload = this.inferenceOrchestrator.buildInferencePayload({
      providerId: 'llamacpp',
      modelId: options.activeModelId,
      prompt: promptToUse,
      assembledContext: contextRes.output,
      toolResults: toolRes.output.results,
      temperature: options.temperature ?? options.session.temperature ?? GENERATION_DEFAULTS.temperature,
      topP: options.topP ?? GENERATION_DEFAULTS.topP,
      maxTokens: contextRes.output.tokenBudget.maxGenerationTokens,
      repeatPenalty: options.repeatPenalty ?? GENERATION_DEFAULTS.repeatPenalty
    });

    stages.push({
      stage: 'inference_routing',
      label: 'llama.cpp GGUF Routing',
      status: 'success',
      durationMs: 0.5,
      summary: `Routed to llama.cpp -> ${inferencePayload.endpoint} (${options.activeModelId || 'auto-detect'}).`,
      details: { endpoint: inferencePayload.endpoint, protocol: inferencePayload.protocol, provider: 'llamacpp', model: options.activeModelId }
    });

    this.loggingOrchestrator.info(
      'inference',
      'inference.routed',
      `Prepared streaming payload for llama.cpp (${options.activeModelId || 'auto-detect'})`,
      { durationMs: 0.5, metadata: { endpoint: inferencePayload.endpoint, provider: 'llamacpp', model: options.activeModelId } }
    );

    const totalLatencyMs = Math.round((performance.now() - startTime) * 100) / 100;

    const trace: PipelineTrace = {
      id: traceId,
      sessionId: options.session.id,
      prompt: options.rawPrompt,
      providerId: 'llamacpp',
      modelId: options.activeModelId,
      startedAt,
      finishedAt: new Date().toISOString(),
      totalLatencyMs,
      stages,
      tokenBreakdown: {
        systemTokens: estimateTokenCount(contextRes.output.composedSystemPrompt),
        userTokens: estimateTokenCount(promptToUse),
        completionTokens: 0,
        totalTokens: contextRes.output.tokenBudget.totalAssembledTokens,
        headroomPct: contextRes.output.tokenBudget.headroomPct,
        directivesTokens: contextRes.output.tokenBudget.directivesTokens,
        chatHistoryTokens: contextRes.output.tokenBudget.chatHistoryTokens,
        toolSchemasTokens: contextRes.output.tokenBudget.toolSchemasTokens,
        promptTokens: contextRes.output.tokenBudget.promptTokens,
        maxContextTokens: contextRes.output.tokenBudget.maxContextTokens,
        maxGenerationTokens: contextRes.output.tokenBudget.maxGenerationTokens,
        headroomTokens: contextRes.output.tokenBudget.headroomTokens
      },
      toolsExecuted: toolRes.output.executedCount
    };

    this.recordTrace(trace);

    return {
      trace,
      resolvedPrompt: promptToUse,
      assembledContext: contextRes.output,
      toolResults: toolRes.output.results,
      inferencePayload
    };
  }

  public async executePipeline(options: {
    prompt: string;
    session: WorkspaceSession;
    history?: WorkspaceMessage[];
    memories?: MemoryFactInput[];
  }) {
    const res = await this.orchestrateTurn({
      rawPrompt: options.prompt,
      session: options.session,
      messages: options.history || [],
      memories: options.memories || [],
      activeProviderId: 'llamacpp',
      activeModelId: options.session.modelId || ''
    });
    return {
      ...res.trace,
      traceId: res.trace.id,
      durationMs: res.trace.totalLatencyMs,
      stages: res.trace.stages.map((s) => ({
        ...s,
        stageName: s.stage
      }))
    };
  }

}

export const WorkspaceOrchestrator = LLMCPOrchestrator;
export const orchestrator = new LLMCPOrchestrator();
