import {ChevronDown, ChevronUp} from 'lucide-react';
import {formatElevation, formatSpeed, speedUnitLabel} from '../services/gpsFilter';
import type {GpsPointRecord, SpeedUnit} from '../types/tracking';

interface GpsPointsInspectorSectionProps {
  points: GpsPointRecord[];
  speedUnit: SpeedUnit;
  expanded: boolean;
  onToggle: () => void;
}

export function GpsPointsInspectorSection({
  points,
  speedUnit,
  expanded,
  onToggle,
}: GpsPointsInspectorSectionProps) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center justify-between text-sm font-bold text-slate-900"
      >
        <span>GPS Points Data ({points.length} stored fixes)</span>
        {expanded ? (
          <ChevronUp className="w-4 h-4 text-slate-500" />
        ) : (
          <ChevronDown className="w-4 h-4 text-slate-500" />
        )}
      </button>

      {expanded && (
        <div className="mt-3 overflow-x-auto max-h-72 border-t border-slate-100 pt-2">
          <table className="w-full text-left text-xs font-mono tabular-nums">
            <thead className="text-slate-500 border-b border-slate-200">
              <tr>
                <th className="py-1.5 pr-3">#</th>
                <th className="py-1.5 pr-3">Time</th>
                <th className="py-1.5 pr-3">Coordinates</th>
                <th className="py-1.5 pr-3">Acc</th>
                <th className="py-1.5 pr-3">Elev</th>
                <th className="py-1.5">Speed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              {points.slice(0, 250).map((pt, idx) => (
                <tr key={pt.id}>
                  <td className="py-1 pr-3 text-slate-400">{idx + 1}</td>
                  <td className="py-1 pr-3">
                    {new Date(pt.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="py-1 pr-3">
                    {pt.latitude.toFixed(5)}, {pt.longitude.toFixed(5)}
                  </td>
                  <td className="py-1 pr-3">±{Math.round(pt.accuracy)}m</td>
                  <td className="py-1 pr-3">
                    {pt.altitude !== null ? formatElevation(pt.altitude, speedUnit) : '—'}
                  </td>
                  <td className="py-1">
                    {pt.speed !== null
                      ? `${formatSpeed(pt.speed, speedUnit)} ${speedUnitLabel(speedUnit)}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
