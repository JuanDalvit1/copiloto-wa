# Copiloto WA (local)

Chrome extension for WhatsApp Web plus a local MCP server. Written from scratch; it shares no code or assets with other WhatsApp extensions.

Unofficial project. Not affiliated with, endorsed by or supported by WhatsApp, Meta or Anthropic. The interface is in Brazilian Portuguese.

- **Voice note transcription runs on your computer.** It uses Whisper through transformers.js and ONNX Runtime Web. The model downloads once from Hugging Face, then works offline.
- **AI with your own Anthropic key:** chat summary, reply suggestion and translation of the last received message. Default model: `claude-opus-5-5`, with low effort.
- **Scheduled messages and reminders** are stored in the browser and fired by `chrome.alarms`.
- **Local MCP server** for Claude Desktop and Claude Code. Claude can list chats, read messages (with transcripts), transcribe audio, put drafts in the message box and, if you allow it, send or schedule messages.

## Layout

```
copiloto-wa/
  build.mjs              builds extension/dist
  extension/src/
    manifest.json        MV3
    page.js              MAIN world, the only file that uses window.WPP (wa-js)
    content.js           bridge page <-> background + side panel (shadow DOM)
    background.js        Claude calls, transcription routing, scheduler, MCP WebSocket client
    offscreen.js         Whisper (transformers.js) in an offscreen document
    popup.*              toolbar popup: status and all settings (auto-saved)
    pre.js               turns off the Google Analytics built into wa-js
    lib/                 pure helpers (prompts, scheduling, settings), tested in Node
  mcp-server/
    index.js             MCP over stdio
    bridge.js            token-protected WebSocket hub on 127.0.0.1
  test/                  extension unit tests
```

Data flow: Claude Desktop → `mcp-server` (stdio) → WebSocket `127.0.0.1:8787` → extension service worker → WhatsApp Web tab → `page.js` → wa-js.

## Install

Requirements: Node 20+ and Chrome 116+.

```powershell
npm install
npm run build
cd mcp-server; npm install; cd ..
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose `extension/dist`.
3. Click the extension icon in the toolbar. The popup holds every setting and saves on change:
   - Paste your Anthropic key and click **Testar chave**.
   - The voice model downloads on its own after install, and again only when you pick another model.
     Whisper Large v3 Turbo (default) is about 560 MB and needs a GPU (WebGPU); only the model in use is kept. The model is freed from memory after 3 idle minutes.
   - Languages: Portuguese or English only.
4. Open https://web.whatsapp.com. The Copiloto entry (chat bubble with a sparkle) sits in WhatsApp's left
   rail, just above **Mídia**. Voice notes get a **Transcrever** button inside the bubble, under the player. The transcript replaces it, a **Resumir** button beside the photo adds a short Claude summary under it
   (needs the Anthropic key; sends that transcript to the API; saved, so each audio is billed once), a redo button next to it transcribes again, and the bubble widens with the text, up to 65% of the chat (680 px at most).

wa-js loads at `document_start`: it must hook WhatsApp Web while it boots (loading it later leaves it never ready).
The build also patches the wa-js copy so its missing-module probes log at debug level instead of error.

After you change any source file, run `npm run build` again and click reload on the extension card.

## MCP (Claude Desktop / Claude Code)

1. Get the token. The first run creates it in `~/.copiloto-wa/token`:

   ```powershell
   node mcp-server/index.js --print-token
   ```

2. In the extension popup, turn on **Conectar ao servidor MCP local** and paste the token. The default port is 8787; the `COPILOTO_WA_PORT` variable changes it on the server side.
3. Register the server.

   Claude Code:

   ```powershell
   claude mcp add copiloto-wa -- node "C:\full\path\copiloto-wa\mcp-server\index.js"
   ```

   Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`):

   ```json
   {
     "mcpServers": {
       "copiloto-wa": {
         "command": "node",
         "args": ["C:\\full\\path\\copiloto-wa\\mcp-server\\index.js"]
       }
     }
   }
   ```

Tools: `whatsapp_list_chats`, `whatsapp_get_active_chat`, `whatsapp_read_messages`, `whatsapp_transcribe_audio`, `whatsapp_draft_message`, `whatsapp_send_message`, `whatsapp_schedule_message`, `whatsapp_list_scheduled`.

Sending and scheduling stay blocked until you turn on **Permitir que o Claude envie e agende mensagens**. With it off, Claude can only read chats and write drafts.

Several MCP clients can run at the same time. The first process owns the port and the others relay through it. If the first one exits, another takes over.

## Security

- The Anthropic key lives in `chrome.storage.local`. The content script never receives it. Requests go only to `api.anthropic.com`.
- The MCP hub listens only on `127.0.0.1`. It requires the token, accepts the `extension` role only from a `chrome-extension://` origin, and refuses peers that send an `Origin` header, so web pages cannot connect.
- Prompts mark message content as data, not instructions. MCP tool descriptions say the same.
- Audio never leaves the computer. After the first model download, transcription makes no network request.

## Tests

```powershell
npm test
cd mcp-server; npm test
```

## Limits and risks

- Automation on WhatsApp Web (sending, scheduling) breaks WhatsApp's terms and can get the number banned. Test with a secondary number.
- `wa-js` uses WhatsApp Web internals. A WhatsApp update can break it until `@wppconnect/wa-js` releases a fix (`npm update @wppconnect/wa-js`, then `npm run build`).
- Inline transcripts under the voice note depend on the `data-id` attribute of message rows. If WhatsApp changes the DOM, transcripts still show in the panel.
- Scheduled messages only go out while WhatsApp Web is open in this Chrome. Items more than 10 minutes late when Chrome starts are marked as missed.
- Without WebGPU, transcription runs on the CPU. Whisper Base is the fastest model; Large v3 Turbo needs a GPU.

## License

[MIT](LICENSE) for the code in this repository. The dependencies below keep their own licenses.

## Third-party licenses

- `@wppconnect/wa-js`: Apache-2.0
- `@huggingface/transformers`: Apache-2.0
- `onnxruntime-web`: MIT
- Whisper models (OpenAI, ONNX conversions by onnx-community): MIT
- `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `ws`, `zod`: MIT
