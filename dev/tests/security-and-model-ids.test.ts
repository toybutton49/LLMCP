import test from 'node:test';
import assert from 'node:assert/strict';
import { composeSystemInstruction } from '../../src/utils/promptAndMutations';
import { sanitizeLoopbackEndpoint, sanitizeJsonObject } from '../../src/utils/endpointSecurity';
import { deduplicateExactModelIds, deduplicateModelIds, isNomicEmbeddingModel, resolveCanonicalModelId, getModelComparisonStem } from '../../src/utils/modelIdResolver';
import { normalizeProviderId } from '../../server-db';
import { analyzeMessageFactGrounding } from '../../src/utils/sourceVerification';

test('llama.cpp GGUF Model Deduplication and Auxiliary Artifact Filtering', () => {
  const rawModels = [
    'qwen/qwen3.5-2b',
    'google/gemma-4-e2b',
    'text-embedding-nomic-embed-text-v1.5',
    'gemma-4-E2B-it-Q4_K_M',
    'mmproj-gemma-4-E2B-it-BF16',
    'mmproj-Qwen3.5-2B-BF16',
    'Qwen3.5-2B-Q8_0'
  ];

  const deduped = deduplicateModelIds(rawModels);
  assert.deepEqual(deduped, [
    'qwen/qwen3.5-2b',
    'google/gemma-4-e2b'
  ]);

  const reversed = [...rawModels].reverse();
  const dedupedReversed = deduplicateModelIds(reversed);
  assert.deepEqual(dedupedReversed, [
    'qwen/qwen3.5-2b',
    'google/gemma-4-e2b'
  ]);
  assert.deepEqual(
    deduplicateExactModelIds([
      'gemma-4-12B-it-Q4_K_M',
      'gemma-4-12B-it-Q4_0',
      'gemma-4-12B-it-Q4_0.gguf'
    ]),
    ['gemma-4-12B-it-Q4_K_M', 'gemma-4-12B-it-Q4_0'],
    'local quantization variants remain separate selectable models'
  );

  assert.equal(
    resolveCanonicalModelId('Qwen3.5-2B-Q8_0', deduped),
    'qwen/qwen3.5-2b'
  );
  assert.equal(
    resolveCanonicalModelId('gemma-4-E2B-it-Q4_K_M', deduped),
    'google/gemma-4-e2b'
  );
  assert.equal(isNomicEmbeddingModel('nomic-embed-text-v1.5.Q8_0.gguf'), true);
  assert.equal(isNomicEmbeddingModel('bge-m3.gguf'), false);
  assert.equal(getModelComparisonStem('qwen3.5:4b'), 'qwen3.5-4b');
  assert.equal(
    getModelComparisonStem('E:\\llmcp\\models\\Qwen3.5-4B-GGUF\\Qwen3.5-4B-Q4_K_M.gguf'),
    'qwen3.5-4b'
  );
  assert.equal(
    resolveCanonicalModelId('qwen3.5:4b', ['Qwen3.5-4B-Q4_K_M', 'gemma-4-E2B-it-Q4_K_M']),
    'Qwen3.5-4B-Q4_K_M'
  );
  assert.equal(
    resolveCanonicalModelId(
      'gemma-4-12B-it-Q4_0',
      ['gemma-4-12B-it-Q4_K_M', 'gemma-4-12B-it-Q4_0']
    ),
    'gemma-4-12B-it-Q4_0',
    'an exact local quantization selection is not replaced by a family sibling'
  );
  assert.equal(
    resolveCanonicalModelId('Qwen3.5-4B-Q4_K_M', [
      'E:\\llmcp\\models\\Qwen3.5-4B-GGUF\\Qwen3.5-4B-Q4_K_M.gguf'
    ]),
    'E:\\llmcp\\models\\Qwen3.5-4B-GGUF\\Qwen3.5-4B-Q4_K_M'
  );
});

test('System Instruction Composition with Thinking and Directives', () => {
  const instruction = composeSystemInstruction({
    preparedSystemPrompt: 'You are an expert AI engineer.',
    memories: [{ id: 'm1', key: 'Style', fact: 'Concise output', category: 'preference', isActive: true }],
    toolResults: [],
    thinkingEnabled: true,
    reasoningEffort: 'high'
  });

  assert.ok(instruction.includes('Thinking Mode: ENABLED'), 'Includes Thinking directive');
  assert.ok(instruction.includes('Reasoning Effort: HIGH'), 'Includes reasoning effort level');
  assert.ok(instruction.includes('Concise output'), 'Includes memory fact');
  assert.ok(instruction.includes('# On-Demand Vector Memory Retrieval'));
});

test('Security: Loopback Endpoint and JSON Sanitization', () => {
  const loopback1 = sanitizeLoopbackEndpoint('http://localhost:8080', 'http://127.0.0.1:8080');
  assert.equal(loopback1, 'http://127.0.0.1:8080');

  const blocked = sanitizeLoopbackEndpoint('http://malicious-site.com', 'http://127.0.0.1:8080');
  assert.equal(blocked, 'http://127.0.0.1:8080');

  const cleanedJson = sanitizeJsonObject({
    normal: 'value',
    __proto__: { polluted: true }
  });
  assert.equal(cleanedJson.normal, 'value');
  assert.equal((cleanedJson as Record<string, unknown>).__proto__, undefined);
});

