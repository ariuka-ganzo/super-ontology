// The tools Claude (or another MCP client) can use to control the app. See docs/CLAUDE-DESKTOP.md.
// Each tool's arguments are a zod schema; the JSON Schema sent to the client is derived from it.
import { z } from 'zod';
import { AGG_FNS, CHART_TYPES, DATE_LEVELS } from '../types';

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/** A column of a table, or a saved calculation, named the way the app shows it. */
export const fieldArg = z.object({
  table: z.string().optional().describe('Table name. Can be left out when only one table has this column.'),
  column: z.string().describe('Column name, or the name of a saved calculation.')
});

export const shelfArg = fieldArg.extend({
  as: z.enum(['dimension', 'measure']).optional().describe('Dimension (groups) or measure (adds up). Guessed from the type when left out.'),
  agg: z.enum(AGG_FNS).optional().describe('How a measure adds up. COUNTD is distinct count. Setting it makes the field a measure.'),
  dateLevel: z.enum(DATE_LEVELS).optional().describe('Date dimensions: the level to group dates by. Month when left out.')
});

export const filterArg = fieldArg.extend({
  values: z.array(scalar).optional().describe('Keep only rows with one of these values.'),
  exclude: z.boolean().optional().describe('With values: remove those values instead of keeping them.'),
  min: scalar.optional().describe('Keep values at or above this (numbers, or dates as YYYY-MM-DD).'),
  max: scalar.optional().describe('Keep values at or below this.')
});

const sortArg = z.object({
  column: z.string().describe('The column (or calculation) on the chart to sort by.'),
  direction: z.enum(['asc', 'desc']).default('desc')
});

const empty = z.object({});

export const TOOL_ARGS = {
  get_project: empty,
  preview_table: z.object({
    table: z.string(),
    limit: z.number().int().min(1).max(200).default(20),
    offset: z.number().int().min(0).default(0)
  }),
  profile_column: fieldArg,
  query_data: z.object({
    dimensions: z.array(shelfArg).default([]).describe('Fields to group by.'),
    measures: z.array(shelfArg).default([]).describe('Fields to add up, each with agg (SUM when left out for numbers, COUNTD for text).'),
    filters: z.array(filterArg).default([]),
    sort: sortArg.optional(),
    limit: z.number().int().min(1).max(5000).default(200)
  }),
  create_chart: z.object({
    name: z.string().optional().describe('Name of the new worksheet. To change an existing worksheet, give its name in `worksheet` instead.'),
    worksheet: z.string().optional().describe('An existing worksheet to replace the chart of.'),
    chartType: z.enum([...CHART_TYPES, 'auto']).default('auto'),
    columns: z.array(shelfArg).default([]).describe('Columns shelf: usually the categories or dates across.'),
    rows: z.array(shelfArg).default([]).describe('Rows shelf: usually the measures up.'),
    color: shelfArg.optional(),
    size: shelfArg.optional(),
    label: shelfArg.optional(),
    tooltip: z.array(shelfArg).default([]),
    filters: z.array(filterArg).default([]),
    sort: sortArg.optional(),
    showTotal: z.boolean().optional().describe('Bar charts and tables: add a Total bar or row.')
  }),
  add_to_dashboard: z.object({
    worksheet: z.string(),
    dashboard: z.string().optional().describe('Dashboard name. A new dashboard is made when none has this name. The first dashboard when left out.'),
    width: z.number().int().min(1).max(12).default(6).describe('Width in grid columns, out of 12.'),
    height: z.number().int().min(2).max(20).default(6)
  }),
  add_calculation: z.object({
    name: z.string().min(1),
    formula: z.string().min(1).describe('A formula such as SUM([Sales]) / COUNTD([Order ID]). Fields go in square brackets.')
  }),
  open_view: z.object({
    view: z.enum(['data', 'model', 'explore', 'worksheet', 'dashboard', 'story', 'trust']),
    name: z.string().optional().describe('Worksheet, dashboard, story or exploration to show, or a table for the data view.')
  }),
  import_file: z.object({
    path: z.string().describe('Absolute path of a CSV, TSV, Excel, Parquet, JSON or SQLite file, or a folder of such files.'),
    sheet: z.string().optional().describe('Excel: the sheet to import. The first sheet when left out.'),
    table: z.string().optional().describe('SQLite: the table to import.'),
    name: z.string().optional().describe('Name for the new table.')
  }),
  open_project: z.object({
    path: z.string().optional().describe('Absolute path of a .ontology project file.'),
    sample: z.enum(['sales', 'recruiting', 'workforce']).optional().describe('Open a sample project instead of a file.'),
    discardChanges: z.boolean().default(false).describe('Open even though the current project has unsaved changes, losing them.')
  }),
  save_project: empty,
  undo: empty,
  screenshot: empty
} as const;

