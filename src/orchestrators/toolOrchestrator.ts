import { AVAILABLE_PLUGINS, CallableToolSchema, buildCallableToolSchemas, invokeToolCallByName } from '../tools';
import { PluginDefinition } from '../utils/workspaceTypes';
import {
  ToolDispatchInput,
  ToolDispatchOutput,
  StageTelemetry
} from './types';

/**
 * Tools orchestrator for built-in schemas and model-requested execution.
 */
export class ToolOrchestrator {
  public readonly domain = 'tools';
  public readonly suctionCups = [
    'GET /api/tools/registry',
    'POST /api/tools/call',
    'POST /api/tools/execute',
    'POST /api/tools/web-search',
    'POST /api/tools/web-fetch',
    'POST /api/tools/web-context'
  ];
  public getAllAvailablePlugins(): PluginDefinition[] {
    return [...AVAILABLE_PLUGINS];
  }

  public getCallableSchemas(enabledPluginIds: string[], webSearchEnabled = false): CallableToolSchema[] {
    const filtered = enabledPluginIds.filter((id) => webSearchEnabled || (id !== 'web_search' && id !== 'live_search'));
    const engineTools = webSearchEnabled
      ? (filtered.includes('web_search') ? filtered : ['web_search', ...filtered])
      : filtered;
    return buildCallableToolSchemas(engineTools);
  }

  /**
   * Prepares enabled tool schemas to send with the prompt to llama.cpp.
   * Does not pre-trigger tools via keywords; the model decides whether to invoke tools.
   */
  public async dispatchForPrompt(input: ToolDispatchInput): Promise<{
    output: ToolDispatchOutput;
    telemetry: StageTelemetry;
  }> {
    const start = performance.now();
    const schemas = this.getCallableSchemas(input.enabledPluginIds || [], input.webSearchEnabled === true);
    const durationMs = Math.round((performance.now() - start) * 100) / 100;

    return {
      output: {
        results: [],
        totalDurationMs: durationMs,
        executedCount: 0,
        failedCount: 0,
        citationsSummary: ''
      },
      telemetry: {
        stage: 'tool_dispatch',
        label: 'Optional tool schemas',
        status: 'success',
        durationMs,
        summary: `Prepared ${schemas.length} enabled tool schema(s) for model selection.`,
        details: {
          schemaCount: schemas.length,
          activeTools: schemas.map((s) => s.name)
        }
      }
    };
  }

  /**
   * Invokes a specific tool call by name with arguments when requested by the model.
   */
  public async invokeNamedTool(
    toolName: string,
    args: Record<string, unknown>,
    context: {
      activeProviderId?: string;
    } = {}
  ): Promise<{ result: string; durationMs: number; error?: string }> {
    const start = performance.now();
    try {
      const output = invokeToolCallByName(toolName, args, {
        providerId: context.activeProviderId || 'llamacpp'
      });
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      return { result: output.outputSummary, durationMs };
    } catch (err) {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const msg = err instanceof Error ? err.message : 'Unknown tool error';
      return { result: `Tool error: ${msg}`, durationMs, error: msg };
    }
  }
}
