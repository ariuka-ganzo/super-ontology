# Explore: a relationship graph that finds insights for you

Design for Super Ontology v0.3, extended in v0.4 (search around, what-if and a briefing, at the end). Dashboards answer questions you already have. Explore is for questions you do not know to ask yet: it shows how the things in your data connect, how strongly, how that changes over time, and points at what is unusual.

## What the leading tools do

| Tool                                                                      | Idea worth taking                                                                                                                                   | Gap for a desktop analyst                                                   |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Palantir Foundry Ontology and Object Explorer                             | Tables become **object types**, rows become **objects**, columns become **properties**, joins become **links**. People explore objects, not tables. | Needs a platform team to model the ontology first.                          |
| Palantir Vertex                                                           | Build a graph by "searching around" from an object, filter it with histograms, and read **time series** for each object; quantify cause and effect. | Enterprise-only; time series are a separate setup.                          |
| Palantir Quiver                                                           | Time series and events analysed next to the objects they belong to.                                                                                 | Separate tool from the graph.                                               |
| Obsidian graph view                                                       | A force-directed map you can hover and focus; neighbours light up and everything else fades. Fast and calm.                                         | Shows only that a link exists, never how big or how surprising it is.       |
| Neo4j Bloom, Linkurious, Graphistry, Kumu                                 | Visual graph exploration, grouping, styling by property, very large graphs on the GPU (Graphistry).                                                 | Need a graph database or graph-shaped data, and give no automatic insights. |
| Power BI Key Influencers, Decomposition Tree; Tableau Explain Data, Pulse | Automatically name the **drivers** of a value and flag spikes, dips and trends.                                                                     | Each works on one chart at a time; none shows the web of relationships.     |

