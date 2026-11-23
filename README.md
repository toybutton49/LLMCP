<p align="center">
  <img src="public/assets/logos/llmcp-octopus.jpg" alt="LLMCP octopus logo" width="160">
</p>

<h1 align="center">LLMCP</h1>

<p align="center">
  Large Language Model Control Portal
</p>

LLMCP (also called **Octopus**) runs a browser chat interface backed by a local
GGUF model. Your conversations stay on your machine, and a CPU-based Nomic
embedding model helps the assistant recall useful memories and older chat turns.

## What you can do

- **Chat privately** with a local model and keep your full conversation visible.
- **Keep context across long chats.** Recent turns stay active; older turns are
  archived to local memory and can be retrieved by the assistant when relevant.
- **Use optional tools.** Built-in tools and web search can be enabled in Chat.
  Web search contacts external services only when enabled and used. It reads
  the top result pages, not just their snippets, so live readings such as the
  current temperature for a city reach the model. Follow-ups like "what about
  there?" reuse the subject of your previous question.
- **Search your memory yourself.** **Memory > Probe** runs the same Nomic
  search the assistant uses and shows each hit's type, CUID, and scores.
  Conversation hits can be saved as directives.
- **Save directives from Chat.** Type `/directive <text>` to save a rule, or
  `/directive` alone to save the latest completed turn. Saving a directive does
  not start a chat turn.
- **Directives work like system prompts you can switch on and off.** Every
  directive that is switched **On** in **Memory** is added to the assistant's
  instructions on every turn. Switch one **Off** to pause it without deleting
  it. If active directives outgrow their space, the most important and most
  recent ones are listed and the assistant looks up the rest with its memory
  probe.
- **No accidental duplicates.** When you save a directive from any place (the
  form, Probe, `/directive`, or a suggested rule), Nomic compares it with your
  saved directives, including ones switched off. If one says nearly the same
  thing, you can update that one, save anyway, or cancel.
- **See what each answer used.** Chips under every answer, next to
  **Octopus reasoning**, show what happened: the green **Web search** chip
  shows the query and source count (click it for the sources), and the blue
  **Memory probe** chip lists each record received by short label (M1, M2...)
  with its CUID and title. The assistant cites those labels, never raw IDs.
- **Re-index in one click.** **Memory > Re-index everything** sends every
  directive and archived turn back through Nomic and shows progress. Saved
  directives and archived turns are also indexed in the background soon after
  they are saved, so they can be found right away.
- **Chats name themselves.** After the first reply of a new chat, the loaded
  model writes a short title for the sidebar (with thinking switched off, so it
  takes about a second). If that fails, the chat keeps its first prompt as
  the title.
- **Listen to replies.** Local Kokoro text-to-speech is available in Chat. The
  voice loads on first playback and unloads after 10 idle seconds, so it never
  holds CPU memory between replies.
- **Manage your workspace** in Settings, including model behavior, memory,
  appearance, diagnostics, and encrypted or plain JSON backups.

LLMCP does not include a document library, document retrieval, or text
extraction from scanned files. Those features have been removed from the
codebase; long-term recall comes only from
the always-on local Nomic memory of your own conversations.

## Get started

### You need

- Node.js 22.13 or newer.
- Git latest version
- A compatible `llama-server` runtime.
- A chat GGUF model and a Nomic embedding GGUF model. Model weights are not
  included; check each model's license and hardware requirements.

### Run LLMCP

1. Clone the repository and install dependencies:

   ```sh
   git clone https://github.com/toybutton49/LLMCP.git
   cd LLMCP
   npm ci
   ```

2. Put your chat and Nomic embedding models in `./models`.
3. Start the app:

   ```sh
   npm run dev
   ```

   On Windows, `.\scripts\start-llmcp.ps1` is also available.

