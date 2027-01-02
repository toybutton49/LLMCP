import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import {
  LLMCPOrchestrator,
  MemoryOrchestrator
} from '../../src/orchestrators';
import { MEMORY_DIRECTIVE_DEFAULTS } from '../../src/data/runtimeDefaults';
import { estimateTokenCount } from '../../src/utils/tokens';
import {
  extractDiamondMemoryCandidate,
  synthesizeMemoryKey
} from '../../src/utils/memory/memoryScanner';
import {
  computeMemoryStats,
  exportMemoriesAsJson,
  parseAndValidateMemoriesJson,
  mergeMemories
} from '../../src/utils/memory/memoryStats';
import {
  createCuid,
  createCuidTag,
  isCuid
} from '../../src/utils/memory';
import { OctoVectorDatabase } from '../../src/utils/memory/octoVectorDatabase';
import { AVAILABLE_PLUGINS, invokeToolCallByName } from '../../src/tools';
import { MEMORY_PROBE_TOOL_SCHEMA } from '../../src/tools/memoryProbeSystemTool';
import type { MemoryFactInput } from '../../src/utils/workspaceTypes';

test('Diamond Memory Scanner: Programmatic Heuristic Fact & Directive Extraction (Zero Regex)', () => {
  // 1. Negative Constraint extraction
  const constraintPrompt = 'Please note: never allow yellow utilities or external wrappers in our code';
  const candConstraint = extractDiamondMemoryCandidate(constraintPrompt);
  assert.ok(candConstraint, 'Candidate constraint extracted');
  assert.equal(candConstraint.candidate.category, 'constraint');
  assert.equal(candConstraint.candidate.importance, 5, 'Constraints have maximum importance');
  assert.ok(candConstraint.confidence >= 0.9, 'Confidence is high for explicit constraint');

  // 2. Architecture Rule extraction
  const archPrompt = 'Remember that our database is SQLite with local atomic file snapshots in .local-data';
  const candArch = extractDiamondMemoryCandidate(archPrompt);
  assert.ok(candArch, 'Candidate architecture extracted');
  assert.equal(candArch.candidate.category, 'architecture');
  assert.ok(candArch.candidate.fact.includes('SQLite'), 'Fact preserves database specification');

  // 3. User Preference extraction
  const prefPrompt = 'I prefer TypeScript strict mode and explicit return types for all suction cups';
  const candPref = extractDiamondMemoryCandidate(prefPrompt);
  assert.ok(candPref, 'Candidate preference extracted');
  assert.equal(candPref.candidate.category, 'preference');
  assert.equal(candPref.candidate.promptType, 'user');
  assert.equal(
    extractDiamondMemoryCandidate('Start a multi-turn research project and prefer official Microsoft sources for this turn.'),
    null,
    'one-off research instructions are not durable memory'
  );
  const projectCandidate = extractDiamondMemoryCandidate(
    'Project codename: BLUE HARBOR. This system must preserve the 99.9% uptime target.'
  );
  assert.equal(projectCandidate?.candidate.category, 'project');

  // 4. Non-directive conversation text rejection
  const genericPrompt = 'Hello, can you help me write a function to format dates today?';
  const candGeneric = extractDiamondMemoryCandidate(genericPrompt);
  assert.equal(candGeneric, null, 'Generic prompts return zero candidate rules');

  assert.equal(extractDiamondMemoryCandidate('From the OCR document in my File Repo, what is the document code?'), null);
  assert.equal(extractDiamondMemoryCandidate('What is in my database?'), null);
  assert.equal(extractDiamondMemoryCandidate('What code is in the image? Answer from the File Repo context.'), null);
  assert.ok(extractDiamondMemoryCandidate('What is in the repo? Always use TypeScript for this project.'));
  assert.ok(extractDiamondMemoryCandidate('Can you remember that our database is SQLite?'));
  // Pointing at an existing directive asks the model to apply it; it does not declare a new rule.
  assert.equal(extractDiamondMemoryCandidate("What's the weather in Grand Rapids? Follow my directive about temperatures."), null);
  assert.equal(extractDiamondMemoryCandidate('Follow my directive about temperatures.'), null);
  assert.equal(extractDiamondMemoryCandidate('Apply the rules I gave you to this summary.'), null);
  assert.ok(extractDiamondMemoryCandidate('New rule: keep every answer under one hundred words.'));
});

