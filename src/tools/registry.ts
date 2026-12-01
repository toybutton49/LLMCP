// Built-in tool registry and execution router.
import type { PluginDefinition, ToolInvocationResult } from '../utils/workspaceTypes';
import type { CallableToolSchema, RegisteredToolPlugin, ToolDirectCallContext } from './types';
import { webSearchPlugin } from './plugins/webToolsPlugin';
import { precisionCalculatorPlugin } from './plugins/precisionCalculatorPlugin';
import { systemContextPlugin } from './plugins/systemContextTool';
import {
  invokeToolCallByNameWithRegistry
} from './toolInvoker';

const DEFAULT_BUILT_IN_PLUGINS: RegisteredToolPlugin[] = [
  webSearchPlugin,
  systemContextPlugin,
  precisionCalculatorPlugin
];

const pluginRegistryMap = new Map(
  DEFAULT_BUILT_IN_PLUGINS.map((plugin) => [plugin.definition.id, plugin])
);
const aliasRegistryMap = new Map(
  DEFAULT_BUILT_IN_PLUGINS.flatMap((plugin) =>
    (plugin.aliases || []).map((alias) => [alias, plugin.definition.id] as const)
  )
);

export const AVAILABLE_PLUGINS: PluginDefinition[] = [webSearchPlugin].map(
  (plugin) => plugin.definition
);

export function buildRuntimeToolSchemas(webSearchEnabled = false): CallableToolSchema[] {
  return buildCallableToolSchemas([
    'system_context',
    'precision_calculator',
    ...(webSearchEnabled ? ['web_search'] : [])
  ]);
}

export function getRegisteredToolPlugins(): Array<
  RegisteredToolPlugin & { id: string; name: string }
> {
  return Array.from(pluginRegistryMap.values()).map((p) => ({
    ...p,
    id: p.definition.id,
    name: p.definition.name
  }));
}

export function buildCallableToolSchemas(enabledPluginIds: string[]): CallableToolSchema[] {
  const schemas: CallableToolSchema[] = [];
  const addedNames = new Set<string>();

  for (const plugin of pluginRegistryMap.values()) {
    const id = plugin.definition.id;
    const hasDirect = enabledPluginIds.includes(id);
    const matchedAlias = (plugin.aliases || []).find((a) => enabledPluginIds.includes(a));
    if ((hasDirect || matchedAlias) && plugin.schema) {
      const schemaName = hasDirect ? plugin.schema.name : matchedAlias || plugin.schema.name;
      if (!addedNames.has(schemaName)) {
        schemas.push({
          ...plugin.schema,
          name: schemaName
        });
        addedNames.add(schemaName);
      }
    }
  }

  if (enabledPluginIds.includes('memory_extractor') && !addedNames.has('memory_extractor')) {
    schemas.push({
      name: 'memory_extractor',
      description:
        'Save or synthesize a durable cross-session architectural decision or preference.',
      parameters: {
        type: 'OBJECT',
        properties: {
          utterance: {
            type: 'STRING',
            description: 'The statement or fact to record into persistent local memory.'
          }
        },
        required: ['utterance']
      }
    });
  }

  if (
    enabledPluginIds.includes('http_status_inspector') &&
    !addedNames.has('http_status_inspector')
  ) {
    schemas.push({
      name: 'http_status_inspector',
      description: 'Inspect local llama.cpp inference engine status and loopback health.',
      parameters: {
        type: 'OBJECT',
        properties: {
          providerId: {
            type: 'STRING',
            description: 'Local provider identifier (llamacpp).'
          }
        },
        required: ['providerId']
      }
    });
  }

  return schemas;
}

export function invokeToolCallByName(
  toolName: string,
  args: Record<string, unknown>,
  context: ToolDirectCallContext
): ToolInvocationResult {
  return invokeToolCallByNameWithRegistry(
    toolName,
    args,
    context,
    pluginRegistryMap,
    aliasRegistryMap
  );
}