4. Open [http://localhost:3000](http://localhost:3000). In **Settings**, select
   your chat model and Nomic memory model. Nomic runs on CPU.

The database and schema are created automatically on first boot. A new
workspace starts empty; no sample chats or test data are loaded.

### Tips and shortcuts

| Shortcut | What it does |
| --- | --- |
| `Ctrl+B` | Show or hide the sidebar |
| `Ctrl+K` | Search your chats |
| `Ctrl+,` | Open Settings |
| `Alt+N` | Start a new chat |

- **Tools:** open **Tools** beside the prompt box to switch tools such as
  **Web Search** on or off for a chat. Octopus decides when to call them.
- **Directives:** start a message with `/directive` to save a standing
  instruction, or add one from **Memory**.
- **Memory Probe:** search everything Octopus remembers from
  **Memory > Probe**.
- **Long chats:** when the context fills up, older turns are archived to memory
  automatically. Nothing disappears from the Chat window.

## How chat and memory work

```text
Your prompt + recent turns → local chat model → reply
                                  ↕
                      local memory/web search when needed
```

Memory is always on. When a conversation approaches its context limit, older
complete turns are archived with Nomic embeddings while the newest turns remain
in the active prompt. The assistant can use its internal **Memory Probe** to
retrieve relevant saved facts or archived turns. You can run the same search
from **Memory > Probe**.
A short summary of archived turns is added only when there is spare room, so it
never shrinks the space reserved for the reply. The full transcript remains
visible in Chat.

How memory is stored:

- **768-dimension vectors by default**, kept in a structured JSON store whose
  record shape is fixed; only the values change.
- **Stable CUID identities.** Memories and their vector records retain their
  identities across saves and restarts. Long turns are split into overlapping
  bounded records rather than silently losing the end of a message.
- **Weighted relevance.** Nomic supplies semantic similarity; saved importance
  ratings and source roles influence retrieval. Importance comes from memory
  metadata and preference extraction, not a generative rating model. Questions
  rank below the answers they asked for, and answers the AI wrote from Memory
  Probe results are labelled as recollections and rank below the originals.
- **Append-only.** Deleting a chat removes it from Chat but keeps its memory
  records, marked as inactive; nothing is erased from the memory store.
- **Bounded retrieval.** Each Memory Probe result is limited by
  `MEMORY_PROBE_MAX_TOKENS` and by the room left for the reply.

If the chat or embedding model is missing or fails, LLMCP reports the problem
instead of silently substituting a weaker retrieval path.

If a reply reaches **Maximum Response Tokens**, Chat keeps the partial answer
and marks it with a note that stays after reload. Temperature, Top P, Repeat
Penalty, reasoning budget, and response length are sent with every request.
Octopus is also told its response limit and thinking budget in the system
prompt, so it can plan an answer that finishes inside them.
Increase the limit in Settings for longer replies. If the
limit is reached before an answer or during a tool call, Chat reports an error
instead of presenting an incomplete tool call as a successful response.

## Privacy and local data

Chats, settings, and memory are stored in the local workspace database. The
application listens on port `3000` by default and allows loopback and private
network access; use `--host 127.0.0.1` to restrict it to this computer. The
llama.cpp inference endpoint remains on loopback.

When web search is on, Octopus decides for itself when to call its
`web_search` tool; nothing is searched before the model runs. The
**Verify with web** action is the one explicit exception: it searches first
because you asked it to. Web search uses general-purpose DuckDuckGo and Bing search results, not a
fixed list of news sites. It attempts to read the top pages and falls back to
search snippets when a page cannot be fetched. Search queries are sent to
those external providers when web search is used. Workspace
backups do not include model weights.

### Reset vector memory only

`npm run clean:vectors` previews the record count without changing anything.
For an explicit maintenance reset, stop LLMCP and run
`npm run clean:vectors -- --apply`. The script backs up the vector file before
replacing it with an empty 768-dimension store. Chats, settings, and saved
memory directives are not deleted; retained workspace content can be indexed
again after restart. Normal application storage remains append-only.

Changing the workspace database path saves a startup location file beside the
original database, so the selected path also works after a restart.
Settings writes detect stale workspaces rather than overwriting newer changes.

### Start completely fresh

Stop LLMCP, then run `npm run clean:data` (or `.\scripts\clean-data.ps1` on
Windows). It empties `.local-data` (chats, settings, memories, vector store,
backups, logs) and writes an empty workspace database. Model weights in
`./models` are kept. The browser stores no app data, so a page reload is all
it needs.

## Build

Use `npm run lint` to type-check and `npm run build` to create a production build.
The test suite is kept locally and is not included in production checkouts;
`npm test` requires that local suite.

## License

[MIT](LICENSE)
