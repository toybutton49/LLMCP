# Commands

## Install

- `git clone https://github.com/toybutton49/LLMCP.git` - Download LLMCP.
- `node --version` - Check the installed Node.js version.
- `llama version` - Check the installed llama.cpp version..
- `npm ci` - Install the locked dependencies (package-lock.json).

## Build and run

- `npm run dev` - Start LLMCP in development mode.
- `npm start` - Start LLMCP in development mode.
- `npm run dev -- --host 127.0.0.1` - Allow access only from this computer.
- `npm run dev -- --port 4000` - Start on port 4000.
- `npm run dev -- --host 127.0.0.1 --port 4000` - Allow access only from this computer and start on port 4000
- `npm run build` - Build the production UI.
- `npm run preview` - Serve the production UI after building.
- `$env:LLMCP_MODELS_DIR = 'D:\models'; npm run dev` - Start with a different models folder in PowerShell.
- `llama serve` - Start an independently managed llama.cpp router. LLMCP starts its own managed router and does not reuse a foreign process.
- `Ctrl+C` - Stop LLMCP in its terminal.

## Checks and maintenance

- `npm run lint` - Type-check the application.
- `npm test` - Run the isolated, non-live tests.
- `npm run test:live` - Run live-service tests against an already-running, deliberately isolated LLMCP instance; never use a production server. See [TESTING.md](./TESTING.md).
- `npm run clean` - Delete generated build output.
- `npm run clean:data` - Preview the user-data wipe without deleting anything.
- `npm run clean:data -- --apply` - Permanently delete application user data without a backup, keeping models; stop LLMCP and tests and close its tabs first.

## API endpoints

- Base URL: `http://localhost:3000` - Use the port configured for your instance.
- Requests: `POST` bodies use JSON unless noted; some writes require the current workspace revision or trace generation.
- `Invoke-RestMethod http://localhost:3000/api/logs` - Read runtime logs; adjust the URL for your port.

### Chat and runtime

- `POST /api/chat/stream` - Generate a response with reasoning and model-directed tools; returns server-sent events (SSE).
- `POST /api/chat/images` - Store one resized chat image for a vision turn.
- `GET /api/chat/images/:id` - Read a stored chat image.
- `GET /api/runtime/status` - Read runtime and hardware telemetry.
- `GET /api/runtime/router` - Check llama.cpp router readiness.
- `POST /api/runtime/router/retry` - Retry router startup.

### Models

- `GET /api/providers` - List the local provider, models, and embedding models.
- `GET /api/models` - List discovered chat models and their file metadata.
- `GET /api/native/models` - List GGUF files, chat models, and embedding models.
- `GET /api/native/status` - Read model and engine status.
- `POST /api/native/scan-gguf` - Scan the models folder and save discovered models.
- `POST /api/local-models/probe` - Probe the loopback runtime and save its base URL.
- `POST /api/native/load` - Load a selected chat model.
- `POST /api/native/unload` - Unload a chat model.
- `GET /api/native/model-configs` - Read saved per-model configurations.
- `POST /api/native/model-configs` - Save per-model configurations.
- `POST /api/engine/ttl` - Set the application-managed model idle timeout.
- `POST /api/llamacpp/ttl` - Compatibility alias for `/api/engine/ttl`.
- `POST /api/llamacpp/unload` - Compatibility alias for `/api/native/unload`.
- `POST /api/native/import-gguf` - Retired endpoint; returns HTTP 410. Download GGUF files from Hugging Face in Settings, or copy them into the models folder and scan.
- `GET /api/models/library` - List installed GGUF files and Hugging Face download status.
- `POST /api/models/huggingface/search` - Search Hugging Face for GGUF repositories.
- `POST /api/models/huggingface/files` - List GGUF files in one Hugging Face repository.
- `POST /api/models/huggingface/download` - Start one GGUF download into the models folder.
- `GET /api/models/downloads` - Read the active or last Hugging Face download.
- `POST /api/models/downloads/cancel` - Cancel the active Hugging Face download.
- `POST /api/models/library/refresh` - Rescan local GGUF files after a download or delete.
- `POST /api/models/library/delete` - Delete a GGUF that LLMCP manages in the models folder.

### Workspace and settings

- `GET /api/local-db` - Read workspace data and its revision.
- `POST /api/local-db/sync` - Save workspace changes with revision checks.
- `POST /api/local-db/query` - Query workspace records by exact fields or text.
- `POST /api/local-db/reset` - Reset workspace data and settings, and forget conversation records from the cleared chats. Inactive directive records may remain stored. Use the complete wipe script to remove user data across stores.
- `GET /api/settings` - Read settings and discovered models.
- `POST /api/settings/keys` - Update application settings.

### Memory

- `POST /api/memory/probe` - Search vector memory using the selected local Nomic model.
- `POST /api/memory/sync` - Synchronize vector records from workspace stores.
- `POST /api/memory/similar-directives` - Find semantically similar saved directives.
- `POST /api/memory/reindex` - Start re-indexing all vector records.
- `GET /api/memory/reindex` - Read re-indexing progress.

### Tools and web

- `GET /api/tools/registry` - List built-in tool definitions.
- `POST /api/tools/call` - Execute a built-in tool.
- `POST /api/tools/execute` - Alias for `/api/tools/call`.
- `POST /api/tools/web-search` - Search external web providers.
- `POST /api/tools/web-fetch` - Fetch and extract text from a permitted public web page.
- `POST /api/tools/web-context` - Assemble web context from a search and optional URLs.

### Speech

- `GET /api/tts/status` - Read local text-to-speech availability.
- `POST /api/tts/scan` - Scan for local Kokoro model files.
- `POST /api/tts/speak` - Synthesize speech using local Kokoro.

### Logs and traces

- `GET /api/logs` - Read runtime logs; supports `level`, `subsystem`, and `limit` query parameters.
- `GET /api/logs/stream` - Stream runtime log events over SSE.
- `POST /api/logs/client` - Submit client log entries.
- `DELETE /api/logs` - Clear runtime logs.
- `GET /api/traces` - Read persisted execution traces and their generation.
- `POST /api/traces` - Save an execution trace with a generation check.
- `DELETE /api/traces` - Clear persisted execution traces.
