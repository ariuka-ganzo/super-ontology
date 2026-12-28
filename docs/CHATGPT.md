# ChatGPT

Super Ontology can also be controlled from the [ChatGPT desktop app](https://openai.com/chatgpt/download/), the same way as from [Claude Desktop](CLAUDE-DESKTOP.md). Ask about your data in plain words. ChatGPT looks at your project, adds up the numbers, and makes charts and dashboards in the app while you watch.

It works in the ChatGPT **desktop app** only. ChatGPT on the web (chatgpt.com) can only reach servers on the internet, and Super Ontology only listens on this computer.

## Connecting

1. In Super Ontology, choose **Help > Connect to ChatGPT…** and press **Connect**.
2. In ChatGPT, open **Settings > MCP servers** and select **Restart**. Or quit ChatGPT completely and open it again.
3. Super Ontology shows in ChatGPT's list of MCP servers. Ask away.

To disconnect, choose **Help > Connect to ChatGPT…** again and press **Disconnect**. Then restart ChatGPT.

Claude Desktop and ChatGPT can be connected at the same time. Each change says in the app which assistant made it, such as _ChatGPT: made the chart Sales by channel_, and **Undo** (Ctrl+Z) takes it back.

## What ChatGPT can do

The same tools as Claude: see [What Claude can do](CLAUDE-DESKTOP.md#what-claude-can-do).

## How it works

- **Connect** adds an entry named `super-ontology` to ChatGPT's settings file, `config.toml` in the `.codex` folder of your user folder (or in `CODEX_HOME` when it is set). The ChatGPT desktop app shares this file with Codex, so Codex can use Super Ontology too. Connect adds two tables at the end of the file, `[mcp_servers.super-ontology]` and `[mcp_servers.super-ontology.env]`, changes nothing else, and keeps a copy of the file as it was (`config.toml.before-super-ontology`). Connecting again, or starting the app from another folder, replaces those tables.
- ChatGPT starts the same **bridge** as Claude Desktop, with `--client ChatGPT` so the app knows who is asking. The entry gives ChatGPT 60 seconds to start the bridge and 10 minutes for a tool, as long as the app waits for its window.
- The rest is as for Claude Desktop: a local socket that other computers cannot reach, the Model Context Protocol, and the window carrying out each tool. See [How it works](CLAUDE-DESKTOP.md#how-it-works).

## Privacy

Whatever ChatGPT reads through these tools (table and column names, rows, totals and pictures of the window) is sent to OpenAI as part of your chat, like anything else you share with ChatGPT. It only reads what it asks for. To keep a project away from ChatGPT, disconnect, or don't ask about it.

ChatGPT can only do what the tools allow. It cannot delete tables, files or data, change files on disk other than saving the project, or run commands.

## Troubleshooting

- **Super Ontology is not in ChatGPT's list.** Restart ChatGPT's MCP servers (Settings > MCP servers > Restart) or ChatGPT itself. Check that **Help > Connect to ChatGPT…** says it is connected.
- **"ChatGPT's settings already list super-ontology in a form this app does not change".** `config.toml` has a `super-ontology` entry written by hand in another form (an inline table or dotted keys). Remove it, then connect again.
- **"Super Ontology did not answer".** The app could not be started, or its connection is off. Open it and connect again. If you moved or reinstalled the app, connect again so ChatGPT's settings point at the new place. The app also updates them itself each time it starts.
- Pictures of the window (the `screenshot` tool) depend on ChatGPT showing images that tools send back. If it does not, ChatGPT still gets every number and name as text.
