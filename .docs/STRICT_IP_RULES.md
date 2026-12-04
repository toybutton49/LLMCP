# Architecture Guardrails & The Golden Rules

**Location:** `./.docs/STRICT_IP_RULES.md`  
**Application:** LLMCP: Large Language Model Control Portal  
**Automated Test Enforcement:** `dev/tests/architecture-hygiene.test.ts`, `dev/tests/audit-regressions.test.ts`, `dev/tests/context-offload.test.ts`, `dev/tests/tools-and-web.test.ts`  
**Mandate:** Authoritative engineering rules across all domains.

---

## The Golden Rules

### 1. The Four Octopus Components
- **The Brain:** Main LLM in `llama.cpp` (`src/orchestrators/index.ts`, `server/llamacpp/*`) handling reasoning (`reasoning_budget_tokens` / `thinking_budget_tokens`) and autonomous tool selection.
- **Embedding & Vector DB:** Model-backed retrieval requires the selected, discovered local Nomic embedding model (`src/utils/memory/octoVectorDatabase.ts`, default `.local-data/octo-vector-db.json`). Missing or failing models produce explicit errors rather than deterministic fallbacks. Vector probes apply origin role multipliers (`persistent_rule`: 1.25x, `user`: 1.10x, `tool_verified`: 1.05x, `assistant_synthesis`: 0.95x, `memory_recall`: 0.85x), tag records with CUIDs, and exclude aborted turns.
- **The 9 Tentacles:** Modular feature managers in `src/orchestrators/*.ts` (Chat, Intake, Memory, Context, Tools, Inference, Analytics, Storage, Logging).
- **Tools:** Calculator, system context, and memory retrieval are internal AI-selected tools, not user-selectable plugins. Web search defaults to `On`, can be toggled per chat, and is omitted from prompts and model tool definitions when turned off.

### 2. Never Reload the Model on UI Refresh
Opening or refreshing the browser tab must never load the model into GPU memory. The model loads strictly JIT on prompt submission (`POST /api/chat/stream`) or manual click in Settings.

### 3. Never Use Regular Expressions
Avoid `RegExp`, `/pattern/`, `.match()`, `.replace(/.../)`, `.split(/.../)`, and character classes (`[...]`, `[^...]`) across `src/`, `server/`, and `dev/`. All text parsing and GBNF grammars must use deterministic programmatic loops, string scans, or explicit BNF literal tokens.

### 4. Never Exceed 600 Lines Per File
Every `.ts` and `.tsx` file in `src/`, `server/`, and `dev/` must strictly be 600 lines or fewer. Create a new modular file with similar jobs if over 600 lines isn't possible for a specific file.

### 5. No Document Library, Document Retrieval, or Scanned-Text Extraction
These features have been removed from the codebase. Do not reintroduce document library storage, document retrieval pipelines, or scanned-text extraction routes, modules, settings, or tools. Long-term recall comes only from the always-on Nomic memory.

### 6. Never Drop the Trailing User Message
History compaction in `normalizeConversationHistory` must never drop or truncate the most recent user/Octopus turn.

### 7. Never Spawn Subprocesses on Streamed Tokens
During streaming and `<think>` reasoning, update the idle timer in memory (`refreshActiveTtlTimer`). Never spawn shell commands per token chunk.

### 8. Never Duplicate Tool Outputs in Prompts
When a tool turn finishes with `role: 'tool'`, do not duplicate the output text back into system instructions.

### 9. Never Pre-Trigger Tools with Keyword Matches
Do not guess tool calls via simple string matching. Expose schemas to the model and let the AI Brain decide autonomously.

### 10. Never Depend on External Cloud Wrappers
Model inference runs locally through `llama.cpp` using locally provisioned models (default `./models`, configurable with `LLMCP_MODELS_DIR`). Do not substitute cloud LLM wrappers. Optional web search contacts external search providers and result pages.

### 11. Never Allow Unbounded Tool Loops
Cap tool iterations at 4 rounds per turn and track call signatures to prevent repeat loops.

Implementation note: `MAX_TOOL_ROUNDS` currently defaults to 4 but accepts values through 16. Values above 4 exceed this guardrail.

