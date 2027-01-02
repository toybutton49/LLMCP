# Architecture and Execution Flows

**Application:** LLMCP: Large Language Model Control Portal  
**Classification:** Confidential engineering reference

The local language model handles inference; LLMCP manages chat, context,
retrieval, tools, persistence, and diagnostics. See [model runtime](./MODEL_RUNTIME.md)
for process details and [setup and maintenance](./SETUP_AND_MAINTENANCE.md)
for operational steps.

<a id="1-runtime-overview"></a>

## Runtime topology

```text
Browser
  ├─ Chat/session state and Settings
  ├─ Hot-context selection and prompt budgeting
  └─ POST /api/chat/stream
          │
          ▼
Local Node server
  ├─ Chat route: model lifecycle, SSE, built-in tool loop
  ├─ llama.cpp router (LLMCP starts its own loopback router at server startup)
  │    └─ Main chat model loaded on a chat turn or manual request
  ├─ Temporary CPU llama.cpp server for Nomic memory embeddings
  ├─ Local JSON/vector storage, Kokoro worker, and diagnostics
  └─ Optional web search and page requests
```

The server starts its own loopback router at startup and does not reuse a
foreign llama.cpp process. Discovery of models does not load them, and
refreshing the browser does not load the chat model. Model settings can
request GPU offload, but CPU inference is possible and placement depends on
the local llama.cpp build and hardware.

<a id="2-chat-turn-and-auxiliary-model-behavior"></a>

## Chat turn

1. The browser checks runtime readiness, selects the active context window,
   applies the directive budget, and assembles a versioned prompt envelope.
2. `POST /api/chat/stream` validates the request, loads or reuses the selected
   chat model, fits history to the available context, and streams inference
   over SSE. Each chat can override the global model and temperature. Attached
   chat images are stored locally, counted as a fixed token cost, and hydrated
   for llama.cpp only after context fitting. Reasoning and response budgets are
   passed to llama.cpp. A stopped reply can be continued from the partial text.
3. Before inference, the server automatically probes persisted conversation
   memory when another chat or archived turns are available. The probe runs on
   the CPU Nomic embedder, excludes the current hot window, and injects bounded
   evidence into the prompt. The model may request additional focused
   `memory_probe` refinements; `web_search` is included only when enabled for
   that chat. **Verify with web** is an explicit user-requested web search.
4. The server validates and executes model-requested tools, sends their results
   into subsequent model rounds, and records activity for the UI. Rounds,
   fan-out, repeated calls, and output sizes are bounded.
5. Workspace sync persists the updated chat and schedules background memory
   indexing. An active stream defers idle eviction; after the turn, the idle
   timer can unload the model while the managed router remains running.

