// Auto-explore's dialog: finds the links between the tables from their data, draws them as a map,
// and adds the ones chosen. From the records view it then explores the graph by itself.
// The rules are in src/shared/model/discover.ts; see docs/AUTO-EXPLORE.md.
import { useEffect, useMemo, useState } from 'react';
import type { Discovery, FoundLink } from '@shared/model/discover';
import { AUTO_BUDGETS } from '@shared/ontology/autoExplore';
import { formatNumber } from '@shared/format';
import { Modal } from '../components/Modal';
import { newId } from '../ids';
import { clearQueryCache } from '../query';
import { useStore } from '../store';

const n = (v: number): string => formatNumber(v, { style: 'number', decimals: 0 });
const linkKey = (l: FoundLink): string => `${l.fromTable}.${l.fromColumn}>${l.toTable}.${l.toColumn}`;
const LEVEL: Record<FoundLink['confidence'], string> = { high: 'Sure', medium: 'Likely', low: 'Unsure' };

export function AutoExploreDialog({
  onClose,
  onExplore
}: {
  onClose(): void;
  /** Given, the dialog explores the graph after adding links, up to this many records. */
  onExplore?(budget: number): void;
}): React.JSX.Element {
  const model = useStore((s) => s.project.model);
  const update = useStore((s) => s.update);
  const toast = useStore((s) => s.toast);
  const [found, setFound] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [budget, setBudget] = useState(2500);
  const name = (id: string): string => model.tables.find((t) => t.id === id)?.name ?? id;

  useEffect(() => {
    let alive = true;
    window.ontology
      .discoverLinks(model)
      .then((d) => {
        if (!alive) return;
        setFound(d);
        setChosen(new Set(d.links.filter((l) => !l.existing && l.confidence !== 'low').map(linkKey)));
      })
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
    // Once per opening: the model it looked at is the one shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fresh = found?.links.filter((l) => !l.existing) ?? [];
  const adding = fresh.filter((l) => chosen.has(linkKey(l)));
  const linked = model.relationships.length + adding.length;

  const apply = (): void => {
    if (adding.length) {
      update((p) => {
        for (const l of adding)
          p.model.relationships.push({
            id: newId('r'),
            fromTable: l.fromTable,
            fromColumn: l.fromColumn,
            toTable: l.toTable,
            toColumn: l.toColumn,
            cardinality: l.cardinality
          });
      });
      clearQueryCache();
      toast('info', `Added ${adding.length === 1 ? 'a link' : `${adding.length} links`} between your tables.`);
    }
    onClose();
    onExplore?.(budget);
  };

  const toggle = (l: FoundLink, on: boolean): void =>
    setChosen((s) => {
      const next = new Set(s);
      if (on) next.add(linkKey(l));
      else next.delete(linkKey(l));
      return next;
    });

  return (
    <Modal
      title={onExplore ? 'Auto-explore' : 'Find links in your data'}
      onClose={onClose}
      wide
      footer={
        <>
          {onExplore && found && (
            <label className="auto-budget">
              Explore up to{' '}
              <select value={budget} onChange={(e) => setBudget(Number(e.target.value))} aria-label="Records to explore" data-testid="auto-budget">
                {AUTO_BUDGETS.map((b) => (
                  <option key={b} value={b}>
                    {n(b)}
                  </option>
                ))}
              </select>{' '}
              records
            </label>
          )}
          <span className="grow" />
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={apply}
            disabled={!found || (!onExplore && !adding.length) || (!!onExplore && linked === 0)}
            data-testid="auto-apply"
          >
            {onExplore
              ? adding.length
                ? `Add ${adding.length === 1 ? 'link' : `${adding.length} links`} and explore`
                : 'Explore'
              : `Add ${adding.length === 1 ? 'link' : `${adding.length} links`}`}
          </button>
        </>
      }
    >
      {error ? (
        <p className="error-text">{error}</p>
      ) : !found ? (
        <div className="auto-busy" data-testid="auto-busy">
          <span className="spinner" /> Reading {n(model.tables.reduce((s, t) => s + t.rowCount, 0))} rows in {model.tables.length} tables to find what links
          them…
        </div>
      ) : (
        <div className="auto-body" data-testid="auto-explore">
          <p className="muted" data-testid="auto-summary">
            Read {n(found.rows)} rows in {found.tables} tables and compared {n(found.compared)} pairs of columns in {(found.elapsedMs / 1000).toFixed(1)} s.{' '}
            {found.links.length
              ? `Found ${found.links.length === 1 ? 'one link' : `${found.links.length} links`}${fresh.length < found.links.length ? `, ${found.links.length - fresh.length} already in your model` : ''}.`
              : 'Found no links: no column’s values are found in another table’s unique column.'}
          </p>
          {found.links.length > 0 && (
            <div className="auto-grid">
              <SchemaMap model={model} links={found.links} chosen={chosen} />
              <ul className="auto-links">
                {found.links.map((l) => (
                  <li key={linkKey(l)} className={`auto-link ${l.confidence}`} data-testid="auto-link">
                    <label>
                      <input
                        type="checkbox"
                        checked={l.existing || chosen.has(linkKey(l))}
                        disabled={l.existing}
                        onChange={(e) => toggle(l, e.target.checked)}
                      />
                      <span className="grow">
                        <b>
                          {name(l.fromTable)}.{l.fromColumn}
                        </b>{' '}
                        →{' '}
                        <b>
                          {name(l.toTable)}.{l.toColumn}
                        </b>
                      </span>
                      <span className={`auto-level ${l.existing ? 'existing' : l.confidence}`}>{l.existing ? 'In model' : LEVEL[l.confidence]}</span>
                    </label>
                    <p className="faint">{l.reasons.join('; ')}.</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {fresh.some((l) => l.confidence === 'low') && <p className="faint">Unsure links are not ticked: their values could belong to more than one table.</p>}
        </div>
      )}
    </Modal>
  );
}

/** The tables in a ring, sized by rows, with the links found between them. */
function SchemaMap({
  model,
  links,
  chosen
}: {
  model: { tables: { id: string; name: string; rowCount: number }[] };
  links: FoundLink[];
  chosen: Set<string>;
}): React.JSX.Element {
  const W = 340;
  const H = 300;
  const pos = useMemo(() => {
    const ts = model.tables;
    const r = ts.length > 1 ? 112 : 0;
    const max = Math.max(1, ...ts.map((t) => t.rowCount));
    return new Map(
      ts.map((t, i) => {
        const a = (i / ts.length) * 2 * Math.PI - Math.PI / 2;
        return [t.id, { x: W / 2 + r * Math.cos(a), y: H / 2 + r * Math.sin(a), r: 6 + 12 * Math.sqrt(t.rowCount / max), t }];
      })
    );
  }, [model.tables]);
  return (
    <svg className="schema-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Map of the tables and the links between them" data-testid="schema-map">
      {links.map((l) => {
        const a = pos.get(l.fromTable);
        const b = pos.get(l.toTable);
        if (!a || !b) return null;
        const on = l.existing || chosen.has(linkKey(l));
        const cls = `map-link${on ? ' on' : ''}${l.existing ? ' existing' : ''}`;
        if (a === b) return <circle key={linkKey(l)} className={cls} cx={a.x} cy={a.y - a.r - 7} r={8} fill="none" />;
        return <line key={linkKey(l)} className={cls} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
      })}
      {[...pos.values()].map(({ x, y, r, t }) => (
        <g key={t.id}>
          <circle className="map-table" cx={x} cy={y} r={r} />
          <text x={x} y={y + r + 12} textAnchor="middle" className="map-label">
            {t.name}
          </text>
          <text x={x} y={y + r + 23} textAnchor="middle" className="map-rows">
            {n(t.rowCount)} rows
          </text>
        </g>
      ))}
    </svg>
  );
}
