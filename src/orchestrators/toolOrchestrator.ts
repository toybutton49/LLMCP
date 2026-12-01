import { getRegisteredToolPlugins, CallableToolSchema, buildRuntimeToolSchemas, invokeToolCallByName } from '../tools';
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
    return getRegisteredToolPlugins().map((plugin) => plugin.definition);
  }

  public getCallableSchemas(_enabledPluginIds: string[], webSearchEnabled = false): CallableToolSchema[] {
    return buildRuntimeToolSchemas(webSearchEnabled);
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
        label: 'System and web tool schemas',
        status: 'success',
        durationMs,
        summary: `Prepared ${schemas.length} tool schema(s) for autonomous model selection.`,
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
