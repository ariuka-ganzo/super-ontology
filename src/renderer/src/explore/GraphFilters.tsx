// The records graph's filter panel: it floats over the graph, like the graph settings of note apps, and
// narrows what is drawn in the full graph and the explored graph alike. The logic is in
// src/shared/ontology/graphFilter.ts.
import { DEFAULT_FILTERS, type GraphFilters } from '@shared/ontology/graphFilter';
import { formatNumber } from '@shared/format';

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
          placeholder="Search records…"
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
