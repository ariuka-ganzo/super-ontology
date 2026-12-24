# Trust: quality checks, lineage, load history and sensitive fields

The **Trust** view answers four questions about the data behind every chart: is it right, where does it come from, when did it change, and who may see it. Everything runs on your computer.

## Quality checks

A check is a rule a table's data must meet. Pick a table in **Trust, Quality checks**, choose a kind and the columns, and press **Add**.

| Check | Fails when | Example |
| --- | --- | --- |
| Is filled in | a row has no value (blank text counts as none) | every employee has a `store_code` |
| Is unique | two rows share the same value, or the same values of two columns | `employee_id` appears once |
| Is found in another table | a value is not found in a column of another table (blanks are not checked) | every `store_code` is a real store |
| Is in a range | a value is below the lowest or above the highest | `salary` between 0 and 20,000; `hire_date` from 2000-01-01 |
| Is not after another column | where both are filled, the first is later or larger than the second | `hire_date` not after `exit_date` |
| Number of rows | the table has fewer or more rows than allowed | at least 100 rows |
| Latest date is recent | the latest date in the column is older than the number of days | latest `week` at most 8 days old |

Checks run after every load: on import, on **Reload**, on automatic refresh and when the project opens. They run again whenever you change a check, a cleaning step or a column's type, and when a table that a "found in" check looks into is reloaded. Each result says what it found in plain words ("12 of 1,456 (0.8%) have no store_code"), and **Show rows** lists up to five rows that break the rule, with two other columns to find them by (or, for unique and found-in checks, the values and how many rows have them).

**Suggested** checks come from the model: a column that other tables link to should be filled in and unique, a link column should find its values in the other table, a start date (hire, start, posted) should not be after the matching end date (exit, end, filled), and a table should not be empty. **Add all** adds them at once.

### Stopping a refresh

Tick **Stop refresh** on a check, and a reload whose new data fails it is not used: the table keeps the data from its last good load, so dashboards never show the bad data. A warning says which check failed, Trust shows a banner on the table until a later reload passes, and the load history marks the load "New data not used". The engine keeps the previous raw data aside while it checks the new data and puts it back if a blocking check fails, so this costs memory for one extra copy of that table during the reload. The first import of a table has nothing to fall back to, so it is always loaded and its failures are reported.

A check that cannot run, for example because its column was removed, shows as an error (!), not a failure, and never stops a refresh.

## Lineage

**Trust, Lineage** draws where each table comes from and what uses it, left to right: sources (files, folders, databases), tables (with the number of cleaning steps, and appended tables), worksheets and Explore graphs, dashboards, and the shared link while you share. Calculations are followed into their formulas, so a worksheet that uses `days_to_ship` is drawn as reading `order_date` and `ship_date`. A table's border is green when its checks pass and red when one fails.

Click a box to light up everything upstream and downstream of it, with the rest dimmed, and read what it affects ("If it changes or breaks, this affects 6 worksheets, 1 Explore view, 1 dashboard"), what it is built from, its checks and its last load. Hover over a link to see which columns it reads.

## Load history

**Trust, Load history** lists every load of every table, newest first: when, what started it (opened, imported, reloaded, refreshed), the rows and how they changed, whether the data changed at all, columns added or removed, and how the checks went. Failed loads are listed in red with the reason.

"Same data" and "Data changed" come from a fingerprint of the table: the row count and an XOR of a hash of every row, so the order of rows does not matter but any changed value does. For a saved project the history is kept in the app's settings folder (`history/` under the user data folder, one file per project path, the last 100 loads per table), not in the project file, so projects stay small and diff well. An unsaved project's history is kept in memory and saved with the project the first time it is saved.

## Sensitive fields

**Trust, Sensitive fields** lists every column with a tick box. Mark the ones that hold personal or sensitive data, such as names of people, contact details, pay or birth dates. Columns whose names look personal (email, phone, salary, wage, birth, passport, national id, address, gender, and `name` in a table of people) are suggested, and **Mark them** marks them all. Each marked field shows which worksheets and dashboards use it.

Shared links leave marked fields out unless you tick **Show sensitive fields** when you share:

- viewers do not receive those columns, nor any calculation that reads them;
- a viewer's query that reads one, directly or through a calculation, is refused with a message, so a chart built on a hidden field shows that message instead of data;
- Explore graphs lose those fields (a graph sized by one is left out), and the records view does not use them as names or keys.

The check happens on your computer, against your own model, for every query a viewer sends; see [SHARING.md](SHARING.md#security). Marking a field changes nothing for you: it only decides what leaves this computer.

## Project format

Checks (`TableDef.checks`) and sensitive fields (`Project.privacy.sensitive`, as `"tableId.column"`) are saved in the project file, which is now format 7. Super Ontology 0.8 and earlier refuse to open format 7 projects rather than silently dropping the checks.

## Code

- `src/shared/quality/checks.ts`: checks to SQL (bound values, quoted names), plain-language descriptions and outcomes, and suggestions. Pure and unit tested.
- `src/main/engine/engine.ts`: `runChecks`, `fingerprint`, and the keep-aside-and-restore step in `importTable` for blocking checks.
- `src/main/history.ts`: the load history store.
- `src/shared/lineage/lineage.ts`: the lineage graph, reach and impact, and which nodes read sensitive fields.
- `src/shared/share/share.ts`: `hiddenFields`, `withoutHidden`, and the checks in `sharedProject` and `viewerModel`.
- `src/renderer/src/trust.ts` and `views/TrustView.tsx`: keeping results current, recording loads, and the view.
