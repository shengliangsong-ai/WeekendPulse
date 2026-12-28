import {
  Compass,
  Download,
  LocateFixed,
  RotateCcw,
  Share2,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  haversineMeters,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {loadStoredOfflineMapFeatures} from '../services/offlineMapPackService';
import {shareFileBlob} from '../services/shareHelper';
import {generateTripUuid} from '../services/tripId';
import {
  buildCourseFromWaypoints,
  buildTurnCueCourseGpxXml,
  downloadTextFile,
  saveActiveCourse,
} from '../services/stravaAnalytics';
import type {
  GpsPointRecord,
  OfflineGeoFeature,
  SpeedUnit,
  TrackingSession,
} from '../types/tracking';

interface RouteSketcherProps {
  sessions: TrackingSession[];
  speedUnit: SpeedUnit;
  onFollowCourse?: () => void;
}

const SVG_W = 640;
const SVG_H = 340;
const DEFAULT_CENTER = {lat: 37.79, lng: -122.45};

export function RouteSketcher({sessions, speedUnit, onFollowCourse}: RouteSketcherProps) {
  const [center, setCenter] = useState<{lat: number; lng: number}>(() => {
    const first = sessions.find((s) => s.startCoordinates);
    if (first?.startCoordinates) {
      return {lat: first.startCoordinates.latitude, lng: first.startCoordinates.longitude};
    }
    return DEFAULT_CENTER;
  });
  const [spanDegLat, setSpanDegLat] = useState(0.06); // ~6.6 km vertical window
  const [waypoints, setWaypoints] = useState<Array<{lat: number; lng: number}>>([]);
  const [routeName, setRouteName] = useState('Planned Route');
  const [paceKmh, setPaceKmh] = useState(20);
  const [offlineFeatures, setOfflineFeatures] = useState<OfflineGeoFeature[]>([]);
  const [backdropRoutes, setBackdropRoutes] = useState<Array<Array<[number, number]>>>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    let active = true;
    void loadStoredOfflineMapFeatures()
      .then((feats) => {
        if (active) setOfflineFeatures(feats);
      })
      .catch(() => undefined);

    void (async () => {
      const subset = sessions.slice(0, 20);
      const tracks: Array<Array<[number, number]>> = [];
      for (const s of subset) {
        try {
          const pts = await idbCache.getGpsPointsForSession(s.id);
          if (pts.length < 2) continue;
          const step = Math.max(1, Math.floor(pts.length / 80));
          const line: Array<[number, number]> = [];
          for (let i = 0; i < pts.length; i += step) {
            line.push([pts[i].latitude, pts[i].longitude]);
          }
          const last = pts[pts.length - 1];
          line.push([last.latitude, last.longitude]);
          tracks.push(line);
        } catch {
          // ignore
        }
      }
      if (active) setBackdropRoutes(tracks);
    })();

    return () => {
      active = false;
    };
  }, [sessions]);

  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const aspect = SVG_W / SVG_H;
  const spanDegLng = (spanDegLat * aspect) / cosLat;

  const minLat = center.lat - spanDegLat / 2;
  const maxLat = center.lat + spanDegLat / 2;
  const minLng = center.lng - spanDegLng / 2;
  const maxLng = center.lng + spanDegLng / 2;

  const toXY = (lat: number, lng: number) => ({
    x: ((lng - minLng) / Math.max(1e-6, maxLng - minLng)) * SVG_W,
    y: SVG_H - ((lat - minLat) / Math.max(1e-6, maxLat - minLat)) * SVG_H,
  });

  const totalDistanceM = useMemo(() => {
    let dist = 0;
    for (let i = 1; i < waypoints.length; i++) {
      dist += haversineMeters(
        waypoints[i - 1].lat,
        waypoints[i - 1].lng,
        waypoints[i].lat,
        waypoints[i].lng
      );
    }
    return dist;
  }, [waypoints]);

  const approxWidthKm = useMemo(() => {
    return haversineMeters(center.lat, minLng, center.lat, maxLng) / 1000;
  }, [center.lat, minLng, maxLng]);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    const lng = minLng + rx * (maxLng - minLng);
    const lat = maxLat - ry * (maxLat - minLat);
    setWaypoints((prev) => [...prev, {lat, lng}]);
    setNotice(null);
  };

  const handleUseCurrentLocation = () => {
    if (!('geolocation' in navigator)) {
      setNotice('Geolocation is unavailable in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCenter({lat: pos.coords.latitude, lng: pos.coords.longitude});
        setNotice('Centered on your current GPS position.');
        setLocating(false);
      },
      () => {
        setNotice('Could not read GPS location — allow permission or click to sketch.');
        setLocating(false);
      },
      {enableHighAccuracy: true, timeout: 8000}
    );
  };

  const handleSaveAsActiveCourse = () => {
    const course = buildCourseFromWaypoints(routeName, waypoints, paceKmh / 3.6);
    if (!course) return;
    saveActiveCourse(course);
    setNotice(
      `Saved "${course.name}" (${formatDistance(course.distanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}) as your Active Course.`
    );
  };

  const handleExportTurnCueGpx = async (preferShare = false) => {
    if (waypoints.length < 2) return;
    const fakeStart = Date.now();
    const speedMps = Math.max(0.8, paceKmh / 3.6);
    let cumDist = 0;
    const pts: GpsPointRecord[] = waypoints.map((wp, idx) => {
      if (idx > 0) {
        cumDist += haversineMeters(
          waypoints[idx - 1].lat,
          waypoints[idx - 1].lng,
          wp.lat,
          wp.lng
        );
      }
      return {
        id: `wp-${idx}`,
        trackingId: 'sketched',
        timestamp: fakeStart + Math.round((cumDist / speedMps) * 1000),
        latitude: wp.lat,
        longitude: wp.lng,
        altitude: null,
        accuracy: 5,
        altitudeAccuracy: null,
        speed: speedMps,
        heading: null,
      };
    });
    const sketchedId = generateTripUuid();
    const fakeSession: TrackingSession = {
      id: sketchedId,
      title: routeName.trim() || 'Planned Route',
      status: 'COMPLETED',
      startTime: fakeStart,
      pausedTotalMs: 0,
      lastUpdated: fakeStart,
      totalDurationSec: Math.max(1, Math.round(cumDist / speedMps)),
      totalDistanceM: Math.round(cumDist),
      averageSpeedMps: speedMps,
      maximumSpeedMps: speedMps,
      elevationGainM: 0,
      elevationLossM: 0,
      currentElevationM: null,
      elevationSource: 'unavailable',
      startCoordinates: {latitude: waypoints[0].lat, longitude: waypoints[0].lng},
      endCoordinates: {
        latitude: waypoints[waypoints.length - 1].lat,
        longitude: waypoints[waypoints.length - 1].lng,
      },
      schemaVersion: 3,
    };
    const {xml, cueCount} = buildTurnCueCourseGpxXml(fakeSession, pts, false);
    const slug = (routeName.trim() || 'planned-route').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const fileName = `${slug}-course.gpx`;
    if (preferShare) {
      const blob = new Blob([xml], {type: 'application/gpx+xml'});
      const outcome = await shareFileBlob(
        blob,
        fileName,
        routeName.trim() || 'Planned Route'
      );
      if (outcome === 'cancelled') return;
      setNotice(
        outcome === 'shared'
          ? `Shared Turn-Cue GPX with ${cueCount} turn cue(s).`
          : `Downloaded Turn-Cue GPX with ${cueCount} turn cue(s).`
      );
      return;
    }
    downloadTextFile(fileName, xml, 'application/gpx+xml');
    setNotice(`Downloaded Turn-Cue GPX with ${cueCount} turn cue(s).`);
  };

  const distUnit = distanceUnitLabel(speedUnit);
  const estMinutes = Math.round(totalDistanceM / Math.max(0.8, paceKmh / 3.6) / 60);

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-slate-600">
          Click anywhere on the canvas to drop route waypoints (works fully offline over your saved trips &amp; map packs).
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={locating}
            onClick={handleUseCurrentLocation}
            className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-50"
          >
            <LocateFixed className="w-3.5 h-3.5 text-sky-600" />
            {locating ? 'Locating…' : 'GPS Center'}
          </button>
          <button
            type="button"
            onClick={() => setSpanDegLat((v) => Math.max(0.008, v * 0.65))}
            aria-label="Zoom in"
            className="min-h-[32px] w-8 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setSpanDegLat((v) => Math.min(0.6, v * 1.5))}
            aria-label="Zoom out"
            className="min-h-[32px] w-8 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="relative rounded-xl overflow-hidden border border-slate-300 bg-slate-950">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          onClick={handleSvgClick}
          className="w-full h-[260px] sm:h-[320px] block cursor-crosshair select-none"
        >
          {/* Subtle grid lines */}
          {[0.25, 0.5, 0.75].map((f) => (
            <g key={f} stroke="rgba(148,163,184,0.14)" strokeWidth="1">
              <line x1={SVG_W * f} y1={0} x2={SVG_W * f} y2={SVG_H} />
              <line x1={0} y1={SVG_H * f} x2={SVG_W} y2={SVG_H * f} />
            </g>
          ))}

          {/* Cached offline map pack vectors */}
          {offlineFeatures.map((feat, idx) => {
            if (feat.coordinates.length < 2) return null;
            const d = feat.coordinates
              .map(([lng, lat], i) => {
                const {x, y} = toXY(lat, lng);
                return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(' ');
            const stroke =
              feat.kind === 'water'
                ? 'rgba(56,189,248,0.28)'
                : feat.kind === 'trail'
                  ? 'rgba(52,211,153,0.32)'
                  : 'rgba(226,232,240,0.2)';
            return (
              <path
                key={`feat-${idx}`}
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={feat.kind === 'road' ? 1.5 : 1.1}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}

          {/* Recent saved trips backdrop for trail intuition */}
          {backdropRoutes.map((route, idx) => {
            const d = route
              .map(([lat, lng], i) => {
                const {x, y} = toXY(lat, lng);
                return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
              })
              .join(' ');
            return (
              <path
                key={`trip-${idx}`}
                d={d}
                fill="none"
                stroke="rgba(251,146,60,0.25)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}

          {/* Sketched route polyline */}
          {waypoints.length >= 2 && (
            <polyline
              points={waypoints
                .map((wp) => {
                  const {x, y} = toXY(wp.lat, wp.lng);
                  return `${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(' ')}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="8 5"
            />
          )}

          {/* Numbered waypoint markers */}
          {waypoints.map((wp, idx) => {
            const {x, y} = toXY(wp.lat, wp.lng);
            const isStart = idx === 0;
            const isEnd = idx === waypoints.length - 1 && waypoints.length > 1;
            const fill = isStart ? '#10b981' : isEnd ? '#f43f5e' : '#0ea5e9';
            return (
              <g key={`wp-${idx}`}>
                <circle cx={x} cy={y} r="9" fill={fill} stroke="#ffffff" strokeWidth="2" />
                <text
                  x={x}
                  y={y + 3.5}
                  textAnchor="middle"
                  fontSize="9"
                  fontWeight="700"
                  fill="#ffffff"
                  fontFamily="ui-monospace, monospace"
                >
                  {idx + 1}
                </text>
              </g>
            );
          })}
        </svg>

        <div className="absolute bottom-2 left-2 rounded-md bg-slate-900/80 px-2 py-1 text-[10px] font-mono text-slate-300 pointer-events-none">
          {waypoints.length} pts · width ≈{' '}
          {speedUnit === 'mph'
            ? `${(approxWidthKm * 0.621371).toFixed(1)} mi`
            : `${approxWidthKm.toFixed(1)} km`}{' '}
          · {center.lat.toFixed(4)}, {center.lng.toFixed(4)}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          maxLength={60}
          value={routeName}
          onChange={(e) => setRouteName(e.target.value)}
          placeholder="Course name"
          className="flex-1 min-w-[160px] min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900 font-medium"
        />
        <label className="inline-flex items-center gap-1.5 text-slate-600 font-semibold">
          <span>Target</span>
          <input
            type="number"
            min={speedUnit === 'mph' ? 2 : 3}
            max={speedUnit === 'mph' ? 31 : 50}
            value={
              speedUnit === 'mph'
                ? Math.round(paceKmh * 0.621371)
                : paceKmh
            }
            onChange={(e) => {
              const raw = Number(e.target.value);
              if (speedUnit === 'mph') {
                const clampedMph = Math.max(2, Math.min(31, Number.isFinite(raw) ? raw : 12));
                setPaceKmh(Math.max(3, Math.min(50, Math.round(clampedMph / 0.621371))));
              } else {
                setPaceKmh(Math.max(3, Math.min(50, Number.isFinite(raw) && raw > 0 ? raw : 20)));
              }
            }}
            className="w-16 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2 font-mono text-slate-900"
          />
          <span>{speedUnitLabel(speedUnit)}</span>
        </label>
        <div className="font-mono font-bold text-slate-900 px-2">
          {formatDistance(totalDistanceM, speedUnit)} {distUnit}
          {waypoints.length >= 2 ? ` · ~${estMinutes}m` : ''}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={waypoints.length < 2}
          onClick={handleSaveAsActiveCourse}
          className="min-h-[36px] px-3.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold disabled:opacity-45 inline-flex items-center gap-1.5"
        >
          <Compass className="w-3.5 h-3.5" />
          Save as Active Course
        </button>
        {onFollowCourse && waypoints.length >= 2 && (
          <button
            type="button"
            onClick={() => {
              handleSaveAsActiveCourse();
              onFollowCourse();
            }}
            className="min-h-[36px] px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold inline-flex items-center gap-1.5"
          >
            Follow on Track
          </button>
        )}
        <button
          type="button"
          disabled={waypoints.length < 2}
          onClick={() => void handleExportTurnCueGpx(false)}
          className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 disabled:opacity-45 inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5 text-emerald-600" />
          Turn-Cue GPX
        </button>
        <button
          type="button"
          disabled={waypoints.length < 2}
          onClick={() => void handleExportTurnCueGpx(true)}
          className="min-h-[36px] px-3 rounded-lg border border-sky-200 bg-sky-50 text-sky-900 font-semibold hover:bg-sky-100 disabled:opacity-45 inline-flex items-center gap-1.5"
        >
          <Share2 className="w-3.5 h-3.5" />
          Share GPX
        </button>
        <button
          type="button"
          disabled={waypoints.length === 0}
          onClick={() => setWaypoints((prev) => prev.slice(0, -1))}
          className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50 disabled:opacity-45 inline-flex items-center gap-1"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Undo
        </button>
        {confirmClear && waypoints.length > 0 ? (
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setWaypoints([]);
                setConfirmClear(false);
                setNotice('Cleared sketched route.');
              }}
              className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700"
            >
              Confirm Clear
            </button>
            <button
              type="button"
              onClick={() => setConfirmClear(false)}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-50"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={waypoints.length === 0}
            onClick={() => setConfirmClear(true)}
            className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-rose-700 font-semibold hover:bg-rose-50 disabled:opacity-45 inline-flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        )}
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-950 font-medium"
        >
          {notice}
        </div>
      )}
    </div>
  );
}
