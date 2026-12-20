import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
  Pin,
  useMap,
} from '@vis.gl/react-google-maps';
import {Camera, Globe, Layers, MapPin, Video, X} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import {loadStoredOfflineMapFeatures} from '../services/offlineMapPackService';
import type {
  GpsPointRecord,
  MediaRecord,
  OfflineGeoFeature,
} from '../types/tracking';

interface OfflineTrailMapProps {
  points: GpsPointRecord[];
  mediaList?: MediaRecord[];
  isRecording?: boolean;
  heightClassName?: string;
  highlightCoord?: {lat: number; lng: number} | null;
  referenceCoursePoints?: Array<{lat: number; lng: number}>;
}

type RouteColorMode = 'accent' | 'speed' | 'elevation';

function interpolateRouteColor(t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  // Teal -> Amber -> Rose gradient matching videoGenerator.ts
  if (clamped < 0.5) {
    const k = clamped / 0.5;
    const r = Math.round(13 + (245 - 13) * k);
    const g = Math.round(148 + (158 - 148) * k);
    const b = Math.round(136 + (11 - 136) * k);
    return `rgb(${r},${g},${b})`;
  }
  const k = (clamped - 0.5) / 0.5;
  const r = Math.round(245 + (225 - 245) * k);
  const g = Math.round(158 + (29 - 158) * k);
  const b = Math.round(11 + (72 - 11) * k);
  return `rgb(${r},${g},${b})`;
}

function buildRouteColorMetric(
  points: GpsPointRecord[],
  mode: RouteColorMode
): {values: number[]; min: number; max: number; valid: boolean} {
  if (mode === 'accent' || points.length < 2) {
    return {values: [], min: 0, max: 1, valid: false};
  }
  const values =
    mode === 'speed'
      ? points.map((p) => p.speed ?? 0)
      : points.map((p) => p.altitude ?? NaN);
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length < 2) {
    return {values, min: 0, max: 1, valid: false};
  }
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  if (max - min < 1e-4) {
    return {values, min, max: min + 1, valid: false};
  }
  return {values, min, max, valid: true};
}

