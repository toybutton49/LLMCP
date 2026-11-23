// Direct registered-tool execution by name and schema identifier.
import type { ToolInvocationResult } from '../utils/workspaceTypes';
import type { RegisteredToolPlugin, ToolDirectCallContext } from './types';

export function invokeToolCallByNameWithRegistry(
  toolName: string,
  args: Record<string, unknown>,
  context: ToolDirectCallContext,
  pluginRegistryMap: Map<string, RegisteredToolPlugin>,
  aliasRegistryMap: Map<string, string>
): ToolInvocationResult {
  const directPlugin =
    pluginRegistryMap.get(toolName) ||
    (aliasRegistryMap.has(toolName)
      ? pluginRegistryMap.get(aliasRegistryMap.get(toolName)!)
      : undefined);

  if (directPlugin) {
    const result = directPlugin.invokeDirect(args, context);
    if (aliasRegistryMap.has(toolName)) {
      return { ...result, pluginId: toolName };
    }
    return result;
  }

  throw new Error(`No implementation is registered for tool "${toolName}".`);
}
