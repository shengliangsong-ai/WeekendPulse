import {APIProvider, Map as GoogleMap, useMap} from '@vis.gl/react-google-maps';
import {Camera, Globe, Layers, MapPin, Video, X} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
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
}

function GoogleRouteOverlay({
  points,
  mediaList,
  onSelectMedia,
}: {
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  onSelectMedia: (item: MediaRecord) => void;
}) {
  const map = useMap();

  useEffect(() => {
    if (!map || typeof google === 'undefined' || points.length === 0) return;
    const bounds = new google.maps.LatLngBounds();
    const pathCoords = points.map((p) => {
      const ll = {lat: p.latitude, lng: p.longitude};
      bounds.extend(ll);
      return ll;
    });

    const poly = new google.maps.Polyline({
      path: pathCoords,
      geodesic: true,
      strokeColor: '#F59E0B',
      strokeOpacity: 0.95,
      strokeWeight: 4,
      map,
    });

    const startMarker = new google.maps.Marker({
      position: pathCoords[0],
      map,
      title: 'Start',
    });

    const endMarker =
      pathCoords.length > 1
        ? new google.maps.Marker({
            position: pathCoords[pathCoords.length - 1],
            map,
            title: 'Current / Finish',
          })
        : null;

    const mediaMarkers = mediaList
      .filter((m) => m.latitude !== null && m.longitude !== null)
      .map((m) => {
        const marker = new google.maps.Marker({
          position: {lat: m.latitude as number, lng: m.longitude as number},
          map,
          title: m.mediaType === 'video' ? 'Recorded Video' : 'Captured Photo',
        });
        marker.addListener('click', () => onSelectMedia(m));
        return marker;
      });

    if (pathCoords.length > 1) {
      map.fitBounds(bounds, 40);
    } else {
      map.setCenter(pathCoords[0]);
      map.setZoom(15);
    }

    return () => {
      poly.setMap(null);
      startMarker.setMap(null);
      endMarker?.setMap(null);
      mediaMarkers.forEach((mk) => mk.setMap(null));
    };
  }, [map, points, mediaList, onSelectMedia]);

  return null;
}

export function OfflineTrailMap({
  points,
  mediaList = [],
  isRecording = false,
  heightClassName = 'h-64 sm:h-80',
  highlightCoord = null,
}: OfflineTrailMapProps) {
  const [mapMode, setMapMode] = useState<'offline' | 'google'>('offline');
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
    if (points.length === 0) {
      return {
        minLat: 37.765,
        maxLat: 37.845,
        minLng: -122.52,
        maxLng: -122.39,
      };
    }
    const lats = points.map((p) => p.latitude);
    const lngs = points.map((p) => p.longitude);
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
  }, [points]);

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
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-slate-700">
          <Layers className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span className="font-semibold">
            {canShowGoogle
              ? 'Google Maps Live Layer'
              : offlineFeatures.length > 0
                ? 'Offline Vector Map Pack + GPS'
                : 'Offline GPS Vector Grid ($0 API Cost)'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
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
          <APIProvider apiKey={apiKey}>
            <GoogleMap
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

            {/* GPS Track Polyline */}
            {trackPathD && (
              <>
                <path
                  d={trackPathD}
                  fill="none"
                  stroke="rgba(234, 88, 12, 0.22)"
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d={trackPathD}
                  fill="none"
                  stroke="#EA580C"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-4 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-semibold text-white">
                {previewItem.record.mediaType === 'video' ? 'Recorded Video' : 'Captured Photo'}{' '}
                · {new Date(previewItem.record.timestamp).toLocaleTimeString()}
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800"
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
                className="w-full max-h-[65vh] rounded-xl bg-black"
              />
            ) : (
              <img
                src={previewItem.url}
                alt={previewItem.record.caption || 'Captured trip photo'}
                className="w-full max-h-[65vh] object-contain rounded-xl bg-black"
              />
            )}
            {previewItem.record.latitude !== null && previewItem.record.longitude !== null && (
              <p className="mt-2 text-xs font-mono text-slate-400">
                Location: {previewItem.record.latitude.toFixed(5)},{' '}
                {previewItem.record.longitude.toFixed(5)}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