function GoogleRouteOverlay({
  points,
  mediaList,
  highlightCoord,
  routeColorMode,
  referenceCoursePoints,
  onSelectMedia,
}: {
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  highlightCoord: {lat: number; lng: number} | null;
  routeColorMode: RouteColorMode;
  referenceCoursePoints?: Array<{lat: number; lng: number}>;
  onSelectMedia: (item: MediaRecord) => void;
}) {
  const map = useMap();
  const polyRef = useRef<google.maps.Polyline | null>(null);
  const coursePolyRef = useRef<google.maps.Polyline | null>(null);
  const coloredPolysRef = useRef<google.maps.Polyline[]>([]);
  const fittedKeyRef = useRef<string>('');

  const pointsKey = useMemo(() => {
    if (points.length === 0) return '';
    const first = points[0];
    const last = points[points.length - 1];
    return `${points.length}:${first.latitude.toFixed(5)},${first.longitude.toFixed(5)}:${last.latitude.toFixed(5)},${last.longitude.toFixed(5)}`;
  }, [points]);

  useEffect(() => {
    const clearColored = () => {
      for (const pl of coloredPolysRef.current) pl.setMap(null);
      coloredPolysRef.current = [];
    };

    if (!map || typeof google === 'undefined' || points.length === 0) {
      polyRef.current?.setMap(null);
      polyRef.current = null;
      clearColored();
      return;
    }

    const pathCoords = points.map((p) => ({lat: p.latitude, lng: p.longitude}));
    const metric = buildRouteColorMetric(points, routeColorMode);

    if (routeColorMode !== 'accent' && metric.valid && points.length >= 2) {
      polyRef.current?.setMap(null);
      clearColored();
      const stride = Math.max(1, Math.ceil((points.length - 1) / 110));
      for (let i = 0; i < points.length - 1; i += stride) {
        const endIdx = Math.min(points.length - 1, i + stride);
        const v = metric.values[i];
        const t = Number.isFinite(v)
          ? (v - metric.min) / (metric.max - metric.min)
          : 0.5;
        const seg = new google.maps.Polyline({
          path: pathCoords.slice(i, endIdx + 1),
          geodesic: true,
          strokeColor: interpolateRouteColor(t),
          strokeOpacity: 0.95,
          strokeWeight: 4.5,
          map,
        });
        coloredPolysRef.current.push(seg);
      }
    } else {
      clearColored();
      if (!polyRef.current) {
        polyRef.current = new google.maps.Polyline({
          path: pathCoords,
          geodesic: true,
          strokeColor: '#EA580C',
          strokeOpacity: 0.95,
          strokeWeight: 4,
          map,
        });
      } else {
        polyRef.current.setPath(pathCoords);
        polyRef.current.setMap(map);
      }
    }

    if (fittedKeyRef.current !== pointsKey) {
      fittedKeyRef.current = pointsKey;
      if (pathCoords.length > 1) {
        const bounds = new google.maps.LatLngBounds();
        for (const ll of pathCoords) bounds.extend(ll);
        map.fitBounds(bounds, 40);
      } else {
        map.setCenter(pathCoords[0]);
        map.setZoom(15);
      }
    }

    if (map && typeof google !== 'undefined' && referenceCoursePoints && referenceCoursePoints.length >= 2) {
      if (!coursePolyRef.current) {
        coursePolyRef.current = new google.maps.Polyline({
          path: referenceCoursePoints,
          geodesic: true,
          strokeColor: '#0284C7',
          strokeOpacity: 0,
          strokeWeight: 3,
          icons: [
            {
              icon: {
                path: 'M 0,-1 0,1',
                strokeOpacity: 0.78,
                scale: 3,
              },
              offset: '0',
              repeat: '14px',
            },
          ],
          map,
        });
      } else {
        coursePolyRef.current.setPath(referenceCoursePoints);
        coursePolyRef.current.setMap(map);
      }
    } else {
      coursePolyRef.current?.setMap(null);
    }

    return () => {
      polyRef.current?.setMap(null);
      coursePolyRef.current?.setMap(null);
      clearColored();
    };
  }, [map, points, pointsKey, routeColorMode, referenceCoursePoints]);

  const geoMedia = mediaList.filter(
    (m) => m.latitude !== null && m.longitude !== null
  );

  return (
    <>
      {points.length > 0 && (
        <AdvancedMarker
          position={{lat: points[0].latitude, lng: points[0].longitude}}
          title="Start"
        >
          <Pin background="#10B981" borderColor="#047857" glyphColor="#FFFFFF" />
        </AdvancedMarker>
      )}
      {points.length > 1 && (
        <AdvancedMarker
          position={{
            lat: points[points.length - 1].latitude,
            lng: points[points.length - 1].longitude,
          }}
          title="Current / Finish"
        >
          <Pin background="#EA580C" borderColor="#9A3412" glyphColor="#FFFFFF" />
        </AdvancedMarker>
      )}
      {geoMedia.map((m) => (
        <AdvancedMarker
          key={m.id}
          position={{lat: m.latitude as number, lng: m.longitude as number}}
          title={m.mediaType === 'video' ? 'Recorded Video' : 'Captured Photo'}
          onClick={() => onSelectMedia(m)}
        >
          <div className="w-7 h-7 rounded-full bg-white border-2 border-slate-900 shadow-md flex items-center justify-center">
            {m.mediaType === 'video' ? (
              <Video className="w-3.5 h-3.5 text-rose-600" />
            ) : (
              <Camera className="w-3.5 h-3.5 text-sky-600" />
            )}
          </div>
        </AdvancedMarker>
      ))}
      {highlightCoord && (
        <AdvancedMarker position={highlightCoord} title="Highlighted Point">
          <div className="w-3.5 h-3.5 rounded-full bg-sky-600 border-2 border-white shadow" />
        </AdvancedMarker>
      )}
    </>
  );
}

