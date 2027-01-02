import {Trophy} from 'lucide-react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {
  computeRelativeEffort,
  formatCompactDuration,
  formatSpeedAsPace,
  type MatchedTripEntry,
} from '../services/stravaAnalytics';
import type {SpeedUnit, TrackingSession} from '../types/tracking';

interface MatchedTripsSectionProps {
  session: TrackingSession;
  matchedTrips: MatchedTripEntry[];
  speedUnit: SpeedUnit;
  isPaceSport: boolean;
  relativeEffortScore: number | null;
  maxHeartRateBpm?: number;
  compareTripId: string | null;
  setCompareTripId: (id: string | null) => void;
  onSelectSession?: (id: string) => void;
}

export function MatchedTripsSection({
  session,
  matchedTrips,
  speedUnit,
  isPaceSport,
  relativeEffortScore,
  maxHeartRateBpm,
  compareTripId,
  setCompareTripId,
  onSelectSession,
}: MatchedTripsSectionProps) {
  if (matchedTrips.length < 2) return null;

  const other = compareTripId
    ? matchedTrips.find((m) => m.session.id === compareTripId)?.session
    : null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
      <div>
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <Trophy className="w-4 h-4 text-amber-500" />
          Matched Activities ({matchedTrips.length})
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Same sport, similar start location and distance across your saved trips.
        </p>
      </div>
      <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden text-xs">
        {matchedTrips.slice(0, 8).map((m) => {
          const isCurrent = m.session.id === session.id;
          const isComparing = compareTripId === m.session.id;
          return (
            <div
              key={m.session.id}
              className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                isCurrent ? 'bg-amber-50/70' : isComparing ? 'bg-sky-50/70' : 'hover:bg-slate-50'
              }`}
            >
              <button
                type="button"
                disabled={!onSelectSession || isCurrent}
                onClick={() => onSelectSession?.(m.session.id)}
                className="flex items-center gap-2 min-w-0 text-left flex-1"
              >
                <span
                  className={`font-mono font-bold w-6 shrink-0 ${
                    m.isPr ? 'text-amber-600' : 'text-slate-500'
                  }`}
                >
                  {m.isPr ? 'PR' : `#${m.rank}`}
                </span>
                <span className="font-semibold text-slate-900 truncate">
                  {m.session.title}
                  {isCurrent ? ' (this trip)' : ''}
                </span>
                <span className="text-[10px] font-mono text-slate-400 shrink-0">
                  {new Date(m.session.startTime).toLocaleDateString()}
                </span>
              </button>
              <div className="flex items-center gap-2.5 font-mono tabular-nums shrink-0">
                <span className="text-slate-500">
                  {formatDistance(m.session.totalDistanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
                </span>
                <span className="font-bold text-slate-900">
                  {formatCompactDuration(m.session.totalDurationSec)}
                </span>
                {!m.isPr && (
                  <span className="text-[10px] text-rose-600">
                    +{formatCompactDuration(m.deltaFromPrSec)}
                  </span>
                )}
                {!isCurrent && (
                  <button
                    type="button"
                    onClick={() => setCompareTripId(isComparing ? null : m.session.id)}
                    className={`font-sans text-[11px] font-semibold px-2 py-0.5 rounded border ${
                      isComparing
                        ? 'bg-sky-600 text-white border-sky-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {isComparing ? 'Hide' : 'Compare'}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {other && (() => {
        const curMoving = session.movingDurationSec ?? session.totalDurationSec;
        const othMoving = other.movingDurationSec ?? other.totalDurationSec;
        const othEffort = computeRelativeEffort(other, [], maxHeartRateBpm)?.score ?? null;
        const rows: Array<{
          label: string;
          cur: string;
          oth: string;
          delta: string;
          better?: boolean;
        }> = [
          {
            label: 'Distance',
            cur: `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
            oth: `${formatDistance(other.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
            delta: `${session.totalDistanceM >= other.totalDistanceM ? '+' : '-'}${formatDistance(Math.abs(session.totalDistanceM - other.totalDistanceM), speedUnit)} ${distanceUnitLabel(speedUnit)}`,
          },
          {
            label: 'Moving Time',
            cur: formatCompactDuration(curMoving),
            oth: formatCompactDuration(othMoving),
            delta: `${curMoving <= othMoving ? '-' : '+'}${formatCompactDuration(Math.abs(curMoving - othMoving))}`,
            better: curMoving < othMoving,
          },
          {
            label: isPaceSport ? 'Avg Pace' : 'Avg Speed',
            cur: isPaceSport
              ? formatSpeedAsPace(session.averageSpeedMps, speedUnit)
              : `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
            oth: isPaceSport
              ? formatSpeedAsPace(other.averageSpeedMps, speedUnit)
              : `${formatSpeed(other.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
            delta: `${session.averageSpeedMps >= other.averageSpeedMps ? '+' : '-'}${formatSpeed(Math.abs(session.averageSpeedMps - other.averageSpeedMps), speedUnit)} ${speedUnitLabel(speedUnit)}`,
            better: session.averageSpeedMps > other.averageSpeedMps,
          },
          {
            label: 'Elev Gain',
            cur: `+${formatElevation(session.elevationGainM, speedUnit)}`,
            oth: `+${formatElevation(other.elevationGainM, speedUnit)}`,
            delta: `${session.elevationGainM >= other.elevationGainM ? '+' : '-'}${formatElevation(Math.abs(session.elevationGainM - other.elevationGainM), speedUnit)}`,
          },
          ...(session.avgHeartRateBpm || other.avgHeartRateBpm
            ? [
                {
                  label: 'Avg HR',
                  cur: session.avgHeartRateBpm ? `${session.avgHeartRateBpm} bpm` : '—',
                  oth: other.avgHeartRateBpm ? `${other.avgHeartRateBpm} bpm` : '—',
                  delta:
                    session.avgHeartRateBpm && other.avgHeartRateBpm
                      ? `${session.avgHeartRateBpm - other.avgHeartRateBpm >= 0 ? '+' : ''}${session.avgHeartRateBpm - other.avgHeartRateBpm} bpm`
                      : '—',
                },
              ]
            : []),
          ...(session.avgPowerWatts || other.avgPowerWatts
            ? [
                {
                  label: 'Avg Power',
                  cur: session.avgPowerWatts ? `${session.avgPowerWatts} W` : '—',
                  oth: other.avgPowerWatts ? `${other.avgPowerWatts} W` : '—',
                  delta:
                    session.avgPowerWatts && other.avgPowerWatts
                      ? `${session.avgPowerWatts - other.avgPowerWatts >= 0 ? '+' : ''}${session.avgPowerWatts - other.avgPowerWatts} W`
                      : '—',
                },
              ]
            : []),
          ...(relativeEffortScore != null || othEffort != null
            ? [
                {
                  label: 'Rel. Effort',
                  cur: relativeEffortScore != null ? String(relativeEffortScore) : '—',
                  oth: othEffort != null ? String(othEffort) : '—',
                  delta:
                    relativeEffortScore != null && othEffort != null
                      ? `${relativeEffortScore - othEffort >= 0 ? '+' : ''}${relativeEffortScore - othEffort}`
                      : '—',
                },
              ]
            : []),
        ];
        return (
          <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900">
                Side-by-Side: This Trip vs. {other.title} ({new Date(other.startTime).toLocaleDateString()})
              </span>
              <button
                type="button"
                onClick={() => setCompareTripId(null)}
                className="text-[11px] font-semibold text-slate-600 hover:text-slate-900"
              >
                Close
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono tabular-nums">
                <thead>
                  <tr className="text-[10px] uppercase text-slate-500 border-b border-sky-200/70">
                    <th className="py-1 font-sans">Metric</th>
                    <th className="py-1 text-right">This Trip</th>
                    <th className="py-1 text-right">Matched</th>
                    <th className="py-1 text-right">Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sky-100">
                  {rows.map((r) => (
                    <tr key={r.label}>
                      <td className="py-1 font-sans font-semibold text-slate-700">{r.label}</td>
                      <td className="py-1 text-right text-slate-900 font-bold">{r.cur}</td>
                      <td className="py-1 text-right text-slate-600">{r.oth}</td>
                      <td
                        className={`py-1 text-right font-semibold ${
                          r.better === true
                            ? 'text-emerald-700'
                            : r.better === false
                              ? 'text-rose-600'
                              : 'text-slate-600'
                        }`}
                      >
                        {r.delta}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
    </section>
  );
}
