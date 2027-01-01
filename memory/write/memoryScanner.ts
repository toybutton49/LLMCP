// Diamond Memory Scanner: Pure Programmatic Fact & Directive Analysis
// Zero Regex, Zero Brittle Punctuation Rules, Semantic Directive Density Evaluation
import {
  tokenizeWords,
  collapseWhitespace
} from '../structuredParsers';
import { createCuidTag } from './cuid';
import type { MemoryFactInput, MemoryCategory, MemoryCandidateExtraction } from '../workspaceTypes';

function resolveProgrammaticCategory(tokens: string[]): {
  category: MemoryCategory;
  promptType: 'system' | 'user';
  importance: number;
  confidence: number;
} {
  const tokenSet = new Set(tokens);

  // 1. Negative Constraints & Boundary Guardrails
  if (
    tokenSet.has('never') ||
    tokenSet.has('forbidden') ||
    tokenSet.has('prohibited') ||
    (tokenSet.has('must') && tokenSet.has('not')) ||
    (tokenSet.has('do') && tokenSet.has('not')) ||
    tokenSet.has('constraint')
  ) {
    return { category: 'constraint', promptType: 'system', importance: 5, confidence: 0.95 };
  }

  // 2. Project & repository context
  if (
    tokenSet.has('project') ||
    tokenSet.has('codename') ||
    tokenSet.has('repo') ||
    tokenSet.has('repository')
  ) {
    return { category: 'project', promptType: 'user', importance: 3, confidence: 0.88 };
  }

  // 3. Architectural & System Stack Specifications
  if (
    tokenSet.has('architecture') ||
    tokenSet.has('database') ||
    tokenSet.has('sqlite') ||
    tokenSet.has('schema') ||
    tokenSet.has('stack') ||
    tokenSet.has('framework') ||
    tokenSet.has('backend')
  ) {
    return { category: 'architecture', promptType: 'system', importance: 4, confidence: 0.92 };
  }

  // 4. User Preferences & Identity Directives
  if (
    tokenSet.has('prefer') ||
    tokenSet.has('preference') ||
    (tokenSet.has('call') && tokenSet.has('me')) ||
    (tokenSet.has('name') && (tokenSet.has('my') || tokenSet.has('mine'))) ||
    tokenSet.has('identity')
  ) {
    return { category: 'preference', promptType: 'user', importance: 3, confidence: 0.90 };
  }

  // 5. Universal Directives & Invariants
  if (
    tokenSet.has('always') ||
    tokenSet.has('rule') ||
    tokenSet.has('directive') ||
    tokenSet.has('standard') ||
    tokenSet.has('remember') ||
    (tokenSet.has('keep') && tokenSet.has('in') && tokenSet.has('mind'))
  ) {
    return { category: 'system_directive', promptType: 'system', importance: 4, confidence: 0.92 };
  }

  return { category: 'preference', promptType: 'user', importance: 2, confidence: 0.5 };
}

/** Rates stored text on the 1-5 memory importance scale used to boost retrieval ranking. */
export function rateMemoryImportance(text: string): number {
  return resolveProgrammaticCategory(tokenizeWords(collapseWhitespace(text || '').toLowerCase(), 2)).importance;
}

// Subject and possessive forms only: "you told me" is about the assistant, not a fact about the user.
const FIRST_PERSON_TOKENS = new Set(['i', 'my', 'mine', 'we', 'our', 'ours']);

/**
 * Rates an archived chat turn. A user turn that asks a question is a request: its other
 * sentences only matter when they state something about the user, since one-off instructions
 * ("do not search the web") are scoped to that request. Durable rules are saved as directives.
 * A memory-recall answer only restates what the probe returned, so it adds no new information.
 */
export function rateTurnImportance(text: string, role: 'user' | 'assistant', memoryRecall = false): number {
  if (role === 'assistant') return memoryRecall ? 1 : rateMemoryImportance(text);
  const sentences = splitDirectiveSentences(text || '');
  if (!sentences.some((sentence) => sentence.endsWith('?'))) return rateMemoryImportance(text);
  const personal = sentences.filter((sentence) => !sentence.endsWith('?') &&
    tokenizeWords(sentence.toLowerCase(), 1).some((token) => FIRST_PERSON_TOKENS.has(token)));
  return personal.length > 0 ? rateMemoryImportance(personal.join(' ')) : 1;
}

function extractCoreSubjectTokens(tokens: string[]): string[] {
  const commonStructural = new Set([
    'the', 'a', 'an', 'and', 'or', 'to', 'for', 'of', 'in', 'on', 'at',
    'by', 'with', 'is', 'are', 'was', 'were', 'be', 'this', 'that', 'our',
    'your', 'my', 'we', 'i', 'you', 'it', 'its', 'as'
  ]);
  const subjects: string[] = [];
  for (const t of tokens) {
    if (!commonStructural.has(t) && t.length >= 3 && !subjects.includes(t)) {
      subjects.push(t);
      if (subjects.length >= 4) break;
    }
  }
  return subjects;
}