The default tool-round limit is four. `MAX_TOOL_ROUNDS` currently accepts
values from 1 through 16; values above four exceed the project's
[four-round guardrail](./STRICT_IP_RULES.md#11-never-allow-unbounded-tool-loops).
Client and server history normalization share turn-merging rules and preserve
the latest user message.

## Tools

| Tool | Purpose |
| --- | --- |
| `memory_probe` | Model-directed semantic retrieval from directives and conversation records using local Nomic embeddings. |
| `precision_calculator` | Deterministic arithmetic. |
| `system_context` | Local date, time, timezone, operating system, and runtime context. |
| `web_search` | Optional external search and page retrieval; enabled by default per chat. |

When Web Search is off, `web_search` is omitted from that chat's prompt and
model tool definitions, and the UI does not offer **Verify with web**. This
does not disable direct web-tool API endpoints or other chats. When a search
actually runs, its queries are sent through the local DDGS MCP server
(`ddgs mcp`, a stdio child process started on first use), which queries
public search engines; selected result pages may also be contacted. Missing or failing required embedding models are
reported rather than silently replaced by keyword-only retrieval.

## Context and memory

- The default context size is 8192 tokens. Context pressure uses estimated
  recent-window tokens and fixed overhead before trimming, not GPU VRAM; UI
  meters reflect the trimmed window. At the default 90% threshold, the
  effective budget is compacted to 75% of the configured context size; both
  values are configurable through the runtime environment.
- `selectActiveWindowMessageIds` and `ContextOffloadManager` retain the
  recent window and queue older turns for CPU Nomic embedding, including turns
  outside the 39-message limit and turns evicted earlier for token overflow.
  Evicted turns are compacted into a bounded extractive summary that keeps more
  of the original user facts. Active directives are also indexed in the
  background. Chat history remains visible; offload does not unload the chat
  model or free its VRAM. The CPU Nomic server stays warm for 2 minutes by
  default between embedding requests.
- Prompt directives are ranked by importance and recency within a token
  budget. Overflow remains available through the memory tool. Search combines
  dense Nomic similarity, lexical relevance, importance, and origin weights.
  The current origin multipliers are `persistent_rule` 1.25, `user` 1.10,
  `tool_verified` 1.05, `assistant_synthesis` 0.95, and `memory_recall` 0.85.
- Automatic recall runs before generation when another session or an archived
  turn can contribute context. Identity questions are expanded into direct
  name-statement queries. Relevance balance, normalization, and match cutoffs
  are server-owned invariants and are not exposed as user settings.
- Memory records use CUID identities. Long turns are chunked with overlap;
  aborted or diagnostic turns are excluded. The default vector size is 768,
  with 512, 256, 128, and 64 also selectable in **Settings > Memory**.
- In **Memory > Search**, **By meaning** calls
  `POST /api/memory/probe` and requires the selected Nomic model. **Exact
  text** calls `POST /api/local-db/query` to inspect workspace records.
  **Memory > Instructions > Refresh Memory Search** rebuilds the searchable index
  and reports progress.
- Deleting a chat, or a later sync after that chat is already gone, forgets
  that chat's conversation-turn and tool records, including chunked records.
  Those records leave the vector store and cannot be returned by Memory
  search, `memory_probe`, or automatic recall. A workspace reset that clears
  chats forgets those conversation records as well. Inactive directives that
  still exist remain stored but are excluded from active directive retrieval,
  and deleting a chat does not delete a saved directive. Other chats keep
  their records and CUIDs. Syncing edited source text updates its existing
  record.

Document library, document retrieval, and scanned-text extraction features
have been removed. Long-term recall comes from local memory.

<a id="3-client-orchestrators"></a>

## Components and ownership

These are application modules, not mandatory server middleware stages. Chat,
context, memory, inference, and storage modules support active workflows.

1. **Chat** (`src/orchestrators/chatOrchestrator.ts`): session/message lifecycle,
   branching, and reasoning-tag extraction.
2. **Intake** (`src/orchestrators/intakeOrchestrator.ts`): control-character
   cleanup, whitespace normalization, and token estimation.
3. **Memory** (`src/orchestrators/memoryOrchestrator.ts`): always-on memory
   facts, directives, candidate extraction, and archived-turn retrieval support.
4. **Context** (`src/orchestrators/contextOrchestrator.ts`): prompt assembly,
   history compaction, retrieval selection, and estimated token budgeting.
5. **Tools** (`src/orchestrators/toolOrchestrator.ts`): static built-in tool
   schemas and dispatch support. `web_search` is serialized only when enabled.
   The internal Memory Probe is a system tool and is not user-configurable.
6. **Inference** (`src/orchestrators/inferenceOrchestrator.ts`): builds
   llama.cpp-compatible request payloads and parses streaming data. The live
   process lifecycle is implemented under `server/llamacpp/`.
7. **Analytics** (`src/orchestrators/analyticsOrchestrator.ts`): calculates
   usage metrics from workspace state. Separate server modules provide GPU and
   runtime telemetry.
8. **Storage** (`src/orchestrators/storageOrchestrator.ts`): creates and
   parses workspace snapshots. The server is the source of truth for workspace
   data and persists it in a local JSON database.
9. **Logging** (`src/orchestrators/loggingOrchestrator.ts`): client-side
    structured log buffer; the server has a separate bounded runtime log at
    `/api/logs`.

## Storage and backups

The server is the workspace source of truth. By default, the workspace is
`.local-data/llmcp-db.json`, with a settings sidecar. Browser pages hydrate
from the server, and revision-guarded sync rejects stale writes.

The data files have distinct jobs:

- `llmcp-db.json` is the authoritative workspace store for sessions, chat
  messages, and active directive/memory records. It also carries a compatibility
  copy of settings for snapshots and exports.
- `llmcp-db.json.settings.json` is the authoritative settings sidecar for
  engine/model configuration, embedding configuration, and durable UI
  preferences. On load, this sidecar wins over the settings copy in the main
  workspace file.
- `octo-vector-db.json` is the semantic search index. It stores vectors,
  source record identity, and retrieval metadata derived from directives,
  conversations, and archived context. It is not a replacement for the
  editable source records in the workspace store.
- `turn-traces.json` stores bounded pipeline execution traces used by
  debugging and analytics.

There is no third, standalone "memory database": memory records live in the
workspace store, while their embeddings and vector-search metadata live in
the vector store. A single physical database engine could eventually own all
of these as separate tables, but merging the logical records and derived
index into one table would make re-indexing, backups, snapshots, and failure
recovery less reliable. The current split keeps authoritative user data
separate from a rebuildable semantic index and operational traces.

The vector store is a separate file: `LLMCP_VECTOR_DB_PATH` if set, otherwise
`octo-vector-db.json` beside the base `LOCAL_DB_PATH` (default `.local-data`).
Changing the database location in Settings does not automatically move this
vector path. Turn traces are stored beside the selected workspace database.
Vector files use two-space-indented JSON. Existing compact files remain
readable and are formatted on their next write.

Workspace snapshots are plain JSON and omit vectors, traces, and model weights;
deleted-chat vectors cannot be rebuilt from a workspace snapshot. See
[backup and restore](./SETUP_AND_MAINTENANCE.md#backup-and-restore).

The developer [user-data wipe](../dev/wipe-data.ts) removes workspace data,
vectors, settings, traces, and associated backups; it preserves models and
creates no backup. See [maintenance](./SETUP_AND_MAINTENANCE.md#maintenance)
for preview, apply, and storage-boundary details.

<a id="4-local-tool-network-and-route-handlers"></a>

## API route map

The main handlers are registered by `server.ts` and `server/routes/`:

| Method | Endpoints | Responsibility |
| --- | --- | --- |
| `POST` | `/api/chat/stream` | SSE inference, model-directed tools, and response streaming. |
| `POST`, `GET` | `/api/chat/images`, `/api/chat/images/:id` | Store and read resized chat images for vision models. |
| `GET` | `/api/runtime/status`, `/api/runtime/router` | Runtime telemetry and router readiness. |
| `POST` | `/api/runtime/router/retry` | Retry router startup. |
| `GET` | `/api/native/models`, `/api/native/status`, `/api/native/model-configs` | Model discovery, status, and saved configuration. |
| `POST` | `/api/native/scan-gguf`, `/api/native/load`, `/api/native/unload`, `/api/native/model-configs` | Scan, load, unload, and configure models. |
| `GET` | `/api/models/library`, `/api/models/downloads` | Installed GGUF files and Hugging Face download status. |
| `POST` | `/api/models/huggingface/search`, `/api/models/huggingface/files`, `/api/models/huggingface/download`, `/api/models/downloads/cancel`, `/api/models/library/refresh`, `/api/models/library/delete` | Search, download, cancel, refresh, and delete managed GGUF files. |
| `POST` | `/api/engine/ttl` | Set the application-managed model idle timeout. |
| `POST` | `/api/memory/probe`, `/api/memory/sync`, `/api/memory/similar-directives` | Semantic probe, vector sync, and directive duplicate checks. |
| `GET`, `POST` | `/api/memory/reindex` | Re-index progress and start. |
| `GET` | `/api/local-db` | Workspace hydration. |
| `POST` | `/api/local-db/sync`, `/api/local-db/query`, `/api/local-db/reset` | Revision-guarded sync, exact queries, and reset. |
| `GET` | `/api/tools/registry`, `/api/tts/status`, `/api/logs`, `/api/logs/stream` | Tool registry, speech status, and runtime logs. |
| `POST` | `/api/tools/call`, `/api/tools/execute`, `/api/tts/scan`, `/api/tts/speak`, `/api/logs/client` | Tool dispatch, speech, and client log entries. |

The TTS worker loads on first playback and normally unloads after 10 idle
seconds; multi-chunk playback extends its idle window while more chunks are
expected. See [model runtime](./MODEL_RUNTIME.md#auxiliary-models).

## Network boundary

The UI binds to `0.0.0.0:3000` by default unless configured otherwise. The
middleware normally admits loopback, private LAN, and Tailscale clients and
validates Host and API Origin headers. A `*.run.app` Host exception bypasses
the remote-IP check, so this policy is not a guarantee of local-only access.
Bind the UI to `127.0.0.1` when local-only access is required. The managed
llama.cpp router is loopback-only. Hugging Face search and GGUF downloads
contact huggingface.co and its HTTPS file hosts. Web search deliberately
contacts external providers and pages; it is not part of local inference.

## Diagnostics

**Settings > Diagnostics** shows runtime health and up to 50 persisted turn
traces. **Usage & Logs** shows usage charts and runtime logs. NVIDIA GPU
telemetry is sampled with `nvidia-smi` when available and is informational;
it does not drive context compaction. Trace history and runtime logs are
separate from workspace snapshots. The project's mandatory engineering rules
are in [STRICT_IP_RULES.md](./STRICT_IP_RULES.md).
