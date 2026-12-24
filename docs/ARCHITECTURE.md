# Super Ontology architecture and v0.1 spec

Super Ontology is a free, open-source desktop app for exploring local data and building interactive dashboards. See [RESEARCH.md](RESEARCH.md) for the reasoning behind this scope.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Shell | Electron + electron-builder | Works on Windows, macOS and Linux with no Rust toolchain |
| UI | React + TypeScript + Vite | Standard, well supported |
| Engine | DuckDB via `@duckdb/node-api`, in the main process | Fast columnar analytics, reads files directly, no 4 GB WASM limit |
| Charts | Apache ECharts | Apache-2.0, handles large data, wide chart range |
| Drag and drop | dnd-kit | Shelves and fields pane |
| Dashboard layout | react-grid-layout | Resizable tiles |
| Tests | Vitest, Playwright for Electron | Unit tests and end-to-end |

Check before relying on them: current DuckDB platform support, how its native binary packages with electron-builder (it must be unpacked from the asar), and Excel reading. Excel must work offline, so do not depend on downloading a DuckDB extension at runtime. Bundle the extension or parse with a maintained npm library, and check that library for known vulnerabilities.

## Process layout

```
Renderer (React, sandboxed)
   |  typed IPC through a preload allowlist
Main process
   |-- engine/      DuckDB connection, import, query execution, cancellation
   |-- project/     load and save .ontology projects
Shared (pure TypeScript, no Electron imports, fully unit tested)
   |-- formula/     parser and type checker for the formula language
   |-- compiler/    VizSpec + Model -> SQL
   |-- recommend/   chart recommendation
```

## Query pipeline

The compiler is the heart of the app. It turns a `VizSpec` into one SQL statement, applying steps in this documented order:

1. Data source filters
2. Joins from model relationships, including only tables the query needs
3. Context filters
4. FIXED expressions
5. Dimension filters, slicers and cross-filters
6. Aggregation at the level of detail set by the shelves
7. Measure filters (HAVING)
8. Table calculations (window functions), then sort and row limit

Every identifier must be quoted and every value bound as a parameter. Never build SQL from user text by concatenation, and only let formula text reach SQL through the parser.

## Formula language

An original language with Tableau-like readability. It is not DAX compatible.

- Aggregates: `SUM AVG MIN MAX COUNT COUNTD MEDIAN`
- Logic: `IF/ELSEIF/ELSE/END`, `CASE`, `AND OR NOT`, `ISNULL`, `IFNULL`
- Text: `LEFT RIGHT UPPER LOWER TRIM CONTAINS REPLACE`
- Date: `YEAR QUARTER MONTH DAY DATETRUNC DATEADD DATEDIFF TODAY`
- Maths: `ABS ROUND FLOOR CEIL`, arithmetic, safe division that returns null on zero
- LOD: `{FIXED [Region] : SUM([Sales])}`, `{INCLUDE ...}`, `{EXCLUDE ...}`
- Table calculations: `RUNNING_SUM`, `PERCENT_OF_TOTAL`, `RANK`, `LAG`

Errors show the position and a plain-language message. Saved formulas are either calculated columns (row level) or measures (aggregate).

## v0.1 features

**Data**
- Import CSV, TSV, Parquet, JSON and Excel by file dialog or drag and drop
- Preview, inferred types with manual override, column profile (nulls, distinct count, min and max, histogram)
- Reload from the source file, with a clear message when the file is missing or its columns changed

**Model**
- Several tables per project
- Relationships with suggested matches by name and type, with cardinality detection
- Warn when a many-to-many join would multiply rows

**Worksheet**
- Fields pane split into dimensions and measures
- Shelves: columns, rows, color, size, label, tooltip, filter
- Charts: bar, stacked bar, line, area, scatter, pie and donut, heatmap, table, pivot table, KPI card
- Chart recommendation based on the fields selected
- Date drill levels, sort, top N, number formats, undo and redo
- Results over the limit are truncated with a visible notice, never silently

**Dashboard**
- Multi-page grid canvas with worksheet tiles, text, and slicers (list, date range, numeric range)
- Click a mark to cross-filter the page, and clear it with a visible control
- Light and dark themes

