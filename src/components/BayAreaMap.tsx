import {
  AdvancedMarker,
  Map as GoogleMap,
  Pin,
  useApiIsLoaded,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useOnlineStatus} from '../hooks/usePWAInstall';
import {
  computeTrackDistanceMi,
  haversineMiles,
  metersToFeet,
} from '../services/geoUtils';
import type {ElevationSample, EventPhoto, RouteWaypoint} from '../types/cycling';

interface BayAreaMapProps {
  routePath: Array<{lat: number; lng: number}>;
  liveTrackPath?: Array<{lat: number; lng: number}>;
  waypoints?: RouteWaypoint[];
  photos?: EventPhoto[];
  currentPosition?: {lat: number; lng: number} | null;
  heightClassName?: string;
  followCurrentPosition?: boolean;
}

function OfflineVectorTrailMap({
  routePath,
  liveTrackPath,
  waypoints,
  photos,
  currentPosition,
  heightClassName,
  isOnline,
}: {
  routePath: Array<{lat: number; lng: number}>;
  liveTrackPath: Array<{lat: number; lng: number}>;
  waypoints: RouteWaypoint[];
  photos: EventPhoto[];
  currentPosition: {lat: number; lng: number} | null;
  heightClassName: string;
  isOnline: boolean;
}) {
  const [selectedPhoto, setSelectedPhoto] = useState<EventPhoto | null>(null);
  const photoPins = useMemo(
    () =>
      photos.filter(
        (p): p is EventPhoto & {lat: number; lng: number} =>
          typeof p.lat === 'number' && typeof p.lng === 'number'
      ),
    [photos]
  );

  const projected = useMemo(() => {
    const allPts: Array<{lat: number; lng: number}> = [
      ...routePath,
      ...liveTrackPath,
      ...waypoints.map((w) => ({lat: w.lat, lng: w.lng})),
      ...photoPins.map((p) => ({lat: p.lat, lng: p.lng})),
      ...(currentPosition ? [currentPosition] : []),
    ];

    const fallback = [{lat: 37.8045, lng: -122.4648}];
    const source = allPts.length > 0 ? allPts : fallback;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of source) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }

    const latSpan = Math.max(0.015, maxLat - minLat);
    const lngSpan = Math.max(0.015, maxLng - minLng);
    const padLat = latSpan * 0.14;
    const padLng = lngSpan * 0.14;

    const w = 800;
    const h = 440;
    const padX = 44;
    const padY = 36;
    const innerW = w - padX * 2;
    const innerH = h - padY * 2;

    const toXY = (pt: {lat: number; lng: number}) => {
      const x =
        padX +
        ((pt.lng - (minLng - padLng)) / (lngSpan + padLng * 2)) * innerW;
      const y =
        padY +
        (1 - (pt.lat - (minLat - padLat)) / (latSpan + padLat * 2)) * innerH;
      return {x, y};
    };

    const routeD = routePath
      .map((p, idx) => {
        const {x, y} = toXY(p);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');

    const liveD = liveTrackPath
      .map((p, idx) => {
        const {x, y} = toXY(p);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(' ');

    const wpCoords = waypoints.map((wp) => ({
      ...wp,
      ...toXY(wp),
    }));
    const photoCoords = photoPins.map((p, idx) => ({
      photo: p,
      idx,
      ...toXY({lat: p.lat, lng: p.lng}),
    }));
    const currentXY = currentPosition ? toXY(currentPosition) : null;

    const spanMiles = haversineMiles(
      {lat: minLat, lng: minLng},
      {lat: minLat, lng: maxLng}
    );

    return {routeD, liveD, wpCoords, photoCoords, currentXY, spanMiles, w, h};
  }, [routePath, liveTrackPath, waypoints, photoPins, currentPosition]);

  return (
    <div
      className={`relative w-full overflow-hidden rounded-xl border border-slate-300 bg-slate-950 ${heightClassName}`}
    >
      <svg
        viewBox={`0 0 ${projected.w} ${projected.h}`}
        className="w-full h-full"
        preserveAspectRatio="xMidYMid meet"
        aria-label="Offline GPS & cached route trail map"
      >
        <defs>
          <pattern
            id="offlineTopoGrid"
            width="40"
            height="40"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 40 0 L 0 0 0 40"
              fill="none"
              stroke="rgba(148, 163, 184, 0.14)"
              strokeWidth="1"
            />
          </pattern>
        </defs>

        <rect
          width={projected.w}
          height={projected.h}
          fill="#0F172A"
        />
        <rect
          width={projected.w}
          height={projected.h}
          fill="url(#offlineTopoGrid)"
        />

        {/* Cached Planned Route Polyline */}
        {projected.routeD && (
          <path
            d={projected.routeD}
            fill="none"
            stroke="#D97706"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeOpacity="0.92"
          />
        )}

        {/* Live GPS Breadcrumb Trail */}
        {projected.liveD && (
          <path
            d={projected.liveD}
            fill="none"
            stroke="#10B981"
            strokeWidth="5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Waypoint Markers */}
        {projected.wpCoords.map((wp, idx) => (
          <g key={`${wp.label}-${idx}`}>
            <circle
              cx={wp.x}
              cy={wp.y}
              r="9"
              fill={idx === 0 ? '#0F172A' : '#D97706'}
              stroke="#FFFFFF"
              strokeWidth="2.5"
            />
            <text
              x={wp.x}
              y={wp.y + 3.5}
              textAnchor="middle"
              fill="#FFFFFF"
              fontSize="10"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              {idx === 0 ? 'S' : String(idx)}
            </text>
          </g>
        ))}

        {/* Photo GPS Markers */}
        {projected.photoCoords.map(({photo, idx, x, y}) => {
          const isMp = Boolean(photo.meetPointId || photo.photoType === 'meetpoint');
          return (
            <g
              key={photo.id}
              onClick={() => setSelectedPhoto(photo)}
              style={{cursor: 'pointer'}}
            >
              <circle
                cx={x}
                cy={y}
                r="10"
                fill={isMp ? '#059669' : '#0284C7'}
                stroke="#FFFFFF"
                strokeWidth="2.2"
              />
              <text
                x={x}
                y={y + 3.5}
                textAnchor="middle"
                fill="#FFFFFF"
                fontSize="8.5"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                P{idx + 1}
              </text>
            </g>
          );
        })}

        {/* Current Live iPhone GPS Position */}
        {projected.currentXY && (
          <g>
            <circle
              cx={projected.currentXY.x}
              cy={projected.currentXY.y}
              r="14"
              fill="rgba(16, 185, 129, 0.28)"
            />
            <circle
              cx={projected.currentXY.x}
              cy={projected.currentXY.y}
              r="7"
              fill="#10B981"
              stroke="#FFFFFF"
              strokeWidth="2.5"
            />
          </g>
        )}

        {/* Compass & Scale */}
        <g transform="translate(752, 34)">
          <circle r="16" fill="rgba(15, 23, 42, 0.85)" stroke="rgba(148, 163, 184, 0.35)" />
          <text
            y="4"
            textAnchor="middle"
            fill="#F59E0B"
            fontSize="11"
            fontWeight="700"
            fontFamily="JetBrains Mono, monospace"
          >
            N
          </text>
        </g>
      </svg>

      <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-slate-900/90 border border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
          {isOnline
            ? 'Trail Vector View (Loading Map Tiles...)'
            : '100% Offline Trail Map · Local GPS Active'}
        </span>
        {currentPosition && (
          <span className="rounded-md bg-slate-900/90 border border-slate-700 px-2.5 py-1 text-[11px] font-mono text-emerald-300 tabular-nums">
            {currentPosition.lat.toFixed(4)}, {currentPosition.lng.toFixed(4)}
          </span>
        )}
      </div>

      {selectedPhoto && (
        <div className="absolute top-3 right-3 z-20 w-56 overflow-hidden rounded-xl border border-slate-700 bg-slate-900/95 text-white shadow-xl">
          <div className="relative">
            <img
              src={selectedPhoto.dataUrl}
              alt={selectedPhoto.caption || 'Trip GPS photo'}
              className="aspect-video w-full object-cover"
            />
            <button
              type="button"
              onClick={() => setSelectedPhoto(null)}
              className="absolute top-1.5 right-1.5 rounded bg-slate-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-800"
            >
              Close
            </button>
          </div>
          <div className="p-2.5 space-y-1">
            <p className="text-[11px] font-semibold text-emerald-300 truncate">
              {selectedPhoto.meetPointName
                ? `Meet Point: ${selectedPhoto.meetPointName}`
                : 'En-Route GPS Shot'}
            </p>
            {selectedPhoto.lat !== undefined && selectedPhoto.lng !== undefined && (
              <p className="text-[10px] font-mono text-slate-400">
                {selectedPhoto.lat.toFixed(4)}, {selectedPhoto.lng.toFixed(4)}
              </p>
            )}
            {selectedPhoto.caption && (
              <p className="text-[11px] text-slate-200 line-clamp-2">
                {selectedPhoto.caption}
              </p>
            )}
            {selectedPhoto.uploadedBy && (
              <p className="text-[10px] text-slate-400 truncate">
                Captured by {selectedPhoto.uploadedBy}
              </p>
            )}
          </div>
        </div>
      )}

      <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-300 bg-slate-900/85 border border-slate-800 rounded-md px-2.5 py-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-amber-500 inline-block" />
          Cached Route
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-0.5 bg-emerald-500 inline-block" />
          Live GPS
        </span>
        {projected.photoCoords.length > 0 && (
          <span className="inline-flex items-center gap-1.5 text-sky-300">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-500 inline-block" />
            {projected.photoCoords.length} Photo Pin{projected.photoCoords.length === 1 ? '' : 's'}
          </span>
        )}
        {projected.spanMiles > 0 && (
          <span className="font-mono text-slate-400">
            ~{projected.spanMiles.toFixed(1)} mi span
          </span>
        )}
      </div>
    </div>
  );
}

function InteractiveGoogleMap({
  routePath,
  liveTrackPath = [],
  waypoints = [],
  photos = [],
  currentPosition = null,
  heightClassName = 'h-[340px] md:h-[420px]',
  followCurrentPosition = false,
}: BayAreaMapProps) {
  const map = useMap();
  const routePolylineRef = useRef<google.maps.Polyline | null>(null);
  const livePolylineRef = useRef<google.maps.Polyline | null>(null);
  const lastBoundsKeyRef = useRef<string>('');
  const [selectedPhoto, setSelectedPhoto] = useState<EventPhoto | null>(null);
  const photoPins = useMemo(
    () =>
      photos.filter(
        (p): p is EventPhoto & {lat: number; lng: number} =>
          typeof p.lat === 'number' && typeof p.lng === 'number'
      ),
    [photos]
  );

  // Render planned route polyline imperatively via useRef
  useEffect(() => {
    if (!map) return;

    if (routePolylineRef.current) {
      routePolylineRef.current.setMap(null);
      routePolylineRef.current = null;
    }

    if (routePath.length >= 2) {
      const poly = new google.maps.Polyline({
        path: routePath,
        geodesic: true,
        strokeColor: '#D97706',
        strokeOpacity: 0.92,
        strokeWeight: 4.5,
      });
      poly.setMap(map);
      routePolylineRef.current = poly;

      const first = routePath[0];
      const mid = routePath[Math.floor(routePath.length / 2)];
      const boundsKey = `${routePath.length}:${first.lat.toFixed(4)},${first.lng.toFixed(4)}:${mid.lat.toFixed(4)},${mid.lng.toFixed(4)}`;
      if (lastBoundsKeyRef.current !== boundsKey && !followCurrentPosition) {
        lastBoundsKeyRef.current = boundsKey;
        const bounds = new google.maps.LatLngBounds();
        for (const pt of routePath) {
          bounds.extend(pt);
        }
        map.fitBounds(bounds, 36);
      }
    }

    return () => {
      if (routePolylineRef.current) {
        routePolylineRef.current.setMap(null);
        routePolylineRef.current = null;
      }
    };
  }, [map, routePath, followCurrentPosition]);

  // Render live GPS breadcrumb trail
  useEffect(() => {
    if (!map) return;

    if (livePolylineRef.current) {
      livePolylineRef.current.setMap(null);
      livePolylineRef.current = null;
    }

    if (liveTrackPath.length >= 2) {
      const livePoly = new google.maps.Polyline({
        path: liveTrackPath,
        geodesic: true,
        strokeColor: '#059669',
        strokeOpacity: 0.95,
        strokeWeight: 5,
      });
      livePoly.setMap(map);
      livePolylineRef.current = livePoly;

      if (!followCurrentPosition) {
        const bounds = new google.maps.LatLngBounds();
        for (const pt of liveTrackPath) {
          bounds.extend(pt);
        }
        for (const p of photoPins) {
          bounds.extend({lat: p.lat, lng: p.lng});
        }
        map.fitBounds(bounds, 40);
      }
    }

    return () => {
      if (livePolylineRef.current) {
        livePolylineRef.current.setMap(null);
        livePolylineRef.current = null;
      }
    };
  }, [map, liveTrackPath, photoPins, followCurrentPosition]);

  // Follow live GPS position smoothly
  const curLat = currentPosition?.lat;
  const curLng = currentPosition?.lng;
  useEffect(() => {
    if (!map || !followCurrentPosition || curLat === undefined || curLng === undefined) {
      return;
    }
    map.panTo({lat: curLat, lng: curLng});
  }, [map, followCurrentPosition, curLat, curLng]);

  const initialCenter =
    currentPosition ??
    routePath[0] ?? {
      lat: 37.8045,
      lng: -122.4648,
    };

  return (
    <div
      className={`relative w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100 ${heightClassName}`}
    >
      <GoogleMap
        defaultCenter={initialCenter}
        defaultZoom={12}
        mapId="DEMO_MAP_ID"
        gestureHandling="greedy"
        disableDefaultUI={false}
        mapTypeControl={true}
        streetViewControl={false}
        fullscreenControl={true}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        style={{width: '100%', height: '100%'}}
      >
        {waypoints.map((wp, idx) => (
          <AdvancedMarker
            key={`${wp.label}-${idx}`}
            position={{lat: wp.lat, lng: wp.lng}}
            title={wp.label}
          >
            <Pin
              background={idx === 0 ? '#0F172A' : '#D97706'}
              glyphColor="#FFFFFF"
              borderColor="#FFFFFF"
              glyphText={idx === 0 ? 'S' : String(idx)}
            />
          </AdvancedMarker>
        ))}

        {photoPins.map((photo, idx) => {
          const isMp = Boolean(photo.meetPointId || photo.photoType === 'meetpoint');
          return (
            <AdvancedMarker
              key={photo.id}
              position={{lat: photo.lat, lng: photo.lng}}
              title={photo.meetPointName ? `Meet Point Photo: ${photo.meetPointName}` : `En-Route GPS Photo #${idx + 1}`}
              onClick={() => setSelectedPhoto(photo)}
            >
              <Pin
                background={isMp ? '#059669' : '#0284C7'}
                glyphColor="#FFFFFF"
                borderColor="#FFFFFF"
                glyphText={`P${idx + 1}`}
              />
            </AdvancedMarker>
          );
        })}

        {currentPosition && (
          <AdvancedMarker position={currentPosition} title="Live Rider GPS">
            <div className="flex items-center justify-center w-6 h-6 rounded-full bg-emerald-600 border-2 border-white shadow-md">
              <div className="w-2 h-2 rounded-full bg-white" />
            </div>
          </AdvancedMarker>
        )}
      </GoogleMap>

      {selectedPhoto && (
        <div className="absolute bottom-3 left-3 z-20 w-60 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="relative">
            <img
              src={selectedPhoto.dataUrl}
              alt={selectedPhoto.caption || 'Trip GPS photo'}
              className="aspect-video w-full object-cover"
            />
            <button
              type="button"
              onClick={() => setSelectedPhoto(null)}
              className="absolute top-1.5 right-1.5 rounded bg-slate-900/80 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-slate-950"
            >
              Close
            </button>
          </div>
          <div className="p-2.5 space-y-1">
            <p className="text-[11px] font-bold text-slate-900 truncate">
              {selectedPhoto.meetPointName
                ? `Meet Point: ${selectedPhoto.meetPointName}`
                : 'En-Route GPS Photo'}
            </p>
            <p className="text-[10px] font-mono text-slate-500">
              {selectedPhoto.lat?.toFixed(4)}, {selectedPhoto.lng?.toFixed(4)}
            </p>
            {selectedPhoto.caption && (
              <p className="text-[11px] text-slate-700 line-clamp-2">
                {selectedPhoto.caption}
              </p>
            )}
            {selectedPhoto.uploadedBy && (
              <p className="text-[10px] text-slate-500 truncate">
                Captured by {selectedPhoto.uploadedBy}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function BayAreaMap(props: BayAreaMapProps) {
  const isOnline = useOnlineStatus();
  const apiIsLoaded = useApiIsLoaded();
  const [preferOfflineView, setPreferOfflineView] = useState(false);

  const showOfflineVector = !isOnline || !apiIsLoaded || preferOfflineView;

  return (
    <div className="space-y-2">
      {showOfflineVector ? (
        <OfflineVectorTrailMap
          routePath={props.routePath}
          liveTrackPath={props.liveTrackPath ?? []}
          waypoints={props.waypoints ?? []}
          photos={props.photos ?? []}
          currentPosition={props.currentPosition ?? null}
          heightClassName={props.heightClassName ?? 'h-[340px] md:h-[420px]'}
          isOnline={isOnline}
        />
      ) : (
        <InteractiveGoogleMap {...props} />
      )}

      {isOnline && apiIsLoaded && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => setPreferOfflineView((v) => !v)}
            className="text-[11px] font-medium text-slate-500 hover:text-slate-800 underline"
          >
            {preferOfflineView ? 'Switch to Google Maps Tiles' : 'Switch to Offline Vector Trail'}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Hook wrapping modern Google Maps Routes API (Route.computeRoutes)
 * and ElevationService.getElevationAlongPath() for creating & sharing Bay Area cycling routes.
 */
export function useGoogleRouteBuilder() {
  const routesLib = useMapsLibrary('routes');
  const elevationLib = useMapsLibrary('elevation');
  const [isComputing, setIsComputing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastRequestKeyRef = useRef<string | null>(null);

  const computeCyclingRoute = useCallback(
    async (
      origin: string | google.maps.LatLngLiteral,
      destination: string | google.maps.LatLngLiteral,
      intermediates: Array<string | google.maps.LatLngLiteral> = [],
      travelMode: 'BICYCLING' | 'WALKING' | 'DRIVING' = 'BICYCLING'
    ): Promise<{
      path: Array<{lat: number; lng: number}>;
      distanceMi: number;
      estimatedDurationMin: number;
      elevationGainFt: number;
      elevationProfile: ElevationSample[];
    } | null> => {
      if (!routesLib || !elevationLib) {
        setError('Google Maps libraries are unavailable offline or still loading.');
        return null;
      }

      const key = JSON.stringify({origin, destination, intermediates, travelMode});
      if (lastRequestKeyRef.current === key && isComputing) return null;
      lastRequestKeyRef.current = key;

      setIsComputing(true);
      setError(null);

      try {
        const request: google.maps.routes.ComputeRoutesRequest = {
          origin,
          destination,
          ...(intermediates.length > 0
            ? {intermediates: intermediates.map((loc) => ({location: loc}))}
            : {}),
          travelMode,
          fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
        };

        const {routes} = await routesLib.Route.computeRoutes(request);
        if (!routes || routes.length === 0) {
          setError(`No ${travelMode.toLowerCase()} route found between those points.`);
          return null;
        }

        const primary = routes[0];
        const rawPath = (primary.path ?? []).map((pt) => ({
          lat: pt.lat,
          lng: pt.lng,
        }));

        if (rawPath.length < 2) {
          setError('Route returned insufficient geometry.');
          return null;
        }

        const distanceMi = primary.distanceMeters
          ? Number((primary.distanceMeters / 1609.344).toFixed(1))
          : computeTrackDistanceMi(rawPath);

        const defaultMph =
          travelMode === 'DRIVING' ? 35 : travelMode === 'WALKING' ? 3.2 : 11.5;
        const estimatedDurationMin = primary.durationMillis
          ? Math.max(10, Math.round(primary.durationMillis / 60000))
          : Math.round((distanceMi / defaultMph) * 60);

        // Downsample vertices to <= 250 for ElevationService path request
        const step = Math.max(1, Math.floor(rawPath.length / 200));
        const sampledVertices = rawPath.filter((_, idx) => idx % step === 0);
        if (sampledVertices[sampledVertices.length - 1] !== rawPath[rawPath.length - 1]) {
          sampledVertices.push(rawPath[rawPath.length - 1]);
        }

        let elevationGainFt = 0;
        let elevationProfile: ElevationSample[] = [];
        try {
          const elevator = new elevationLib.ElevationService();
          const elevResponse = await elevator.getElevationAlongPath({
            path: sampledVertices,
            samples: 96,
          });

          const results = elevResponse.results ?? [];
          elevationProfile = results.map((res, idx) => {
            const elevFt = Math.round(metersToFeet(res.elevation));
            const distMi = Number(
              ((idx / Math.max(1, results.length - 1)) * distanceMi).toFixed(2)
            );
            const lat = res.location?.lat() ?? sampledVertices[0].lat;
            const lng = res.location?.lng() ?? sampledVertices[0].lng;
            let gradePct = 0;
            if (idx > 0) {
              const prevFt = Math.round(metersToFeet(results[idx - 1].elevation));
              const diff = elevFt - prevFt;
              if (diff > 2.5) elevationGainFt += diff;
              const segFt = Math.max(
                100,
                (distanceMi / Math.max(1, results.length - 1)) * 5280
              );
              gradePct = Number(((diff / segFt) * 100).toFixed(1));
            }
            return {distanceMi: distMi, elevationFt: elevFt, lat, lng, gradePct};
          });
        } catch (elevErr: unknown) {
          const elevMsg = elevErr instanceof Error ? elevErr.message : String(elevErr);
          if (
            elevMsg.includes('OVER_QUERY_LIMIT') ||
            elevMsg.includes('RESOURCE_EXHAUSTED') ||
            elevMsg.includes('429')
          ) {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          }
          // Fall back cleanly without failing route calculation on REQUEST_DENIED
          const {resolveElevation} = await import('../services/elevationService');
          const sampledProfile: ElevationSample[] = [];
          const pickStep = Math.max(1, Math.floor(sampledVertices.length / 24));
          const demPts = sampledVertices.filter((_, idx) => idx % pickStep === 0);
          for (let i = 0; i < demPts.length; i++) {
            const pt = demPts[i];
            const res = await resolveElevation({
              latitude: pt.lat,
              longitude: pt.lng,
              gpsAltitudeM: null,
              gpsAltitudeAccuracyM: null,
              allowOnlineGoogleElevation: false,
            });
            const elevFt = res.elevationM !== null ? Math.round(res.elevationM * 3.28084) : 0;
            if (i > 0 && sampledProfile[i - 1]) {
              const diff = elevFt - sampledProfile[i - 1].elevationFt;
              if (diff > 2.5) elevationGainFt += diff;
            }
            sampledProfile.push({
              distanceMi: Number(((i / Math.max(1, demPts.length - 1)) * distanceMi).toFixed(2)),
              elevationFt: elevFt,
              lat: pt.lat,
              lng: pt.lng,
              gradePct: 0,
            });
          }
          elevationProfile = sampledProfile;
        }

        return {
          path: rawPath,
          distanceMi,
          estimatedDurationMin,
          elevationGainFt: Math.round(elevationGainFt),
          elevationProfile,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.includes('OVER_QUERY_LIMIT') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('429')
        ) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        setError(msg || 'Failed to compute Google Maps route & elevation.');
        return null;
      } finally {
        setIsComputing(false);
      }
    },
    [routesLib, elevationLib, isComputing]
  );

  const lookupPointElevationFt = useCallback(
    async (lat: number, lng: number): Promise<number | null> => {
      if (!elevationLib) return null;
      try {
        const elevator = new elevationLib.ElevationService();
        const {results} = await elevator.getElevationForLocations({
          locations: [{lat, lng}],
        });
        if (results && results[0]) {
          return Math.round(metersToFeet(results[0].elevation));
        }
        return null;
      } catch {
        return null;
      }
    },
    [elevationLib]
  );

  return {
    computeCyclingRoute,
    lookupPointElevationFt,
    isComputing,
    isReady: Boolean(routesLib && elevationLib),
    error,
  };
}
