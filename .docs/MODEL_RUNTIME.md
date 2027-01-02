# Local Model Runtime and Inference

Local GGUF discovery, inference, memory placement, and eviction.

<a id="1-runtime-and-discovery"></a>

## Runtime and discovery

LLMCP uses a separately installed llama.cpp executable. The recommended
`llama` command starts with the `serve` subcommand. On Windows 11, install the
official MSIX bundle from <https://llama.app/download/windows>; other methods
are listed in the [llama.cpp install guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md).
Legacy `llama-server` and `llamacpp` executable names remain supported.
At startup, LLMCP starts its own loopback router at the configured address
(default `127.0.0.1:8080`). If that port is already taken, LLMCP binds the next
free loopback port and saves the new address. On Windows its managed process
is hidden; LLMCP does not open the separate Llama tray application. The
managed router normally stays running until LLMCP shuts down, including after
chat-model unload. Startup failures and port conflicts appear in the status
banner.

LLMCP does not reuse or stop a llama.cpp server it did not start. Chat models
are loaded from the LLMCP models folder through the managed `--models-preset`
router. Model load waits up to three minutes so large GGUF files can finish
starting. LLMCP does not bundle llama.cpp. Chat and Nomic weights can be
downloaded from Hugging Face in **Settings > Model**, or copied into the
models folder. See the [README](../README.md#quick-start) for installation checks.

The scanner searches only the configured models directory (`./models` by
default, or `LLMCP_MODELS_DIR`), including bounded subdirectories up to depth
4. Hugging Face downloads write into that folder. The scan does not search
the rest of the disk. Duplicate filenames keep the first copy found inside
the models folder. Chat GGUFs and embedding GGUFs are listed separately;
vision projectors are not chat models. A chat model becomes vision-capable
when a matching `mmproj` file is stored in the same folder.
`/api/native/models` reports local files and models reported by the configured
loopback server. Discovery does not mean a model is loaded; the operator must
supply the weights.

<a id="2-chat-model-lifecycle-and-memory-placement"></a>

## Chat model lifecycle and placement

- Opening or refreshing the web app does not load the main chat model.
- On a chat turn, `/api/chat/stream` loads the selected local GGUF if it is
  not already served. **Load Active Model** can also start it manually. Further
  turns reuse the model while it stays loaded.
- The app-managed router uses the saved model-specific GPU-layer settings.
  An external server controls its own hardware configuration. Neither
  guarantees all weights fit in VRAM or that a GPU is available. Placement
  depends on the llama.cpp build, model, GPU/backend, and available memory.
  LLMCP samples total NVIDIA GPU memory via `nvidia-smi` once per second, but
  does not measure individual models. The GPU-layer setting can select
  CPU-only inference.
- The idle timeout is supplied by model settings and the `MODEL_TTL_SECONDS`
  environment setting; the default is 1800 seconds. The Settings choices
  include `0`, which unloads the managed model after each reply. Active streams
  defer eviction and refresh the timer in memory; after the stream ends, the
  timer schedules unload. **Unload** requests immediate unload while leaving
  the managed router running.
- LLMCP loads chat models only through the router it started. A foreign
  llama.cpp process is left running; LLMCP does not stop it and does not
  promise that foreign process will release GPU memory.

The application-level idle timer handles eviction; the main server uses
`--models-preset` (`models.ini` with `ctx-size`, `threads`, `n-gpu-layers`,
`flash-attn`, and a paired `mmproj` when a projector is present) and
`--models-max 1` rather than llama.cpp's `--ttl`. Vision keeps the projector
on CPU (`mmproj-offload = off`) and caps each image at 768 tokens. Chat
images are resized locally and sent as stored ids, not workspace base64.
Reasoning budgets use `reasoning_budget_tokens` and `thinking_budget_tokens`:
zero when Off, otherwise bounded by the selected effort and `thinkingBudget`.
Context pressure is measured in tokens, not GPU VRAM, and does not unload the
model. See [context and memory](./ARCHITECTURE.md#context-and-memory) for
compaction and offload details.

<a id="3-separate-auxiliary-models"></a>

## Auxiliary models

Embedding models are not loaded into the main chat server:

- **Embeddings:** When neural retrieval or context-pressure offload runs, LLMCP
  starts a temporary CPU-only llama.cpp server (`-ngl 0`, up to `8` CPU threads
  by default via `AUXILIARY_SERVER_DEFAULTS.maxCpuThreads`), sends embedding
  requests, then keeps that server warm for 2 minutes by default
  (`AUXILIARY_SERVER_DEFAULTS.embeddingIdleMs`, override with `EMBEDDING_IDLE_MS`)
  so the next chat turn does not reload Nomic. Retrieval requires the selected
  Nomic model; missing models or failed requests produce errors rather than
  deterministic fallbacks. Vectors normally persist in
  `.local-data/octo-vector-db.json`, or in the configured vector path.
- **Kokoro-82M TTS:** For optional offline speech, install a complete local
  Kokoro model directory under the models directory, including `config.json`,
  `tokenizer.json`, and an accepted ONNX model under `onnx/`. Synthesis runs in
  `server/tts/kokoroTtsWorker.mjs` with bounded CPU threads. The default idle
  timeout is 10 seconds; multi-chunk playback extends the idle window while
  more chunks are expected. Missing or unusable model files produce an error.
- **Pre-flight token calibration:** When no calibration sample exists for a
  model, `server/llamacpp/tokenEstimator.ts` attempts `POST /tokenize` on a
  bounded text sample before fitting the prompt. If unavailable, the estimate
  remains uncalibrated; later `usage.prompt_tokens` can refine it.

<a id="4-inference-and-model-endpoints"></a>

## Inference and model endpoints

See the [API route map](./ARCHITECTURE.md#api-route-map) for discovery,
configuration, loading, and inference endpoints. `/api/native/status`
reports model and router state, not hardware placement. The separate
`/api/runtime/status` reports total NVIDIA GPU memory use and context pressure.
Use llama.cpp and operating-system tools to inspect individual model placement
and resource use.
