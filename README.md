<p align="center">
  <img src="public/assets/logos/llmcp-octopus.jpg" alt="LLMCP octopus logo" width="160">
</p>

<h1 align="center">LLMCP: Large Language Model Control Portal</h1>

<p align="center">
  Chat with local AI models, keep useful memories, and search the web when you choose.
</p>

LLMCP, also called **Octopus**, is a local-first AI chat app. Clone it from
GitHub, start the server, download a model, and chat in the browser on
[localhost:3000](http://localhost:3000).

A chat model answers in the conversation. A separate Nomic model is required
so Octopus can remember useful information from earlier chats.

## Quick start

You need:

- Node.js 22.13 or newer
- Git
- An official llama.cpp installation
- Optional: Python 3.10 or newer, only if you want Web Search

Model weights are not included. After LLMCP is running, download a chat GGUF
and a Nomic GGUF from Hugging Face in Settings, or copy those files into the
`models` folder.

1. **Install llama.cpp.** On Windows 11, install the official
   [Llama for Windows bundle](https://llama.app/download/windows). On other
   platforms, see the [llama.cpp installation guide](https://github.com/ggml-org/llama.cpp/blob/master/docs/install.md).
   Open a new terminal and confirm that `llama version` works.

2. **Download and install LLMCP.**

   ```powershell
   git clone https://github.com/toybutton49/LLMCP.git
   cd LLMCP
   npm ci
   ```

3. **Start the web app.**

   ```powershell
   npm run dev
   ```

   LLMCP serves the app at [http://localhost:3000](http://localhost:3000).
   It starts its own llama.cpp server. If the usual llama.cpp port is already
   in use, LLMCP uses the next free local port by itself.

4. **Download a chat model and the Nomic memory model.** Open
   **Settings > Model**, search Hugging Face, and download a chat GGUF that
   fits your computer. Then download
   `nomic-embed-text-v1.5.Q8_0.gguf` for memory. You can also copy GGUF files
   into the `models` folder. Keep a vision projector in the same folder as
   its chat model.

5. **Chat.** Open **Chat**, type a message, and send it. The first reply can
   take longer while the model loads. Use **Chat settings** to change
   thinking, model, temperature, and Web Search for that conversation.

Stop LLMCP with `Ctrl+C` in its terminal.

For Web Search, install the [DDGS](https://github.com/deedy5/ddgs)
metasearch server into the project folder:

```powershell
python -m venv .venv-ddgs
.venv-ddgs\Scripts\pip install "ddgs[mcp]"
```

LLMCP starts `ddgs mcp` from `.venv-ddgs` on the first search. You can also
put `ddgs` on your `PATH`, or set `LLMCP_DDGS_COMMAND` to another executable.

## What you can do

- **Chat:** Stream replies, stop or continue a reply, regenerate, edit, and
  branch. Drafts survive refresh. Attach one image with the Image button,
  paste, or drop when the selected model has a matching vision projector.
- **Chat settings:** Open the dropdown in the chat header for Memory, Web
  Search, Thinking, Model, and Temperature.
- **Remember:** Save instructions and search conversation memory.
- **Use tools:** The model can use memory, a calculator, system context, and
  optional web search.
- **Listen:** Optional Kokoro text-to-speech can read replies aloud.

## Using LLMCP

- **Web Search** starts on and can be turned off in **Chat settings**. When
  enabled, the model may search when it needs to. **Verify with web**
  requests a search explicitly. Queries go to external search providers and
  pages. Expand **Web search** on an Octopus reply to inspect sources.
- **Thinking** can be set to Off, Low, Medium, or High for each chat.
- **Model** and **Temperature** in **Chat settings** apply to that chat.
  An empty chat model uses the model selected in Settings.
- Pin chats, search titles or message text, and export a chat as Markdown.
  Download still saves the diagnostic JSON bundle.
- **Memory > Search** finds saved information. Manage instructions in
  **Memory**, or type `/directive <text>` in Chat to save an instruction.
- **Settings > Diagnostics** shows runtime health and recent turn traces.

See the [command list](.docs/COMMANDS.md) for install, build, run, and API
commands. See the [testing guide](.docs/TESTING.md) for standard and live
tests. See the [setup guide](.docs/SETUP_AND_MAINTENANCE.md#setup) for extra
options.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+B` | Show or hide the sidebar |
| `Ctrl+K` | Search your chats |
| `Ctrl+,` | Open Settings |
| `Ctrl+/` | Focus the chat composer |
| `Alt+N` | Start a new chat |
| `Esc` | Stop the current reply |

## Your data and privacy

- Your workspace is stored locally in `.local-data` by default. Chat, Nomic,
  and vision projector GGUF files live in `models`. Web Search contacts
  external services when used.
- Workspace exports do **not** include vector memory, traces, or model
  weights. Deleting a chat forgets that chat's conversation records so they
  cannot stay searchable. Saved instructions remain until you delete them.
  See [backup and restore](.docs/SETUP_AND_MAINTENANCE.md#backup-and-restore).
- Workspace snapshots are plain JSON. Protect exported backups with your
  operating system or a separate backup tool if encryption is required.
- LLMCP listens on all network interfaces by default. To make it accessible
  only from this computer, start it with:

  ```powershell
  npm run dev -- --host 127.0.0.1
  ```

For data reset precautions and help with common problems, see
[maintenance](.docs/SETUP_AND_MAINTENANCE.md#maintenance) and
[troubleshooting](.docs/SETUP_AND_MAINTENANCE.md#troubleshooting).
LLMCP does not provide a document library or scanned-file text extraction.

## License

[MIT](LICENSE)