### 12. Never Use Emojis, Em-Dashes, Yellow/Amber Colors, or Text Wordmarks
- Use Lucide icons instead of emojis.
- Use standard hyphens (`-` or `--`) instead of em-dashes.
- Use the signature Salmon (`#f27261`) and clean grayscale palette (no yellow/amber utilities).
- Use the official Octopus icon logo from `public/assets/logos/llmcp-octopus.jpg` across the app; zero glowing text wordmarks.

### 13. The HUMAN (NATE G.) is the Principal Systems Architect
The human user is the sole Systems Architect and sovereign owner of product design, engineering architecture, and roadmap priorities. The coding assistant implements instructions deterministically without overriding architectural mandates or imposing unsolicited refactors.

### 14. Never Execute `git push`
Git deployment, remote pushes, release staging, and branch publishing are strictly reserved for the Systems Architect. The coding assistant handles local files, automated tests, and local builds only.

### 15. Strict Local Containment & Security Boundaries
All filesystem tool operations must stay within designated local workspace boundaries. Zero path traversal and zero SSRF to internal/cloud metadata addresses (`169.254.169.254`).

### 16. Zero Runtime Data Leaks & Single Root README
Maintain a single root `README.md` (never create subdirectory READMEs). Never commit workspace databases, backups, memory vectors, uploaded files, exported snapshots, test fixtures, or model weights. Provision an empty workspace database automatically on first boot and keep runtime/test data ignored by Git.

### 17. Zero Hardcoded Runtime Values & Token-Based Context Pressure
Centralize all runtime, hardware, generation, memory embedding, memory-probe, telemetry, and auxiliary server defaults in `src/data/runtimeDefaults.ts` and `server/config/env.ts`. Measure context pressure strictly from active context token length (`>= 90%` of `contextSize`), never GPU VRAM percentage, compacting the active budget to `75%` and batch-embedding evicted turns (both `> 39` turns and token-overflow-evicted turns via `selectActiveWindowMessageIds`) with CPU Nomic embeddings.

Implementation note: 90% and 75% are the current defaults; the runtime also accepts environment overrides for both values.

### 18. Any fix, QoL, feature or any new code MUST be fully wired across the entire application
Do NOT half install or half wire or add any feature with demo or placeholder data. All code and feature must be ready to use upon implementation. No lying to me (engineer) or the end user.

### 19. Validate Mutable Chat JSON and Model-Backed Memory
- Chat submissions use the exact versioned JSON prompt envelope; validate its structure and ensure mutable session, model, prompt, and explicitly enabled tools agree with the request. Omit optional tool definitions entirely when disabled.
- Prompt and response envelopes have exact, versioned structures with mutable data; validate both contracts. Keep assistant output human-readable Markdown, not model-generated JSON.
- Reasoning defaults to Medium and remains selectable (Off, Low, Medium, High) with a bounded thinking budget. Tell the model its context window, effective active context budget, response limit, and thinking cap on every round.
- Start complete model-requested tools without blocking ongoing generation; independent memory queries may overlap reasoning on the separate CPU embedder. Feed results back before the next model round, preserve call IDs, and bound rounds, fan-out, and duplicate calls.
- Memory is always on. Model-directed memory probing uses the internal `memory_probe` system tool and the selected local Nomic model against the persistent CUID-tagged vector database. Never expose a manual probe toggle or report deterministic keyword probing as model-backed retrieval.
- Archived/current conversation recall is server-preflighted when older chats can contribute. Relevance balance, score normalization, and minimum match thresholds are fixed application invariants and must not be exposed as user-tunable settings.
- Surface offload and retrieval results or failures in the active chat UI; never replace a failed query with empty success-shaped data.

### 20. Tests Must Detect Regressions, Not Hide Them
- Tests must verify the required user-visible behavior and fail when the application violates it. Never weaken, skip, delete, or rewrite a test merely to make a failing implementation pass.
- When a test exposes a failure, fix the feature or correct the test only when its expectation conflicts with an explicit product requirement. Keep replacement assertions at least as strict and document the behavior they protect.