export function OfflineTrailMap({
  points,
  mediaList = [],
  isRecording = false,
  heightClassName = 'h-64 sm:h-80',
  highlightCoord = null,
  referenceCoursePoints,
}: OfflineTrailMapProps) {
  const [mapMode, setMapMode] = useState<'offline' | 'google'>('offline');
  const [routeColorMode, setRouteColorMode] = useState<RouteColorMode>('accent');
  const [offlineFeatures, setOfflineFeatures] = useState<OfflineGeoFeature[]>([]);
  const [previewItem, setPreviewItem] = useState<{
    record: MediaRecord;
    url: string;
  } | null>(null);

  const apiKey = String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();
  const hasGoogleKey = Boolean(apiKey);
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

  useEffect(() => {
    void loadStoredOfflineMapFeatures().then(setOfflineFeatures);
  }, []);

  // Revoke preview ObjectURL cleanly whenever modal closes or unmounts
  useEffect(() => {
    return () => {
      if (previewItem) {
        URL.revokeObjectURL(previewItem.url);
      }
    };
  }, [previewItem]);

  const handleOpenMedia = (record: MediaRecord) => {
    const url = URL.createObjectURL(record.blob);
    setPreviewItem({record, url});
  };

  const bounds = useMemo(() => {
    const lats: number[] = [];
    const lngs: number[] = [];
    for (const p of points) {
      lats.push(p.latitude);
      lngs.push(p.longitude);
    }
    if (referenceCoursePoints) {
      for (const cp of referenceCoursePoints) {
        lats.push(cp.lat);
        lngs.push(cp.lng);
      }
    }
    if (lats.length === 0) {
      return {
        minLat: 37.765,
        maxLat: 37.845,
        minLng: -122.52,
        maxLng: -122.39,
      };
    }
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const padLat = Math.max(0.0022, (maxLat - minLat) * 0.22);
    const padLng = Math.max(0.0028, (maxLng - minLng) * 0.22);
    return {
      minLat: minLat - padLat,
      maxLat: maxLat + padLat,
      minLng: minLng - padLng,
      maxLng: maxLng + padLng,
    };
  }, [points, referenceCoursePoints]);

  const svgW = 680;
  const svgH = 380;
  const pad = 28;

  const projectXY = (lat: number, lng: number) => {
    const x =
      pad +
      ((lng - bounds.minLng) / Math.max(0.0001, bounds.maxLng - bounds.minLng)) *
        (svgW - pad * 2);
    const y =
      svgH -
      pad -
      ((lat - bounds.minLat) / Math.max(0.0001, bounds.maxLat - bounds.minLat)) *
        (svgH - pad * 2);
    return {x, y};
  };

  const trackPathD = useMemo(() => {
    if (points.length < 2) return '';
    return points
      .map((p, idx) => {
        const {x, y} = projectXY(p.latitude, p.longitude);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, bounds]);

  const referenceCoursePathD = useMemo(() => {
    if (!referenceCoursePoints || referenceCoursePoints.length < 2) return '';
    return referenceCoursePoints
      .map((p, idx) => {
        const {x, y} = projectXY(p.lat, p.lng);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referenceCoursePoints, bounds]);

  const colorMetric = useMemo(
    () => buildRouteColorMetric(points, routeColorMode),
    [points, routeColorMode]
  );

  const coloredSegments = useMemo(() => {
    if (routeColorMode === 'accent' || !colorMetric.valid || points.length < 2) {
      return [];
    }
    const stride = Math.max(1, Math.ceil((points.length - 1) / 140));
    const segs: Array<{d: string; stroke: string}> = [];
    for (let i = 0; i < points.length - 1; i += stride) {
      const endIdx = Math.min(points.length - 1, i + stride);
      const parts: string[] = [];
      for (let j = i; j <= endIdx; j++) {
        const {x, y} = projectXY(points[j].latitude, points[j].longitude);
        parts.push(`${j === i ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      const v = colorMetric.values[i];
      const t = Number.isFinite(v)
        ? (v - colorMetric.min) / (colorMetric.max - colorMetric.min)
        : 0.5;
      segs.push({d: parts.join(' '), stroke: interpolateRouteColor(t)});
    }
    return segs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, bounds, routeColorMode, colorMetric]);

  const startPt = points.length > 0 ? projectXY(points[0].latitude, points[0].longitude) : null;
  const endPt =
    points.length > 0
      ? projectXY(points[points.length - 1].latitude, points[points.length - 1].longitude)
      : null;

  const highlightPt = highlightCoord
    ? projectXY(highlightCoord.lat, highlightCoord.lng)
    : null;

  const positionedMedia = useMemo(() => {
    return mediaList
      .filter((m) => m.latitude !== null && m.longitude !== null)
      .map((m) => ({
        record: m,
        ...projectXY(m.latitude as number, m.longitude as number),
      }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaList, bounds]);

  const canShowGoogle = mapMode === 'google' && hasGoogleKey && isOnline;

  return (
    <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {/* Top Map Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-slate-700">
          <Layers className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span className="font-semibold">
            {canShowGoogle
              ? 'Google Map'
              : offlineFeatures.length > 0
                ? 'Offline Map'
                : 'Offline Route'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {points.length >= 2 && (
            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(['accent', 'speed', 'elevation'] as RouteColorMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setRouteColorMode(mode)}
                  className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${
                    routeColorMode === mode
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {mode === 'accent' ? 'Route' : mode === 'speed' ? 'Speed' : 'Elev'}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => setMapMode('offline')}
            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
              mapMode === 'offline'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            Offline Vector
          </button>
          {hasGoogleKey && isOnline && (
            <button
              type="button"
              onClick={() => setMapMode('google')}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors ${
                mapMode === 'google'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Globe className="w-3 h-3" />
              Google Map
            </button>
          )}
        </div>
      </div>

      {/* Map Viewport */}
      <div className={`relative w-full ${heightClassName}`}>
        {canShowGoogle ? (
          <APIProvider apiKey={apiKey} libraries={['marker']}>
            <GoogleMap
              mapId="DEMO_MAP_ID"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              defaultCenter={{
                lat: points[0]?.latitude ?? 37.808,
                lng: points[0]?.longitude ?? -122.468,
              }}
              defaultZoom={13}
              gestureHandling="greedy"
              disableDefaultUI={false}
              className="w-full h-full"
            >
              <GoogleRouteOverlay
                points={points}
                mediaList={mediaList}
                highlightCoord={highlightCoord}
                routeColorMode={routeColorMode}
                referenceCoursePoints={referenceCoursePoints}
                onSelectMedia={handleOpenMedia}
              />
            </GoogleMap>
          </APIProvider>
        ) : (
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="w-full h-full bg-slate-50 select-none"
            preserveAspectRatio="xMidYMid meet"
          >
            {/* Light Daylight Topo Grid */}
            <defs>
              <pattern
                id="offlineTopoGrid"
                width="34"
                height="34"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 34 0 L 0 0 0 34"
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
            <rect width={svgW} height={svgH} fill="url(#offlineTopoGrid)" />

            {/* Local Offline GeoJSON Vector Pack Features */}
            {offlineFeatures.map((feat, idx) => {
              const d = feat.coordinates
                .map((coord, cIdx) => {
                  const pt = projectXY(coord[1], coord[0]);
                  return `${cIdx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
                })
                .join(' ');
              const stroke =
                feat.kind === 'water'
                  ? 'rgba(14, 165, 233, 0.45)'
                  : feat.kind === 'trail'
                    ? 'rgba(16, 185, 129, 0.55)'
                    : 'rgba(100, 116, 139, 0.45)';
              return (
                <path
                  key={`${feat.name}-${idx}`}
                  d={d}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={feat.kind === 'road' ? 2.2 : 1.75}
                  strokeDasharray={feat.kind === 'trail' ? '4 4' : undefined}
                />
              );
            })}

            {/* Reference Course Dashed Overlay */}
            {referenceCoursePathD && (
              <path
                d={referenceCoursePathD}
                fill="none"
                stroke="#0284C7"
                strokeOpacity="0.72"
                strokeWidth="3.2"
                strokeDasharray="7 5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {/* GPS Track Polyline */}
            {trackPathD && (
              <>
                <path
                  d={trackPathD}
                  fill="none"
                  stroke={
                    coloredSegments.length > 0
                      ? 'rgba(15, 23, 42, 0.14)'
                      : 'rgba(234, 88, 12, 0.22)'
                  }
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {coloredSegments.length > 0 ? (
                  coloredSegments.map((seg, idx) => (
                    <path
                      key={idx}
                      d={seg.d}
                      fill="none"
                      stroke={seg.stroke}
                      strokeWidth="4.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))
                ) : (
                  <path
                    d={trackPathD}
                    fill="none"
                    stroke="#EA580C"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </>
            )}

            {/* Start Dot */}
            {startPt && (
              <circle
                cx={startPt.x}
                cy={startPt.y}
                r="6.5"
                fill="#10B981"
                stroke="#FFFFFF"
                strokeWidth="2.5"
              />
            )}

            {/* Live / End Position Dot */}
            {endPt && (
              <g>
                {isRecording && (
                  <circle
                    cx={endPt.x}
                    cy={endPt.y}
                    r="14"
                    fill="rgba(234, 88, 12, 0.22)"
                  />
                )}
                <circle
                  cx={endPt.x}
                  cy={endPt.y}
                  r="6.5"
                  fill="#FFFFFF"
                  stroke="#EA580C"
                  strokeWidth="3"
                />
              </g>
            )}

            {/* Elevation Profile Hover Highlight */}
            {highlightPt && (
              <circle
                cx={highlightPt.x}
                cy={highlightPt.y}
                r="7"
                fill="#0284C7"
                stroke="#FFFFFF"
                strokeWidth="2"
              />
            )}

            {/* Empty State Caption when no GPS fix yet */}
            {points.length === 0 && (
              <g>
                <text
                  x={svgW / 2}
                  y={svgH / 2 - 6}
                  textAnchor="middle"
                  className="fill-slate-800 text-sm font-semibold"
                >
                  GPS Track Ready
                </text>
                <text
                  x={svgW / 2}
                  y={svgH / 2 + 16}
                  textAnchor="middle"
                  className="fill-slate-500 text-xs"
                >
                  Your route draws automatically as GPS fixes arrive.
                </text>
              </g>
            )}
          </svg>
        )}

        {/* Clickable Media Pins Overlay in Offline Vector Mode */}
        {!canShowGoogle &&
          positionedMedia.map((m) => (
            <button
              key={m.record.id}
              type="button"
              onClick={() => handleOpenMedia(m.record)}
              style={{
                left: `${Math.max(4, Math.min(96, (m.x / svgW) * 100))}%`,
                top: `${Math.max(6, Math.min(92, (m.y / svgH) * 100))}%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white border-2 border-slate-900 text-slate-900 shadow-md flex items-center justify-center hover:scale-110 transition-transform"
              title={
                m.record.mediaType === 'video'
                  ? 'Play captured video clip'
                  : 'View captured photo'
              }
            >
              {m.record.mediaType === 'video' ? (
                <Video className="w-3.5 h-3.5 text-rose-600" />
              ) : (
                <Camera className="w-3.5 h-3.5 text-sky-600" />
              )}
            </button>
          ))}

        {/* Route Color Legend Chip */}
        {routeColorMode !== 'accent' && colorMetric.valid && (
          <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-white/90 px-2.5 py-1 text-[10px] font-semibold text-slate-700 shadow-sm backdrop-blur-sm">
            <span>{routeColorMode === 'speed' ? 'SLOW' : 'LOW'}</span>
            <span
              className="h-2 w-14 rounded-full"
              style={{
                background: 'linear-gradient(90deg, rgb(13,148,136) 0%, rgb(245,158,11) 50%, rgb(225,29,72) 100%)',
              }}
            />
            <span>{routeColorMode === 'speed' ? 'FAST' : 'PEAK'}</span>
          </div>
        )}

        {/* Coordinate Footer Strip */}
        <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-between text-[11px] font-mono text-slate-700 bg-white/90 border border-slate-200 backdrop-blur-sm px-2.5 py-1 rounded-lg shadow-sm">
          <span className="inline-flex items-center gap-1">
            <MapPin className="w-3 h-3 text-emerald-600" />
            {points.length > 0
              ? `${points[points.length - 1].latitude.toFixed(5)}, ${points[
                  points.length - 1
                ].longitude.toFixed(5)}`
              : 'Waiting for coordinates'}
          </span>
          <span>
            {points.length} GPS pts · {mediaList.length} media
          </span>
        </div>
      </div>

      {/* Media Lightbox Preview */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-semibold text-slate-900">
                {previewItem.record.mediaType === 'video' ? 'Video Clip' : 'Photo'}{' '}
                · {new Date(previewItem.record.timestamp).toLocaleTimeString()}
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                aria-label="Close media preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {previewItem.record.mediaType === 'video' ? (
              <video
                src={previewItem.url}
                controls
                playsInline
                autoPlay
                className="w-full max-h-[65vh] rounded-xl bg-slate-100"
              />
            ) : (
              <img
                src={previewItem.url}
                alt={previewItem.record.caption || 'Captured trip photo'}
                className="w-full max-h-[65vh] object-contain rounded-xl bg-slate-100"
              />
            )}
            {previewItem.record.latitude !== null && previewItem.record.longitude !== null && (
              <p className="mt-2 text-xs font-mono text-slate-500">
                {previewItem.record.latitude.toFixed(5)},{' '}
                {previewItem.record.longitude.toFixed(5)}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