**Export**
- Chart to PNG, data to CSV, dashboard page to PDF

**Sample data**
- A bundled, generated (fictional) sales dataset and starter dashboard, so the app shows something useful on first launch

## Project file

A `.ontology` file is pretty-printed JSON with a `formatVersion`, so projects diff well in Git. It stores data source paths relative to the project where possible, plus model, formulas, worksheets and dashboards. Data is not embedded in v0.1. Unknown future versions must be refused with a clear message and never overwritten. Saves are atomic (temp file, then rename).

## Security and privacy

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, strict Content Security Policy
- The preload exposes only named functions. The main process validates every IPC payload.
- Renderer never sends raw SQL in v0.1, except a clearly read-only SQL view if one is added later
- Lock DuckDB down where possible: disable external access beyond files the user chose, and no extension auto-install
- Treat data values and file names as untrusted when rendering (ECharts tooltips can render HTML, so escape them)
- No telemetry and no network calls. Everything stays on the user's computer.

## Quality targets

- 1 million row CSV: import and first chart in under 5 seconds on a typical laptop. Measure this and report the real number.
- Long queries can be cancelled and never freeze the window
- Compiler and formula unit tests assert generated SQL and run it against real DuckDB to compare results to hand-calculated values

## Repository layout

```
src/main/  src/preload/  src/renderer/  src/shared/
tests/unit/  tests/e2e/
samples/  docs/
.github/workflows/   ci.yml (lint, typecheck, test), release.yml (installers on tag)
```

## Releases

GitHub Actions builds a Windows NSIS installer, a macOS dmg and a Linux AppImage on version tags. Installers are unsigned at first, so document the Windows SmartScreen and macOS Gatekeeper warnings in the README.

## Implementation notes

Decisions made while building, where the spec above left room (v0.1, with later additions marked):