test('Provider Normalization to Built-in llama.cpp', () => {
  assert.equal(normalizeProviderId('llamacpp'), 'llamacpp');
  assert.equal(normalizeProviderId('any_legacy'), 'llamacpp');
  assert.equal(normalizeProviderId(undefined), 'llamacpp');
});

test('Fact Grounding and Source Verification Engine: Categorizes Proof Levels', () => {
  const parametricMsg = {
    id: 'msg_1',
    role: 'assistant' as const,
    content: 'The sky is blue due to Rayleigh scattering.'
  };
  const parametricAnalysis = analyzeMessageFactGrounding(parametricMsg);
  assert.equal(parametricAnalysis.level, 'parametric_model');
  assert.equal(parametricAnalysis.hasSources, false);
  assert.equal(parametricAnalysis.badgeVariant, 'zinc');

  const webMsg = {
    id: 'msg_2',
    role: 'assistant' as const,
    content: 'According to latest documentation, React 19 is released.',
    toolInvocations: [
      {
        pluginId: 'web_search',
        pluginName: 'Web Search, Fetch & Context',
        inputSummary: 'query="React 19 release"',
        outputSummary: '[1] React 19 Release Notes\nURL: https://react.dev/blog/2024/12/05/react-19\nSummary: React 19 is now available.',
        durationMs: 120
      }
    ]
  };
  const webAnalysis = analyzeMessageFactGrounding(webMsg);
  assert.equal(webAnalysis.level, 'web_context');
  assert.equal(webAnalysis.hasSources, true);
  assert.equal(webAnalysis.badgeVariant, 'emerald');
  assert.ok(webAnalysis.sources.length > 0);
  assert.equal(webAnalysis.sources[0].domain, 'react.dev');

  const directFetchAnalysis = analyzeMessageFactGrounding({
    id: 'direct-page',
    role: 'assistant',
    content: 'Fetched release data.',
    toolInvocations: [{
      pluginId: 'web_search',
      pluginName: 'Live Web Search & Reader',
      inputSummary: 'URL: https://nodejs.org/en/about/previous-releases',
      outputSummary: [
        'Title: "Node Releases" (420 words)',
        '',
        'v27 Alpha https://nodejs.org/download/release/v27',
        '',
        'v26 LTS https://nodejs.org/download/release/v26'
      ].join('\n'),
      durationMs: 80
    }]
  });
  assert.equal(directFetchAnalysis.sources.length, 1, 'a direct fetch is one source, not one per embedded link');
  assert.equal(directFetchAnalysis.sources[0].url, 'https://nodejs.org/en/about/previous-releases');

  const sysMsg = {
    id: 'msg_4',
    role: 'assistant' as const,
    content: 'Current server time is verified.',
    toolInvocations: [
      {
        pluginId: 'system_context',
        pluginName: 'System Context & Host Metadata',
        inputSummary: 'Format: json',
        outputSummary: '{"sys_date":"2026-11-09","os":"windows"}',
        durationMs: 4
      }
    ]
  };
  const sysAnalysis = analyzeMessageFactGrounding(sysMsg);
  assert.equal(sysAnalysis.level, 'system_context');
  assert.equal(sysAnalysis.hasSources, true);
  assert.equal(sysAnalysis.badgeVariant, 'purple');

  const inlineMsg = {
    id: 'msg_5',
    role: 'assistant' as const,
    content: 'Refer to documentation at https://react.dev/learn for details.'
  };
  const inlineAnalysis = analyzeMessageFactGrounding(inlineMsg);
  assert.equal(inlineAnalysis.level, 'model_links');
  assert.equal(inlineAnalysis.hasSources, true);
  assert.equal(inlineAnalysis.badgeVariant, 'zinc');
  assert.ok(inlineAnalysis.levelDescription.includes('not been independently checked'));
  assert.equal(inlineAnalysis.sources[0].domain, 'react.dev');

  const calculatorMsg = {
    id: 'msg_6',
    role: 'assistant' as const,
    content: 'Calculator confirmed results.',
    toolInvocations: [
      {
        pluginId: 'precision_calculator',
        pluginName: 'Calculator',
        inputSummary: 'Expression: 40 + 2',
        outputSummary: 'Result: 42',
        durationMs: 15
      }
    ]
  };
  const calculatorAnalysis = analyzeMessageFactGrounding(calculatorMsg);
  assert.equal(calculatorAnalysis.level, 'system_context');
  assert.equal(calculatorAnalysis.hasSources, true);
  assert.equal(calculatorAnalysis.badgeVariant, 'purple');
});

test('System Instruction Composition: Enforces Analytical Depth and Eliminates Concise Restriction', () => {
  const instruction = composeSystemInstruction({
    memories: [],
    toolResults: [],
    thinkingEnabled: true,
    reasoningEffort: 'medium'
  });

  assert.ok(instruction.includes('Analytical Rigor, Depth & Citation Mandates'));
  assert.ok(instruction.includes('Comprehensive Synthesis'));
  assert.ok(instruction.includes('# On-Demand Vector Memory Retrieval'));
  assert.ok(instruction.includes('Explicit Source Citations'));
  assert.ok(!instruction.includes('final concise response'));
  assert.ok(instruction.includes('final comprehensive, well-structured, and authoritative response'));
});
