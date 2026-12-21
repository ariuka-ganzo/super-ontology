// Writes a fictional marketplace database as CSV files, 526,240 rows in seven tables, and a project
// (marketplace.ontology) that opens them with no links between them, for trying auto-explore at scale.
// Several links are named so that only the data shows them (orders.shop → stores.store_code,
// order_lines.item → products.sku), and there are traps: quantities of 1 to 10 and row numbers that
// also appear among ids.
//   node scripts/generate-marketplace.mjs <folder> [scale=1]
// A scale of 0.1 writes a tenth of the rows, for quick tests.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';

const [folder, scaleArg] = process.argv.slice(2);
if (!folder) {
  console.error('usage: node scripts/generate-marketplace.mjs <folder> [scale]');
  process.exit(1);
}
await generateMarketplace(resolve(folder), Number(scaleArg ?? 1));

async function generateMarketplace(dir, scale = 1) {
  mkdirSync(dir, { recursive: true });
  const n = (x) => Math.max(10, Math.round(x * scale));
  const C = n(60_000);
  const S = 40;
  const P = n(3_000);
  const O = n(150_000);
  const L = n(300_000);
  const E = n(1_200);
  const R = n(12_000);
  const db = await DuckDBInstance.create(':memory:');
  const c = await db.connect();
  const pick = (list, expr) => `[${list.map((x) => `'${x}'`).join(', ')}][1 + (${expr}) % ${list.length}]`;
  const h = (i, salt) => `CAST(hash(${i} * 7919 + ${salt}) % 1000000007 AS BIGINT)`;
  const cities = ['Halden Falls', 'Port Ivers', 'Marrow Bay', 'Eastgate', 'Lindmoor', 'Calder Ridge', 'Northwick', 'Sable Point', 'Fenwood', 'Ashby Cross'];
  const first = ['Ada', 'Bo', 'Cai', 'Dana', 'Eli', 'Fay', 'Gus', 'Hana', 'Ivo', 'Jun', 'Kit', 'Lea', 'Mo', 'Nia', 'Oz', 'Pia', 'Quin', 'Ria', 'Sol', 'Tam'];
  const last = ['Archer', 'Bell', 'Crane', 'Dale', 'Ember', 'Frost', 'Grove', 'Hale', 'Irons', 'Jett', 'Keane', 'Lowe', 'Marsh', 'North', 'Oakes', 'Pike'];
  const cats = ['Kitchen', 'Garden', 'Toys', 'Books', 'Outdoor', 'Bath', 'Office', 'Pets'];
  const nouns = ['Kettle', 'Lamp', 'Rake', 'Puzzle', 'Atlas', 'Tent', 'Towel', 'Stapler', 'Leash', 'Mug', 'Chair', 'Planter'];
  const sql = [
    `CREATE TABLE customers AS SELECT i AS id, ${pick(first, h('i', 1))} || ' ' || ${pick(last, h('i', 2))} AS full_name,
       ${pick(cities, h('i', 3))} AS city, DATE '2019-01-01' + CAST(${h('i', 4)} % 2000 AS INTEGER) AS signup_date,
       ${pick(['Consumer', 'Business', 'Wholesale'], h('i', 5))} AS segment FROM range(1, ${C + 1}) t(i)`,
    `CREATE TABLE stores AS SELECT 'ST-' || lpad(CAST(i AS VARCHAR), 3, '0') AS store_code, ${pick(cities, 'i')} || ' ' || ${pick(['Market', 'Arcade', 'Depot', 'Corner'], h('i', 6))} AS store_name,
       ${pick(['North', 'South', 'East', 'West'], 'i')} AS region, DATE '2012-01-01' + CAST(${h('i', 7)} % 3000 AS INTEGER) AS opened FROM range(1, ${S + 1}) t(i)`,
    `CREATE TABLE products AS SELECT 'SKU-' || lpad(CAST(i AS VARCHAR), 5, '0') AS sku, ${pick(nouns, h('i', 8))} || ' ' || i AS title,
       ${pick(cats, h('i', 9))} AS category, round(3 + (${h('i', 10)} % 20000) / 100.0, 2) AS list_price FROM range(1, ${P + 1}) t(i)`,
    // Most orders come from a core of repeat customers, so the graph has hubs.
    `CREATE TABLE orders AS SELECT 100000 + i AS order_no,
       CASE WHEN ${h('i', 11)} % 3 = 0 THEN 1 + ${h('i', 12)} % ${Math.max(10, Math.round(C / 20))} ELSE 1 + ${h('i', 13)} % ${C} END AS cust_ref,
       'ST-' || lpad(CAST(1 + ${h('i', 14)} % ${S} AS VARCHAR), 3, '0') AS shop,
       DATE '2023-01-01' + CAST(${h('i', 15)} % 730 AS INTEGER) AS ordered_on,
       ${pick(['Delivered', 'Delivered', 'Delivered', 'Delivered', 'Returned', 'Cancelled'], h('i', 16))} AS status,
       round(5 + (${h('i', 17)} % 50000) / 100.0, 2) AS total FROM range(1, ${O + 1}) t(i)`,
    `CREATE TABLE order_lines AS SELECT i AS line_id, 100001 + ${h('i', 18)} % ${O} AS order_ref,
       'SKU-' || lpad(CAST(1 + ${h('i', 19)} % ${P} AS VARCHAR), 5, '0') AS item, 1 + ${h('i', 20)} % 10 AS qty,
       round(3 + (${h('i', 21)} % 20000) / 100.0, 2) AS unit_price FROM range(1, ${L + 1}) t(i)`,
    `CREATE TABLE employees AS SELECT 'E' || lpad(CAST(i AS VARCHAR), 5, '0') AS emp_no, ${pick(first, h('i', 22))} || ' ' || ${pick(last, h('i', 23))} AS name,
       'ST-' || lpad(CAST(1 + (i - 1) % ${S} AS VARCHAR), 3, '0') AS works_at,
       CASE WHEN i <= ${S} THEN NULL ELSE 'E' || lpad(CAST(1 + (i - 1) % ${S} AS VARCHAR), 5, '0') END AS reports_to,
       DATE '2015-01-01' + CAST(${h('i', 24)} % 3500 AS INTEGER) AS hired FROM range(1, ${E + 1}) t(i)`,
    `CREATE TABLE returns AS SELECT i AS return_id, 100001 + ${h('i', 25)} % ${O} AS order_no,
       ${pick(['Damaged', 'Wrong item', 'Late', 'Changed mind'], h('i', 26))} AS reason, ${h('i', 27)} % 4 <> 0 AS refunded FROM range(1, ${R + 1}) t(i)`
  ];
  for (const s of sql) await c.run(s);
  const tables = ['customers', 'stores', 'products', 'orders', 'order_lines', 'employees', 'returns'];
  let total = 0;
  const defs = [];
  for (const t of tables) {
    const path = join(dir, `${t}.csv`).replaceAll('\\', '/').replaceAll("'", "''");
    await c.run(`COPY ${t} TO '${path}' (HEADER, DELIMITER ',')`);
    const rowCount = Number((await c.runAndReadAll(`SELECT COUNT(*) FROM ${t}`)).getRowsJS()[0][0]);
    total += rowCount;
    // Columns as the app reads the file, so the project opens without changes.
    const desc = await c.runAndReadAll(`DESCRIBE SELECT * FROM read_csv('${path}', header = true, sample_size = 20480)`);
    const columns = desc.getRowsJS().map((r) => ({ name: String(r[0]), sourceType: String(r[1]), type: dataType(String(r[1])) }));
    const name = t.charAt(0).toUpperCase() + t.slice(1).replace('_', ' ');
    defs.push({ id: t, name, source: { path: `${t}.csv`, format: 'csv' }, rowCount, columns });
  }
  c.closeSync();
  const project = { formatVersion: 6, name: 'Marketplace (generated)', model: { tables: defs, relationships: [], calcs: [] }, worksheets: [], dashboards: [] };
  writeFileSync(join(dir, 'marketplace.ontology'), JSON.stringify(project, null, 2));
  console.log(`wrote ${total.toLocaleString('en-US')} rows in ${tables.length} tables to ${dir}`);
  return tables.map((t) => join(dir, `${t}.csv`));
}

/** The app's data type for a DuckDB type (src/shared/compiler/sql.ts, duckTypeToDataType). */
function dataType(t) {
  const u = t.toUpperCase();
  if (u === 'BOOLEAN') return 'boolean';
  if (/^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT)$/.test(u)) return 'integer';
  if (/^(FLOAT|DOUBLE|REAL)$/.test(u) || u.startsWith('DECIMAL')) return 'number';
  if (u === 'DATE') return 'date';
  if (u.startsWith('TIMESTAMP')) return 'datetime';
  return 'string';
}
