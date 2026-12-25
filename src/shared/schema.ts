// Runtime validation for everything that crosses the IPC boundary or is read from a project file.
import { z } from 'zod';
import { AGG_FNS, CHART_TYPES, DATE_LEVELS } from './types';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const name = z.string().min(1).max(512);
const text = z.string().max(100_000);
const dataType = z.enum(['string', 'integer', 'number', 'boolean', 'date', 'datetime']);
const scalar = z.union([z.string().max(10_000), z.number(), z.boolean(), z.null()]);
const dateLevel = z.enum(DATE_LEVELS);
const agg = z.enum(AGG_FNS);

export const fieldRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('column'), table: id, column: name }),
  z.object({ kind: z.literal('calc'), id })
]);

const filterBase = { id, field: fieldRefSchema, context: z.boolean().optional() };
const valueRef = z.object({ field: fieldRefSchema, value: scalar });

export const filterSchema = z.discriminatedUnion('kind', [
  z.object({ ...filterBase, kind: z.literal('values'), dateLevel: dateLevel.optional(), values: z.array(scalar).max(10_000), exclude: z.boolean().optional() }),
  z.object({ ...filterBase, kind: z.literal('range'), dateLevel: dateLevel.optional(), min: scalar.optional(), max: scalar.optional() }),
  z.object({
    ...filterBase,
    kind: z.literal('measure'),
    agg: agg.optional(),
    op: z.enum(['>', '>=', '<', '<=', '=', '!=']),
    value: z.number()
  }),
  z.object({
    ...filterBase,
    kind: z.literal('topN'),
    dateLevel: dateLevel.optional(),
    n: z.number().int().min(1).max(1_000_000),
    by: z.object({ field: fieldRefSchema, agg: agg.optional() }),
    direction: z.enum(['top', 'bottom'])
  })
]);

export const columnSchema = z.object({
  name,
  sourceType: z.string().max(512),
  type: dataType,
  override: dataType.optional()
});

export const connectionSchema = z.object({
  id,
  host: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\s'"\\]+$/, 'Host names cannot contain spaces or quotes'),
  port: z.number().int().min(1).max(65535),
  database: z.string().min(1).max(255),
  user: z.string().min(1).max(255)
});

export const sourceSchema = z.object({
  path: z.string().min(1).max(4096),
  format: z.enum(['csv', 'tsv', 'parquet', 'json', 'excel', 'sqlite', 'postgres', 'mysql']),
  sheet: z.string().max(512).optional(),
  table: z.object({ schema: z.string().max(255).optional(), name: z.string().min(1).max(255) }).optional(),
  query: z.string().max(100_000).optional(),
  connection: connectionSchema.optional(),
  folder: z.boolean().optional()
});

export const refreshSchema = z.object({
  onChange: z.boolean().optional(),
  everyMinutes: z.number().int().min(1).max(1440).optional()
});

const columns = z.array(name).min(1).max(5000);

export const prepStepSchema = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('rename'), column: name, to: name }),
  z.object({ id, kind: z.literal('remove'), columns }),
  z.object({ id, kind: z.literal('keep'), columns }),
  z.object({ id, kind: z.literal('changeType'), column: name, to: dataType }),
  z.object({
    id,
    kind: z.literal('filter'),
    column: name,
    op: z.enum(['=', '!=', '>', '>=', '<', '<=', 'contains', 'notContains', 'startsWith', 'blank', 'notBlank']),
    value: scalar.optional()
  }),
  z.object({ id, kind: z.literal('replace'), column: name, find: z.string().max(10_000), with: z.string().max(10_000), whole: z.boolean().optional() }),
  z.object({ id, kind: z.literal('text'), column: name, op: z.enum(['trim', 'upper', 'lower']) }),
  z.object({ id, kind: z.literal('fillBlank'), column: name, value: scalar }),
  z.object({ id, kind: z.literal('split'), column: name, separator: z.string().min(1).max(100), into: z.array(name).min(2).max(50) }),
  z.object({ id, kind: z.literal('merge'), columns, separator: z.string().max(100), to: name }),
  z.object({ id, kind: z.literal('dedupe'), columns: columns.optional() }),
  z.object({ id, kind: z.literal('removeBlankRows') }),
  z.object({ id, kind: z.literal('keepTop'), n: z.number().int().min(1).max(1_000_000_000) }),
  z.object({ id, kind: z.literal('append'), tableId: id })
]);

