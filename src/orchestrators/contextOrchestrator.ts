import { composeSystemInstruction, normalizeConversationHistory, removeOldestConversationTurn } from '../utils/promptAndMutations';
import { estimateTokenCount } from '../utils/tokens';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../tools/memoryProbeSystemTool';
import { GENERATION_DEFAULTS, HARDWARE_DEFAULTS } from '../data/runtimeDefaults';
import { ACTIVE_CONTEXT_MESSAGES } from '../utils/contextWindow';
import {
  ContextAssemblyInput,
  AssembledContextOutput,
  StageTelemetry
} from './types';
import { ToolOrchestrator } from './toolOrchestrator';

/**
 * Context Window & Prompt Assembly Orchestrator:
 * Manages token budgeting, memory directives, and conversation history windowing.
 */
export class ContextOrchestrator {
  public readonly domain = 'context_window_assembly';
  public readonly suctionCups = [
    'POST /api/chat/stream'
  ];
  private toolOrchestrator: ToolOrchestrator;

  constructor(toolOrchestrator?: ToolOrchestrator) {
    this.toolOrchestrator = toolOrchestrator || new ToolOrchestrator();
  }

  /**
   * Assembles the full, structured context payload for an inference call.
   */
  public assemble(input: ContextAssemblyInput): {
    output: AssembledContextOutput;
    telemetry: StageTelemetry;
  } {
    const start = performance.now();
    const maxTokens = input.maxContextTokens || HARDWARE_DEFAULTS.contextSize;

    // Select active memories for direct prompt context.
    const injectedMemories = input.memories.filter((memory) => memory.isActive && memory.pinned);
    const memorySelection = {
      injectedMemories,
      pinnedCount: injectedMemories.length,
      dynamicCount: 0,
      memoryTokens: injectedMemories.reduce(
        (sum, memory) => sum + estimateTokenCount(`${memory.key}: ${memory.fact}`),
        0
      )
    };

    const effectiveMemories = memorySelection.injectedMemories;
    const globalDirectives = effectiveMemories.filter(
      (m) =>
        m.promptType === 'system' ||
        m.category === 'system_directive' ||
        m.category === 'architecture' ||
        m.category === 'constraint'
    );
    const globalUserPrompts = effectiveMemories.filter(
      (m) =>
        m.promptType === 'user' ||
        m.category === 'user_prompt' ||
        m.category === 'preference' ||
        m.category === 'project'
    );

    // Nomic memory retrieval is performed before prompt assembly.
    const probedSnippet = input.probedMemoryContext || '';
    const probedHits = input.probedMemoryHits || [];

    // Compose the system instruction.
    const webSearchEnabled = input.session.webSearchEnabled === true;
    const baseComposedPrompt = composeSystemInstruction({
      memories: effectiveMemories,
      toolResults: input.toolResults || [],
      probedMemoryContext: probedSnippet,
      webSearchEnabled
    });

    // Include the internal memory tool and explicitly enabled optional tools.
    const enabledPluginIds = new Set(input.session.enabledPluginIds || []);
    const optionalSchemas = this.toolOrchestrator.getCallableSchemas(
      [...enabledPluginIds],
      input.session.webSearchEnabled === true
    );
    const schemas = [MEMORY_PROBE_TOOL_SCHEMA, ...optionalSchemas];

    // Normalize conversation history and compact complete turns when needed.
    const historyToNormalize = input.historyMessages.map((m) => ({
      role: m.role,
      content: m.content
    }));
    const rawNormalized = normalizeConversationHistory(historyToNormalize, Math.max(1, historyToNormalize.length));

    const directivesTokens = estimateTokenCount(
      globalDirectives.map((d) => d.fact).join(' ')
    );
    const toolSchemasTokens = estimateTokenCount(JSON.stringify(schemas));
    const promptTokens = estimateTokenCount(input.userPrompt);
    const baseSystemTokens = estimateTokenCount(baseComposedPrompt);

    const reservedGenerationHeadroom = input.maxGenerationTokens ?? GENERATION_DEFAULTS.maxTokens;
    const maxAllowedHistoryTokens = Math.max(
      0,
      maxTokens - baseSystemTokens - promptTokens - toolSchemasTokens - reservedGenerationHeadroom - GENERATION_DEFAULTS.safetyReserveTokens
    );

    const normalizedHistory = rawNormalized.slice();
    const evictedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let chatHistoryTokens = normalizedHistory.reduce(
      (sum, m) => sum + estimateTokenCount(m.content),
      0
    );
    while (normalizedHistory.length > 0 &&
      (normalizedHistory.length > ACTIVE_CONTEXT_MESSAGES || chatHistoryTokens > maxAllowedHistoryTokens)) {
      const retained = removeOldestConversationTurn(normalizedHistory);
      if (retained.length === normalizedHistory.length) break;
      const retainedSet = new Set(retained);
      const removed = normalizedHistory.filter((message) => !retainedSet.has(message));
      evictedMessages.push(...removed);
      normalizedHistory.splice(0, normalizedHistory.length, ...retained);
      chatHistoryTokens = Math.max(
        0,
        chatHistoryTokens - removed.reduce((sum, message) => sum + estimateTokenCount(message.content), 0)
      );
    }

    const composedSystemPrompt = baseComposedPrompt;
    const systemTokens = baseSystemTokens;

    const totalAssembledTokens = systemTokens + chatHistoryTokens + promptTokens + toolSchemasTokens;
    const headroomTokens = Math.max(0, maxTokens - totalAssembledTokens);
    const headroomPct = Math.min(100, Math.round((headroomTokens / maxTokens) * 100));
    const maxGenerationTokens = Math.min(
      reservedGenerationHeadroom,
      Math.max(0, maxTokens - totalAssembledTokens - GENERATION_DEFAULTS.safetyReserveTokens)
    );
    const isBudgetExceeded = maxGenerationTokens < Math.min(GENERATION_DEFAULTS.minGenerationTokens, reservedGenerationHeadroom);

    const durationMs = Math.round((performance.now() - start) * 100) / 100;

    const output: AssembledContextOutput = {
      composedSystemPrompt,
      globalDirectivesCount: globalDirectives.length,
      globalUserPromptsCount: globalUserPrompts.length,
      probedMemoryHits: probedHits,
      memoryProbeSummary: input.memoryProbeSummary,
      probedMemoryContext: probedSnippet,
      skipLocalMemoryProbe: true,
      callableToolSchemas: schemas,
      tokenBudget: {
        directivesTokens,
        chatHistoryTokens,
        toolSchemasTokens,
        promptTokens,
        totalAssembledTokens,
        maxContextTokens: maxTokens,
        maxGenerationTokens,
        headroomTokens,
        headroomPct,
        isBudgetExceeded
      },
      normalizedHistory
    };

    return {
      output,
      telemetry: {
        stage: 'context_assembly',
        label: 'Context Window Assembly',
        status: isBudgetExceeded ? 'warn' : 'success',
        durationMs,
        summary: `Assembled ~${totalAssembledTokens} tokens (${headroomPct}% headroom). Persistent memory is available via Nomic retrieval; ${effectiveMemories.length} pinned directive(s) are active.${evictedMessages.length > 0 ? ` Compacted ${evictedMessages.length} earlier message(s).` : ''}`,
        details: {
          totalTokens: totalAssembledTokens,
          headroomPct,
          memoryRulesCount: effectiveMemories.length,
          memoryPinnedCount: memorySelection.pinnedCount,
          schemasCount: schemas.length,
          compactedMessagesCount: evictedMessages.length
        }
      }
    };
  }
}
