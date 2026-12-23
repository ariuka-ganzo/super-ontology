# Auto-explore: find the links in a database and let the graph explore itself

Explore's records view needs to know how tables link: which column of orders points at customers. Until v0.8 those links came from the Model view, one at a time, with suggestions only when two columns had the same name. A database exported from another system rarely has such names: `orders.cust_ref`, `orders.shop`, `order_lines.item`. And with hundreds of thousands of rows, a graph has to start somewhere sensible.

**Auto-explore** does both. It reads the data to find what links the tables, shows them as a map with the evidence for each, adds the ones you keep, and then grows the records graph by itself from the busiest records outward, wave by wave.

## What other tools do

- **Power BI** detects relationships when tables are loaded, from column names; it creates one only when it is confident, and its exact rules are not documented. Names that differ are missed.
- **Research on foreign key discovery** finds *inclusion dependencies* from the data: a column whose values all appear in another column. SPIDER (Bauckmann et al., 2007) and BINDER (Papenbrock et al., 2015) find them at scale. Rostin et al. (2009) showed that most inclusion dependencies are coincidences and that a few features (name similarity, how much of the key is used, value ranges) tell real foreign keys apart.
- **Graph tools** (Obsidian, Neo4j Bloom) grow a graph from a starting point and lay it out as it arrives.

## Finding links

`src/shared/model/discover.ts` holds the rules; the engine measures (`Engine.discoverLinks`), all inside DuckDB:

1. **Measure every column** that could link (integers and text): rows filled, distinct values, smallest and largest, average length. One query per table.
2. **Keys**: columns with one row per value, at least 90% filled. These are what links can point at.
3. **Candidates**: a column and a key of another table (or the same one, for `reports_to → emp_no`) whose types can join. Skipped: amounts and counts by name (qty, price, total, hours…), values outside the key's range, more distinct values than the key has, and a unique column pointing at another unique column (two numbering schemes that overlap), unless the names agree.
4. **Compare values**: for each candidate, how many of its distinct values, and of its rows, are found in the key. One query per candidate.
5. **Judge**:
   - Names count as evidence: `customer_id`, `cust_ref` (an abbreviation) and `order_ref` point at customers and orders; `store_code` says "an identifier" without naming the table; `shop` says nothing. A table is named by its last word: `order_lines` holds lines, so `order_ref` points at orders, not order lines.
   - With names agreeing, 80% of values must match, allowing for some orphans; with no name evidence, 98%.
   - **Sure**: the name points at the table and at least 90% of values match. **Likely**: a key-like name, or the data alone with distinctive values (text codes, or many integers covering much of the key). **Unsure**: small integers that would fit many tables. Unsure links are listed but not ticked.
   - Each column keeps its best target; a close second makes it unsure.

Each link comes with its reasons, such as "100% of the 40 different shop values are found in Stores.store_code; Stores.store_code is unique; found from the data alone".

## Exploring by itself

`src/shared/ontology/autoExplore.ts`:

- **Start** at the type with the most links, and its records that link to the most others: the same leaders a type's panel shows.
- **Each wave** follows every link that is on from the records just added, for all of them at once: a few grouped queries per link, whatever the number of records. Each record brings in at most 25 new records per link, so one busy store does not take the whole budget.
- **Stops** at the budget (500 to 5,000 records, 2,500 by default), when nothing new is linked, or when you press Stop. The last pass adds the links among the records already drawn.
- Each wave appears a few records at a time, and the whole graph keeps settling while it grows, so it opens up around each burst rather than freezing in place.

The result is the explored graph: click to dive further, and the graph filters, 2D / 3D and everything else apply as usual. Only the records drawn are read, so it works the same on a thousand rows or a million.

## Staying fast

The number of rows is not what made a large exploration slow; drawing the records was. So:

- **The layout runs in a worker** (`src/shared/explore/layoutCore.ts`, run by `layout.worker.ts` and `layoutClient.ts` in `src/renderer/src/explore/`): ForceAtlas2 in 2D, the d3 simulation in 3D. The window only applies positions, once per picture it draws. Above 800 records, distant ones are treated as groups (Barnes-Hut). Without a worker the same code runs in the window, a few milliseconds per picture.
- **A large 3D graph is drawn as a few objects** (`bigGraph3d.ts`): one instanced mesh for all records and one set of lines for all links, instead of several objects each. This starts at 300 records, or at once for an auto-explore. Such a graph has straight links without moving particles, and names only on the most linked records, those near the camera and those in focus. Smaller graphs keep curved links (up to 120), particles and every name.
- **Only what changed is updated**: each step adds its records and links; everything already drawn is left alone.
- **A wave's queries run together**, and the last pass asks only about the records drawn, so a store with 4,000 orders does not send them all.

On 526,240 rows with a budget of 5,000 records (7,470 links), on the same computer:

| | Before | After |
| --- | --- | --- |
| 3D: exploring done | 46.7 s | 3.8 s |
| 3D: settled | 71.1 s | 9.2 s |
| 3D: longest freeze | 8.0 s | 0.17 s |
| 3D: frames per second, until settled | 2.4 | 61 |
| 2D: exploring done | 10.9 s | 3.7 s |
| 2D: window blocked while exploring | 55% | 4% |

To measure it, build the app and run `npx playwright test auto-explore-perf` with the environment variable `ONTOLOGY_PERF=1` (`ONTOLOGY_PERF_BUDGET` sets another budget).

## Where

- **Explore, Records: ✦ Auto-explore** finds links, adds the ones ticked and explores. When the tables have no links, the records view offers it.
- **Model: Find links in data** finds and adds links, without exploring.

## Trying it at scale

```
node scripts/generate-marketplace.mjs <folder>
```

This writes a fictional marketplace of 526,240 rows in seven tables (customers, stores, products, orders, order lines, employees, returns) and a project, `marketplace.ontology`, with no links. Some of its links show only in the data, and it has traps: quantities of 1 to 10, and row numbers that also appear among ids. Open the project and press Auto-explore. On a laptop, finding the 7 links takes about half a second, and exploring 2,500 records a few seconds.

## Not in v0.8

- Links over two columns at once.
- Foreign keys declared in a source database (they are not read on import; the data shows them anyway).
- Links between text and numbers ("00123" and 123).
- Exploring disconnected parts of the data after the first one is complete.