const checkBase = { id, block: z.boolean().optional() };

export const qualityCheckSchema = z.discriminatedUnion('kind', [
  z.object({ ...checkBase, kind: z.literal('required'), column: name }),
  z.object({ ...checkBase, kind: z.literal('unique'), columns: z.array(name).min(1).max(20) }),
  z.object({ ...checkBase, kind: z.literal('foundIn'), column: name, table: id, toColumn: name }),
  z.object({ ...checkBase, kind: z.literal('range'), column: name, min: scalar.optional(), max: scalar.optional() }),
  z.object({ ...checkBase, kind: z.literal('order'), column: name, later: name }),
  z.object({
    ...checkBase,
    kind: z.literal('rows'),
    min: z.number().int().min(0).max(1e12).optional(),
    max: z.number().int().min(0).max(1e12).optional()
  }),
  z.object({ ...checkBase, kind: z.literal('fresh'), column: name, days: z.number().int().min(0).max(100_000) })
]);

export const tableSchema = z.object({
  id,
  name,
  source: sourceSchema,
  columns: z.array(columnSchema).max(5000),
  rowCount: z.number().int().min(0),
  filters: z.array(filterSchema).max(200).optional(),
  steps: z.array(prepStepSchema).max(500).optional(),
  refresh: refreshSchema.optional(),
  checks: z.array(qualityCheckSchema).max(200).optional()
});

export const relationshipSchema = z.object({
  id,
  fromTable: id,
  fromColumn: name,
  toTable: id,
  toColumn: name,
  cardinality: z.enum(['one-to-one', 'one-to-many', 'many-to-one', 'many-to-many'])
});

export const calcSchema = z.object({ id, name, formula: text });

export const modelSchema = z.object({
  tables: z.array(tableSchema).max(200),
  relationships: z.array(relationshipSchema).max(1000),
  calcs: z.array(calcSchema).max(2000)
});

const numberFormat = z.object({
  style: z.enum(['auto', 'number', 'percent', 'currency', 'compact']),
  decimals: z.number().int().min(0).max(10).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
});

export const shelfItemSchema = z.object({
  id,
  field: fieldRefSchema,
  role: z.enum(['dimension', 'measure']),
  agg: agg.optional(),
  dateLevel: dateLevel.optional(),
  format: numberFormat.optional()
});

export const vizSpecSchema = z.object({
  chartType: z.enum([...CHART_TYPES, 'auto']),
  columns: z.array(shelfItemSchema).max(50),
  rows: z.array(shelfItemSchema).max(50),
  color: shelfItemSchema.optional(),
  size: shelfItemSchema.optional(),
  label: shelfItemSchema.optional(),
  tooltip: z.array(shelfItemSchema).max(50),
  filters: z.array(filterSchema).max(200),
  sort: z.object({ itemId: id, dir: z.enum(['asc', 'desc']) }).optional(),
  calcAlong: id.optional(),
  showTotal: z.boolean().optional()
});

const layout = z.object({
  x: z.number().int().min(0).max(1000),
  y: z.number().int().min(0).max(100_000),
  w: z.number().int().min(1).max(1000),
  h: z.number().int().min(1).max(1000)
});

