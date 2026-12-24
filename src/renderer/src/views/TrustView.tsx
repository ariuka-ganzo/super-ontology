// Trust: quality checks, lineage, load history and sensitive fields (see docs/TRUST.md).
import { Fragment, useMemo, useState } from 'react';
import type { LoadEntry } from '@shared/api';
import { buildLineage, impact, KIND_ORDER, reach, sensitiveUses, type Lineage, type LineageKind, type LineageNode } from '@shared/lineage/lineage';
import { describeCheck, healthState, suggestChecks, type CheckResult, type NewCheck, type TableHealth } from '@shared/quality/checks';
import type { Project, QualityCheck, QualityCheckKind, Scalar, TableDef } from '@shared/types';
import { newId } from '../ids';
import { useStore } from '../store';
import { fieldId, isSensitive, rerunChecks, setSensitive } from '../trust';

type Tab = 'checks' | 'lineage' | 'history' | 'sensitive';

const TABS: { id: Tab; label: string }[] = [
  { id: 'checks', label: 'Quality checks' },
  { id: 'lineage', label: 'Lineage' },
  { id: 'history', label: 'Load history' },
  { id: 'sensitive', label: 'Sensitive fields' }
];

export function TrustView(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('checks');
  const tables = useStore((s) => s.project.model.tables);
  const health = useStore((s) => s.health);
  const checked = tables.filter((t) => t.checks?.length);
  const failing = checked.filter((t) => healthState(health[t.id]) === 'fail').length;
  return (
    <div className="view trust">
      <div className="view-header">
        <div className="segmented" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'active' : ''}
              onClick={() => setTab(t.id)}
              data-testid={`trust-tab-${t.id}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="muted grow" data-testid="trust-summary">
          {!tables.length
            ? 'No tables yet'
            : !checked.length
              ? 'No quality checks yet'
              : failing
                ? `${failing} of ${checked.length} checked table${checked.length === 1 ? '' : 's'} fail${failing === 1 ? 's' : ''}`
                : `All ${checked.length} checked table${checked.length === 1 ? ' passes' : 's pass'}`}
        </span>
      </div>
      {!tables.length ? (
        <div className="welcome">
          <h2>Nothing to check yet</h2>
          <p className="muted">Import some data first. Then add quality checks, see where each table is used, and mark personal fields.</p>
        </div>
      ) : tab === 'checks' ? (
        <ChecksTab />
      ) : tab === 'lineage' ? (
        <LineageTab />
      ) : tab === 'history' ? (
        <HistoryTab />
      ) : (
        <SensitiveTab />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ checks

function StatusIcon({ state }: { state: 'none' | 'pass' | 'fail' | 'error' }): React.JSX.Element {
  const text = { none: '–', pass: '✓', fail: '✕', error: '!' }[state];
  const title = { none: 'No checks', pass: 'All checks pass', fail: 'A check fails', error: 'A check could not run' }[state];
  return (
    <span className={`trust-status ${state}`} title={title} aria-label={title}>
      {text}
    </span>
  );
}

function ChecksTab(): React.JSX.Element {
  const tables = useStore((s) => s.project.model.tables);
  const health = useStore((s) => s.health);
  const blocked = useStore((s) => s.blocked);
  const [id, setId] = useState<string | null>(null);
  const table = tables.find((t) => t.id === id) ?? tables[0];
  return (
    <div className="trust-body">
      <div className="trust-list" data-testid="trust-tables">
        {tables.map((t) => {
          const h = health[t.id];
          const failed = h?.results.filter((r) => r.status === 'fail').length ?? 0;
          return (
            <button key={t.id} className={`trust-item${t.id === table.id ? ' active' : ''}`} onClick={() => setId(t.id)} data-testid={`trust-table-${t.name}`}>
              <StatusIcon state={t.checks?.length ? healthState(h) : 'none'} />
              <span className="grow label">{t.name}</span>
              <span className="faint">
                {blocked[t.id]
                  ? 'kept old data'
                  : t.checks?.length
                    ? failed
                      ? `${failed} failing`
                      : `${t.checks.length} check${t.checks.length === 1 ? '' : 's'}`
                    : ''}
              </span>
            </button>
          );
        })}
      </div>
      <TableChecks key={table.id} table={table} health={health[table.id]} />
    </div>
  );
}

function TableChecks({ table, health }: { table: TableDef; health: TableHealth | undefined }): React.JSX.Element {
  const project = useStore((s) => s.project);
  const blocked = useStore((s) => s.blocked[table.id]);
  const update = useStore((s) => s.update);
  const [open, setOpen] = useState<string | null>(null);
  const checks = table.checks ?? [];
  const suggestions = useMemo(() => suggestChecks(table, project.model), [table, project.model]);
  const name = (id: string): string => project.model.tables.find((t) => t.id === id)?.name ?? id;
  const results = new Map((health?.results ?? []).map((r) => [r.checkId, r]));

  const edit = (fn: (list: QualityCheck[]) => QualityCheck[]): void =>
    update((p) => {
      const t = p.model.tables.find((x) => x.id === table.id);
      if (!t) return;
      const next = fn(t.checks ?? []);
      if (next.length) t.checks = next;
      else delete t.checks;
    });
  const add = (c: NewCheck): void => edit((list) => [...list, { ...c, id: newId('qc') } as QualityCheck]);

  return (
    <div className="trust-detail" data-testid="trust-checks">
      <div className="row">
        <h2 className="grow">{table.name}</h2>
        {checks.length > 0 && (
          <button className="small" onClick={() => void rerunChecks([table.id])} data-testid="run-checks">
            Run checks
          </button>
        )}
      </div>
      {blocked && (
        <div className="trust-banner warn" data-testid="trust-blocked">
          The last reload ({new Date(blocked.at).toLocaleString()}) was not used because {blocked.reasons.join('; ')}. The table keeps the data from its last
          good load. Fix the source, then reload.
        </div>
      )}
      {!checks.length && <p className="muted">No checks yet. Add one below, or start from the suggestions.</p>}
      {checks.map((c) => {
        const r = results.get(c.id);
        const state = r ? r.status : 'none';
        return (
          <div key={c.id} className={`check-row ${state}`} data-testid="check-row">
            <div className="row">
              <StatusIcon state={state} />
              <div className="grow">
                <div>{describeCheck(c, name)}</div>
                <div className="faint">{r ? r.detail : 'Not run yet'}</div>
              </div>
              <label className="opt small" title="When this check fails on a reload or refresh, keep the data from the last good load">
                <input
                  type="checkbox"
                  checked={!!c.block}
                  onChange={(e) => edit((list) => list.map((x) => (x.id === c.id ? { ...x, block: e.target.checked || undefined } : x)))}
                  data-testid="check-block"
                />
                Stop refresh
              </label>
              {r?.sample && (
                <button className="small ghost" onClick={() => setOpen(open === c.id ? null : c.id)}>
                  {open === c.id ? 'Hide rows' : 'Show rows'}
                </button>
              )}
              <button
                className="small ghost"
                title="Remove this check"
                aria-label="Remove check"
                onClick={() => edit((list) => list.filter((x) => x.id !== c.id))}
              >
                ✕
              </button>
            </div>
            {open === c.id && r?.sample && <Sample result={r} />}
          </div>
        );
      })}
      <AddCheck table={table} tables={project.model.tables} onAdd={add} />
      {suggestions.length > 0 && (
        <div className="trust-suggest" data-testid="check-suggestions">
          <h3>Suggested</h3>
          {suggestions.map((c, i) => (
            <div className="row" key={i}>
              <span className="grow">{describeCheck({ ...c, id: '' } as QualityCheck, name)}</span>
              <button className="small" onClick={() => add(c)}>
                Add
              </button>
            </div>
          ))}
          {suggestions.length > 1 && (
            <button
              className="small"
              onClick={() => edit((list) => [...list, ...suggestions.map((c) => ({ ...c, id: newId('qc') }) as QualityCheck)])}
              data-testid="add-all-suggested"
            >
              Add all {suggestions.length}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Sample({ result }: { result: CheckResult }): React.JSX.Element {
  const s = result.sample;
  if (!s) return <></>;
  return (
    <table className="trust-sample">
      <thead>
        <tr>
          {s.columns.map((c) => (
            <th key={c}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {s.rows.map((r, i) => (
          <tr key={i}>
            {r.map((v, j) => (
              <td key={j}>{v === null ? <span className="faint">blank</span> : typeof v === 'number' ? v.toLocaleString('en-US') : String(v)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const KINDS: { kind: QualityCheckKind; label: string }[] = [
  { kind: 'required', label: 'Is filled in' },
  { kind: 'unique', label: 'Is unique' },
  { kind: 'foundIn', label: 'Is found in another table' },
  { kind: 'range', label: 'Is in a range' },
  { kind: 'order', label: 'Is not after another column' },
  { kind: 'rows', label: 'Number of rows' },
  { kind: 'fresh', label: 'Latest date is recent' }
];

function AddCheck({ table, tables, onAdd }: { table: TableDef; tables: TableDef[]; onAdd: (c: NewCheck) => void }): React.JSX.Element {
  const cols = table.columns.map((c) => c.name);
  const dateCols = table.columns.filter((c) => ['date', 'datetime'].includes(c.override ?? c.type)).map((c) => c.name);
  const [kind, setKind] = useState<QualityCheckKind>('required');
  const [a, setA] = useState(cols[0] ?? '');
  const [b, setB] = useState('');
  const [other, setOther] = useState(tables.find((t) => t.id !== table.id)?.id ?? '');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [block, setBlock] = useState(false);
  const otherTable = tables.find((t) => t.id === other);
  const col = table.columns.find((c) => c.name === a);
  const numeric = !!col && ['integer', 'number'].includes(col.override ?? col.type);
  const parse = (v: string): Scalar | undefined => (v.trim() === '' ? undefined : numeric && !Number.isNaN(Number(v)) ? Number(v) : v.trim());
  const int = (v: string): number | undefined => (v.trim() === '' || Number.isNaN(Number(v)) ? undefined : Math.max(0, Math.round(Number(v))));

  const build = (): NewCheck | null => {
    const extra = block ? { block: true } : {};
    switch (kind) {
      case 'required':
        return a ? { kind, column: a, ...extra } : null;
      case 'unique':
        return a ? { kind, columns: b && b !== a ? [a, b] : [a], ...extra } : null;
      case 'foundIn': {
        const to = b || otherTable?.columns[0]?.name;
        return a && other && to ? { kind, column: a, table: other, toColumn: to, ...extra } : null;
      }
      case 'range': {
        const min = parse(lo);
        const max = parse(hi);
        return a && (min !== undefined || max !== undefined) ? { kind, column: a, min, max, ...extra } : null;
      }
      case 'order':
        return a && b && a !== b ? { kind, column: a, later: b, ...extra } : null;
      case 'rows': {
        const min = int(lo);
        const max = int(hi);
        return min !== undefined || max !== undefined ? { kind, min, max, ...extra } : null;
      }
      case 'fresh': {
        const days = int(lo);
        const c = dateCols.includes(a) ? a : dateCols[0];
        return c && days !== undefined ? { kind, column: c, days, ...extra } : null;
      }
    }
  };
  const ready = build();
  const select = (
    value: string,
    set: (v: string) => void,
    options: (string | { value: string; label: string })[],
    label: string,
    blank?: string
  ): React.JSX.Element => (
    <select value={value} onChange={(e) => set(e.target.value)} aria-label={label}>
      {blank !== undefined && <option value="">{blank}</option>}
      {options.map((o) => {
        const opt = typeof o === 'string' ? { value: o, label: o } : o;
        return (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        );
      })}
    </select>
  );
  return (
    <div className="trust-add" data-testid="add-check">
      <h3>Add a check</h3>
      <div className="row wrap">
        <select value={kind} onChange={(e) => setKind(e.target.value as QualityCheckKind)} aria-label="Kind of check" data-testid="check-kind">
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </select>
        {kind === 'fresh' ? (
          dateCols.length ? (
            select(dateCols.includes(a) ? a : dateCols[0], setA, dateCols, 'Date column')
          ) : (
            <span className="faint">This table has no date columns.</span>
          )
        ) : kind !== 'rows' ? (
          select(a, setA, cols, 'Column')
        ) : null}
        {kind === 'unique' && select(b, setB, cols, 'Second column', 'and no other column')}
        {kind === 'order' && (
          <>
            <span className="faint">is not after</span>
            {select(b, setB, cols, 'Later column', 'choose…')}
          </>
        )}
        {kind === 'foundIn' && (
          <>
            <span className="faint">in</span>
            {select(
              other,
              (v) => {
                setOther(v);
                setB('');
              },
              tables.filter((t) => t.id !== table.id).map((t) => ({ value: t.id, label: t.name })),
              'Other table'
            )}
            {select(b || otherTable?.columns[0]?.name || '', setB, otherTable?.columns.map((c) => c.name) ?? [], 'Column of the other table')}
          </>
        )}
        {(kind === 'range' || kind === 'rows') && (
          <>
            <input
              className="narrow"
              placeholder={kind === 'rows' ? 'at least' : 'lowest'}
              value={lo}
              onChange={(e) => setLo(e.target.value)}
              aria-label="Lowest"
            />
            <input
              className="narrow"
              placeholder={kind === 'rows' ? 'at most' : 'highest'}
              value={hi}
              onChange={(e) => setHi(e.target.value)}
              aria-label="Highest"
            />
          </>
        )}
        {kind === 'fresh' && (
          <>
            <span className="faint">at most</span>
            <input className="narrow" placeholder="days" value={lo} onChange={(e) => setLo(e.target.value)} aria-label="Days" />
            <span className="faint">days old</span>
          </>
        )}
        <label className="opt small" title="When this check fails on a reload or refresh, keep the data from the last good load">
          <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
          Stop refresh if it fails
        </label>
        <button
          className="primary small"
          disabled={!ready}
          onClick={() => {
            if (ready) onAdd(ready);
            setLo('');
            setHi('');
          }}
          data-testid="add-check-button"
        >
          Add
        </button>
      </div>
      {kind === 'range' && <p className="faint">Dates are written as 2026-01-31.</p>}
    </div>
  );
}

// ------------------------------------------------------------------ lineage

const NODE_W = 196;
const NODE_H = 48;
const COL_GAP = 76;
const ROW_GAP = 12;
const PAD = 16;

const KIND_LABEL: Record<LineageKind, string> = {
  source: 'Sources',
  table: 'Tables',
  worksheet: 'Worksheets and Explore',
  explore: 'Worksheets and Explore',
  dashboard: 'Dashboards',
  share: 'Shared'
};

interface Placed extends LineageNode {
  x: number;
  y: number;
}

function layout(g: Lineage): { placed: Placed[]; width: number; height: number; columns: { x: number; label: string }[] } {
  const used = [...new Set(g.nodes.map((n) => KIND_ORDER[n.kind]))].sort((a, b) => a - b);
  const colOf = new Map(used.map((c, i) => [c, i]));
  const rows = new Map<number, number>();
  const placed = g.nodes.map((n) => {
    const col = colOf.get(KIND_ORDER[n.kind]) ?? 0;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    return { ...n, x: PAD + col * (NODE_W + COL_GAP), y: PAD + 22 + row * (NODE_H + ROW_GAP) };
  });
  const tallest = Math.max(1, ...rows.values());
  const columns = used.map((c, i) => ({ x: PAD + i * (NODE_W + COL_GAP), label: KIND_LABEL[g.nodes.find((n) => KIND_ORDER[n.kind] === c)?.kind ?? 'table'] }));
  return { placed, width: PAD * 2 + used.length * NODE_W + (used.length - 1) * COL_GAP, height: PAD * 2 + 22 + tallest * (NODE_H + ROW_GAP), columns };
}

function LineageTab(): React.JSX.Element {
  const project = useStore((s) => s.project);
  const share = useStore((s) => s.share);
  const health = useStore((s) => s.health);
  const loadLog = useStore((s) => s.loadLog);
  const g = useMemo(() => buildLineage(project, share?.running ? share.scope : null), [project, share]);
  const { placed, width, height, columns } = useMemo(() => layout(g), [g]);
  const [sel, setSel] = useState<string | null>(null);
  const sensitive = useMemo(() => project.privacy?.sensitive ?? [], [project.privacy]);
  const personal = useMemo(() => sensitiveUses(g, sensitive), [g, sensitive]);
  const lit = useMemo(() => (sel ? new Set([sel, ...reach(g, sel, 'down'), ...reach(g, sel, 'up')]) : null), [g, sel]);
  const pos = new Map(placed.map((n) => [n.id, n]));
  const node = sel ? pos.get(sel) : undefined;
  const tableIdOf = (n: LineageNode): string | undefined => (n.kind === 'table' || n.kind === 'source' ? n.ref : undefined);
  const hasSensitive = (n: LineageNode): boolean => {
    const t = tableIdOf(n);
    return n.kind === 'table' && !!t ? sensitive.some((x) => x.startsWith(`${t}.`)) : personal.has(n.id);
  };

  return (
    <div className="trust-lineage">
      <p className="muted">
        Where each table comes from and what uses it. Click a box to light up everything upstream and downstream of it. A red border means a table fails its
        quality checks; 🔒 marks sensitive fields.
      </p>
      <div className="lineage-scroll">
        <svg width={width} height={height} className="lineage" data-testid="lineage" onClick={() => setSel(null)}>
          {columns.map((c) => (
            <text key={c.x} x={c.x} y={PAD + 8} className="lineage-col">
              {c.label}
            </text>
          ))}
          {g.edges.map((e) => {
            const a = pos.get(e.from);
            const b = pos.get(e.to);
            if (!a || !b) return null;
            const same = a.x === b.x;
            const x1 = a.x + NODE_W;
            const y1 = a.y + NODE_H / 2;
            const x2 = same ? b.x + NODE_W : b.x;
            const y2 = b.y + NODE_H / 2;
            const d = same
              ? `M${x1},${y1} C${x1 + 40},${y1} ${x2 + 40},${y2} ${x2},${y2}`
              : `M${x1},${y1} C${x1 + COL_GAP / 2},${y1} ${x2 - COL_GAP / 2},${y2} ${x2},${y2}`;
            const on = !lit || (lit.has(e.from) && lit.has(e.to));
            return (
              <path key={`${e.from}>${e.to}`} d={d} className={`lineage-edge${on ? '' : ' dim'}`}>
                <title>{e.columns?.length ? `Reads ${e.columns.join(', ')}` : ''}</title>
              </path>
            );
          })}
          {placed.map((n) => {
            const t = tableIdOf(n);
            const state = n.kind === 'table' && t ? healthState(health[t]) : 'none';
            const on = !lit || lit.has(n.id);
            return (
              <g
                key={n.id}
                transform={`translate(${n.x},${n.y})`}
                className={`lineage-node ${n.kind} ${state}${on ? '' : ' dim'}${sel === n.id ? ' sel' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setSel(sel === n.id ? null : n.id);
                }}
                data-testid={`lineage-${n.kind}`}
              >
                <rect width={NODE_W} height={NODE_H} rx={6} />
                <text x={10} y={19} className="lineage-label">
                  {clip(`${hasSensitive(n) ? '🔒 ' : ''}${n.label}`, 26)}
                </text>
                <text x={10} y={36} className="lineage-sub">
                  {clip(n.sub ?? '', 32)}
                </text>
                <title>{`${n.label}${n.sub ? `\n${n.sub}` : ''}`}</title>
              </g>
            );
          })}
        </svg>
      </div>
      {node && <LineageDetail g={g} node={node} project={project} health={health} log={loadLog} personal={personal.get(node.id) ?? []} />}
    </div>
  );
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function LineageDetail(p: {
  g: Lineage;
  node: LineageNode;
  project: Project;
  health: Record<string, TableHealth>;
  log: LoadEntry[];
  personal: string[];
}): React.JSX.Element {
  const { g, node, project } = p;
  const down = impact(g, node.id);
  const parts = [
    down.table && `${down.table} table${down.table === 1 ? '' : 's'}`,
    down.worksheet && `${down.worksheet} worksheet${down.worksheet === 1 ? '' : 's'}`,
    down.explore && `${down.explore} Explore view${down.explore === 1 ? '' : 's'}`,
    down.dashboard && `${down.dashboard} dashboard${down.dashboard === 1 ? '' : 's'}`,
    down.share && 'the shared link'
  ].filter(Boolean);
  const up = [...reach(g, node.id, 'up')].map((id) => g.nodes.find((n) => n.id === id)).filter((n): n is LineageNode => !!n && n.kind === 'table');
  const tableId = node.kind === 'table' ? node.ref : undefined;
  const h = tableId ? p.health[tableId] : undefined;
  const last = tableId ? [...p.log].reverse().find((e) => e.tableId === tableId && e.ok) : undefined;
  const tableName = (id: string): string => project.model.tables.find((t) => t.id === id)?.name ?? id;
  return (
    <div className="trust-banner" data-testid="lineage-detail">
      <b>{node.label}</b> <span className="faint">{node.sub}</span>
      <div>{parts.length ? `If it changes or breaks, this affects ${parts.join(', ')}.` : 'Nothing uses it.'}</div>
      {up.length > 0 && <div>Built from: {up.map((n) => n.label).join(', ')}.</div>}
      {h && h.results.length > 0 && (
        <div>
          Checks: {h.results.filter((r) => r.status === 'pass').length} pass, {h.results.filter((r) => r.status === 'fail').length} fail
          {h.results.some((r) => r.status === 'error') ? `, ${h.results.filter((r) => r.status === 'error').length} could not run` : ''}.
        </div>
      )}
      {last && <div>Last loaded {new Date(last.at).toLocaleString()}.</div>}
      {p.personal.length > 0 && (
        <div>
          Uses sensitive fields:{' '}
          {p.personal
            .map((x) => {
              const [t, ...c] = x.split('.');
              return `${tableName(t)}.${c.join('.')}`;
            })
            .join(', ')}
          .
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ history

function HistoryTab(): React.JSX.Element {
  const tables = useStore((s) => s.project.model.tables);
  const log = useStore((s) => s.loadLog);
  const path = useStore((s) => s.path);
  const [id, setId] = useState('');
  const name = (tid: string): string => tables.find((t) => t.id === tid)?.name ?? 'Removed table';
  const rows = useMemo(() => {
    const prev = new Map<string, LoadEntry>();
    const out: { e: LoadEntry; before?: LoadEntry }[] = [];
    for (const e of log) {
      out.push({ e, before: prev.get(e.tableId) });
      if (e.ok) prev.set(e.tableId, e);
    }
    return out.filter((r) => !id || r.e.tableId === id).reverse();
  }, [log, id]);
  const trigger = { open: 'Opened', import: 'Imported', reload: 'Reloaded', refresh: 'Refreshed' };
  return (
    <div className="trust-history">
      <div className="row">
        <select value={id} onChange={(e) => setId(e.target.value)} aria-label="Table">
          <option value="">All tables</option>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <span className="faint grow">
          {path ? 'Kept on this computer for this project file, up to 100 loads per table.' : 'Save the project to keep this history.'}
        </span>
      </div>
      {!rows.length ? (
        <p className="muted">No loads yet.</p>
      ) : (
        <table className="trust-table" data-testid="history">
          <thead>
            <tr>
              <th>When</th>
              <th>Table</th>
              <th>What</th>
              <th>Rows</th>
              <th>Data</th>
              <th>Checks</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 300).map(({ e, before }, i) => {
              const delta = e.rows !== undefined && before?.rows !== undefined ? e.rows - before.rows : undefined;
              const data = !e.ok
                ? e.error
                : e.checks?.blocked
                  ? 'New data not used'
                  : !before?.fingerprint || !e.fingerprint
                    ? ''
                    : before.fingerprint === e.fingerprint
                      ? 'Same data'
                      : 'Data changed';
              const cols = [e.added?.length ? `+ ${e.added.join(', ')}` : '', e.removed?.length ? `− ${e.removed.join(', ')}` : ''].filter(Boolean).join('; ');
              return (
                <tr key={i} className={e.ok ? (e.checks?.blocked ? 'warn' : '') : 'bad'}>
                  <td>{new Date(e.at).toLocaleString()}</td>
                  <td>{name(e.tableId)}</td>
                  <td>{e.ok ? trigger[e.trigger] : `${trigger[e.trigger]}: failed`}</td>
                  <td>
                    {e.rows?.toLocaleString('en-US') ?? ''}
                    {delta ? (
                      <span className="faint">
                        {' '}
                        ({delta > 0 ? '+' : ''}
                        {delta.toLocaleString('en-US')})
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {data}
                    {cols && <div className="faint">Columns {cols}</div>}
                  </td>
                  <td>
                    {e.checks
                      ? `${e.checks.passed} pass${e.checks.failed ? `, ${e.checks.failed} fail` : ''}${e.checks.errors ? `, ${e.checks.errors} could not run` : ''}`
                      : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ sensitive fields

const PERSONAL =
  /(e_?mail|phone|mobile|salary|wage|pay_?rate|hourly_?rate|birth|dob|passport|national_?id|register(_?number)?|ssn|iban|bank_?account|home_?address|address|gender)/i;
const NAME = /^(name|full_?name|first_?name|last_?name|surname|given_?name|family_?name|candidate_?name|employee_?name|person_?name)$/i;
const PEOPLE = /(employee|staff|people|person|candidate|worker|user|customer|member|applicant|hire|contact)/i;

/** Columns that look personal: contact details, pay, birth dates, ids, and names of people. */
export function looksSensitive(table: TableDef, column: string): boolean {
  if (PERSONAL.test(column)) return true;
  if (NAME.test(column)) return column.toLowerCase() !== 'name' || PEOPLE.test(table.name);
  return false;
}

function SensitiveTab(): React.JSX.Element {
  const project = useStore((s) => s.project);
  const share = useStore((s) => s.share);
  const tables = project.model.tables;
  const g = useMemo(() => buildLineage(project), [project]);
  const uses = useMemo(() => {
    const byField = new Map<string, string[]>();
    for (const [nodeKey, fields] of sensitiveUses(g, project.privacy?.sensitive ?? [])) {
      const label = g.nodes.find((n) => n.id === nodeKey)?.label ?? nodeKey;
      for (const f of fields) byField.set(f, [...(byField.get(f) ?? []), label]);
    }
    return byField;
  }, [g, project.privacy]);
  const suggested = tables.flatMap((t) =>
    t.columns.filter((c) => looksSensitive(t, c.name) && !isSensitive(project, t.id, c.name)).map((c) => ({ t, c: c.name }))
  );
  const count = project.privacy?.sensitive?.length ?? 0;
  return (
    <div className="trust-sensitive" data-testid="trust-sensitive">
      <p className="muted">
        Mark the fields that hold personal or sensitive data, such as names, contact details, pay or birth dates. Shared links leave them out unless you choose
        to show them when you share. {count ? `${count} field${count === 1 ? ' is' : 's are'} marked.` : ''}
        {share?.running && share.scope?.sensitive ? ' The current shared link shows them.' : ''}
      </p>
      {suggested.length > 0 && (
        <div className="trust-banner">
          {suggested.length} field{suggested.length === 1 ? ' looks' : 's look'} personal: {suggested.map((x) => `${x.t.name}.${x.c}`).join(', ')}.{' '}
          <button className="small" onClick={() => suggested.forEach((x) => setSensitive(x.t.id, x.c, true))} data-testid="mark-suggested">
            Mark {suggested.length === 1 ? 'it' : 'them'}
          </button>
        </div>
      )}
      <div className="sensitive-grid">
        {tables.map((t) => (
          <div key={t.id} className="sensitive-table">
            <h3>{t.name}</h3>
            {t.columns.map((c) => {
              const on = isSensitive(project, t.id, c.name);
              const used = uses.get(fieldId(t.id, c.name));
              return (
                <Fragment key={c.name}>
                  <label className="opt">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => setSensitive(t.id, c.name, e.target.checked)}
                      data-testid={`sensitive-${t.name}-${c.name}`}
                    />
                    <span className="grow">{c.name}</span>
                    {!on && looksSensitive(t, c.name) && <span className="faint">looks personal</span>}
                  </label>
                  {on && used && <div className="faint indent">Used by {used.join(', ')}</div>}
                </Fragment>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