Sources: Palantir docs for [the Ontology](https://palantir.com/docs/foundry/learning-application-ontology-01/04), [Vertex object relationships](https://palantir.com/docs/foundry/vertex/explore-object-relationships/), [Vertex time series](https://palantir.com/docs/foundry/vertex/explore-time-series/) and [events](https://www.palantir.com/docs/foundry/vertex/events-overview); [Neo4j's graph visualization overview](https://neo4j.com/blog/graph-visualization/neo4j-graph-visualization-tools); [Linkurious vs Bloom](https://linkurious.com/blog/linkurious-enterprise-neo4j-bloom/); [Tableau Pulse vs Key Influencers](https://theinformationlab.co.uk/community/blog/exploring-analytical-insights-tableau-pulse-vs-power-bi-key-influencers); [sigma.js](https://sigmajs.org).

No single tool joins the three things together: an ontology graph of your own tables, values and time on that graph, and automatic, explained insights. That combination is the goal.

## First principles

1. **Data is things, connections, amounts and time.** Every table already says which things (a customer, a product, a region) took part in each row, how much (sales, units) and when. Two things are connected when they appear in the same rows. So a relationship graph can be derived from any table and the model's joins, with no separate graph database or modelling step.
2. **An insight is a gap between what you expected and what happened.** If East is 30% of sales and Furniture is 20%, then "East and Furniture" should be about 6% if they were unrelated. If it is 14%, that is a hidden relationship. The same idea covers outliers (far from the typical value), movers (far from last period), spikes (far from the usual level), and concentration (far from an even spread). Insights should be ranked by how big the gap is and how much it matters, and each must say in plain words why it was flagged.
3. **People see structure, not numbers.** Size, colour, closeness and thickness are read instantly; tables are read slowly. Put amounts on the nodes (size), surprise on the links (colour and thickness), and change on the nodes (colour mode). Numbers appear on demand, on hover and in the side panel.
4. **A graph of everything is a hairball.** Readable graphs have hundreds of nodes, not hundreds of thousands. So nodes are the **values that matter** (the top values of each chosen field), and links are the **strongest and most surprising** connections, not every pair. Detail comes from drilling in, not from drawing more.
5. **Time is a dimension of every value.** Each node carries its own series. A timeline lets you pick a window; the graph shows that window and how it differs from the window before it. Playing through time shows relationships forming and fading.
6. **Speed comes from doing less, earlier.** The engine (DuckDB) does every aggregation, and only a few hundred numbers cross into the window. Drawing uses WebGL. Hover and selection change styles in memory without re-querying. Changing the time window runs a handful of small queries, cached by window.

## The design

### The graph

- You pick 2 to 6 **fields** (for example region, category, segment, customer) from any tables, a **measure** (for example sum of sales, or row count) and a **date** field. Explore suggests a starting set.
- **Nodes** are the top values of each field (default 30), sized by the measure and coloured by field. Fields from different tables connect through the model's relationships, so this is an ontology view: customers link to the products they bought, through orders.
- **Links** join values of different fields that occur together. Each link has a **strength** (its share of the measure) and a **lift**: how many times more (or less) often the pair occurs than if the two were unrelated. Lift above 1 is drawn in the accent colour, below 1 in red, and thickness follows strength. A control chooses which links to draw: the most surprising, the strongest, or both, so the picture stays readable.
- **Layout** is force-directed (ForceAtlas2), so values that share many strong links pull together and clusters appear by themselves, as in Obsidian.
- **Hover** lights up a node's neighbours and fades the rest. **Click** selects a node and opens its details. **Double-click** focuses on its neighbourhood. **Search** finds a value and flies to it. **Colour by change** switches node colours to growth (green) or decline (red) against the previous window.

### Insights, ranked and explained

An insight panel lists findings across the whole graph, most important first. Each one names its evidence in words and numbers, and clicking it highlights the nodes and links involved.

- **Hidden link**: a pair that occurs much more often than expected (lift well above 1), weighted by its size so tiny coincidences do not rank.
- **Avoided pair**: two large values that rarely occur together (lift well below 1).
- **Mover**: the values that grew or shrank most compared with the previous window.
- **Shifting link**: a link whose lift changed most between windows.
- **Outlier**: a value far above the typical value of its field (robust z-score using the median and the median absolute deviation).
- **Spike or dip**: a period in a value's series far from its usual level.
- **Concentration**: when a few values hold most of the measure (for example "the top 3 customers are 41% of sales").

### A value's own story

Selecting a node shows its amount and share, its series over time with the selected window marked, its change, and **what makes it different**: for each other field, the values it is over- and under-represented in compared with everything else ("East buys Furniture 2.3 times more than average"). This is the Key Influencers idea applied to any node, and it is computed from links that are already loaded, so it is instant.

### The timeline

A strip along the bottom shows the measure over time. Drag to choose a window, or press play to step through periods. The graph, its links and the insights follow the window, comparing it with the window just before. Node positions are kept as the window moves, so change is visible as growth, shrinkage and links appearing or fading, not as a re-shuffled picture.

### Speed targets

- Hover, select and focus: within one frame (they only restyle what is drawn).
- Build a graph or move the time window: well under a second for the sample project, and a few hundred milliseconds of engine time for a million rows. Queries run in parallel and results are cached per window.
- Layout runs in small slices between frames, so the window never freezes while the graph settles.

### How it fits the app

- A new **Explore** item in the sidebar. Explorations are saved in the project (format version 3).
- All queries go through the existing compiler, so model relationships, data source filters and cleaning steps apply, and values are always bound parameters.
- From a node, **Open in worksheet** creates a worksheet with that value's trend, to take a finding into a dashboard.

### Not in v0.3

Object-level graphs of individual rows (every order as a node), what-if simulation, and AI-written narratives. v0.4 adds the first two and a written briefing; see below.

## v0.4: search around, what-if, and a briefing

v0.3 answers "how do these values connect, and what is unusual?". v0.4 adds the next three questions an analyst asks: "who and what is behind this value?", "what would happen if it changed?", and "tell me in words what matters". Each follows from the same principles.

### Search around: records as nodes

Palantir's ontology lets you open an object and "search around" to the objects linked to it. Here every value already is an object (East, Halden Falls, customer C-1043), and every field of the model is a possible link type.

- **Expand** on a value pulls in the largest values of any other field among that value's rows: a city's customers, a customer's orders, a product's suppliers. Fields that identify records (order id, invoice number) are offered too, so this reaches individual records, which v0.3 left out.
- **Size is the value's own total; the link is the part that goes with the source.** A customer pulled in around Halden Falls is drawn at the size of everything it buys, and the link shows how much of that is in Halden Falls. A small link to a big node means "a big customer who only dabbles here".
- **One value, one node.** A customer pulled in around two cities is a single node with two links, so shared customers, suppliers or products show up as bridges between parts of the graph, which is often the hidden relationship worth finding.
- **Expansions chain**: expand a city to its customers, then a customer to its orders. Removing an expansion also removes those that started from values only it pulled in.
- **Rows** in a value's panel lists the records behind it, largest first, within the time window, like opening an object to read its properties.
- Insights and the briefing still look only at the exploration's own fields, so pulled-in values never distort the rankings.

### What-if: exact, not estimated

A what-if question about data in a table has a precise meaning: "if every row of East were 10% larger". So a scenario is a **re-weighting of rows**, not a model to fit.

- A change (+10%, −50%, remove) applies to every row of a value. Several changes multiply where rows overlap: a row of East and of Technology changed by +50% and −50% counts 1.5 × 0.5.
- The engine computes it exactly. The measure becomes a calculated field that multiplies each row by its changes (`IFNULL([Sales], 0) * (IF [Orders].[region] = 'East' THEN 1.1 ELSE 1 END)`), and the graph is rebuilt with it for the same values and window. Every amount, share, link and lift then follows from the data itself, including effects two steps away, with no estimate in between. Values are bound parameters, as everywhere else.
- **Everything is compared with actual.** Nodes are coloured and labelled by their change against the real data, and the What-if panel lists what follows, largest first, with the reason: "Furniture rises 5%: 9% of it goes with Halden Falls (+50%)". Links whose strength shifts are listed too.
- It works for sums and counts, which add up row by row. An average or a distinct count has no meaningful "+10% of its rows", so the panel says so instead of guessing.
- Scenarios are saved with the exploration, so a plan can be reopened and adjusted.

### A written briefing

People read a sentence faster than a chart, and they forward a paragraph more readily than a screenshot. The briefing is written from the graph on this computer, with no AI service, so every sentence can be traced to numbers in the graph.

- **The headline** states the total for the window and its change against the window before.
- **What drove it** finds the field that explains the change best (where the two biggest moves add up to most of it) and names the values with their before and after amounts and their part of the change, plus anything that offset it. This is the question the timeline invites but does not answer.
- **Relationships** and **Worth a look** take the top insights of each kind, so the briefing is a summary of the ranked list, not a second opinion.
- Clicking a sentence shows it in the graph. **Copy** puts the briefing on the clipboard as plain text.

### Speed

All three run through the same compiler and cache as the rest of Explore. On a million rows (Windows, `ONTOLOGY_PERF=1`): expanding a value takes about 0.2 s and a what-if scenario about 0.3 s, from the click to the result on screen. The briefing is computed from the graph already in memory.

### Not in v0.4

Probabilistic forecasting, changes to a value's links rather than its rows (for example "move 10% of East's Furniture to West"), and AI-written prose. The briefing's structure would be the input to the last one, so it stays verifiable.

## Records view (v0.6)

The graph above is a map of **values**: "North", "Furniture". It answers "what goes with what", but it cannot follow one candidate to the jobs they applied for. The records view is the Foundry Object Explorer idea from the table at the top, built from the model with no setup: **each table is a type of record, each row a record, and each relationship a link you can follow.** Explore opens on it; **Patterns** switches to the value graph.

### Types and links

- **Types.** Every table is a type of record. Its **key** is the column other tables point at, or one named like `candidate_id` or `id`; its **name** is a text column with "name" or "title" in it. Both can be changed per type ("How records read" in the panel), and a record whose key is not unique (an order with several lines) shows all its rows.
- **Links.** Each relationship in the model is a link between records. A table that only joins two others (on the many side of two relationships, pointed at by none, and with no name of its own, such as Applications between Candidates and Job orders) also gives a **direct link through it**: candidate to job order, with the application's own columns (status, date) as the link's details. Its relationships to the two tables are then off by default, so a dive goes straight from candidate to job order; turning them on shows the applications as records.
- **Shared values.** A text column can link records that share a value ("Candidates with the same city"): the value becomes a node of its own. These are off until chosen, since most columns would add noise.
- **Links** in the header lists every link with a tick, grouped by kind. Choices are saved in the project (`Project.ontology`, project format 6).

### Diving

- The graph is **3D** by default (three.js through 3d-force-graph): drag to turn it, scroll to zoom, right-drag to pan. Pointing at a record lights up it, its links and the records at their other ends, and fades everything else; the lit links carry moving particles. **2D** draws the same records flat with sigma. The choice is remembered on this computer, and three.js loads only the first time the 3D graph is shown.
- Explore starts at the type with the most links, with the records that link to the most others, each opened a little, so the first picture is connected.
- **Click a record** to bring in what it links to, 12 per link at first, with **Show more** for up to 60 at a time. Everything not linked to it fades. New records arrive in a ring around the one clicked, and only they move while the layout settles, so the picture grows instead of reshuffling. **Double-click** dives two levels.
- The **path** of records clicked shows above the graph; click any step to go back to it. **Focus** keeps only the selected record and its links; **Clear** starts again; **Find a record** searches every type by name.
- **Click a link** to see its details: for a link through a joining table, the joining row (an application's status and date).
- Links are coloured by how they turned out when their details have an outcome: green for hired, won, accepted and the like, red for rejected, lost or cancelled, grey otherwise.

### An answer at every step

Business questions are about counts, comparisons and outcomes, so every step answers them, from queries on the engine:

- **A type** (no record selected): how many records, **leaders** for each link ("Most candidates": the job orders with the most, and the average per job order), breakdowns of its own categories, and new records per month.
- **A record**: all its columns, then for each link: how many, **where it ranks** among all records of its type and how that compares with the average ("#1 of 220 job orders · 4.0× the average (10.4)"), breakdowns of the linked rows by their categories (status first, then type, source, department, place), a **rate** when a category has a successful outcome ("5% hired"), sums of the linked amounts against the average, and the linked rows per month.
- Rankings and averages are worked out only where a record can have many at the other end (a job order's candidates, not a job order's one client).

### Filters

Each type has its own filters, set in its panel with the usual filter dialog and saved in the project. They apply wherever its records appear: filtering Applications to status Hired makes every dive from a candidate show only the jobs they were hired for, and every count and ranking count only hires.

### How it works

`src/shared/ontology/ontology.ts` reads the model into types and links (`Ontology`) and runs every dive as ordinary view queries through the same `Runner` as the rest of Explore, so cleaning steps and data source filters apply and results are cached. A hop from a record first collects the values of its joining column (for a key, that is the key itself), then queries the other table filtered to them; a link through a joining table is two such hops, with the joining rows kept as the link's details. Only the records shown are ever loaded.

The **recruiting sample** (File, Open recruiting sample) has 1,200 candidates, 220 job orders from 36 clients and about 2,300 applications, generated from a fixed seed by `scripts/generate-recruiting.mjs`.

### Not in v0.6

Links between records without a relationship in the model (for example fuzzy matches on names), and saving a dive to come back to (paths between two chosen records came in v0.13, in the filter panel). Filters on one type do not yet hide the records of another type that link only to filtered-out records.

## Workforce measures (v0.7)

HR data is mostly about people over time, and the questions are the same in every company: how many people do we have, how many leave, where and why, how fast do we hire, and are people working the hours they are contracted for. The records view now answers those directly, from columns it recognises by name.

### Types of record, series and hidden tables

A table that points at records but nothing points at, has a date column like `week_start` and numbers like `hours_worked` is read as a **series**: it is not a type of record or a joining table, but a weekly line shown inside each record it belongs to (an employee's hours, a store's hours). A table that is appended into another with a cleaning step (exited employees into employees) is **hidden**, since its rows are already there. Both can be changed in the Links menu, which now lists every type.

### Roles

Columns are recognised by their names and types, and can be changed per table under "Columns used for HR measures" in its panel:

| Role                              | Recognised from                                            | Makes it               |
| --------------------------------- | ---------------------------------------------------------- | ---------------------- |
| Hire date                         | a date with hire, start, join or employ                    | a people type          |
| Exit date, exit type, exit reason | exit, termination, leaving; voluntary or exit type; reason | turnover and exits     |
| Contracted hours                  | a number with contract, scheduled, standard or FTE         | hours against contract |
| Posted date and filled date       | post, open or publish; fill, closed or hired date          | a job post type        |

### Measures

Everything is worked out as of the latest date in the data, not today, so an old export reads as it was.

- **People:** active headcount; turnover over 12 months (exits divided by the average of headcount now and a year ago); the share of hires from 15 to 3 months ago who left within 90 days; hires and exits, and how many were voluntary; average tenure; exits by reason. For a type as a whole, the stores (or any record people belong to) ranked by turnover, turnover by a category column, and early leavers by where people came from (a candidate's source, through the one-to-one link from employee to candidate).
- **Posts:** median days to fill over 12 months, posts open now, how long they have been open and how many for over 30 days, and the slowest stores.
- **A store** (any record people or posts belong to): its own measures, each against the average of all stores and ranked ("2.3× the average (31%) · #1 highest of 24"), coloured when clearly better or worse. Groups under 5 people are left out of rankings.
- **A person:** active or left, with when, voluntary or not and why; tenure; hours over the last 4 weeks against their contract and against the 4 weeks before, with a 26-week line and the contracted level dashed.
- **A post or a candidate:** days to fill against the median, and whether the person hired is still employed and for how long.

Rows come back grouped by the columns the measures need, with a count per group, so a few thousand people are a few hundred numbers and the arithmetic runs in the renderer.

The **workforce sample** (File, Open workforce sample) is 24 stores, about 340 job posts, 4,400 candidates, 5,500 applications, 840 employees (active and exited in separate files) and two years of weekly hours, generated by `scripts/generate-workforce.mjs`. It has stories to find: one store loses people much faster than the others, another is slow to hire, and referrals stay far longer than people hired from job boards.

### Not in v0.7

Survival curves and headcount over time (time travel), funnels from post to hire, early-warning signals such as falling hours before an exit, and saved questions.

## The full graph and graph filters (v0.8)

The records view started as a graph you grow one dive at a time. That keeps it fast and readable, but it hides the shape of the whole: which clients have the most candidates, which candidates float alone, where the clusters are. v0.8 adds a second graph and a filter panel for both.

### What the leading tools do

- **Obsidian** puts graph settings in a floating panel over the graph: _Filters_ (a search, tags, attachments, existing files only, orphans), _Groups_ (colour by a query), _Display_ and _Forces_. Its **local graph** shows only what is within a chosen depth of the current note.
- **Logseq** offers toggles for journals, orphan pages, built-in and excluded pages, and a search that narrows the graph.
- **Neo4j Bloom** filters a scene by category, relationship type and property value, and its _Slicer_ narrows by a range. Filtered elements are dimmed or dismissed.

What they share: filters hide rather than delete, they are quick toggles rather than a query language, orphans and depth are first-class, and the same filters apply wherever the graph is drawn.

### Two graphs

A segmented switch next to 2D / 3D chooses the graph:

- **Explored** is the graph of v0.6 and v0.7: it starts with the leading records of the busiest type and grows a dive at a time.
- **Full graph** draws every record of every type and every link between them along the links that are on. Joining tables (Applications) are drawn as links with their details, as in a dive, not as records. It loads up to 1,000 records per type by default; when a type has more, a note says so and offers up to 2,500 or 5,000. It draws at most 40,000 links.

In the full graph a click selects a record and its panel answers the usual questions, without loading anything more. A double-click explores from the record: it switches to the explored graph and dives two levels. "Show more" in a panel does the same. The choice is remembered on this computer.

### Filters

**Filters** opens a panel over the graph; the button shows how many filters are on. The same filters apply to both graphs, so a question asked of the full graph ("only hires") still holds after diving in:

- **Search**: records whose name contains the text, with what they link to unless that is unticked.
- **Types of record** and **shared values**, each with how many are drawn of how many there are.
- **Links**: each link type that is on, with its count.
- **How links turned out**: positive (Hired, Won, Paid…), negative (Rejected, Lost, Cancelled…) and other, read from the link's details. Shown only when some links have an outcome.
- **Connections**: records with no links, and at least N links (0 to 10).
- **Local graph**: only records within a depth of 1 to 4 links of the selected record. **Isolate** in a record's panel turns it on at depth 1 in the full graph.
- **Path between two records** (v0.13): type a record's name in **From** and **To**, or click a record in the graph and press ⌖. **Shortest path** lights every shortest way from one to the other and says how many links it takes and how many such paths there are. **All paths** lights every path that visits no record twice, up to 1 to 8 links (or the shortest length, if that is longer). The path's links are drawn bold in red, and the camera flies to frame both ends. While a path is shown, the search, local graph and link counts wait; the type, link and outcome filters still apply, so a path can be asked "through job orders only" or "through hires only". With no path, the two records still show and the panel says so.

**Everything else: Dim or Hide.** By default what the filters leave out stays where it is, faded almost to the background, so the matches light up in context and the graph keeps its shape; the status line counts what is lit ("238 of 2,512 links lit"). **Hide** takes it off the graph instead. Hovering or selecting a record still dims everything but it and its neighbours, on top of the filters, and a record left out by a filter stays dim even when its neighbour has the focus. The choice survives **Reset**.

The selected record is always kept, unless its type is hidden, so the panel and the graph never disagree. When nothing matches, the graph says so and offers to reset. The type data filters of v0.6 still decide which records exist; the panel lists them and points to the type panels.

### How it works

`src/shared/ontology/fullGraph.ts` loads the full graph in a few grouped queries: the records of each type (with the type's filters), then, per link, which records have each joining value, joined in memory; a link through a joining table reads the joining rows once. The recruiting sample (1,456 records, 2,512 links) loads in about 50 ms. `src/shared/ontology/graphFilter.ts` applies the filters in a fixed order (types and values, links and outcomes, search, local graph, connections) as a pure function with its own tests. A path between two records comes right after links and outcomes: two breadth-first searches give each record's distance from both ends, a link is on a shortest path when the two distances and the link add up to the shortest length, and the shortest paths are counted along the way. "All paths" walks depth first and enters a record only if the rest of the way from it can still fit in the limit, so it never follows a dead end; it stops after 5,000 paths and says so. Both canvases remember where a hidden record was, so turning a filter off puts it back where it was rather than laying the graph out again. Graphs over about 1,500 records lay out in smaller steps and skip the pass that pushes overlapping records apart, which compares every pair.

### Not in v0.8

Colouring by a query (Obsidian's groups), filtering by a property's value or range (Bloom's slicer), saving a set of filters, and a full graph beyond 5,000 records per type.