- **Two DuckDB instances.** DuckDB cannot widen `allowed_paths` once external access is disabled, so the engine uses two instances. The query instance holds the data and runs compiled queries with `enable_external_access = false` and `lock_configuration = true`. A reader instance runs only fixed import statements (`read_csv`, `read_parquet`, `read_json_auto`) with the user-chosen path bound as a parameter, and streams data chunks into the query instance through an appender. Neither instance installs or loads extensions; Parquet and JSON readers are built in.
- **Excel** is read with `read-excel-file` (MIT, no known advisories at the time of writing), written to a temporary CSV and imported like any CSV, so types are inferred the same way. Only the sheet being imported is parsed; sheet names come from `xl/workbook.xml` alone (unzipped with `fflate`, MIT). No DuckDB extension is downloaded.
- **Top N filters** follow Tableau's order: they rank rows that passed context filters, at the same step as the worksheet's other dimension filters, and the results are intersected. "Top 5 products in the East" therefore needs the region filter marked as a context filter. Dashboard slicers and cross-filters cannot be marked as context, so they apply before Top N ranking.
- **Cleaning steps** (`TableDef.steps`, project format 2) are compiled by `src/shared/prep/prep.ts`, separately from the view compiler. Each step wraps the previous query, every identifier is quoted and every value is bound. The engine keeps a file's rows unchanged in `t_<id>__raw`. With no steps, `t_<id>` is a view of it; with steps, `t_<id>` is a table built from the compiled query with `CREATE TABLE … AS` (views cannot take bound parameters) and swapped in when complete, so a table with steps holds its data twice. Steps are checked against the columns as they are at that point; the first step that does not fit, or fails when run, is reported on that step and the table reflects the steps before it. In the renderer, `prepSync.ts` watches the project and re-applies a table's steps whenever they change, including on undo and redo, then refreshes tables that append it.
- **Databases** (v0.2). SQLite files and PostgreSQL and MySQL servers are read by a third DuckDB instance in `src/main/engine/connector.ts`, with DuckDB's official `sqlite_scanner`, `postgres_scanner` and `mysql_scanner` extensions. They are downloaded at build time by `scripts/fetch-duckdb-extensions.mjs` into `build/duckdb-extensions/<os>-<arch>`, shipped as extra resources and loaded with `LOAD '<path>'`; DuckDB verifies their signatures, and the app never installs extensions. The instance runs only fixed statements and attaches every database `READ_ONLY`. `ATTACH` and `CREATE SECRET` take no bound parameters, so connection settings are written as escaped literals after schema validation; the password only goes into a temporary secret (never a connection string, which DuckDB echoes in errors) and is scrubbed from messages. A typed query is passed to `postgres_query`/`mysql_query` as a bound parameter. Rows stream into the query instance's raw table exactly like a file, so cleaning steps and Reload work the same. Saved passwords live in `credentials.json` in the settings folder, encrypted with `safeStorage`, keyed by `ServerConnection.id`, and are saved only after the server accepts them.
- **Explore** (v0.3, project format 3). Pure code in `src/shared/explore` builds the graph and finds insights; it runs queries through an injected `Runner` that compiles `VizSpec`s with the normal compiler, so joins, data source filters and cleaning steps apply and every value is bound. Node values and their series over all time load once; a time window re-queries only the field pairs, for the window and the equal-length window before it, and the renderer caches results per window. Link strength is lift (`m_ab·T / (m_a·m_b)`). Parent–child field pairs (purity ≥ 0.95) are reported as structure and excluded from surprises. The graph is drawn by sigma 3 (WebGL) with a ForceAtlas2 layout run in slices between animation frames, keeping node positions between updates. The design and research are in `docs/EXPLORE.md`.
- **Explore v0.4** (project format 4). Expansions (`Exploration.expansions`) add nodes after the core fields: `loadExpansions` queries the top values of a field filtered to the source value, plus their own totals, and links them to it. Nodes are keyed by field and value (`valueKey`), so a value pulled in twice is one node, and insights run on `coreGraph`, which drops expansions. What-if (`Exploration.whatIf`, `src/shared/explore/whatif.ts`) adds a row-level calculation to a copy of the model, `IFNULL(measure, 0) * (IF cond THEN factor ELSE 1 END) * …`, with values written as escaped formula literals that the compiler binds as parameters, then reloads the same values with that measure (`reloadAmounts`, `loadWindow` without the previous window) and stores the actual amounts in `mPrev`/`liftPrev`. Only SUM and COUNT measures are accepted. The briefing (`briefing.ts`) is pure text generation over the core graph and its insights. Records (`records.ts`) are a table query over the value's own table, grouped by up to 8 columns.
- **Records view** (v0.6, project format 6). `src/shared/ontology/ontology.ts` reads the model as types of records (tables, with a guessed key and name column) and links (relationships; for a joining table, a direct link through it whose rows become the link's details; optionally, shared text values). Every dive is a few view queries through the same `Runner`: the record's values of the joining column, then the other table filtered to them. Counts, ranks, averages, breakdowns, rates and trends (`recordInsights`, `typeInsights`) are the same kind of query. Settings live in `Project.ontology`. The renderer (`RecordsView`, with `RecordCanvas` in 2D and the lazily loaded `RecordCanvas3D` in 3D, both taking the same props) keeps the graph of records shown in memory and pins existing nodes while ForceAtlas2 places new ones. See `docs/EXPLORE.md`.
- **Workforce measures** (v0.7, still project format 6). `Ontology` also tells record types from **series** (a table with a period date and numbers that points at records, such as weekly hours) and **hidden** tables (appended into another one). `src/shared/ontology/workforce.ts` recognises column roles (hire, exit, contracted hours, posted and filled dates; overridable in `OntologySettings.types[id].roles`) and works out people and post measures from grouped view queries with a count per group, as of the latest date in the data. `typeMeasures` and `recordMeasures` return sections of metrics, ranked bars and a weekly series that `RecordsView` draws in its panels.
- **Sharing** (v0.8, no project format change). `src/main/share/server.ts` is a Node `http` server in the main process that, while the owner shares, serves `out/renderer` and a copy of the project under a random secret path, and runs viewers' view queries on the same engine against the owner's model (`src/shared/share/share.ts`: `sharedProject`, `dashboardFields`, `viewerModel`). Viewers poll for project and data versions. The internet link is a Cloudflare quick tunnel run by `cloudflared` (`tunnel.ts`). In a browser, `main.tsx` installs `share/webApi.ts` as `window.ontology` and renders `share/SharedApp.tsx` with `store.readOnly`. See `docs/SHARING.md`.
- **Trust** (v0.9, project format 7). Quality checks (`TableDef.checks`) are compiled by the pure `src/shared/quality/checks.ts` into one counting query and one sample query each, over the loaded table with the model's type overrides applied, with values bound and names quoted; the engine's `runChecks` runs them and reports a check that cannot run as an error rather than a failure. An import given the model (`ImportGuard`) runs the checks on the new data before returning; when the table has a blocking check and data from before, `copyInto` renames the old raw table to `t_<id>__prev` instead of dropping it, and a failed blocking check renames it back and re-applies the cleaning steps, so the swap stays atomic from the views' point of view. Every load returns a fingerprint (`row count:bit_xor(hash(row))`). The renderer records each load (`trust.ts`) and the main process keeps a project's load history in `userData/history/<hash of the project path>.json` (`history.ts`, 100 loads per table). Checks re-run when a table's checks, columns, rows or the tables its "found in" checks look into change. Lineage (`src/shared/lineage/lineage.ts`) is derived from the project alone, following calculations through `fieldNode` to the columns they read. Sensitive fields (`Project.privacy.sensitive`) are removed by `sharedProject` and `withoutHidden`, and `viewerModel` refuses viewer queries that read one, unless the share's scope has `sensitive: true`. See `docs/TRUST.md`.
- **Live sources** (v0.5, project format 5). Data is still copied in; "live" means the copy is kept current. `TableDef.refresh` holds `onChange` (files and folders) and `everyMinutes`. Changes are found by comparing stamps (`src/main/engine/files.ts`: size and modification time; for folders a hash over every file's; for SQLite also the `-wal` file) rather than file-system events, which are unreliable on network drives and synced folders such as OneDrive. `importTable` takes the stamp just before reading, so a change made during a read is seen afterwards. The renderer's `liveSync.ts` reads stamps every 3 s and asks the pure `src/shared/live/refresh.ts` which tables are due: a new stamp must stay the same for one check before the table is read, so half-written files are skipped; a missing file is waited for, not reloaded; failures back off exponentially from the interval (or 15 s for change checks) up to 30 minutes. Background reloads go through `reloadTable(..., { quiet: true })`: no busy overlay, no undo entry, no "unsaved" mark, one toast per run of failures, and the previous data stays in place because `copyInto` swaps a table in only once it has fully loaded. Reloads of one table never overlap. Per-table state (`store.live`) is held in memory only.
- **Folder sources** (`TableSource.folder`). The reader instance is given the sorted list of data files in the folder (hidden, `~$` and other-format files skipped, at most 10,000) as one bound `LIST(VARCHAR)` parameter, read with `union_by_name` so files are matched by column name, and `filename` replaced by the file's name in a `source_file` column (`source_file_2` and so on when the data already has one). Folder paths are stored relative to the project like file paths.
- **INCLUDE and EXCLUDE** are computed after dimension filters. An aggregate over them is computed at the expression's grain (`lg` CTE), joined to the view's distinct marks (`lk`), then aggregated to the view (`la`). One aggregate cannot mix expressions with different dimensions.
- **Table calculations** address the dimension named by the worksheet's `calcAlong` setting, or by default the first dimension on Columns, then Rows, then Color, and partition by every other dimension in the view.
- **Slicer value lists** are queried with the page's other slicers and the cross-filter applied, but not the slicer's own selection. Selected values that drop out stay listed as "no data" so they can be cleared.
- **Many-to-many and one-to-many joins** are reported as compiler warnings and shown above the chart. The join root is the largest table the view uses, which is usually the fact table.
- **Chart rendering** uses the ECharts SVG renderer up to 3,000 marks (crisp output and individually addressable marks for testing) and the canvas renderer above that. PNG export always renders an offscreen canvas copy.
- **Packaging** unpacks `node_modules/@duckdb/**` from the asar and leaves out the musl build. `--smoke-test` loads the packaged DuckDB binary, imports the bundled sample and exits, which CI runs on Windows, macOS and Linux.

## Out of scope for v0.1

Live database connectors, data preparation steps, maps, importing other vendors' files, DAX or M compatibility, sharing server, row-level security, AI features.