test('Diamond Memory Scanner: Conflict Detection and Key Synthesis', () => {
  const existing: MemoryFactInput[] = [
    {
      id: 'mem_1',
      key: 'Preference: Indentation Tabs',
      fact: 'Always use tabs for indentation',
      category: 'preference',
      isActive: true
    }
  ];

  // Conflicting polarity directive
  const conflictingPrompt = 'Always use spaces for indentation, never use tabs';
  const extraction = extractDiamondMemoryCandidate(conflictingPrompt, existing);
  assert.ok(extraction, 'Extraction succeeds');
  assert.ok(extraction.conflictWarning, 'Detects polarity conflict with existing memory');

  // Key synthesis test
  const synthesized = synthesizeMemoryKey('keep source files under 600 lines', 'constraint');
  assert.ok(synthesized.startsWith('Constraint:'), 'Synthesizes clean category prefix');
});

test('Memory Arm Orchestrator: Complete Lifecycle & Hygiene Management', () => {
  const memoryOrch = new MemoryOrchestrator();

  let memList = memoryOrch.addMemory([], {
    key: 'Test Rule',
    fact: 'Always test edge cases thoroughly',
    category: 'system_directive',
    isActive: true,
    importance: 4
  });
  assert.equal(memList.length, 1);
  assert.equal(memList[0].importance, 4);

  // Edits made from the Memory page go through updateMemory.
  memList = memoryOrch.updateMemory(memList, memList[0].id, { importance: 5, tags: ['testing', 'quality'] });
  assert.equal(memList[0].importance, 5);
  assert.deepEqual(memList[0].tags, ['testing', 'quality']);

  // Analytics, export and import as the Memory page performs them.
  const stats = computeMemoryStats(memList);
  assert.equal(stats.total, 1);
  assert.equal(stats.active, 1);
  assert.equal(stats.avgImportance, 5);

  const exportedJson = exportMemoriesAsJson(memList);
  assert.ok(exportedJson.includes('Test Rule'));

  const parsed = parseAndValidateMemoriesJson(exportedJson);
  assert.equal(parsed.valid, true);
  const importRes = mergeMemories(memList, parsed.memories, 'merge_skip_duplicates');
  assert.equal(importRes.skipped, 1, 'Duplicate was skipped safely');
  assert.equal(importRes.merged.length, 1);

  memList = memoryOrch.toggleMemory(memList, memList[0].id);
  assert.equal(memList[0].isActive, false);

  memList = memoryOrch.deleteMemory(memList, memList[0].id);
  assert.equal(memList.length, 0);
});
test('memory retrieval is an internal system tool, not a user-selectable plugin', () => {
  assert.equal(AVAILABLE_PLUGINS.some((plugin) => plugin.id === 'agent_file_ops'), false);
  assert.equal(MEMORY_PROBE_TOOL_SCHEMA.name, 'memory_probe');
  assert.throws(() => invokeToolCallByName(
    'agent_file_ops',
    { action: 'probe_memory', query: 'What database do we use?' },
    { providerId: 'llamacpp' }
  ), (error) => error instanceof Error && error.message.includes('No implementation is registered'));
});

test('Robust CUID Tag Engine: Generation, Validation, and Scoped Entity Tagging', () => {
  const cuid1 = createCuid();
  const cuid2 = createCuid();

  assert.notEqual(cuid1, cuid2, 'CUIDs are unique and collision resistant');
  assert.equal(isCuid(cuid1), true, 'cuid1 is a valid CUID');
  assert.equal(isCuid(cuid2), true, 'cuid2 is a valid CUID');
  assert.equal(cuid1.startsWith('c'), true, 'CUID starts with c prefix');

  const tagged = createCuidTag('chat', 'baseball');
  assert.ok(tagged.startsWith('cuid:chat:baseball:c'), 'Produces scoped entity CUID tag');
});

