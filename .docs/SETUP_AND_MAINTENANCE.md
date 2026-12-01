# Setup, Development, and Maintenance

Commands run from the repository root. Examples use Windows PowerShell; npm
commands also work on other supported platforms. For internals, see
[architecture](./ARCHITECTURE.md), [model runtime](./MODEL_RUNTIME.md), and
the [engineering rules](./STRICT_IP_RULES.md).

<a id="part-2-run-llmcp-as-a-developer"></a>

## Setup

### Prerequisites

- **Node.js 22.13 or newer** (`node --version`).
- **The official llama command.** On Windows 11, download and install the
  official MSIX bundle from <https://llama.app/download/windows> (published by
  <https://github.com/ggml-org/Llama-Windows>). Open the downloaded
  `.msixbundle` and select **Install**. For other official builds, see
  <https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md> or
  <https://github.com/ggml-org/llama.cpp/releases>. LLMCP attempts to start
  or reuse `llama serve`; legacy `llama-server` and `llamacpp` executable
  names remain supported.
- **Models in `.\models\` by default**:
  - one chat GGUF (for example a Qwen or Gemma folder),
  - `nomic-embed-text-v1.5.Q8_0.gguf` for memory embeddings (runs on CPU),
  - optional: a complete `Kokoro-82M-v1.0-ONNX` folder for text-to-speech.

The application does not download the model weights. A different model
directory can be supplied with `LLMCP_MODELS_DIR`.

### Install

```powershell
npm ci
```

Verify the runtime from a new terminal with `llama version`.

### Start the dev server

```powershell
npm run dev
```

Open the displayed URL (port `3000` by default) and select the chat model in
**Settings > Model** and the Nomic model in **Settings > Memory**. The first
reply can be slower while the chat model loads.

Useful flags and variables:

| Setting | How | Default |
| --- | --- | --- |
| UI port | `npm run dev -- --port 4000` or the `PORT` environment variable | `3000` |
| Bind host | `npm run dev -- --host 127.0.0.1` or `HOST` | `0.0.0.0` |
| Models folder | `LLMCP_MODELS_DIR` | `.\models` |
| Database file | `LOCAL_DB_PATH` | `.local-data\llmcp-db.json` |
| Vector file | `LLMCP_VECTOR_DB_PATH` | `octo-vector-db.json` beside the base `LOCAL_DB_PATH` |
| Chat model idle timeout | `MODEL_TTL_SECONDS` | `1800`; `0` unloads the managed model after each reply |
| Tool rounds per turn | `MAX_TOOL_ROUNDS` | `4`; see the [guardrail note](./STRICT_IP_RULES.md#11-never-allow-unbounded-tool-loops) |
| Memory probe output budget | `MEMORY_PROBE_MAX_TOKENS` | `2600`, further bounded by available context |
| Context pressure | `CONTEXT_PRESSURE_THRESHOLD_PERCENT`, `CONTEXT_PRESSURE_BUDGET_RATIO` | `90`, `0.75` |

Set a variable for one PowerShell session like this:

```powershell
$env:LLMCP_MODELS_DIR = 'D:\models'; npm run dev
```

`LOCAL_DB_PATH` must resolve to a JSON file inside the workspace. A database
location saved in **Settings > Data & Security** is recorded separately and
can become the selected database after restart. Enter a workspace-relative path
using forward slashes in that UI. The vector file does not automatically
follow a database location selected in Settings.

For local-only UI access, use `--host 127.0.0.1`. The default network middleware
normally allows private clients, but its `*.run.app` Host exception bypasses
the remote-IP check; do not rely on it as a local-only firewall.

<a id="day-to-day-checks"></a>

## Development checks

| Task | Command |
| --- | --- |
| Type-check | `npm run lint` |
| Run isolated tests | `npm test` |
| Run tests requiring local live services and model weights | `npm run test:live` |
| Production build | `npm run build` |
| Remove build output | `npm run clean` |
| Preview user-data wipe | `npm run clean:data` |

Build before using `npm run preview`; it serves the production output.

`dist\` is generated and can be deleted when the production server is stopped.
Development mode does not need `dist\`.

The normal suite excludes live-service tests. Its runner directs workspace
data, vectors, and model discovery into a temporary `.test-data` directory.
This is configuration isolation, not an OS sandbox; tests must honor those
paths and clean up any additional fixtures they create.

`npm run test:live` opts into `live-system.test.ts`, `memory-pipeline.test.ts`,
and `tts-live.test.ts`. These require a running LLMCP server on port 3000, a
ready llama.cpp router on port 8080, and local Nomic and Kokoro model weights.
These tests contact existing services; the runner's paths do not isolate an
already-running server. Use a deliberately isolated instance and workspace,
not a production server. The separate `verify-nomic-windows.ts` script also
requires an installed Nomic model and is not included in either test command.

Server code is not hot-reloaded. After changing anything under `server\` or
shared code in `src\utils` or `src\data`, stop and restart `npm run dev`.

## Backup and restore

1. In **Settings > Data & Security**, export a plain JSON snapshot or an AES-256-GCM
   encrypted snapshot. The encrypted export flushes the current workspace
   first and requires a separate export passphrase.
   The plain export includes chats, directives, branding, memory configuration,
   and selected engine settings, but omits some settings such as per-model
   hardware configurations and text-to-speech settings. The encrypted export
   captures the server workspace, and its restore keeps the current database
   location.
2. Neither snapshot contains the separate vector file, `turn-traces.json`, or
   model weights. Stop the application and back up those files separately if
   needed. Determine the actual vector path from `LLMCP_VECTOR_DB_PATH` or
   the base `LOCAL_DB_PATH`; it may differ from the database path in Settings.
   Treat the vector backup as sensitive plaintext unless you encrypt it yourself.
3. Keep backups outside the checkout: the user-data wipe scans it for
   recognizable app data and exports. Retained records from deleted chats
   exist only in the vector store, so a workspace snapshot alone cannot
   recover them.
4. Importing can replace current chats and settings, so back up the current
   workspace first. Use the appropriate plain or encrypted import in
   **Settings > Data & Security**. Imports synchronize existing vector sources
   but do not restore or clear the separate vector file. If restoring that file
   or a trace file separately, stop LLMCP before replacing it, then restart.
   Re-index from **Memory > Directives > Re-index everything** if embeddings
   need rebuilding.

The local vault lock blocks workspace and inference API access while locked,
but it does not encrypt the live workspace or vector files. Encrypted export
protects the exported workspace snapshot, not separately copied files.

## Maintenance

### Stop the application

Stop the LLMCP instance you started, normally with `Ctrl+C` in its terminal.
LLMCP stops the router it owns during normal shutdown. If an owned child was
left behind after a forced termination, inspect its process ID and command line
before stopping it. A router already running independently is not owned by
LLMCP and must not be stopped merely because it uses port 8080.

<a id="part-1-completely-wipe-all-app-data"></a>

### Wipe application user data

All command-line user-data cleanup is handled by
[dev/wipe-data.ts](../dev/wipe-data.ts). There is no separate vector-only wipe
or PowerShell wrapper.

Stop LLMCP and test processes, and close its browser tabs. Use the same
`LOCAL_DB_PATH`, `LLMCP_VECTOR_DB_PATH`, and `LLMCP_MODELS_DIR` environment as
the application. Preview the actual file paths first:

```powershell
npm run clean:data
```

**Destructive, with no backup:** explicitly apply the complete wipe:

```powershell
npm run clean:data -- --apply
```

The script removes:

- Workspace databases, chats, drafts, saved memories/directives, vault state,
  separate settings databases, and database-location pointers.
- Vector databases, turn traces, and associated backups and temporary files.
  Configured and selected custom database paths are resolved before deletion.
  An explicitly configured external vector file and its matching sidecars are
  included without sweeping other files in its directory.
- Recognizable historical workspace/vector/settings copies and application
  exports throughout the checkout, plus workspace log files.
- Non-model contents of `.local-data`, `.test-data`, `test-data`, `testdata`,
  `.playwright-cli`, `playwright-report`, `test-results`, and legacy
  `.ocr-*`/`llmcp-router-*` directories. Unrelated files in these data
  directories are also removed.

Models stay: the default and configured model directories, nested `models`
directories, and recognized model-weight files are protected. Ordinary source,
dependencies, build output, root environment files, and `.gitkeep` markers
are not cleanup targets. Databases are not recreated by the wipe; normal
startup creates a fresh workspace and default settings.

Apply checks the environment/default UI port and saved workspace/settings
ports. If the running app was started with a different `--port` or `--host`,
provide the same `PORT`/`HOST` environment to the wipe as well. These checks
are safeguards, not a substitute for stopping every instance. Invalid location
pointers, unsafe paths, and data-directory links abort before deletion.

This deletes files, not securely erases storage. Browser Downloads, arbitrary
renamed or corrupt copies outside known storage locations, external exports,
OS backups, and other checkouts are not swept. Remove those separately if
needed. Keep any backup you intentionally want to retain outside the checkout.

<a id="where-to-look-when-something-goes-wrong"></a>

## Troubleshooting

- **In the app:** **Settings > Diagnostics** shows runtime health and turn
  traces; **Usage & Logs > Runtime Logs** shows runtime log entries.
- **From a terminal:** `Invoke-RestMethod http://localhost:3000/api/logs`
  returns server runtime log entries; adjust the URL for the active port.
- **Model will not load:** check that `llama version` works and the
  model is selected in **Settings**.
- **Memory errors:** the Nomic model must exist in the configured models
  directory and be selected in **Settings > Memory**. Missing or failing
  embeddings are reported instead of silently skipped.
- **Copy unavailable:** **Memory > Probe & Query > Exact text** uses the
  browser clipboard API; insecure LAN HTTP or denied permission can prevent
  copying. The UI displays the error.
