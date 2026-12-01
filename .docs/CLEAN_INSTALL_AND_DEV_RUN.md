# Clean Install and Developer Run Guide

This guide covers two jobs:

1. **Wipe everything** so LLMCP starts like a brand-new install.
2. **Run LLMCP as a developer**: install, start, test, and build.

All commands run from the project root (the folder that holds `package.json`).
The examples use Windows PowerShell; on macOS or Linux, use the same npm
commands and `rm -rf` instead of `Remove-Item`.

---

## Part 1: Completely wipe all app data

### What gets wiped, and what stays

| Location | Holds | Wiped? |
| --- | --- | --- |
| `.local-data\llmcp-db.json` | Chats, settings, saved memories, directives | Yes |
| `.local-data\llmcp-db.bak.json` | Automatic backup of the database | Yes |
| `.local-data\octo-vector-db.json` | 768-dim vector memory (CUID records) | Yes |
| `.local-data\*.backup.json`, `*.tmp` | Vector reset backups, partial writes | Yes |
| `.local-data\dev-server.log` | Server output if you redirected it there | Yes |
| `llmcp-*` exports in the project root | Workspace, memory, and log exports | Yes |
| `.test-data\` | Sandboxed databases from `npm test` | Optional |
| `dist\` | Production build output | Optional |
| `models\` | Your GGUF and Kokoro model weights | **No, keep these** |

The browser keeps no app data (no localStorage or IndexedDB), so you do not
need to clear anything in the browser. Just reload the page after the wipe.

### Step 1: Stop the server

Press `Ctrl+C` in the terminal that runs `npm run dev`. If it was started
in the background, find and stop it by process id:

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen | Select-Object OwningProcess
Stop-Process -Id <OwningProcess>
```

The built-in `llama-server` (port 8080) stops with the app. If one is still
listening, stop it the same way using `-LocalPort 8080`.

### Step 2: Run the wipe script

```powershell
npm run clean:data
```

Or, on Windows, `.\scripts\clean-data.ps1` does the same thing and checks that
Node.js and dependencies are installed first.

The script:

- empties `.local-data\` (database, backup, vector store, logs, temp files),
- removes stray `llmcp-*` export files from the project root,
- writes a fresh empty workspace database (no chats, prompts, or memories).

It prints what it removed, so you can confirm the result.

### Step 3 (optional): Remove test data and build output

```powershell
Remove-Item -Recurse -Force .test-data, dist -ErrorAction SilentlyContinue
```

### Step 4 (optional): Reinstall dependencies from scratch

```powershell
Remove-Item -Recurse -Force node_modules
npm ci
```

### Step 5: Start again

```powershell
npm run dev
```

The database and vector store are created automatically on first boot.
Open <http://localhost:3000>, then pick your chat and Nomic models in
**Settings**.

### Only want to reset vector memory?

Use the narrower vector reset instead of the full wipe. Chats, settings, and
directives are kept.

```powershell
npm run clean:vectors              # preview only, changes nothing
npm run clean:vectors -- --apply   # server must be stopped; backs up first
```

---

## Part 2: Run LLMCP as a developer

### Prerequisites

- **Node.js 22.13 or newer** (`node --version`).
- **A recent official llama.cpp release** reachable on your `PATH` as
  `llama-server`, `llamacpp`, or `llama`. On Windows run
  `winget install llama.cpp`, or download a build from
  <https://github.com/ggml-org/llama.cpp/releases>. The `llama` app alias in
  `%LOCALAPPDATA%\Microsoft\WindowsApps` also works.
- **Models in `.\models\`**:
  - one chat GGUF (for example a Qwen or Gemma folder),
  - `nomic-embed-text-v1.5.Q8_0.gguf` for memory embeddings (runs on CPU),
  - optional: the `Kokoro-82M-v1.0-ONNX` folder for text-to-speech.

### Install

```powershell
npm ci
```

### Start the dev server

```powershell
npm run dev
```

Or `.\scripts\start-llmcp.ps1` on Windows. The app listens on port `3000`.
The chat model loads on the first message, so the first reply is slower.

Useful flags and variables:

| Setting | How | Default |
| --- | --- | --- |
| UI port | `npm run dev -- --port 4000` or `PORT=4000` | `3000` |
| Bind host | `npm run dev -- --host 127.0.0.1` or `HOST` | loopback and private network |
| Models folder | `LLMCP_MODELS_DIR` | `.\models` |
| Database file | `LOCAL_DB_PATH` | `.local-data\llmcp-db.json` |
| Tool rounds per turn | `MAX_TOOL_ROUNDS` | from runtime defaults |
| Memory Probe size | `MEMORY_PROBE_MAX_TOKENS` | from runtime defaults |

Set a variable for one PowerShell session like this:

```powershell
$env:LLMCP_MODELS_DIR = 'D:\models'; npm run dev
```

### Day-to-day checks

| Task | Command |
| --- | --- |
| Type-check | `npm run lint` |
| Run the test suite | `npm test` |
| Production build | `npm run build` |
| Remove build output | `npm run clean` |

`npm test` runs against its own sandboxed databases in `.test-data\`, so it
never touches your real chats or memory. The suite lives in `dev\`, which is
kept local and is not pushed to GitHub.

Server code is not hot-reloaded. After changing anything under `server\` or
shared code in `src\utils` or `src\data`, stop and restart `npm run dev`.

### Where to look when something goes wrong

- **In the app:** **Usage & Logs** shows the pipeline log for each turn.
- **From a terminal:** `Invoke-RestMethod http://localhost:3000/api/logs`
  returns the same log entries, newest first.
- **Model will not load:** check that `llama-server --version` works and the
  model is selected in **Settings**.
- **Memory errors:** the Nomic embedding model must exist in `models\` and be
  selected in **Settings**; LLMCP reports the problem instead of skipping memory.
