import {useState} from 'react';
import type {ElevationSample} from '../types/cycling';
import type {SpeedUnit} from '../types/tracking';

interface ElevationProfileChartProps {
  samples: ElevationSample[];
  speedUnit?: SpeedUnit;
  height?: number;
  highlightProgress?: number; // 0..1 optional live progress marker
  onHoverSample?: (sample: ElevationSample | null) => void;
}

export function ElevationProfileChart({
  samples,
  speedUnit = 'mph',
  height = 160,
  highlightProgress,
  onHoverSample,
}: ElevationProfileChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const elevUnit = speedUnit === 'mph' ? 'ft' : 'm';
  const distUnit = speedUnit === 'mph' ? 'mi' : 'km';

  if (!samples || samples.length < 2) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-500"
        style={{height}}
      >
        Elevation samples will appear once route or GPS points load.
      </div>
    );
  }

  const width = 680;
  const padL = 44;
  const padR = 14;
  const padT = 18;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const minElev = Math.min(...samples.map((s) => s.elevationFt));
  const maxElev = Math.max(...samples.map((s) => s.elevationFt), minElev + 50);
  const maxDist = Math.max(
    samples[samples.length - 1].distanceMi,
    0.1
  );

  const hrSamples = samples
    .map((s) => s.heartRateBpm)
    .filter((v): v is number => v !== undefined);
  const hasHeartRate = hrSamples.length >= 2;
  const minHr = hasHeartRate ? Math.max(40, Math.min(...hrSamples) - 8) : 60;
  const maxHr = hasHeartRate ? Math.max(...hrSamples, minHr + 25) : 180;

  const points = samples.map((s, idx) => {
    const x =
      padL +
      ((s.distanceMi / maxDist) || idx / Math.max(1, samples.length - 1)) *
        innerW;
    const normY = (s.elevationFt - minElev) / (maxElev - minElev);
    const y = padT + innerH - normY * innerH;
    const hrY =
      hasHeartRate && s.heartRateBpm !== undefined
        ? padT +
          innerH -
          ((s.heartRateBpm - minHr) / (maxHr - minHr)) * innerH
        : null;
    return {x, y, hrY, sample: s};
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(
    padT + innerH
  ).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  let hrLinePath = '';
  if (hasHeartRate) {
    let started = false;
    hrLinePath = points
      .filter((p): p is typeof p & {hrY: number} => p.hrY !== null)
      .map((p) => {
        const cmd = started ? 'L' : 'M';
        started = true;
        return `${cmd} ${p.x.toFixed(1)} ${p.hrY.toFixed(1)}`;
      })
      .join(' ');
  }

  const peakPt = points.reduce(
    (best, cur) => (cur.sample.elevationFt > best.sample.elevationFt ? cur : best),
    points[0]
  );

  const activePt =
    hoverIdx !== null
      ? points[hoverIdx]
      : highlightProgress !== undefined
        ? points[
            Math.min(
              points.length - 1,
              Math.max(0, Math.round(highlightProgress * (points.length - 1)))
            )
          ]
        : null;

  const midElev = Math.round((minElev + maxElev) / 2);

  const scrubAtClientX = (clientX: number, svgEl: SVGSVGElement) => {
    const rect = svgEl.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * width;
    const clampedX = Math.max(padL, Math.min(width - padR, relX));
    let nearest = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = Math.abs(points[i].x - clampedX);
      if (d < bestDist) {
        bestDist = d;
        nearest = i;
      }
    }
    setHoverIdx(nearest);
    onHoverSample?.(points[nearest].sample);
  };

  return (
    <div className="relative w-full select-none">
      {hasHeartRate && (
        <div className="mb-1 flex items-center justify-end gap-4 text-[11px] font-medium text-slate-600 px-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-amber-600 inline-block" />
            Elevation ({elevUnit})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-rose-600 inline-block" />
            Heart Rate ({Math.round(minHr + 8)}–{Math.round(maxHr)} bpm)
          </span>
        </div>
      )}

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible touch-pan-y"
        onMouseLeave={() => {
          setHoverIdx(null);
          onHoverSample?.(null);
        }}
        onMouseMove={(e) => scrubAtClientX(e.clientX, e.currentTarget)}
        onTouchStart={(e) => {
          if (e.touches[0]) {
            scrubAtClientX(e.touches[0].clientX, e.currentTarget);
          }
        }}
        onTouchMove={(e) => {
          if (e.touches[0]) {
            scrubAtClientX(e.touches[0].clientX, e.currentTarget);
          }
        }}
        onTouchEnd={() => {
          setHoverIdx(null);
          onHoverSample?.(null);
        }}
      >
        <defs>
          <linearGradient id="elevAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#D97706" stopOpacity="0.30" />
            <stop offset="100%" stopColor="#D97706" stopOpacity="0.03" />
          </linearGradient>
        </defs>

        {/* Horizontal elevation gridlines */}
        {[
          {val: maxElev, y: padT},
          {val: midElev, y: padT + innerH / 2},
          {val: minElev, y: padT + innerH},
        ].map((tick, idx) => (
          <g key={idx}>
            <line
              x1={padL}
              y1={tick.y}
              x2={width - padR}
              y2={tick.y}
              stroke="#E2E8F0"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            <text
              x={padL - 6}
              y={tick.y + 3}
              textAnchor="end"
              className="fill-slate-400 text-[10px] font-mono"
            >
              {Math.round(tick.val)}
              {elevUnit}
            </text>
          </g>
        ))}

        {/* Area & line */}
        <path d={areaPath} fill="url(#elevAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="#D97706"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Heart Rate overlay curve */}
        {hrLinePath && (
          <path
            d={hrLinePath}
            fill="none"
            stroke="#E11D48"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity="0.9"
          />
        )}

        {/* Peak callout */}
        <circle cx={peakPt.x} cy={peakPt.y} r="3.5" fill="#0F172A" />
        <text
          x={Math.min(width - 70, Math.max(padL + 10, peakPt.x))}
          y={Math.max(11, peakPt.y - 7)}
          textAnchor="middle"
          className="fill-slate-700 text-[10px] font-mono font-semibold"
        >
          Peak {peakPt.sample.elevationFt.toLocaleString()} {elevUnit}
        </text>

        {/* Interactive scrubber */}
        {activePt && (
          <g>
            <line
              x1={activePt.x}
              y1={padT}
              x2={activePt.x}
              y2={padT + innerH}
              stroke="#0F172A"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <circle
              cx={activePt.x}
              cy={activePt.y}
              r="5"
              fill="#EA580C"
              stroke="#FFFFFF"
              strokeWidth="2"
            />
            {activePt.hrY !== null && (
              <circle
                cx={activePt.x}
                cy={activePt.hrY}
                r="4.5"
                fill="#E11D48"
                stroke="#FFFFFF"
                strokeWidth="2"
              />
            )}
          </g>
        )}

        {/* Distance X-axis labels */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => (
          <text
            key={idx}
            x={padL + frac * innerW}
            y={height - 6}
            textAnchor={idx === 0 ? 'start' : idx === 4 ? 'end' : 'middle'}
            className="fill-slate-400 text-[10px] font-mono"
          >
            {(maxDist * frac).toFixed(1)} {distUnit}
          </text>
        ))}
      </svg>

      {activePt && (
        <div className="mt-1 flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums px-1">
          <span>
            {activePt.sample.distanceMi.toFixed(1)} {distUnit}
          </span>
          <span>
            {activePt.sample.elevationFt.toLocaleString()} {elevUnit}
            {activePt.sample.gradePct !== undefined
              ? ` · ${activePt.sample.gradePct > 0 ? '+' : ''}${activePt.sample.gradePct}% grade`
              : ''}
            {activePt.sample.heartRateBpm !== undefined
              ? ` · ${activePt.sample.heartRateBpm} bpm`
              : ''}
          </span>
        </div>
      )}
    </div>
  );
}
