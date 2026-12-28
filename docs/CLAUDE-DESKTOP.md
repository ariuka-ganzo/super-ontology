# Claude Desktop

Super Ontology can be controlled from [Claude Desktop](https://claude.ai/download). Ask Claude about your data in plain words. It looks at your project, adds up the numbers, and makes charts and dashboards in the app while you watch.

> Which channel sold the most last year? Show it as a bar chart with a total, and put it on a new dashboard called Review.

The ChatGPT desktop app can connect the same way: see [CHATGPT.md](CHATGPT.md).

## Connecting

1. In Super Ontology, choose **Help > Connect to Claude Desktop…** and press **Connect**.
2. Quit Claude Desktop completely and open it again. On Windows, use **File > Exit**, or right-click its icon in the corner of the taskbar and choose **Quit**. Closing the window is not enough. On a Mac, use **Claude > Quit**.
3. In Claude Desktop, Super Ontology shows in the list of connectors (the search and tools button under the message box). Ask away.

To disconnect, choose **Help > Connect to Claude Desktop…** again and press **Disconnect**. Then restart Claude Desktop.

Super Ontology does not need to be open. When Claude uses one of its tools, the app starts by itself. Opening Claude does not start Super Ontology.

## What Claude can do

| Tool               | What it does                                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `get_project`      | Reads the tables, columns, links, calculations, worksheets, dashboards and stories, and what is on screen |
| `preview_table`    | Reads the first rows of a table                                                                           |
| `profile_column`   | Reads a column's blanks, distinct values, range and most common values                                    |
| `query_data`       | Groups and adds up data, through the model's links, without changing anything                             |
| `create_chart`     | Makes a worksheet with a chart (any of the 26 chart types, filters, sorting, totals), or changes one      |
| `add_to_dashboard` | Places a worksheet on a dashboard, making the dashboard if needed                                         |
| `add_calculation`  | Saves a calculated field, checked like one typed in the formula editor                                    |
| `open_view`        | Shows data, model, Explore, a worksheet, a dashboard, a story or Trust                                    |
| `import_file`      | Imports a CSV, TSV, Excel, Parquet, JSON or SQLite file, or a folder, from this computer                  |
| `open_project`     | Opens a project file or a sample. It refuses to drop unsaved changes unless told to                       |
| `save_project`     | Saves to the project's file. A project that was never saved asks you where                                |
| `undo`             | Undoes the last change                                                                                    |
| `screenshot`       | Takes a picture of the window, so Claude can see the chart it made                                        |

Every change is made the way a button in the app would make it. It shows on screen at once, with a note such as _Claude: made the chart Sales by channel_, and **Undo** (Ctrl+Z) takes it back. Claude refers to tables and columns by the names you see.

## How it works

```
Claude Desktop ──stdin/stdout──> bridge ──local socket──> Super Ontology (main process) ──> window
```

- **Connect** adds an entry named `super-ontology` to Claude Desktop's settings file, `claude_desktop_config.json`. It changes nothing else in the file, and it keeps a copy of the file as it was (`claude_desktop_config.json.before-super-ontology`). On Windows, it also updates the copy kept by the Microsoft Store version of Claude, if there is one.
- Claude starts the **bridge** with Super Ontology's own program in Node mode (`ELECTRON_RUN_AS_NODE`), so nothing else needs to be installed. The bridge passes messages between Claude and the app. While the app is not running, the bridge answers Claude's start-up questions from a list of tools the app saved (`claude-tools.json` in the app's settings folder). When Claude uses a tool, the bridge starts the app and waits for it.
- The app listens on a **local socket**: a named pipe on Windows and a socket file that only you can open on macOS and Linux. It is not a network port, so other computers cannot reach it. It listens only while the connection is on.
- The app speaks the [Model Context Protocol](https://modelcontextprotocol.io) (MCP) over that socket. Tool arguments are checked against a schema. Then the **window** carries out each tool with the same actions as its own buttons. Queries go through the same view compiler as charts, so Claude never sends SQL.

The code is in `src/shared/mcp` (the protocol, the tools and how names become fields), `src/main/mcp` (the socket, the bridge and Claude's settings) and `src/renderer/src/mcp.ts` (the tools themselves).

## Privacy

Whatever Claude reads through these tools (table and column names, rows, totals and pictures of the window) is sent to Anthropic as part of your conversation, like anything else you share with Claude. Claude only reads what it asks for. To keep a project away from Claude, disconnect, or don't ask about it.

Claude can only do what the tools allow. It cannot delete tables, files or data, change files on disk other than saving the project, or run commands.

## Troubleshooting

- **Super Ontology is not in Claude's list.** Quit Claude Desktop fully and open it again. Check that **Help > Connect to Claude Desktop…** says it is connected.
- **"Super Ontology did not answer".** The app could not be started, or its connection is off. Open it and connect again. If you moved or reinstalled the app, connect again so Claude's settings point at the new place. The app also updates them itself each time it starts.
- Claude Desktop keeps a log for each connector, named `mcp-server-super-ontology.log`. Find it under **Settings > Developer** in Claude Desktop. The bridge writes its messages there.
