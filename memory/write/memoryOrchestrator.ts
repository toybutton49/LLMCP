import type { MemoryFactInput, MemoryCandidateExtraction } from '../utils/workspaceTypes';
import { mutateMemoryItem } from '../utils/promptAndMutations';
import { extractDiamondMemoryCandidate, createCuid, createCuidTag } from '../utils/memory';

/**
 * Diamond Memory Arm Orchestrator:
 * Single source of truth for persistent memory facts, candidate fact extraction,
 * Octo Heart semantic context circulation, hygiene, and analytics.
 */
export class MemoryOrchestrator {
  public readonly domain = 'memory';
  public readonly suctionCups = [
    'GET /api/local-db',
    'POST /api/local-db/sync',
    'POST /api/chat/stream (internal memory_probe)'
  ];

  public addMemory(
    memories: MemoryFactInput[],
    input: Omit<MemoryFactInput, 'id'>
  ): MemoryFactInput[] {
    const nowIso = new Date().toISOString();
    const cuid = input.cuid || createCuid();
    const cuidTags = Array.isArray(input.cuidTags) && input.cuidTags.length > 0
      ? input.cuidTags
      : [createCuidTag('rule', input.category || 'directive', cuid)];

    const newMem: MemoryFactInput = {
      id: `mem_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      cuid,
      cuidTags,
      ...input,
      key: input.key.trim(),
      fact: (input.fact || '').trim(),
      category: input.category || 'system_directive',
      promptType: input.promptType || 'system',
      isActive: input.isActive ?? true,
      importance: typeof input.importance === 'number' ? Math.max(1, Math.min(5, input.importance)) : 3,
      tags: Array.isArray(input.tags) ? input.tags : [],
      source: input.source || 'manual',
      createdAt: input.createdAt || nowIso,
      updatedAt: nowIso,
      accessCount: input.accessCount || 0
    };

    return [newMem, ...memories];
  }

  public updateMemory(
    memories: MemoryFactInput[],
    id: string,
    updates: Partial<Omit<MemoryFactInput, 'id'>>
  ): MemoryFactInput[] {
    return mutateMemoryItem(memories, id, updates);
  }

  public toggleMemory(memories: MemoryFactInput[], id: string): MemoryFactInput[] {
    return memories.map((m) =>
      m.id === id ? { ...m, isActive: !m.isActive, updatedAt: new Date().toISOString() } : m
    );
  }

  public deleteMemory(memories: MemoryFactInput[], id: string): MemoryFactInput[] {
    return memories.filter((m) => m.id !== id);
  }

  public extractCandidate(
    promptText: string,
    existingMemories: MemoryFactInput[] = []
  ): MemoryCandidateExtraction | null {
    return extractDiamondMemoryCandidate(promptText, existingMemories);
  }
}