export const tileSchema = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('worksheet'), worksheetId: id, layout, title: z.string().max(512).optional() }),
  z.object({ id, kind: z.literal('text'), text: z.string().max(20_000), layout }),
  z.object({
    id,
    kind: z.literal('slicer'),
    field: fieldRefSchema,
    slicerType: z.enum(['list', 'dateRange', 'numericRange']),
    layout,
    title: z.string().max(512).optional(),
    state: z.object({ values: z.array(scalar).max(10_000).optional(), min: scalar.optional(), max: scalar.optional() }).optional()
  })
]);

export const storySlideSchema = z.object({
  id,
  kind: z.enum(['chart', 'text']),
  title: z.string().max(1024).optional(),
  text: z.string().max(20_000).optional(),
  worksheetId: id.optional(),
  spec: vizSpecSchema.optional(),
  highlight: z.array(scalar).max(500).optional(),
  captionAt: z.enum(['side', 'below']).optional()
});

export const storySchema = z.object({
  id,
  name,
  slides: z.array(storySlideSchema).max(300),
  autoplay: z.number().min(0).max(600).optional(),
  loop: z.boolean().optional()
});

export const projectSchema = z.object({
  formatVersion: z.number().int(),
  name: z.string().max(512),
  model: modelSchema,
  worksheets: z.array(z.object({ id, name, spec: vizSpecSchema })).max(1000),
  dashboards: z
    .array(
      z.object({
        id,
        name,
        pages: z
          .array(z.object({ id, name, tiles: z.array(tileSchema).max(200) }))
          .min(1)
          .max(100)
      })
    )
    .max(200),
  explorations: z
    .array(
      z.object({
        id,
        name,
        fields: z.array(fieldRefSchema).min(1).max(6),
        measure: z.object({ field: fieldRefSchema, agg }),
        time: fieldRefSchema.optional(),
        topN: z.number().int().min(2).max(200),
        links: z.enum(['surprising', 'strongest', 'both']),
        colorBy: z.enum(['field', 'change']),
        expansions: z
          .array(z.object({ id, from: valueRef, field: fieldRefSchema, limit: z.number().int().min(1).max(200) }))
          .max(100)
          .optional(),
        whatIf: z
          .array(z.object({ target: valueRef, change: z.number().min(-1).max(100) }))
          .max(20)
          .optional()
      })
    )
    .max(200)
    .optional(),
  ontology: z
    .object({
      types: z
        .record(
          z.string().max(256),
          z.object({
            key: z.string().max(1024).optional(),
            label: z.string().max(1024).optional(),
            show: z.enum(['records', 'series', 'hidden']).optional(),
            roles: z.record(z.string().max(64), z.string().max(1024)).optional()
          })
        )
        .optional(),
      links: z.record(z.string().max(4096), z.boolean()).optional(),
      valueLinks: z.array(z.string().max(2048)).max(500).optional(),
      filters: z.record(z.string().max(256), z.array(filterSchema).max(100)).optional()
    })
    .optional(),
  privacy: z.object({ sensitive: z.array(z.string().max(1024)).max(10_000).optional() }).optional(),
  stories: z.array(storySchema).max(200).optional(),
  theme: z.enum(['light', 'dark']).optional()
});

const nameList = z.array(z.string().max(512)).max(5000);

export const loadEntrySchema = z.object({
  tableId: id,
  at: z.number().int().min(0),
  trigger: z.enum(['open', 'import', 'reload', 'refresh']),
  ok: z.boolean(),
  rows: z.number().int().min(0).optional(),
  columns: nameList.optional(),
  added: nameList.optional(),
  removed: nameList.optional(),
  fingerprint: z.string().max(200).nullable().optional(),
  checks: z
    .object({
      passed: z.number().int().min(0),
      failed: z.number().int().min(0),
      errors: z.number().int().min(0),
      blocked: z.boolean().optional()
    })
    .optional(),
  error: z.string().max(4000).optional()
});

export const queryRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  model: modelSchema,
  spec: vizSpecSchema,
  externalFilters: z.array(filterSchema).max(500).optional(),
  maxRows: z.number().int().min(1).max(1_000_000).optional()
});
