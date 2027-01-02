<p align="center">
  <img src="public/assets/logos/llmcp-octopus.jpg" alt="LLMCP octopus logo" width="160">
</p>

<h1 align="center">LLMCP: Large Language Model Control Portal</h1>

<p align="center">
  Chat with local AI models, keep useful memories, and search the web when you choose.
</p>

LLMCP, also called **Octopus**, is a local-first AI workbench. Your chat model
runs on your computer, while a separate Nomic model helps it recall relevant
information from previous conversations.

## What you can do

- **Chat:** Stream replies, choose a thinking level, and keep drafts while
  switching tabs.
- **Remember:** Save directives and search conversation memory by meaning or
  exact text.
- **Use tools:** Let the model use memory, a calculator, system context, and
  optional web search.
- **Listen:** Use optional Kokoro text-to-speech to read replies aloud.

## Quick start

<a id="requirements"></a>

You need:

- Node.js 22.13 or newer and Git.
- Python 3.10 or newer, for the local DDGS web search server (optional; only
  needed for Web Search).
- An official llama.cpp installation.
- A compatible chat model in GGUF format and a Nomic embedding model such as
  `nomic-embed-text-v1.5.Q8_0.gguf`. Model weights are not included.

<a id="steps"></a>

1. **Install llama.cpp.** On Windows 11, install the official
   [Llama for Windows bundle](https://llama.app/download/windows). On other
   platforms, see the [llama.cpp installation guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md).
   Open a new terminal and check that `llama version` works.

2. **Install LLMCP.** In a terminal, run:

   ```powershell
   git clone https://github.com/toybutton49/LLMCP.git
   cd LLMCP
   npm ci
   ```

   For Web Search, also install the [DDGS](https://github.com/deedy5/ddgs)
   metasearch MCP server into the project folder:

   ```powershell
   python -m venv .venv-ddgs
   .venv-ddgs\Scripts\pip install "ddgs[mcp]"
   ```

   LLMCP starts `ddgs mcp` from `.venv-ddgs` on the first search (or `ddgs` on
   your `PATH`; set `LLMCP_DDGS_COMMAND` to use another executable).

3. **Add your models.** Copy the chat and Nomic GGUF files into the `models`
   folder, or keep models you already have in a local library folder that LLMCP
   scans, such as an existing LM Studio models directory. Check the models'
   licenses and hardware requirements before use.

4. **Start LLMCP.**

   ```powershell
   npm run dev
   ```

5. **Open [localhost:3000](http://localhost:3000)** and select your chat model
   in **Settings > Model** and your Nomic model in **Settings > Memory**. If
   you saved a different port, use the address shown at startup.

Your first chat is empty. The first reply can take longer while the model
loads. LLMCP attempts to start llama.cpp automatically; you do not need to
open the separate Llama tray app. Stop LLMCP with `Ctrl+C` in its terminal.

For more setup options, see the [setup guide](.docs/SETUP_AND_MAINTENANCE.md#setup).

## Using LLMCP

<a id="chat-controls"></a>
<a id="commands"></a>
<a id="web-search"></a>

- **Web Search** starts on and can be turned off in each chat header. When
  enabled, the model may search when it needs to; **Verify with web** requests
  a search explicitly. Queries go to external search providers and pages.
  Expand **Web search** on an Octopus reply to inspect its sources and tool results.
- **Thinking** can be set to Off, Low, Medium, or High for each chat.
- **Memory > Search** lets you find saved information. Manage instructions in
  **Memory**, or type `/directive <text>` in Chat to save an instruction.
- **Settings > Diagnostics** shows runtime health and recent turn traces.

See the [command list](.docs/COMMANDS.md) for install, build, and run commands and API endpoints.
See the [testing guide](.docs/TESTING.md) to run the standard and live tests.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+B` | Show or hide the sidebar |
| `Ctrl+K` | Search your chats |
| `Ctrl+,` | Open Settings |
| `Alt+N` | Start a new chat |

## Your data and privacy

- Your workspace is stored locally in `.local-data` by default. Chat and Nomic
  GGUF files can stay in `models` or in other local folders that Scan finds.
  Web Search contacts external services when used.
- Workspace exports do **not** include vector memory, traces, or model
  weights. Deleting a chat does not necessarily remove its vector memories.
  See [backup and restore](.docs/SETUP_AND_MAINTENANCE.md#backup-and-restore).
- Workspace snapshots are plain JSON. Protect exported backups with your
  operating system or a separate backup tool if encryption is required.
- LLMCP listens on all network interfaces by default. To make it accessible
  only from this computer, start it with:

  ```powershell
  npm run dev -- --host 127.0.0.1
  ```

<a id="maintenance"></a>

For data reset precautions and help with common problems, see
[maintenance](.docs/SETUP_AND_MAINTENANCE.md#maintenance) and
[troubleshooting](.docs/SETUP_AND_MAINTENANCE.md#troubleshooting).
LLMCP does not provide a document library or scanned-file text extraction.

## License

[MIT](LICENSE)