export type ToolName = keyof typeof TOOL_ARGS;
export type ToolArgs<N extends ToolName> = z.output<(typeof TOOL_ARGS)[N]>;

interface ToolInfo {
  title: string;
  description: string;
  /** Only reads: changes nothing in the project. */
  readOnly: boolean;
}

export const TOOL_INFO: Record<ToolName, ToolInfo> = {
  get_project: {
    title: 'Get project',
    readOnly: true,
    description:
      'What is open in Super Ontology: its tables with their columns and row counts, links between tables, saved calculations, worksheets (charts), dashboards and stories, and what is on screen. Start here.'
  },
  preview_table: { title: 'Preview table', readOnly: true, description: 'The first rows of a table, after its cleaning steps.' },
  profile_column: {
    title: 'Profile column',
    readOnly: true,
    description: 'Statistics for one column: blanks, distinct values, min and max, and its most common values or a histogram.'
  },
  query_data: {
    title: 'Query data',
    readOnly: true,
    description:
      'Groups and adds up data and returns the result as rows, without changing the project. Measures from linked tables are joined through the links of the model, as in a chart.'
  },
  create_chart: {
    title: 'Create chart',
    readOnly: false,
    description:
      'Makes a worksheet with a chart and shows it, or replaces the chart of an existing worksheet. Put categories or dates on columns and measures on rows. Use screenshot afterwards to see it.'
  },
  add_to_dashboard: {
    title: 'Add to dashboard',
    readOnly: false,
    description: 'Places a worksheet on a dashboard, in the first free spot, and shows the dashboard.'
  },
  add_calculation: {
    title: 'Add calculation',
    readOnly: false,
    description: 'Saves a calculated field. It can then be used like a column in charts and queries.'
  },
  open_view: { title: 'Open view', readOnly: false, description: 'Shows a part of the app: data, model, explore, a worksheet, a dashboard, a story or trust.' },
  import_file: { title: 'Import file', readOnly: false, description: 'Imports a data file or folder from this computer as a new table.' },
  open_project: {
    title: 'Open project',
    readOnly: false,
    description: 'Opens a project file or a sample project, replacing the one that is open.'
  },
  save_project: {
    title: 'Save project',
    readOnly: false,
    description: 'Saves the project to its file. A project that was never saved asks the person where to save it.'
  },
  undo: { title: 'Undo', readOnly: false, description: 'Undoes the last change to the project.' },
  screenshot: { title: 'Screenshot', readOnly: true, description: 'A picture of the Super Ontology window as it is now.' }
};

export const TOOL_NAMES = Object.keys(TOOL_ARGS) as ToolName[];

export function isToolName(name: string): name is ToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_ARGS, name);
}

export interface McpToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
}

export function toolDefs(): McpToolDef[] {
  return TOOL_NAMES.map((name) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(TOOL_ARGS[name], { io: 'input' }) as Record<string, unknown>;
    const info = TOOL_INFO[name];
    return {
      name,
      title: info.title,
      description: info.description,
      inputSchema: schema,
      annotations: { title: info.title, readOnlyHint: info.readOnly, destructiveHint: name === 'open_project', openWorldHint: false }
    };
  });
}

/** What a tool sends back: text, or a picture. */
export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}
