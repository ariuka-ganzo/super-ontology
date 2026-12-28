// The records graph's filter panel: it floats over the graph, like the graph settings of note apps, and
// narrows what is drawn in the full graph and the explored graph alike. The logic is in
// src/shared/ontology/graphFilter.ts.
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_FILTERS, PATH_LIMIT, PATH_MAX_LIMIT, pathOn, type GraphFilters, type PathResult } from '@shared/ontology/graphFilter';
import { formatNumber } from '@shared/format';

export interface PathRecord {
  id: string;
  label: string;
  /** The record's type, to tell apart records with the same name. */
  type: string;
  /** Its identifier as text (an employee code), which can be typed instead of the name. */
  key?: string;
}

export interface FilterRow {
  id: string;
  name: string;
  color?: string;
  /** In the graph before filtering, and drawn now. */
  total: number;
  shown: number;
}

export interface GraphFilterPanelProps {
  filters: GraphFilters;
  onChange(f: GraphFilters): void;
  onClose(): void;
  types: FilterRow[];
  values: FilterRow | null;
  links: FilterRow[];
  /** Links per outcome in the graph; the outcome section shows only when some links have one. */
  outcomes: { good: number; bad: number; other: number };
  /** The selected record's name, for the local graph. */
  selectedLabel: string | null;
  /** Types whose own data filters narrow which records there are. */
  dataFilters: { name: string; n: number }[];
  /** Records in the graph, to choose a path's ends from. */
  records: PathRecord[];
  selectedId: string | null;
  /** What the path filter found, when it is on. */
  path?: PathResult;
  /** What is typed in a path's end (0 from, 1 to), so a record not on the graph yet can be brought in. */
  onPathText?(end: 0 | 1, text: string): void;
}

const MAX_CHOICES = 40;

