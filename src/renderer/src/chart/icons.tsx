import type { ChartType } from '@shared/types';

const s = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function ChartIcon({ type }: { type: ChartType }): React.JSX.Element {
  switch (type) {
    case 'bar':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M4 18V9M10 18V4M16 18V11M22 18V7" strokeWidth={3} />
        </svg>
      );
    case 'stackedBar':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M6 18v-6M13 18v-8M20 18v-5" strokeWidth={4} />
          <path {...s} d="M6 12V6M13 10V3M20 13V8" strokeWidth={4} opacity={0.45} />
        </svg>
      );
    case 'line':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M2 16l6-6 5 3 6-9 5 4" />
        </svg>
      );
    case 'area':
      return (
        <svg viewBox="0 0 26 20">
          <path d="M2 18V14l6-6 5 3 6-8 5 4v11z" fill="currentColor" opacity={0.35} />
          <path {...s} d="M2 14l6-6 5 3 6-8 5 4" />
        </svg>
      );
    case 'scatter':
      return (
        <svg viewBox="0 0 26 20">
          {[
            [5, 14],
            [9, 9],
            [13, 12],
            [16, 6],
            [20, 8],
            [22, 3]
          ].map(([x, y]) => (
            <circle key={`${x}${y}`} cx={x} cy={y} r={1.8} fill="currentColor" />
          ))}
        </svg>
      );
    case 'pie':
      return (
        <svg viewBox="0 0 26 20">
          <circle {...s} cx={13} cy={10} r={8} />
          <path {...s} d="M13 10V2M13 10l7 4" />
        </svg>
      );
    case 'donut':
      return (
        <svg viewBox="0 0 26 20">
          <circle {...s} cx={13} cy={10} r={8} strokeWidth={4} opacity={0.45} />
          <path {...s} d="M13 2a8 8 0 0 1 7 12" strokeWidth={4} />
        </svg>
      );
    case 'heatmap':
      return (
        <svg viewBox="0 0 26 20">
          {[0, 1, 2].flatMap((r) =>
            [0, 1, 2, 3].map((c) => (
              <rect key={`${r}${c}`} x={3 + c * 5.2} y={2 + r * 5.5} width={4.6} height={4.9} fill="currentColor" opacity={0.2 + ((r * 4 + c) % 5) * 0.18} />
            ))
          )}
        </svg>
      );
    case 'table':
      return (
        <svg viewBox="0 0 26 20">
          <rect {...s} x={3} y={3} width={20} height={14} rx={1} />
          <path {...s} d="M3 8h20M3 12.5h20M11 3v14" />
        </svg>
      );
    case 'pivot':
      return (
        <svg viewBox="0 0 26 20">
          <rect {...s} x={3} y={3} width={20} height={14} rx={1} />
          <path {...s} d="M3 7.5h20M9 3v14M15 7.5v9.5" />
        </svg>
      );
    case 'kpi':
      return (
        <svg viewBox="0 0 26 20">
          <text x={13} y={14} textAnchor="middle" fontSize={11} fontWeight={700} fill="currentColor">
            42
          </text>
        </svg>
      );
    case 'percentBar':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M6 18v-9M13 18v-5M20 18v-11" strokeWidth={4} />
          <path {...s} d="M6 9V2M13 13V2M20 7V2" strokeWidth={4} opacity={0.45} />
        </svg>
      );
    case 'combo':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M5 18v-6M11 18v-9M17 18v-5M23 18v-8" strokeWidth={3} opacity={0.5} />
          <path {...s} d="M3 9l6-5 6 4 8-6" />
        </svg>
      );
    case 'lollipop':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M3 4h12M3 10h18M3 16h8" strokeWidth={1.2} />
          <circle cx={15} cy={4} r={2.4} fill="currentColor" />
          <circle cx={21} cy={10} r={2.4} fill="currentColor" />
          <circle cx={11} cy={16} r={2.4} fill="currentColor" />
        </svg>
      );
    case 'waterfall':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M4 18v-8M10 10V5M16 5v5M22 18V8" strokeWidth={4} />
          <path {...s} d="M16 5v5" strokeWidth={4} opacity={0.45} />
        </svg>
      );
    case 'bump':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M2 4c5 0 6 12 11 12s6-6 11-6" />
          <path {...s} d="M2 16c5 0 6-12 11-12s6 6 11 6" opacity={0.5} />
        </svg>
      );
    case 'stream':
      return (
        <svg viewBox="0 0 26 20">
          <path d="M2 9c5-4 8 2 12-1s6-4 10-2v6c-4-1-6 3-10 3S6 11 2 13z" fill="currentColor" opacity={0.35} />
          <path d="M2 7c5-4 8 1 12-2s6-3 10-2v3c-4-2-6 2-10 2S7 5 2 9z" fill="currentColor" opacity={0.75} />
        </svg>
      );
    case 'race':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M3 4h18M3 10h13M3 16h8" strokeWidth={3.4} />
          <path {...s} d="M23 15l2 1.5-2 1.5" strokeWidth={1.3} />
        </svg>
      );
    case 'calendar':
      return (
        <svg viewBox="0 0 26 20">
          {[0, 1, 2].flatMap((r) =>
            [0, 1, 2, 3, 4, 5].map((c) => (
              <rect
                key={`${r}${c}`}
                x={2 + c * 3.8}
                y={4 + r * 4.2}
                width={3.1}
                height={3.5}
                rx={0.5}
                fill="currentColor"
                opacity={0.15 + ((r * 5 + c * 3) % 7) * 0.12}
              />
            ))
          )}
        </svg>
      );
    case 'treemap':
      return (
        <svg viewBox="0 0 26 20">
          <rect x={2} y={2} width={13} height={16} fill="currentColor" opacity={0.75} />
          <rect x={16} y={2} width={8} height={9} fill="currentColor" opacity={0.45} />
          <rect x={16} y={12} width={8} height={6} fill="currentColor" opacity={0.25} />
        </svg>
      );
    case 'sunburst':
      return (
        <svg viewBox="0 0 26 20">
          <circle cx={13} cy={10} r={3.5} fill="currentColor" opacity={0.8} />
          <circle {...s} cx={13} cy={10} r={6.5} strokeWidth={3.2} opacity={0.45} />
          <path {...s} d="M13 3.5a6.5 6.5 0 0 1 6.2 4.5" strokeWidth={3.2} />
        </svg>
      );
    case 'sankey':
      return (
        <svg viewBox="0 0 26 20">
          <path d="M4 2h2v8H4zM20 2h2v5h-2zM20 9h2v9h-2zM4 12h2v6H4z" fill="currentColor" />
          <path d="M6 2c8 0 6 0 14 0v5C12 7 14 10 6 10z" fill="currentColor" opacity={0.3} />
          <path d="M6 12c8 0 6-3 14-3v9c-8 0-6 0-14 0z" fill="currentColor" opacity={0.3} />
        </svg>
      );
    case 'funnel':
      return (
        <svg viewBox="0 0 26 20">
          <path d="M2 2h22l-3 5H5zM6 8h14l-2.5 5h-9zM10 14h6l-1.5 4h-3z" fill="currentColor" opacity={0.6} />
        </svg>
      );
    case 'radar':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M13 1l8.5 6.2-3.3 10H7.8L4.5 7.2z" strokeWidth={1} opacity={0.5} />
          <path d="M13 4l6 4-3 7h-5l-4-6z" fill="currentColor" opacity={0.45} />
        </svg>
      );
    case 'radialBar':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M13 2a8 8 0 1 1-8 8" strokeWidth={2.4} />
          <path {...s} d="M13 6a4 4 0 1 1-4 4" strokeWidth={2.4} opacity={0.55} />
        </svg>
      );
    case 'gauge':
      return (
        <svg viewBox="0 0 26 20">
          <path {...s} d="M4 17a9 9 0 1 1 18 0" strokeWidth={3} opacity={0.3} />
          <path {...s} d="M4 17a9 9 0 0 1 12-8.5" strokeWidth={3} />
        </svg>
      );
  }
}
