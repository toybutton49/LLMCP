# Testing

LLMCP has two test suites:

| Suite | Command | Needs running services | Touches your data |
| --- | --- | --- | --- |
| Standard | `npm test` | No | No |
| Live | `npm run test:live` | LLMCP on port 3000 and its managed llama.cpp router | Only if you point it at your normal instance |

Run all commands from the repository folder in PowerShell.

## Before you test

```powershell
npm ci
npm run lint
```

`npm run lint` type-checks the whole application. Run it before either test suite.

## Standard tests

```powershell
npm test
```

- Runs every file in `dev/tests` that ends in `.test.ts`, except the three live tests.
- Does not need llama.cpp, model files, a browser or network access.
- Safe to run while your normal LLMCP is open.

Each run creates a temporary folder, `.test-data\test-run-*`, and points the tests at it:

| Variable | Temporary value |
| --- | --- |
| `LOCAL_DB_PATH` | `.test-data/test-run-*/llmcp-db.json` |
| `LLMCP_VECTOR_DB_PATH` | `.test-data\test-run-*\octo-vector-db.json` |
| `LLMCP_MODELS_DIR` | `.test-data\test-run-*\models` |

The folder is deleted when the run ends, even if tests fail.

### Run one test file

`npm test` always runs the full suite. To run a single file, set the same temporary paths yourself so the file cannot reach your real data:

```powershell
$env:LOCAL_DB_PATH = '.test-data/single/llmcp-db.json'
$env:LLMCP_VECTOR_DB_PATH = "$PWD\.test-data\single\octo-vector-db.json"
$env:LLMCP_MODELS_DIR = "$PWD\.test-data\single\models"
npx tsx --test dev/tests/web-search-toggle.test.ts
Remove-Item -LiteralPath .test-data\single -Recurse -Force -ErrorAction SilentlyContinue
```

These variables last only for the current PowerShell window. Close it, or open a new one, before you start LLMCP normally.

## Live tests

```powershell
npm run test:live
```

Live tests check the real running system:

| File | What it checks | Requires |
| --- | --- | --- |
| `live-system.test.ts` | Page loads, API errors, port conflict handling and a real chat reply | LLMCP on `127.0.0.1:3000`, the managed llama.cpp router, a loaded chat model that is also in `models` |
| `memory-pipeline.test.ts` | Real Nomic embeddings, memory storage and recall | LLMCP on port 3000 with the Nomic embedding model selected, and Nomic weights in `models` |
| `tts-live.test.ts` | Kokoro speech synthesis and the `/api/tts` routes | Kokoro weights in `models`; starts its own temporary server |

The live tests always use the UI on port 3000 and the managed llama.cpp router reported by that server. They do not isolate the LLMCP server they connect to. Whatever instance is on port 3000 receives the test chats.

**Never run live tests while your normal LLMCP is on port 3000.** Use a separate, test-only instance instead.

### Run live tests safely

1. **Stop your normal LLMCP.** Press `Ctrl+C` in its terminal. Port 3000 must be free.

2. **Terminal 1: start a test-only instance.**

   ```powershell
   $env:LOCAL_DB_PATH = '.test-data/live/llmcp-db.json'
   $env:LLMCP_VECTOR_DB_PATH = "$PWD\.test-data\live\octo-vector-db.json"
   npm run dev -- --host 127.0.0.1 --port 3000
   ```

   This instance saves chats, settings, memory, vectors and traces under `.test-data\live`, not `.local-data`. It still reads models from your normal `models` folder.

3. **Prepare the instance.** Open http://127.0.0.1:3000.
   - In **Settings > Model**, select and load a chat model.
   - In **Settings > Memory**, select the Nomic embedding model.

4. **Terminal 2: run the tests.**

   ```powershell
   npm run test:live
   ```

   If more than one chat model is loaded, choose one first:

   ```powershell
   $env:LLMCP_LIVE_MODEL = '<model id>'
   npm run test:live
   ```

5. **Clean up.**
   - Stop the test instance with `Ctrl+C` in Terminal 1.
   - Delete its data:

     ```powershell
     Remove-Item -LiteralPath .test-data\live -Recurse -Force
     ```

   - Close both terminals, then start your normal LLMCP in a new window with `npm run dev`.

### Notes

- **Expected failure message:** One test starts a second LLMCP on port 3000 on purpose. It passes when that second server exits with `EADDRINUSE`, so that error in the output is expected.
- **Managed model server:** Live tests talk to the llama.cpp router LLMCP started. A foreign server on port 8080 is left running; LLMCP uses another loopback port.
- **Speed:** The chat and embedding tests load real models and can take several minutes.

## Common failures

| Message | Fix |
| --- | --- |
| `Start your LLMCP server on port 3000 before running npm run test:live.` | Start the test-only instance from step 2. |
| `Load a chat model on llama.cpp that is also present in ./models` | Load a chat model in **Settings > Model**, or set `LLMCP_LIVE_MODEL`. |
| `Local Kokoro weights should exist in ./models` | Add the Kokoro-82M ONNX files to `models`. |
| Embedding dimensions are not `768` | Select the Nomic embedding model in **Settings > Memory**. |
| `fetch failed` on the managed llama.cpp port | Make sure llama.cpp is installed (`llama version`) and LLMCP's managed router is ready. |

## Writing tests

- Put new tests in `dev/tests` and name them `*.test.ts`. `npm test` picks them up automatically.
- Use temporary folders under `.test-data` and delete them in `t.after`.
- Never read or write `.local-data` from a test.
- A test must fail when the feature breaks. If a test fails, fix the feature. Change the test only when the product requirement has changed. See [STRICT_IP_RULES.md](./STRICT_IP_RULES.md).
