import {useState} from 'react';
import {
  distanceUnitLabel,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import type {SpeedUnit} from '../types/tracking';

export interface SpeedSample {
  distanceM: number;
  speedMps: number;
  timestamp: number;
  lat: number;
  lng: number;
  heartRateBpm?: number;
}

interface SpeedProfileChartProps {
  samples: SpeedSample[];
  speedUnit: SpeedUnit;
  height?: number;
  onHoverSample?: (sample: SpeedSample | null) => void;
}

export function SpeedProfileChart({
  samples,
  speedUnit,
  height = 180,
  onHoverSample,
}: SpeedProfileChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!samples || samples.length < 2) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-500"
        style={{height}}
      >
        Speed profile requires at least 2 GPS points.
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

  const unitDist = distanceUnitLabel(speedUnit);
  const unitSpeed = speedUnitLabel(speedUnit);
  const toDisplayDist = (m: number) => (speedUnit === 'mph' ? m / 1609.344 : m / 1000);

  const speeds = samples.map((s) => s.speedMps);
  const maxSpeedMps = Math.max(...speeds, 2);
  const maxDistM = Math.max(samples[samples.length - 1].distanceM, 50);

  const points = samples.map((s, idx) => {
    const x =
      padL +
      ((s.distanceM / maxDistM) || idx / Math.max(1, samples.length - 1)) * innerW;
    const normY = s.speedMps / maxSpeedMps;
    const y = padT + innerH - normY * innerH;
    return {x, y, sample: s};
  });

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(
    padT + innerH
  ).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  const peakPt = points.reduce(
    (best, cur) => (cur.sample.speedMps > best.sample.speedMps ? cur : best),
    points[0]
  );

  const activePt = hoverIdx !== null ? points[hoverIdx] : null;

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
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible touch-pan-y"
        onMouseLeave={() => {
          setHoverIdx(null);
          onHoverSample?.(null);
        }}
        onMouseMove={(e) => scrubAtClientX(e.clientX, e.currentTarget)}
        onTouchStart={(e) => {
          if (e.touches[0]) scrubAtClientX(e.touches[0].clientX, e.currentTarget);
        }}
        onTouchMove={(e) => {
          if (e.touches[0]) scrubAtClientX(e.touches[0].clientX, e.currentTarget);
        }}
        onTouchEnd={() => {
          setHoverIdx(null);
          onHoverSample?.(null);
        }}
      >
        <defs>
          <linearGradient id="speedAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0284C7" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#0284C7" stopOpacity="0.03" />
          </linearGradient>
        </defs>

        {[
          {val: maxSpeedMps, y: padT},
          {val: maxSpeedMps / 2, y: padT + innerH / 2},
          {val: 0, y: padT + innerH},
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
              {formatSpeed(tick.val, speedUnit)}
            </text>
          </g>
        ))}

        <path d={areaPath} fill="url(#speedAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="#0284C7"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        <circle cx={peakPt.x} cy={peakPt.y} r="3.5" fill="#0F172A" />
        <text
          x={Math.min(width - 70, Math.max(padL + 10, peakPt.x))}
          y={Math.max(11, peakPt.y - 7)}
          textAnchor="middle"
          className="fill-slate-700 text-[10px] font-mono font-semibold"
        >
          Max {formatSpeed(peakPt.sample.speedMps, speedUnit)} {unitSpeed}
        </text>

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
              fill="#0284C7"
              stroke="#FFFFFF"
              strokeWidth="2"
            />
          </g>
        )}

        {[0, 0.25, 0.5, 0.75, 1].map((frac, idx) => (
          <text
            key={idx}
            x={padL + frac * innerW}
            y={height - 6}
            textAnchor={idx === 0 ? 'start' : idx === 4 ? 'end' : 'middle'}
            className="fill-slate-400 text-[10px] font-mono"
          >
            {toDisplayDist(maxDistM * frac).toFixed(1)} {unitDist}
          </text>
        ))}
      </svg>

      {activePt && (
        <div className="mt-1 flex items-center justify-between text-xs text-slate-600 font-mono tabular-nums px-1">
          <span>
            {toDisplayDist(activePt.sample.distanceM).toFixed(2)} {unitDist} ·{' '}
            {new Date(activePt.sample.timestamp).toLocaleTimeString()}
          </span>
          <span>
            {formatSpeed(activePt.sample.speedMps, speedUnit)} {unitSpeed}
            {activePt.sample.heartRateBpm != null
              ? ` · ${activePt.sample.heartRateBpm} bpm`
              : ''}
          </span>
        </div>
      )}
    </div>
  );
}
