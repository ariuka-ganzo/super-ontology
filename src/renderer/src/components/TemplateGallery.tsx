// The chart gallery: every chart type grouped by purpose, with what it needs and whether the
// view's fields fit it. See docs/TEMPLATES.md.
import { useState } from 'react';
import { CHART_GROUPS, CHART_INFO, chartFits, type ChartGroup, type ViewShape } from '@shared/recommend/recommend';
import { CHART_TYPES, type ChartType } from '@shared/types';
import { ChartIcon } from '../chart/icons';
import { Modal } from './Modal';

export function TemplateGallery({
  shape,
  current,
  onPick,
  onClose
}: {
  shape: ViewShape;
  current: ChartType;
  onPick: (type: ChartType) => void;
  onClose: () => void;
}): React.JSX.Element {
  const [group, setGroup] = useState<ChartGroup | 'All' | 'Templates'>('Templates');
  const [onlyFit, setOnlyFit] = useState(false);
  const shown = CHART_TYPES.filter(
    (t) => (group === 'All' || (group === 'Templates' ? CHART_INFO[t].template : CHART_INFO[t].group === group)) && (!onlyFit || chartFits(t, shape))
  );
  const empty = shape.dims.length + shape.measures === 0;
  return (
    <Modal title="Chart templates" onClose={onClose} wide>
      <div className="gallery" data-testid="template-gallery">
        <nav className="gallery-groups" aria-label="Chart purpose">
          {(['Templates', 'All', ...CHART_GROUPS] as const).map((g) => (
            <button key={g} className={`ghost${g === group ? ' active' : ''}`} onClick={() => setGroup(g)} data-testid={`gallery-group-${g}`}>
              {g === 'Templates' ? 'New templates' : g}
            </button>
          ))}
          <label className="row gallery-fit">
            <input type="checkbox" checked={onlyFit} onChange={(e) => setOnlyFit(e.target.checked)} disabled={empty} />
            Fits my fields
          </label>
        </nav>
        <div className="gallery-grid">
          {shown.map((t) => {
            const info = CHART_INFO[t];
            const fits = chartFits(t, shape);
            return (
              <button
                key={t}
                className={`gallery-card${t === current ? ' active' : ''}${fits || empty ? '' : ' unfit'}`}
                onClick={() => {
                  onPick(t);
                  onClose();
                }}
                data-testid={`template-${t}`}
              >
                <span className="gallery-icon">
                  <ChartIcon type={t} />
                </span>
                <b>{info.label}</b>
                <span className="gallery-desc">{info.description}</span>
                <span className={`gallery-needs${!empty && fits ? ' fits' : ''}`}>{!empty && fits ? '✓ Fits your fields' : `Needs ${info.needs}`}</span>
              </button>
            );
          })}
          {!shown.length && <div className="empty">No chart of this kind fits the fields in this view.</div>}
        </div>
      </div>
    </Modal>
  );
}