export function synthesizeMemoryKey(factText: string, category: MemoryCategory): string {
  const tokens = tokenizeWords(factText.toLowerCase(), 2);
  const subjects = extractCoreSubjectTokens(tokens);

  if (subjects.length === 0) {
    return category === 'constraint'
      ? 'Constraint'
      : category === 'architecture'
      ? 'Architecture'
      : 'Directive';
  }

  const capitalized = subjects
    .slice(0, 3)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');

  if (category === 'constraint') {
    return `Constraint: ${capitalized}`;
  }
  if (category === 'architecture') {
    return `Arch: ${capitalized}`;
  }
  if (category === 'preference') {
    return `Preference: ${capitalized}`;
  }
  return capitalized;
}

function splitDirectiveSentences(rawPrompt: string): string[] {
  const sentences: string[] = [];
  let current = '';
  for (let i = 0; i < rawPrompt.length; i++) {
    const ch = rawPrompt[i];
    const next = i + 1 < rawPrompt.length ? rawPrompt[i + 1] : '';
    if (ch === '\n' || ch === '\r') {
      if (current.trim()) sentences.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
    if ((ch === '.' || ch === '!' || ch === '?') && (next === '' || next === ' ' || next === '\t')) {
      // Avoid splitting decimal numbers like 4.85 or file extensions like .pdf
      const prev = i > 0 ? rawPrompt[i - 1] : '';
      const isDecimal = ch === '.' && prev >= '0' && prev <= '9' && i + 2 < rawPrompt.length && rawPrompt[i + 2] >= '0' && rawPrompt[i + 2] <= '9';
      if (!isDecimal && current.trim()) {
        sentences.push(current.trim());
        current = '';
      }
    }
  }
  if (current.trim()) sentences.push(current.trim());
  return sentences;
}

function findDirectiveCoreClause(prompt: string): string {
  const sentences = splitDirectiveSentences(prompt);
  let target = collapseWhitespace(prompt).trim();
  if (sentences.length > 1) {
    for (const sentence of sentences) {
      const sClean = collapseWhitespace(sentence).trim();
      const sTokens = tokenizeWords(sClean.toLowerCase(), 2);
      if (sTokens.length >= 3 && resolveProgrammaticCategory(sTokens).confidence >= 0.8) {
        target = sClean;
        break;
      }
    }
  }
  const clean = target;
  // If colon exists, e.g. "Note: never use yellow" or "Architecture: SQLite with atomic files"
  const colonIdx = clean.indexOf(':');
  if (colonIdx !== -1 && colonIdx < 35 && colonIdx + 1 < clean.length) {
    const afterColon = clean.slice(colonIdx + 1).trim();
    if (afterColon.length >= 10) {
      return afterColon;
    }
  }
  return clean;
}

function checkLexicalOverlap(textA: string, textB: string): number {
  const tokensA = new Set(tokenizeWords(textA.toLowerCase(), 2));
  const tokensB = new Set(tokenizeWords(textB.toLowerCase(), 2));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function detectMemoryConflict(
  candidateFact: string,
  existing: MemoryFactInput
): string | undefined {
  const candTokens = tokenizeWords(candidateFact.toLowerCase(), 2);
  const existTokens = tokenizeWords(existing.fact.toLowerCase(), 2);

  const candHasNeg = candTokens.includes('never') || (candTokens.includes('must') && candTokens.includes('not'));
  const existHasNeg = existTokens.includes('never') || (existTokens.includes('must') && existTokens.includes('not'));

  if (candHasNeg !== existHasNeg) {
    const overlap = checkLexicalOverlap(candidateFact, existing.fact);
    if (overlap > 0.35) {
      return `Potential polarity conflict with existing directive "${existing.key}"`;
    }
  }
  return undefined;
}

const RULE_WORDS = new Set(['directive', 'directives', 'rule', 'rules']);
const REFERENCE_DETERMINERS = new Set(['my', 'the', 'your', 'our', 'that', 'this', 'these', 'those']);

// "Follow my directive" points at an existing rule; only rule words without a determiner declare one.
function dropRuleReferences(tokens: string[]): string[] {
  return tokens.filter((token, index) => !(RULE_WORDS.has(token) && index > 0 && REFERENCE_DETERMINERS.has(tokens[index - 1])));
}

export function extractDiamondMemoryCandidate(
  prompt: string,
  existingMemories: MemoryFactInput[] = []
): MemoryCandidateExtraction | null {
  if (!prompt || typeof prompt !== 'string') return null;

  const rawClean = collapseWhitespace(prompt).trim();
  if (rawClean.length < 12) return null;

  const tokens = tokenizeWords(rawClean.toLowerCase(), 2);
  if (tokens.length < 3) return null;

  const lowerPrompt = rawClean.toLowerCase();
  const explicitMemory = lowerPrompt.includes('remember that ') ||
    lowerPrompt.includes('remember to ') || lowerPrompt.includes('keep in mind ') ||
    lowerPrompt.includes('from now on') || lowerPrompt.includes('going forward') ||
    lowerPrompt.includes('in future') || lowerPrompt.includes('for future');
  const statesPersonalPreference =
    lowerPrompt.startsWith('i prefer ') ||
    lowerPrompt.startsWith('we prefer ') ||
    lowerPrompt.includes('my preference is ') ||
    lowerPrompt.includes('our preference is ');
  const queryLeadPrefixes = [
    'using my ', 'according to ', 'based on ', 'from my ', 'from the ', 'in my ', 'check my ',
    'recall ', 'retrieve ', 'apply the ', 'follow the ', 'follow my ', 'use the ',
    'use memory_probe ', 'using memory_probe '
  ];
  const hasExplicitDirectiveVerb = tokens.includes('always') || tokens.includes('never') ||
    tokens.includes('must') || statesPersonalPreference || explicitMemory;
  if (!hasExplicitDirectiveVerb && queryLeadPrefixes.some((prefix) => lowerPrompt.startsWith(prefix))) {
    return null;
  }

  // Words inside a question ("what project codename did I give you?") ask about memory; they do not state a rule.
  // Alongside a question, other sentences are usually one-off instructions for that request unless they use rule language.
  const sentences = splitDirectiveSentences(rawClean);
  const asksQuestion = sentences.some((sentence) => sentence.endsWith('?'));
  const statementText = explicitMemory
    ? rawClean
    : sentences.filter((sentence) => !sentence.endsWith('?')).join(' ');
  const statementTokens = dropRuleReferences(tokenizeWords(statementText.toLowerCase(), 2));
  if (statementTokens.length < 3) return null;
  if (!explicitMemory && asksQuestion &&
      !['always', 'never', 'must', 'prefer', 'remember', 'directive'].some((word) => statementTokens.includes(word))) {
    return null;
  }

  const durableIntent = explicitMemory ||
    tokens.includes('always') ||
    tokens.includes('never') ||
    tokens.includes('must') ||
    statesPersonalPreference ||
    tokens.includes('rule') ||
    tokens.includes('directive') ||
    tokens.includes('standard') ||
    lowerPrompt.includes('we use ') ||
    lowerPrompt.includes('our stack ') ||
    lowerPrompt.includes('our standard ');
  if (!durableIntent) return null;

  let { category, promptType, importance, confidence } = resolveProgrammaticCategory(statementTokens);
  if (explicitMemory && confidence < 0.8) {
    category = 'system_directive';
    promptType = 'user';
    importance = 4;
    confidence = 0.9;
  }
  // If no directive intent tokens are present, ignore
  if (confidence < 0.8) {
    return null;
  }

  const coreClause = findDirectiveCoreClause(statementText);
  let extractedFact = coreClause;
  while (extractedFact.endsWith('.') || extractedFact.endsWith(';') || extractedFact.endsWith('!')) {
    extractedFact = extractedFact.slice(0, -1).trim();
  }
  if (extractedFact.length > 280) {
    extractedFact = extractedFact.slice(0, 280).trim();
  }

  const key = synthesizeMemoryKey(extractedFact, category);
  const cuidTags: string[] = [createCuidTag('rule', category)];

  for (const word of extractCoreSubjectTokens(statementTokens)) {
    cuidTags.push(`tag:${word}`);
  }

  let isDuplicate = false;
  let existingMemoryId: string | undefined;
  let conflictWarning: string | undefined;

  for (const existing of existingMemories) {
    const overlap = checkLexicalOverlap(extractedFact, existing.fact);
    if (overlap >= 0.85) {
      isDuplicate = true;
      existingMemoryId = existing.id;
      break;
    }
    const conflict = detectMemoryConflict(extractedFact, existing);
    if (conflict) {
      conflictWarning = conflict;
    }
  }

  const candidate: Omit<MemoryFactInput, 'id'> = {
    key,
    fact: extractedFact,
    category,
    promptType,
    isActive: true,
    importance,
    tags: cuidTags,
    source: 'extracted',
    confidence,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  return {
    candidate,
    confidence,
    triggerPhrase: tokens.slice(0, 3).join(' '),
    isDuplicate,
    existingMemoryId,
    conflictWarning
  };
}
