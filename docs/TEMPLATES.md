# Chart templates (v0.10)

Fifteen more chart types, chosen from the kinds of charts popular data-story tools offer as templates, sit alongside the eleven basic ones. In a worksheet, press **Templates…** under Chart to open the gallery. Charts are grouped by what they are for (comparison, change over time, part to whole, hierarchy and flow, single value, tables), each card says what fields it needs, and **Fits my fields** hides the ones that do not fit the fields in the view. Pick one and the worksheet draws it at once; it works on dashboards, in exports and in shared links like every other chart.

Templates use the same fields and shelves as other charts and run on the same query, so filters, cross-filtering from a dashboard and the view's sort all apply.

| Template | Purpose | Fields | Notes |
| --- | --- | --- | --- |
| 100% stacked bar | Part to whole | 2 dimensions, 1 measure | Each bar is 100%, split by the second dimension (on Color, or on the other shelf). Tooltips show the real values. |
| Column + line | Comparison | 1 dimension, 2–4 measures | The first measure as columns on the left axis, the others as lines on a right axis. |
| Lollipop | Comparison | 1 dimension, 1 measure | A dot on a thin stick; follows the view's sort. |
| Waterfall | Part to whole | 1 dimension, 1 measure | Each row is a step up (green) or down (red) from the running total, ending with a Total bar. |
| Bump chart | Change over time | 2 dimensions (time first), 1 measure | The rank of each category at each time, largest first; up to 12 categories (the largest overall). |
| Streamgraph | Change over time | 2 dimensions (time first), 1 measure | Stacked areas centred on a middle line; the 12 largest categories, the rest summed as Other. |
| Bar chart race | Change over time | A date dimension, 1 more dimension, 1 measure | Plays one frame per date with the top 12 bars re-sorting; use the timeline to pause or jump. A category missing at a date keeps its last value. For running totals, use a running sum table calculation. |
| Calendar heatmap | Change over time | A date dimension by day, 1 measure | A square per day, a row per year (up to the last 4 years). |
| Treemap | Hierarchy and flow | 1–4 dimensions, 1 measure | Nested rectangles, one level per dimension in shelf order. Zero and negative values are left out. |
| Sunburst | Hierarchy and flow | 1–4 dimensions, 1 measure | Rings from the centre outwards. |
| Sankey | Hierarchy and flow | 2–5 dimensions, 1 measure | Flows from each dimension to the next. The same value at two levels is two nodes. |
| Funnel | Hierarchy and flow | 1 dimension, 1 measure | Stages from largest to smallest, each with its share of the largest. |
| Radar | Comparison | 1 dimension (and a colour), 1 or more measures | Categories on spokes (up to 24); one shape per measure, or per value of a second dimension. |
| Radial bar | Comparison | 1 dimension, 1 measure | Bars bent into rings (up to 20); the longest goes three quarters of the way round. |
| Gauge | Single value | 1–2 measures | A dial; a second measure is the target, and the bar turns green once it is reached. |

Automatic chart choice is unchanged: templates are never picked automatically, but they are marked as fitting, and the gallery shows them.

## Project format

Worksheets can now use these chart types (and projects can hold stories, see [STORIES.md](STORIES.md)), so projects saved by v0.10 are project format 8. Super Ontology 0.9 and earlier refuse to open them rather than show an empty chart.

## Code

- `src/shared/recommend/recommend.ts`: `CHART_INFO` (name, group, description and needs of every chart type) and `chartFits`.
- `src/renderer/src/chart/templates.ts`: one function per template that turns the query result into an ECharts option. Pure and unit tested (`tests/unit/templates.test.ts`).
- `src/renderer/src/components/TemplateGallery.tsx`: the gallery.
- `src/renderer/src/chart/Chart.tsx` creates a new chart whenever the chart type changes, as swapping one ECharts series type for another in place can throw on hover.
