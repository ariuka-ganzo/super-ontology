# Super Ontology

A free, open-source desktop app for exploring local data and building interactive dashboards. It gives you the drag-and-drop workflow of commercial BI tools without a licence or a cloud account. Your data stays on your computer: Super Ontology has no telemetry, and the only network connections it makes are to database servers you add yourself, and to the internet only while you share a link with people outside your network.

**[Website and downloads](https://ariuka-ganzo.github.io/super-ontology/)**

**Status: v0.15, early.** It works end to end and is tested on Windows, macOS and Linux, but expect rough edges. Installers are not code-signed yet.

![Sample dashboard](docs/screenshots/dashboard.png)

## What it does

- **Dive through your records.** Explore's **Records** view turns your tables into an explorable web of records: each table is a type (Candidates, Job orders, Clients), each row a record, and each relationship in your model a link. Click a candidate to bring in the job orders they applied to, with each application's status and date on the link; click a job order to see all its candidates and its client; keep going. The graph is 3D (drag to turn it) or flat; pointing at or clicking a record lights up it and its connections and dims everything else, the path you took stays above the graph, and you choose which links to follow, including records that share a value (same city). Every step answers business questions: how many, where it ranks and how it compares with the average ("#1 of 220 job orders, 4.0× the average"), breakdowns by status or source, hire and win rates, amounts and a monthly trend. Filters per type (only hired applications, only open jobs) apply to every dive. It needs no setup beyond linking your tables in the Model view. Try it with **File, Open recruiting sample**.
- **Auto-explore a database.** Import tables that are not linked, even hundreds of thousands of rows, and press **Auto-explore**. It reads the data to find what links the tables: a column whose values are found in another table's unique column (`orders.cust_ref` → `customers.id`, `orders.shop` → `stores.store_code`), not only matching names. Amounts and coincidences are left out. It shows the links on a map with the evidence for each, adds the ones you keep, and grows the graph by itself from the busiest records outward, wave by wave. On a generated marketplace of 526,240 rows it finds all 7 links in about half a second (`node scripts/generate-marketplace.mjs <folder>` writes it). See [docs/AUTO-EXPLORE.md](docs/AUTO-EXPLORE.md).
- **See the whole graph, then filter it.** Switch the records view from **Explored** (what you dived into) to **Full graph** to draw every record and link at once, up to 1,000 records per type by default (5,000 at most). The **Filters** panel, as in Obsidian or Logseq graph views, narrows either graph the same way: search by name (with what the matches link to), types of record, shared values, link types, how links turned out (only hires, only rejections), records with no links, a minimum number of links, and a local graph around the selected record to a chosen depth. What the filters leave out is dimmed in place, so the matches light up in context (or hidden, if you prefer); filters never change the data. Double-click a record in the full graph to explore from it.
- **HR measures in every panel.** With people, job posts and weekly hours, the records view adds headcount, turnover, people leaving within 90 days, tenure, exits by reason, time to fill and hours worked against contracted hours. Each store says how it compares with the others ("turnover 71%, 2.3× the average, #1 highest of 24"), each person shows status, tenure and a weekly hours line against their contract, and each post shows whether the person hired stayed. Columns are recognised by name (hire_date, exit_date, contracted_hours, posted_date) and can be changed. A weekly hours table shows inside the records it belongs to, and exited employees appended to employees are folded in. Try it with **File, Open workforce sample**.
- **Explore hidden relationships.** Explore's **Patterns** view maps how the values in your data connect, like a network graph in Obsidian but with amounts and time. Each value is a node sized by your measure; values that occur together are linked, and each link shows how much more (blue) or less (red) often they go together than if they were unrelated. Fields from different tables connect through your model, so customers link to the products they bought. A ranked list of **insights** points at what is unusual (hidden links, pairs that avoid each other, movers, shifting links, outliers, spikes, concentration), each explained in plain words; parent-child fields such as city and region are recognised as structure, not surprises. Click a value to see what makes it different, drag the **timeline** to compare any period with the one before, or press play to watch relationships change. It stays fast on large data: on a million rows the first graph takes under half a second and moving the time window about 40 ms. See [docs/EXPLORE.md](docs/EXPLORE.md) for the design.
- **Search around, ask what if, read the briefing.** **Expand** a value to pull in the largest values of any other field among its rows, such as a city's customers or a customer's orders, down to individual records; a customer shared by two cities is one node linking both. **Rows** lists the records behind a value. **What if** a value changed by +10%, −50% or disappeared? The engine re-weights its rows and rebuilds the graph exactly, then explains what follows ("Furniture rises 5%: 9% of it goes with Halden Falls"). A written **briefing** states what happened in the window, which values drove it and what to look at, worked out on your computer with no AI service, and copies as text. Each takes about 0.2 to 0.3 s on a million rows.
- **Import from databases.** Copy tables in from SQLite files, or from PostgreSQL and MySQL servers (a whole table or the result of a query you write). **Reload** fetches the latest data. Connections are read-only, and saved passwords are encrypted by your operating system and never stored in the project file.
- **Keep data up to date by itself.** Set a table to refresh **when its file changes** or **every 1, 5, 15 or 60 minutes** (for database servers). Refreshes are quiet: charts, dashboards and Explore update in place, filters and selections stay, and "Updated 2 min ago" shows how fresh each table is. A file that is still being written is read once it stops changing; if a source cannot be read, the table keeps its last data, tells you once, and retries less and less often. **Refresh all** (F5) reloads every table.
- **Import a folder of files as one table.** Point at a folder of CSV, TSV, Parquet, JSON or Excel files with the same layout, such as one export per day or one workbook per month. They are read together, matched by column name, with a `source_file` column naming the file each row came from. A folder refreshes by itself, so a new file dropped into it is added to the table.
- **Import local files.** CSV, TSV, Parquet, JSON and Excel (.xlsx), by file dialog or by dragging files or folders onto the window. For a workbook with several sheets, choose which sheets to import; each becomes a table. Preview the rows, change any column's detected type, and see a profile of each column: nulls, distinct values, min and max, and a histogram. Reload a table from its file; if the file is missing or its columns changed, you get a clear message and a "Locate file" button.
- **Clean data with steps.** Rename, remove, keep or retype columns; filter rows; replace values; trim or change case; fill blanks; split and merge columns; remove duplicates and blank rows; keep the first rows; and append one table below another. Steps run in order, each shows the data as it was right after it, and they are saved in the project and re-run when the file is reloaded. The file itself is never changed.
- **Model several tables.** Relationships are suggested from matching column names and types. Cardinality (one-to-many and so on) is detected from the data, and you are warned when a many-to-many relationship would multiply rows and inflate totals.
- **Build views by dragging fields** onto Columns, Rows, Color, Size, Label, Tooltip and Filters. Chart types: bar, stacked bar, line, area, scatter, pie, donut, heatmap, table, pivot table and KPI card, plus 15 templates (below). The app recommends a chart for the fields you picked. Date drill levels (year, quarter, month, week, day), sorting, Top N filters, number formats, and undo and redo. **Show total** adds a grand total bar to bar charts and a total row to tables.
- **Write formulas** in a readable language with aggregates, logic, text, date and maths functions, level of detail expressions (`FIXED`, `INCLUDE`, `EXCLUDE`) and table calculations (`RUNNING_SUM`, `PERCENT_OF_TOTAL`, `RANK`, `LAG`). Errors show the line, column and a plain-language explanation.
- **Chart templates.** **Templates…** opens a gallery of 15 more charts, grouped by purpose: 100% stacked bar, column + line, lollipop, waterfall, bump chart, streamgraph, an animated bar chart race, calendar heatmap, treemap, sunburst, sankey, funnel, radar, radial bar and gauge. Each says which fields it needs and whether yours fit. See [docs/TEMPLATES.md](docs/TEMPLATES.md).
- **Compose dashboards** with several pages of resizable tiles: worksheets, text and slicers (list, date range, numeric range). Click a bar, slice, point or table row to cross-filter the rest of the page, and clear it with the chip at the top. Slicers only offer values that the page's other slicers and cross-filter leave.
- **Stories and presentations.** Turn charts into a story: slides with a title and caption, each keeping its own state of a chart (fields, filters, chart type, highlighted values). Add the current view from any worksheet with **+ Story**, present full screen with the keyboard, and watch the chart move from one slide's state to the next. Autoplay and loop for unattended screens, **Export PDF** for handouts, and shared links play stories in the browser. See [docs/STORIES.md](docs/STORIES.md).
- **Share dashboards and Explore with a link.** **Share** serves the dashboards you choose, and Explore if you want, to web browsers straight from your computer: on this computer, to people on your network, or to anyone over the internet through a free Cloudflare tunnel that the app sets up for you, with an access code if you want one. Viewers can filter and explore but not edit, see your changes within seconds, and lose access when you stop sharing or close the app. Nothing is uploaded. See [docs/SHARING.md](docs/SHARING.md).
- **Trust your data.** The **Trust** view checks, traces and protects the data behind every chart. **Quality checks** are rules a table must meet (filled in, unique, found in another table, in a range, a start date not after an end date, a number of rows, recent enough); they run on every load and refresh, say what they found in plain words ("12 of 1,456 have no store_code") with the rows that break them, and are suggested from your model. Tick **Stop refresh** and a reload that fails the check is not used: the table keeps its last good data. **Lineage** draws every table from its file or database through worksheets and dashboards to the shared link; click one to see everything it affects. **Load history** lists every load with its rows, whether the data changed and how the checks went. **Sensitive fields** (names, contact details, pay) are left out of shared links unless you choose to show them. See [docs/TRUST.md](docs/TRUST.md).
- **Control it from Claude Desktop.** **Help > Connect to Claude Desktop** lets Claude look at your project, add up its data, import files, and make charts and dashboards in the app while you watch ("Which channel sold the most? Show it as a bar chart on a new dashboard"). Every change shows on screen and can be undone. See [docs/CLAUDE-DESKTOP.md](docs/CLAUDE-DESKTOP.md).
- **Or from ChatGPT.** **Help > Connect to ChatGPT** does the same for the ChatGPT desktop app, with the same tools. See [docs/CHATGPT.md](docs/CHATGPT.md).
- **Export** a chart as PNG, a view's data as CSV, and a dashboard page as PDF.
- **Save projects** as `.ontology` files: pretty-printed JSON that diffs well in Git.
- **Light and dark themes.**
- A generated, fictional **sample project** opens on first launch so there is something to explore straight away, a **recruiting sample** (candidates, job orders, applications and clients) shows the records view, and a **workforce sample** (stores, job posts, candidates, active and exited employees, weekly hours) shows the HR measures.

| Explore: diving through records                                                                                    | Explore: relationships and a written briefing                                         |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| ![A job order with its candidates and client, ranked against all job orders](docs/screenshots/explore-records.png) | ![Explore graph with a written briefing and a timeline](docs/screenshots/explore.png) |
| **A value's own story**                                                                                            | **What-if: a city's sales +50%, with its customers pulled in**                        |
| ![A selected city with what makes it different](docs/screenshots/explore-value.png)                                | ![What-if scenario with its effects explained](docs/screenshots/explore-whatif.png)   |

**HR measures: a store's turnover, early leavers, hours and time to fill, each against all 24 stores**

![A store in the workforce sample, ranked against all stores](docs/screenshots/explore-workforce.png)

| Worksheet                                       | Data and column profile                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![Worksheet](docs/screenshots/worksheet.png)    | ![Data view](docs/screenshots/data.png)                                            |
| **Formula editor**                              | **Cross-filtering, dark theme**                                                    |
| ![Formula editor](docs/screenshots/formula.png) | ![Dark theme with a cross-filter](docs/screenshots/dashboard-dark-crossfilter.png) |

## Install

Installers are built by GitHub Actions when a version tag is pushed and attached to a GitHub release:

- **Windows:** `Super-Ontology-<version>-win-x64.exe` (NSIS installer, per-user, lets you pick the folder)
- **macOS:** `Super-Ontology-<version>-mac-arm64.dmg` (Apple silicon: M1 and later) or `Super-Ontology-<version>-mac-x64.dmg` (Intel)
- **Linux:** `Super-Ontology-<version>-linux-x86_64.AppImage`

### The installers are not signed yet

Code signing certificates cost money, so the installers are unsigned for now. Your operating system will warn you the first time. Only do the following if you downloaded the installer from this repository's Releases page.

- **Windows SmartScreen** shows "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS Gatekeeper** says the app "cannot be opened because the developer cannot be verified" or that it "is damaged". Drag Super Ontology to Applications, then right-click (or Control-click) it and choose **Open**, and confirm. If that does not offer Open, go to **System Settings > Privacy & Security** and click **Open Anyway** next to the Super Ontology message. As a last resort, in Terminal: `xattr -dr com.apple.quarantine "/Applications/Super Ontology.app"`.
- **Linux:** make the AppImage executable (`chmod +x Super-Ontology-*.AppImage`) and run it. Some distributions need `libfuse2` for AppImages.

## Build from source

You need [Node.js](https://nodejs.org/) 22.12 or later (24 recommended) and Git. No Rust or C++ toolchain is needed: DuckDB ships prebuilt binaries.

```bash
git clone https://github.com/ariuka-ganzo/super-ontology.git
```

```bash
cd super-ontology
```

```bash
npm ci
```

Download DuckDB's database connectors for your platform (about 80 MB; needed for SQLite, PostgreSQL and MySQL imports and their tests):

```bash
node scripts/fetch-duckdb-extensions.mjs
```

Run the app in development mode with hot reload:

```bash
npm run dev
```

Checks and tests:

```bash
npm run lint
```

```bash
npm run typecheck
```

```bash
npm test
```

End-to-end tests drive the real app with Playwright. They need a build first; on Linux without a display, run them under `xvfb-run -a`.

```bash
npm run build
```

```bash
npx playwright test
```

Build an installer for the current platform (output goes to `release/`):

```bash
npm run package
```

Or an unpacked app folder, which is quicker:

```bash
npm run package:dir
```

A packaged app can check that its DuckDB engine loads, then exit. It prints `ONTOLOGY_SMOKE_OK` (and writes it to the file named by `ONTOLOGY_SMOKE_OUT`, if set):

```bash
"release/linux-unpacked/super-ontology" --smoke-test
```

Regenerate the sample data (it is deterministic, so the output does not change unless the script does):

```bash
node scripts/generate-sample.mjs
```

## Performance

Measured target: a 1 million row CSV (52 MB, 8 columns) imported and charted in under 5 seconds.

|                                                                                 | Result                       |
| ------------------------------------------------------------------------------- | ---------------------------- |
| Import, engine time                                                             | 0.80 to 0.85 s               |
| Import, from clicking Import to the data view being ready                       | 0.90 to 1.45 s               |
| First chart (sum of sales by region), from adding the fields to the chart drawn | 0.19 to 0.23 s               |
| **Total, import plus first chart**                                              | **1.1 to 1.7 s** over 3 runs |

Measured on the packaged Linux build in a cloud container with 4 vCPUs (Intel Xeon, 2.1 GHz). To measure on your own machine:

```bash
ONTOLOGY_PERF=1 npx playwright test tests/e2e/perf.spec.ts
```

Queries run on DuckDB's own threads, so the window stays responsive while they run. A query that takes more than a moment shows a **Cancel** button.

## How it works

Super Ontology is an Electron app. The renderer (React and TypeScript) is sandboxed and talks to the main process through a small, typed API. The main process runs [DuckDB](https://duckdb.org/) for all data work. Charts use [Apache ECharts](https://echarts.apache.org/).

The core is a compiler, in `src/shared/compiler`, that turns a view (the fields on each shelf, plus filters) into one SQL statement. It applies steps in this order:

0. Each table's cleaning steps, run once when the table is loaded or the steps change, not on every query
1. Data source filters
2. Joins from model relationships, including only the tables the view needs
3. Context filters
4. `FIXED` expressions
5. Dashboard slicers and cross-filters, then the worksheet's dimension filters and Top N filters together. As in Tableau, Top N ranks only rows that passed the earlier steps, so to get "top 10 within a region", make the region filter a context filter
6. Aggregation at the level of detail set by the shelves (`INCLUDE` and `EXCLUDE` are computed here)
7. Measure filters
8. Table calculations, then sort and row limit

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design, and [docs/RESEARCH.md](docs/RESEARCH.md) for the reasoning behind the scope.

### Formula reference

Fields go in square brackets: `[Sales]`, or `[Orders].[Sales]` when two tables share a name. Text goes in quotes, dates look like `#2024-12-31#`, and `//` starts a comment.

| Kind               | Functions and syntax                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Aggregates         | `SUM AVG MIN MAX COUNT COUNTD MEDIAN`                                                                                    |
| Logic              | `IF … THEN … ELSEIF … ELSE … END`, `CASE [x] WHEN … THEN … ELSE … END`, `AND OR NOT`, `ISNULL(x)`, `IFNULL(x, fallback)` |
| Text               | `LEFT RIGHT UPPER LOWER TRIM CONTAINS REPLACE`, and `+` joins text                                                       |
| Dates              | `YEAR QUARTER MONTH DAY`, `DATETRUNC('month', d)`, `DATEADD('day', 7, d)`, `DATEDIFF('day', start, end)`, `TODAY()`      |
| Maths              | `ABS ROUND FLOOR CEIL`, `+ - * /`. Division by zero gives null instead of an error                                       |
| Level of detail    | `{FIXED [Region] : SUM([Sales])}`, `{INCLUDE [Customer] : SUM([Sales])}`, `{EXCLUDE [Month] : SUM([Sales])}`             |
| Table calculations | `RUNNING_SUM(SUM([Sales]))`, `PERCENT_OF_TOTAL(…)`, `RANK(…)`, `LAG(…, 1)`                                               |

How the level of detail expressions behave:

- `FIXED` is computed at its own dimensions before dimension filters (context filters still apply), then attached to every row. It works like a calculated column, so use `AVG` or `MIN` rather than `SUM` when the view is coarser than its dimensions.
- `INCLUDE` is computed at the view's dimensions plus its own, after dimension filters, and then aggregated to the view. Wrap it in an aggregate, for example `AVG({INCLUDE [Customer] : SUM([Sales])})`.
- `EXCLUDE` is computed at the view's dimensions minus its own, after dimension filters, and repeated for each mark.

Table calculations run along the first dimension on Columns (or Rows, then Color) and restart for each value of the view's other dimensions. To run them along a different dimension, choose it under **Table calculations** in the worksheet's side panel.

**Show total**, under Chart in the worksheet's side panel, adds a grand total to bar, stacked bar and 100% stacked bar charts (one more bar, labelled Total, still split by any dimension on Color) and to tables (a row at the bottom). The total is its own query over every row that passes the filters, so averages, distinct counts and medians are right rather than added up from the shown bars. Filters on measures choose which bars or rows show and are left out of the total; the chart says so when that happens.

A saved calculation is a **calculated column** when it works row by row, or a **measure** when it aggregates.

## Privacy and security

- No telemetry or update checks. The window blocks every web request that is not one of the app's own files. The only network connections are to PostgreSQL or MySQL servers you add, made by DuckDB in the main process, and, only while you share, the share server and the Cloudflare tunnel you chose. The first internet link also downloads Cloudflare's `cloudflared` from its GitHub releases, if it is not installed.
- **Sharing** is off until you start it and ends when you stop it, open another project or quit. Each link has a new random secret; without Explore, viewers can only query the fields the shared dashboards use; fields marked sensitive are hidden unless you choose to show them; file paths, server addresses, source queries and quality checks are never sent. See [docs/SHARING.md](docs/SHARING.md#security).
- **Claude Desktop** can control the app only after you connect it (Help menu). The app then listens on a local socket that only your user account can open, not a network port, and Claude can only use the app's tools (no SQL, no commands, no deleting). What Claude reads through them is part of your conversation with Claude. See [docs/CLAUDE-DESKTOP.md](docs/CLAUDE-DESKTOP.md#privacy). The same goes for **ChatGPT** (Help > Connect to ChatGPT), whose chats go to OpenAI. See [docs/CHATGPT.md](docs/CHATGPT.md#privacy).
- **Load history** is kept in the app's settings folder on this computer, not in the project file. See [docs/TRUST.md](docs/TRUST.md#load-history).
- Database connections use DuckDB's official connectors, which ship inside the installer (they are never downloaded at run time) and whose signatures DuckDB checks when loading them. They run in a separate DuckDB instance that only runs fixed statements, and every database is attached read-only. A query you type runs on your server as a bound parameter.
- Database passwords are saved only if you tick "Remember the password", encrypted with Electron `safeStorage` (Windows DPAPI, macOS Keychain or the Linux Secret Service) in the app's settings folder. They are never written to project files or included in error messages. On Linux without a keyring, passwords are not saved.
- The renderer runs with `contextIsolation`, `sandbox` and no Node integration, under a strict Content Security Policy. The preload script exposes named functions only, and the main process validates every message with a schema and checks that it came from the app's window.
- The renderer never sends SQL. It sends a description of the view, and the main process compiles it. Every identifier is quoted and every value is a bound parameter; formula text only reaches SQL through the parser.
- DuckDB runs as two instances. The one that runs queries has file access disabled and its configuration locked, so it cannot read or write files or install extensions. A second instance only runs fixed import statements, with the path of a file you chose bound as a parameter, and only for data file extensions (`.csv`, `.tsv`, `.parquet`, `.json`, `.xlsx` and similar), even when the path comes from a project file. DuckDB extensions are never downloaded.
- Data values and file names are escaped before they are shown, including in chart tooltips. CSV exports prefix cells that start with `=`, `+`, `-` or `@` with an apostrophe so spreadsheets do not run them as formulas.

## Known limitations

- **Data is not embedded in projects.** A `.ontology` file stores paths to your data files (relative to the project where possible). Moving a project to another computer means moving the data too, then using **Locate file** if the paths differ.
- **Excel:** `.xlsx` only (not the older `.xls`). The first row of each sheet must be its header. Cells with formulas are read as their last saved values.
- **Data is held in memory** while a project is open. Very large files (many gigabytes) may not fit.
- **Charts** draw at most 10,000 rows. Larger results are cut off with a visible notice; CSV export always writes every row.
- **Slicers** apply to every worksheet on their page that is related to the slicer's table.
- **Table calculations** in one view all run along the same dimension.
- **Filters on table calculations** are not supported.
- **Accessibility:** keyboard navigation works for menus, dialogs and forms, but charts and drag and drop need a mouse.
- **Cleaning steps** cannot be edited once added; remove the step and add it again. A table with steps keeps a second copy of its data in memory.
- **Databases:** data is copied in when you import, press Reload or a timed refresh runs, not queried live. PostgreSQL, MySQL and SQLite only (no SQL Server yet). Use an account that can only read.
- **Refresh** reloads the whole table, not only new rows; that takes about a second per million rows. Files are checked for changes every 3 seconds while the app is open. A timed refresh of a server whose password is not saved waits until you press Reload and enter it.
- **Folders:** only the files directly in the folder are read (not subfolders), up to 10,000 of them, all of one format. Plain `.txt` files are not read from folders. From each Excel workbook in a folder, the sheet the table was set to read is used when the workbook has it, and otherwise its first sheet.
- **Explore** shows the top values of each field (up to 100 per field and 6 fields), and an expansion pulls in the top 15 values around one value, not every row as its own node. What-if works when nodes are sized by a sum or a count, and changes whole values' rows, not individual links. Its graph needs WebGL; on a computer whose graphics driver offers none, insights and value details still work but the graph is replaced by a message.
- **Records view** follows the relationships in your model; tables with none show as separate islands. A dive shows up to 12 records per link at first and 60 more at a time, and search looks at up to 5,000 records per type. Filters on one type narrow the records of that type, not of the types linked to it. The **full graph** loads up to 1,000 records per type (choose up to 5,000) and draws at most 40,000 links; graphs over about 1,500 records settle more slowly and skip pushing overlapping records apart.
- **Project format:** projects saved by v0.6 use project format 6 (the records view's settings), which v0.5 and earlier refuse to open. v0.6 opens projects from every earlier version. v0.7 and v0.8 keep format 6; v0.6 opens its projects but forgets which tables are shown as series or hidden and any columns chosen for HR measures. Projects saved by v0.9 use format 7 (quality checks and sensitive fields), which v0.8 and earlier refuse to open. Projects saved by v0.10 use format 8 (chart templates and stories), which v0.9 and earlier refuse to open.
- **HR measures** are worked out as of the latest date in the data, from up to 50,000 groups of people or posts. Groups of fewer than 5 people are left out of rankings. Turnover and early leavers need hire and exit dates on one table (append exited employees to active ones with a cleaning step).
- Not yet: live database queries, SQL Server, maps, importing other tools' files, accounts or a shared server, row-level security, and AI features. See [docs/RESEARCH.md](docs/RESEARCH.md) for what is planned.

## Licence

[MIT](LICENSE). Third-party components and their licences are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Super Ontology is an independent project, not affiliated with or endorsed by Microsoft or Salesforce. Power BI and Tableau are trademarks of their respective owners.