test('Dedicated Octo Vector Database: Persistence, CUID Tag Indexing, and Disk Reload', async (t) => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-persistence-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tmpDbPath = path.join(dir, 'vectors.json');

  const vdb = new OctoVectorDatabase({ filePath: tmpDbPath });
  assert.equal(vdb.getAllRecords().length, 0);

  // 1. Embed and write a baseball chat turn
  const markRec = await vdb.embedAndWrite({
    sourceKey: 'turn_mark_01',
    recordType: 'conversation_turn',
    title: 'Mark Sports Chat',
    sessionId: 'session_mark',
    sessionTitle: 'Mark Sports Chat',
    role: 'user',
    text: 'Did you catch the baseball score last night? The Yankees won 6 to 3 against the Red Sox.'
  });

  assert.ok(markRec);
  assert.ok(isCuid(markRec.cuid), 'CUID is generated');
  assert.equal(markRec.recordType, 'conversation_turn');
  assert.equal(vdb.getAllRecords().length, 1);
  vdb.persistToDisk();

  // 2. Persistence verification: Fresh OctoVectorDatabase loads from disk
  const reloadedVdb = new OctoVectorDatabase({ filePath: tmpDbPath });
  assert.equal(reloadedVdb.getAllRecords().length, 1, 'Reloaded vector count matches');
  const loadedRec = reloadedVdb.getAllRecords().find((record) => record.cuid === markRec.cuid);
  assert.ok(loadedRec, 'Reloaded record exists by CUID');
  assert.equal(loadedRec.cuid, markRec.cuid);
  assert.equal(loadedRec.text, markRec.text);
});

test('Dedicated Octo Vector Database: corrupt storage is reported without overwriting it', () => {
  fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'octo-corrupt-test-'));
  const dbPath = path.join(dir, 'vectors.json');
  try {
    fs.writeFileSync(dbPath, '{invalid');
    const db = new OctoVectorDatabase({ filePath: dbPath });
    const isLoadError = (error: unknown) =>
      error instanceof Error && error.message.includes('Failed to load vector database');
    assert.throws(() => db.getAllRecords(), isLoadError);
    assert.throws(() => db.getAllRecords(), isLoadError);
    assert.equal(fs.readFileSync(dbPath, 'utf8'), '{invalid');
  } finally {
    fs.unlinkSync(dbPath);
    fs.rmdirSync(dir);
  }
});



test('every active directive reaches the model without pinning; over budget the most important fit and the rest stay probe-able', async () => {
  const orch = new LLMCPOrchestrator();
  const session = orch.storageOrchestrator.createFreshInstallSnapshot().sessions[0];
  const turn = (memories: MemoryFactInput[]) => orch.orchestrateTurn({
    rawPrompt: 'Plan my week.', session, memories,
    messages: [{ id: 'u1', role: 'user', content: 'Plan my week.' }],
    activeProviderId: 'llamacpp', activeModelId: 'directive-test'
  });

  const small = (await turn([
    { id: 'd1', key: 'Spelling', fact: 'Always answer in British English.', category: 'system_directive', isActive: true, importance: 3 },
    { id: 'd2', key: 'Animals', fact: 'Never mention penguins.', category: 'constraint', isActive: false, importance: 5 }
  ])).assembledContext.composedSystemPrompt;
  assert.ok(small.includes('Always answer in British English.'), 'an active directive applies without any pin');
  assert.equal(small.includes('penguins'), false, 'a deactivated directive does not apply');

  const filler = 'Include the full supporting detail for this low priority rule. '.repeat(4);
  const perRule = estimateTokenCount(`Rule 0: ${filler}`);
  const count = Math.ceil(MEMORY_DIRECTIVE_DEFAULTS.promptTokenBudget / perRule) + 4;
  const many: MemoryFactInput[] = Array.from({ length: count }, (_, i) => ({
    id: `low_${i}`, key: `Rule ${i}`, fact: `Low priority rule ${i}. ${filler}`, category: 'system_directive' as const,
    isActive: true, importance: 1
  }));
  many.push({ id: 'vip', key: 'Deploys', fact: 'Never deploy to production on Fridays.', category: 'constraint', isActive: true, importance: 5 });
  const big = (await turn(many)).assembledContext.composedSystemPrompt;
  assert.ok(big.includes('Never deploy to production on Fridays.'), 'the most important directive always fits');
  const included = many.filter((memory) => big.includes(memory.fact)).length;
  assert.ok(included < many.length, 'directives past the budget are not all injected');
  assert.ok(included > 1, 'the budget is filled, not left empty');
  const omitted = many.length - included;
  assert.ok(big.includes(`${omitted} more active directive`), 'the model is told how many directives were left out');
  assert.ok(big.includes('memory_probe'), 'and how to fetch them');
});