/** A box to name one end of the path: it suggests records as you type, and takes the selected one. */
function PathEnd(p: {
  label: string;
  value: string | null;
  records: PathRecord[];
  byId: Map<string, PathRecord>;
  selected: PathRecord | null;
  onChange(id: string | null): void;
  /** The text typed, so records not yet on the graph can be brought in. */
  onText?(text: string): void;
  testid: string;
}): React.JSX.Element {
  const current = p.value ? p.byId.get(p.value) : undefined;
  const [text, setText] = useState(current?.label ?? '');
  // A record chosen another way (the selected one, swap, clear) shows its name.
  const shown = current?.label ?? '';
  useEffect(() => setText(shown), [p.value, shown]);
  const q = text.trim().toLowerCase();
  const choices = useMemo(() => {
    if (!q || current?.label.toLowerCase() === q) return [];
    const starts: PathRecord[] = [];
    const has: PathRecord[] = [];
    for (const r of p.records) {
      const l = r.label.toLowerCase();
      const k = r.key?.toLowerCase() ?? '';
      if (l.startsWith(q) || k.startsWith(q)) starts.push(r);
      else if (l.includes(q) || k.includes(q)) has.push(r);
      if (starts.length >= MAX_CHOICES) break;
    }
    return [...starts, ...has].slice(0, MAX_CHOICES);
  }, [q, p.records, current]);
  const listId = `${p.testid}-list`;
  const find = (v: string): PathRecord | undefined => {
    const t = v.trim().toLowerCase();
    return (
      p.records.find((r) => r.label === v) ??
      p.records.find((r) => r.label.toLowerCase() === t) ??
      p.records.find((r) => !!t && r.key?.toLowerCase() === t) ??
      // A value by itself ("Дэлгүүрийн ажилтан" for "Албан тушаал нэр: Дэлгүүрийн ажилтан").
      p.records.find((r) => !!t && r.type === 'value' && r.label.toLowerCase().endsWith(`: ${t}`))
    );
  };
  const pick = (v: string): void => {
    setText(v);
    p.onText?.(v);
    const exact = find(v);
    if (exact) p.onChange(exact.id);
    else if (!v.trim()) p.onChange(null);
  };
  // A record typed before it was on the graph is chosen once it is brought in.
  useEffect(() => {
    if (!text.trim() || text === shown) return;
    const exact = find(text);
    if (exact) p.onChange(exact.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.records]);
  return (
    <div className="gf-path-end">
      <span className="gf-path-label">{p.label}</span>
      <input
        list={listId}
        placeholder="A record's name or code…"
        aria-label={`Path ${p.label.toLowerCase()}`}
        value={text}
        onChange={(e) => pick(e.target.value)}
        className={text && text !== shown ? 'invalid' : undefined}
        data-testid={p.testid}
      />
      <datalist id={listId}>
        {choices.map((r) => (
          <option key={r.id} value={r.label}>
            {r.key && r.key !== r.label ? `${r.type} · ${r.key}` : r.type}
          </option>
        ))}
      </datalist>
      <button
        className="small ghost"
        disabled={!p.selected}
        onClick={() => p.selected && p.onChange(p.selected.id)}
        title={p.selected ? `Use ${p.selected.label}` : 'Click a record in the graph first'}
        data-testid={`${p.testid}-selected`}
      >
        ⌖
      </button>
    </div>
  );
}

function pathText(f: GraphFilters, r: PathResult | undefined): string {
  if (!r) return 'Choose two records to see how they are connected.';
  if (!r.found) return 'No path joins them through the records and links the filters keep.';
  const links = (k: number): string => (k === 1 ? '1 link' : `${k} links`);
  if (f.pathMode === 'shortest') return `Shortest: ${links(r.length)} · ${r.paths === 1 ? '1 shortest path' : `${n(r.paths)} shortest paths`}`;
  const found = r.capped ? `the first ${n(r.paths)} paths` : r.paths === 1 ? '1 path' : `${n(r.paths)} paths`;
  return `Shortest: ${links(r.length)} · ${found} up to ${links(r.limit)}${r.capped && r.paths < PATH_LIMIT ? ' (stopped early: too many to follow)' : ''}`;
}

const n = (v: number): string => formatNumber(v, { style: 'number', decimals: 0 });

function Count({ r }: { r: FilterRow }): React.JSX.Element {
  return <span className="gf-count">{r.shown === r.total ? n(r.total) : `${n(r.shown)} / ${n(r.total)}`}</span>;
}

export function GraphFilterPanel(p: GraphFilterPanelProps): React.JSX.Element {
  const f = p.filters;
  const set = (patch: Partial<GraphFilters>): void => p.onChange({ ...f, ...patch });
  const toggle = (list: string[], id: string, on: boolean): string[] => (on ? list.filter((x) => x !== id) : [...new Set([...list, id])]);
  const anyOutcome = p.outcomes.good + p.outcomes.bad > 0;
  const byId = useMemo(() => new Map(p.records.map((r) => [r.id, r])), [p.records]);
  const selected = p.selectedId ? (byId.get(p.selectedId) ?? null) : null;
  const onPath = pathOn(f);

  return (
    <div className="graph-filters" data-testid="graph-filters" role="region" aria-label="Graph filters">
      <div className="gf-head">
        <b className="grow">Filters</b>
        <button className="small ghost" onClick={() => p.onChange({ ...DEFAULT_FILTERS, rest: f.rest })} data-testid="gf-reset">
          Reset
        </button>
        <button className="small ghost" onClick={p.onClose} aria-label="Close filters">
          ✕
        </button>
      </div>

      <div className="gf-rest">
        <span className="grow">Everything else</span>
        <div className="segmented" role="tablist" aria-label="What filters leave out" data-testid="gf-rest">
          {(
            [
              ['dim', 'Dim', 'Keep it in place, faded, so the matches stand out in context'],
              ['hide', 'Hide', 'Take it off the graph']
            ] as const
          ).map(([v, label, title]) => (
            <button key={v} role="tab" aria-selected={f.rest === v} className={f.rest === v ? 'active' : ''} onClick={() => set({ rest: v })} title={title}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <section className="gf-section">
        <input
          type="search"
          placeholder="Search by name or code…"
          aria-label="Search records in the graph"
          value={f.search}
          onChange={(e) => set({ search: e.target.value })}
          data-testid="gf-search"
        />
        <label className="gf-row">
          <input type="checkbox" checked={f.searchNeighbors} onChange={(e) => set({ searchNeighbors: e.target.checked })} />
          <span className="grow">With what they link to</span>
        </label>
      </section>

      <details className="gf-section gf-path" open data-testid="gf-path">
        <summary>Path between two records</summary>
        <PathEnd
          label="From"
          value={f.pathFrom}
          records={p.records}
          byId={byId}
          selected={selected}
          onChange={(id) => set({ pathFrom: id })}
          onText={(t) => p.onPathText?.(0, t)}
          testid="gf-path-from"
        />
        <PathEnd
          label="To"
          value={f.pathTo}
          records={p.records}
          byId={byId}
          selected={selected}
          onChange={(id) => set({ pathTo: id })}
          onText={(t) => p.onPathText?.(1, t)}
          testid="gf-path-to"
        />
        <div className="gf-row">
          <div className="segmented grow" role="tablist" aria-label="Which paths" data-testid="gf-path-mode">
            {(
              [
                ['shortest', 'Shortest path', 'Only the shortest ways from one record to the other'],
                ['all', 'All paths', 'Every way from one record to the other, up to a number of links']
              ] as const
            ).map(([v, label, title]) => (
              <button
                key={v}
                role="tab"
                aria-selected={f.pathMode === v}
                className={f.pathMode === v ? 'active' : ''}
                onClick={() => set({ pathMode: v })}
                title={title}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            className="small ghost"
            disabled={!f.pathFrom && !f.pathTo}
            onClick={() => set({ pathFrom: f.pathTo, pathTo: f.pathFrom })}
            title="Swap the two records"
            aria-label="Swap the two records"
          >
            ⇅
          </button>
          <button className="small ghost" disabled={!f.pathFrom && !f.pathTo} onClick={() => set({ pathFrom: null, pathTo: null })} data-testid="gf-path-clear">
            Clear
          </button>
        </div>
        {f.pathMode === 'all' && (
          <label className="gf-row gf-slider">
            <span className="grow">Up to {f.pathMax} links</span>
            <input
              type="range"
              min={1}
              max={PATH_MAX_LIMIT}
              value={f.pathMax}
              onChange={(e) => set({ pathMax: Number(e.target.value) })}
              data-testid="gf-path-max"
            />
          </label>
        )}
        <p className={`faint gf-path-result${onPath && p.path && !p.path.found ? ' warn' : ''}`} data-testid="gf-path-result">
          {onPath ? pathText(f, p.path) : 'Choose two records to see how they are connected. ⌖ takes the record selected in the graph.'}
        </p>
        {onPath && <p className="faint">While a path is shown, the search, local graph and link counts wait; the type and link filters still apply.</p>}
      </details>

      <details className="gf-section" open>
        <summary>Types of record</summary>
        {p.types.map((t) => (
          <label className="gf-row" key={t.id}>
            <input
              type="checkbox"
              checked={!f.hiddenTypes.includes(t.id)}
              onChange={(e) => set({ hiddenTypes: toggle(f.hiddenTypes, t.id, e.target.checked) })}
              data-testid={`gf-type-${t.id}`}
            />
            <span className="swatch" style={{ background: t.color, borderColor: t.color }} />
            <span className="grow">{t.name}</span>
            <Count r={t} />
          </label>
        ))}
        {p.values && (
          <label className="gf-row">
            <input type="checkbox" checked={f.values} onChange={(e) => set({ values: e.target.checked })} />
            <span className="swatch value" />
            <span className="grow">Shared values</span>
            <Count r={p.values} />
          </label>
        )}
      </details>

      {p.links.length > 0 && (
        <details className="gf-section" open>
          <summary>Links</summary>
          {p.links.map((l) => (
            <label className="gf-row" key={l.id} title={l.name}>
              <input
                type="checkbox"
                checked={!f.hiddenLinks.includes(l.id)}
                onChange={(e) => set({ hiddenLinks: toggle(f.hiddenLinks, l.id, e.target.checked) })}
                data-testid="gf-link"
              />
              <span className="grow gf-name">{l.name}</span>
              <Count r={{ ...l }} />
            </label>
          ))}
        </details>
      )}

      {anyOutcome && (
        <details className="gf-section" open>
          <summary>How links turned out</summary>
          {(
            [
              ['good', 'Positive (hired, won…)', 'gf-good'],
              ['bad', 'Negative (rejected, lost…)', 'gf-bad'],
              ['other', 'Other', '']
            ] as const
          ).map(([key, label, cls]) => (
            <label className="gf-row" key={key}>
              <input
                type="checkbox"
                checked={f.outcomes[key]}
                onChange={(e) => set({ outcomes: { ...f.outcomes, [key]: e.target.checked } })}
                data-testid={`gf-outcome-${key}`}
              />
              <span className={`gf-line ${cls}`} />
              <span className="grow">{label}</span>
              <span className="gf-count">{n(p.outcomes[key])}</span>
            </label>
          ))}
        </details>
      )}

      <details className="gf-section" open>
        <summary>Connections</summary>
        <label className="gf-row">
          <input type="checkbox" checked={f.orphans} onChange={(e) => set({ orphans: e.target.checked })} data-testid="gf-orphans" />
          <span className="grow">Records with no links</span>
        </label>
        <label className="gf-row gf-slider">
          <span className="grow">At least {f.minLinks === 1 ? '1 link' : `${f.minLinks} links`}</span>
          <input type="range" min={0} max={10} value={f.minLinks} onChange={(e) => set({ minLinks: Number(e.target.value) })} data-testid="gf-min-links" />
        </label>
      </details>

      <details className="gf-section" open>
        <summary>Local graph</summary>
        <label className="gf-row">
          <input type="checkbox" checked={f.local} onChange={(e) => set({ local: e.target.checked })} data-testid="gf-local" />
          <span className="grow">{p.selectedLabel ? `Only near ${p.selectedLabel}` : 'Only near the selected record'}</span>
        </label>
        <label className="gf-row gf-slider">
          <span className="grow">Depth {f.depth}</span>
          <input
            type="range"
            min={1}
            max={4}
            value={f.depth}
            disabled={!f.local}
            onChange={(e) => set({ depth: Number(e.target.value) })}
            data-testid="gf-depth"
          />
        </label>
        {f.local && !p.selectedLabel && <p className="faint">Click a record to centre the graph on it.</p>}
      </details>

      {p.dataFilters.length > 0 && (
        <p className="faint gf-note">
          Also narrowed by data filters: {p.dataFilters.map((d) => `${d.name} (${d.n})`).join(', ')}. Change them in a type’s panel.
        </p>
      )}
      <p className="faint gf-note">
        {f.rest === 'dim' ? 'What the filters leave out is dimmed' : 'What the filters leave out is hidden'}; filters never change the data.
      </p>
    </div>
  );
}
