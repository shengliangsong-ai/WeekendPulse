import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
  Pin,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  Camera,
  Copy,
  ExternalLink,
  Globe,
  Layers,
  LocateFixed,
  MapPin,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Share2,
  Video,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {useOnlineStatus} from '../hooks/usePWAInstall';
import {copyTextToClipboard} from '../services/clipboard';
import {haversineMeters} from '../services/gpsFilter';
import {loadStoredOfflineMapFeatures} from '../services/offlineMapPackService';
import {shareMediaRecords} from '../services/shareHelper';
import type {
  GpsPointRecord,
  MediaRecord,
  OfflineGeoFeature,
  SpeedUnit,
} from '../types/tracking';

interface OfflineTrailMapProps {
  points: GpsPointRecord[];
  mediaList?: MediaRecord[];
  isRecording?: boolean;
  heightClassName?: string;
  highlightCoord?: {lat: number; lng: number} | null;
  referenceCoursePoints?: Array<{lat: number; lng: number}>;
  speedUnit?: SpeedUnit;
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
  speedUnit = 'mph',
}: OfflineTrailMapProps) {
  const [mapMode, setMapMode] = useState<'offline' | 'google'>('offline');
  const [routeColorMode, setRouteColorMode] = useState<RouteColorMode>('accent');
  const [offlineFeatures, setOfflineFeatures] = useState<OfflineGeoFeature[]>([]);
  const [previewItem, setPreviewItem] = useState<{
    record: MediaRecord;
    url: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [viewZoom, setViewZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [boxSize, setBoxSize] = useState<{w: number; h: number}>({w: 680, h: 380});

  const handleCopyCoord = async (key: string, lat: number, lng: number) => {
    const ok = await copyTextToClipboard(`${lat.toFixed(5)}, ${lng.toFixed(5)}`);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    }
  };

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef<Map<number, {x: number; y: number}>>(new Map());
  const pinchStartRef = useRef<{dist: number; zoom: number} | null>(null);
  const dragMovedRef = useRef(false);
  const viewStateRef = useRef({zoom: 1, panX: 0, panY: 0});
  viewStateRef.current = {zoom: viewZoom, panX, panY};

  const apiKey = String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '').trim();
  const hasGoogleKey = Boolean(apiKey);
  const isOnline = useOnlineStatus();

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

  const clampZoom = (z: number) => Math.max(1, Math.min(8, z));
  const clampPan = useCallback((z: number, x: number, y: number) => {
    const curW = svgW / z;
    const curH = svgH / z;
    const maxX = Math.max(0, (svgW - curW) / 2);
    const maxY = Math.max(0, (svgH - curH) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const vbW = svgW / viewZoom;
  const vbH = svgH / viewZoom;
  const clampedPan = clampPan(viewZoom, panX, panY);
  const vbX = (svgW - vbW) / 2 + clampedPan.x;
  const vbY = (svgH - vbH) / 2 + clampedPan.y;

  const isZoomedOrPanned = viewZoom > 1.01 || Math.abs(clampedPan.x) > 0.5 || Math.abs(clampedPan.y) > 0.5;

  const setZoomClamped = useCallback(
    (nextZoom: number, anchorX?: number, anchorY?: number) => {
      const prev = viewStateRef.current;
      const z = clampZoom(nextZoom);
      if (z <= 1.01) {
        setViewZoom(1);
        setPanX(0);
        setPanY(0);
        return;
      }
      if (anchorX !== undefined && anchorY !== undefined) {
        const prevW = svgW / prev.zoom;
        const prevH = svgH / prev.zoom;
        const prevVbX = (svgW - prevW) / 2 + prev.panX;
        const prevVbY = (svgH - prevH) / 2 + prev.panY;
        const nextW = svgW / z;
        const nextH = svgH / z;
        const fx = (anchorX - prevVbX) / prevW;
        const fy = (anchorY - prevVbY) / prevH;
        const nextVbX = anchorX - fx * nextW;
        const nextVbY = anchorY - fy * nextH;
        const rawPanX = nextVbX - (svgW - nextW) / 2;
        const rawPanY = nextVbY - (svgH - nextH) / 2;
        const p = clampPan(z, rawPanX, rawPanY);
        setViewZoom(z);
        setPanX(p.x);
        setPanY(p.y);
      } else {
        const p = clampPan(z, prev.panX, prev.panY);
        setViewZoom(z);
        setPanX(p.x);
        setPanY(p.y);
      }
    },
    [clampPan]
  );

  const handleResetView = useCallback(() => {
    setViewZoom(1);
    setPanX(0);
    setPanY(0);
  }, []);

  const canShowGoogle = mapMode === 'google' && hasGoogleKey && isOnline;

  // Measure map viewport to project media pin overlays with pixel accuracy under xMidYMid meet
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBoxSize({w: rect.width, h: rect.height});
      }
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen, canShowGoogle]);

  // Escape closes media pin lightbox first, or fullscreen map otherwise
  useEffect(() => {
    if (!previewItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewItem]);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !previewItem) {
        setIsFullscreen(false);
        return;
      }
      if (previewItem || canShowGoogle) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomClamped(viewStateRef.current.zoom * 1.35);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoomClamped(viewStateRef.current.zoom / 1.35);
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetView();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isFullscreen, previewItem, canShowGoogle, setZoomClamped, handleResetView]);

  // Non-passive wheel zoom for offline SVG map
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || canShowGoogle) return;
    const onWheel = (e: WheelEvent) => {
      // Allow normal page scroll unless zoomed in, holding ctrl/meta, or fullscreen
      if (viewStateRef.current.zoom <= 1.01 && !e.ctrlKey && !e.metaKey && !isFullscreen) {
        return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cur = viewStateRef.current;
      const curW = svgW / cur.zoom;
      const curH = svgH / cur.zoom;
      const curVbX = (svgW - curW) / 2 + cur.panX;
      const curVbY = (svgH - curH) / 2 + cur.panY;
      const svgAspect = curW / curH;
      const boxAspect = rect.width / Math.max(1, rect.height);
      let renderW = rect.width;
      let renderH = rect.height;
      let offsetX = 0;
      let offsetY = 0;
      if (boxAspect > svgAspect) {
        renderW = rect.height * svgAspect;
        offsetX = (rect.width - renderW) / 2;
      } else {
        renderH = rect.width / svgAspect;
        offsetY = (rect.height - renderH) / 2;
      }
      const anchorX = curVbX + ((e.clientX - rect.left - offsetX) / Math.max(1, renderW)) * curW;
      const anchorY = curVbY + ((e.clientY - rect.top - offsetY) / Math.max(1, renderH)) * curH;
      const factor = e.deltaY < 0 ? 1.25 : 1 / 1.25;
      setZoomClamped(cur.zoom * factor, anchorX, anchorY);
    };
    el.addEventListener('wheel', onWheel, {passive: false});
    return () => el.removeEventListener('wheel', onWheel);
  }, [canShowGoogle, isFullscreen, setZoomClamped]);

  // Compute rendered SVG box inside container (matches preserveAspectRatio="xMidYMid meet")
  const svgRect = useMemo(() => {
    const svgAspect = vbW / vbH;
    const boxAspect = boxSize.w / Math.max(1, boxSize.h);
    if (boxAspect > svgAspect) {
      const renderW = boxSize.h * svgAspect;
      return {renderW, renderH: boxSize.h, offsetX: (boxSize.w - renderW) / 2, offsetY: 0};
    }
    const renderH = boxSize.w / svgAspect;
    return {renderW: boxSize.w, renderH, offsetX: 0, offsetY: (boxSize.h - renderH) / 2};
  }, [boxSize.w, boxSize.h, vbW, vbH]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (canShowGoogle) return;
    if ((e.target as HTMLElement).closest('button')) return;
    pointersRef.current.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = {dist: Math.max(1, dist), zoom: viewStateRef.current.zoom};
      dragMovedRef.current = true;
    } else if (pointersRef.current.size === 1) {
      dragMovedRef.current = false;
      if (viewStateRef.current.zoom > 1.01) {
        setIsDragging(true);
      }
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore synthetic events
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (canShowGoogle) return;
    const prevPt = pointersRef.current.get(e.pointerId);
    if (!prevPt) return;
    pointersRef.current.set(e.pointerId, {x: e.clientX, y: e.clientY});

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const scale = dist / pinchStartRef.current.dist;
      setZoomClamped(pinchStartRef.current.zoom * scale);
      return;
    }

    if (pointersRef.current.size === 1 && viewStateRef.current.zoom > 1.01) {
      const dxPx = e.clientX - prevPt.x;
      const dyPx = e.clientY - prevPt.y;
      if (Math.hypot(dxPx, dyPx) > 1.5) dragMovedRef.current = true;
      const cur = viewStateRef.current;
      const curW = svgW / cur.zoom;
      const curH = svgH / cur.zoom;
      const dxSvg = -(dxPx / Math.max(1, svgRect.renderW)) * curW;
      const dySvg = -(dyPx / Math.max(1, svgRect.renderH)) * curH;
      const next = clampPan(cur.zoom, cur.panX + dxSvg, cur.panY + dySvg);
      setPanX(next.x);
      setPanY(next.y);
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      setIsDragging(false);
    }
  };

  const mapCard = (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-[9999] flex flex-col bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'
          : 'relative overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm'
      }
    >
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
      <div
        ref={viewportRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onDoubleClick={() => {
          if (canShowGoogle) return;
          if (viewZoom >= 3.5) handleResetView();
          else setZoomClamped(viewZoom * 2);
        }}
        className={`relative w-full overflow-hidden ${
          isFullscreen ? 'flex-1 min-h-0' : heightClassName
        } ${
          !canShowGoogle
            ? viewZoom > 1.01
              ? isDragging
                ? 'cursor-grabbing touch-none'
                : 'cursor-grab touch-none'
              : isFullscreen
                ? 'touch-none'
                : 'touch-pan-y'
            : ''
        }`}
      >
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
            viewBox={`${vbX.toFixed(2)} ${vbY.toFixed(2)} ${vbW.toFixed(2)} ${vbH.toFixed(2)}`}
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

        {/* Clickable Media Pins Overlay in Offline Vector Mode (viewBox-synced) */}
        {!canShowGoogle &&
          positionedMedia.map((m) => {
            const leftPx = svgRect.offsetX + ((m.x - vbX) / vbW) * svgRect.renderW;
            const topPx = svgRect.offsetY + ((m.y - vbY) / vbH) * svgRect.renderH;
            if (
              leftPx < -16 ||
              leftPx > boxSize.w + 16 ||
              topPx < -16 ||
              topPx > boxSize.h + 16
            ) {
              return null;
            }
            return (
              <button
                key={m.record.id}
                type="button"
                onClick={() => handleOpenMedia(m.record)}
                style={{
                  left: `${leftPx.toFixed(1)}px`,
                  top: `${topPx.toFixed(1)}px`,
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
            );
          })}

        {/* Floating Zoom, Pan Recenter & Fullscreen Controls */}
        <div className="absolute top-2 right-2 flex flex-col gap-1.5 z-10">
          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            className="w-8 h-8 rounded-lg border border-slate-200 bg-white/95 text-slate-800 shadow-sm hover:bg-slate-50 flex items-center justify-center"
            aria-label={isFullscreen ? 'Exit fullscreen map' : 'Open fullscreen map'}
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen map'}
          >
            {isFullscreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>

          {!canShowGoogle && (
            <>
              <button
                type="button"
                disabled={viewZoom >= 8}
                onClick={() => setZoomClamped(viewZoom * 1.5)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white/95 text-slate-800 shadow-sm hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center"
                aria-label="Zoom in map"
                title="Zoom in"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={viewZoom <= 1.01}
                onClick={() => setZoomClamped(viewZoom / 1.5)}
                className="w-8 h-8 rounded-lg border border-slate-200 bg-white/95 text-slate-800 shadow-sm hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center"
                aria-label="Zoom out map"
                title="Zoom out"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              {isZoomedOrPanned && (
                <button
                  type="button"
                  onClick={handleResetView}
                  className="w-8 h-8 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 shadow-sm hover:bg-amber-100 flex items-center justify-center"
                  aria-label="Recenter map"
                  title="Reset view"
                >
                  <LocateFixed className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}
        </div>

        {/* Top-Left North Compass Badge, Zoom Readout & Route Color Legend */}
        <div className="pointer-events-none absolute top-2 left-2 flex flex-wrap items-center gap-1.5 z-10">
          {!canShowGoogle && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white/90 px-2 py-1 text-[10px] font-bold text-slate-700 shadow-sm backdrop-blur-sm">
              <span className="inline-flex items-center gap-0.5 text-slate-900">
                <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                  <polygon points="5,1 8.5,9 5,7 1.5,9" fill="#EA580C" />
                </svg>
                N
              </span>
              {viewZoom > 1.05 && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="font-mono tabular-nums text-amber-800">
                    {viewZoom.toFixed(1)}×
                  </span>
                </>
              )}
            </div>
          )}
          {routeColorMode !== 'accent' && colorMetric.valid && (
            <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white/90 px-2.5 py-1 text-[10px] font-semibold text-slate-700 shadow-sm backdrop-blur-sm">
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
        </div>

        {/* Dynamic Distance Scale Bar (Offline Vector Mode) */}
        {!canShowGoogle && (() => {
          const lngSpanVisible =
            (vbW / Math.max(1, svgW - pad * 2)) * (bounds.maxLng - bounds.minLng);
          const midLat = (bounds.minLat + bounds.maxLat) / 2;
          const visibleMetersX = haversineMeters(
            midLat,
            bounds.minLng,
            midLat,
            bounds.minLng + lngSpanVisible
          );
          const metersPerPx = visibleMetersX / Math.max(1, svgRect.renderW);
          if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return null;

          const maxBarPx = 96;
          let barPx = 0;
          let label = '';
          if (speedUnit === 'mph') {
            const ftPerPx = metersPerPx * 3.28084;
            const stepsFt = [
              50, 100, 200, 500, 1000, 1320, 2640, 5280, 10560, 26400, 52800,
              105600, 264000, 528000,
            ];
            let chosen = stepsFt[0];
            for (const s of stepsFt) {
              if (s / ftPerPx <= maxBarPx) chosen = s;
            }
            barPx = Math.max(24, Math.min(maxBarPx, Math.round(chosen / ftPerPx)));
            if (chosen >= 5280) {
              const mi = chosen / 5280;
              label = `${Number.isInteger(mi) ? mi : mi.toFixed(1)} mi`;
            } else if (chosen === 2640) {
              label = '0.5 mi';
            } else if (chosen === 1320) {
              label = '0.25 mi';
            } else {
              label = `${chosen} ft`;
            }
          } else {
            const stepsM = [
              10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000,
              100000,
            ];
            let chosen = stepsM[0];
            for (const s of stepsM) {
              if (s / metersPerPx <= maxBarPx) chosen = s;
            }
            barPx = Math.max(24, Math.min(maxBarPx, Math.round(chosen / metersPerPx)));
            label = chosen >= 1000 ? `${chosen / 1000} km` : `${chosen} m`;
          }

          return (
            <div className="pointer-events-none absolute bottom-10 left-2 z-10 inline-flex flex-col items-start gap-0.5 rounded-md bg-white/85 px-2 py-1 backdrop-blur-sm border border-slate-200/80 shadow-sm">
              <span className="text-[10px] font-mono font-bold text-slate-700 leading-none">
                {label}
              </span>
              <span
                style={{width: `${barPx}px`}}
                className="block h-1.5 border-x-2 border-b-2 border-slate-800 rounded-b-[1px]"
              />
            </div>
          );
        })()}

        {/* Coordinate Footer Strip */}
        <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2 text-[11px] font-mono text-slate-700 bg-white/90 border border-slate-200 backdrop-blur-sm px-2.5 py-1 rounded-lg shadow-sm z-10">
          {points.length > 0 ? (
            <div className="inline-flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() =>
                  void handleCopyCoord(
                    'footer',
                    points[points.length - 1].latitude,
                    points[points.length - 1].longitude
                  )
                }
                className="inline-flex items-center gap-1 hover:text-slate-950 truncate"
                title="Copy coordinates"
              >
                <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                <span className="truncate">
                  {copiedKey === 'footer'
                    ? 'Copied!'
                    : `${points[points.length - 1].latitude.toFixed(5)}, ${points[
                        points.length - 1
                      ].longitude.toFixed(5)}`}
                </span>
                <Copy className="w-2.5 h-2.5 opacity-60 shrink-0" />
              </button>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${points[points.length - 1].latitude},${points[points.length - 1].longitude}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-sans font-semibold text-sky-700 hover:text-sky-900 hover:underline inline-flex items-center gap-0.5 shrink-0"
                title="Open in Google Maps"
              >
                Maps
                <ExternalLink className="w-2.5 h-2.5" />
              </a>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3 text-emerald-600" />
              Waiting for coordinates
            </span>
          )}
          <span className="shrink-0">
            {points.length} GPS pts · {mediaList.length} media
          </span>
        </div>
      </div>

      {/* Media Lightbox Preview */}
      {previewItem && (
        <div
          className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPreviewItem(null);
            }
          }}
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="text-sm font-semibold text-slate-900 truncate">
                {previewItem.record.mediaType === 'video' ? 'Video Clip' : 'Photo'}{' '}
                · {new Date(previewItem.record.timestamp).toLocaleTimeString()}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void shareMediaRecords([previewItem.record], 'Weekend Pulse Media')}
                  className="min-h-[36px] px-2.5 rounded-lg border border-sky-200 bg-sky-50 text-sky-800 text-xs font-semibold hover:bg-sky-100 inline-flex items-center gap-1"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Close media preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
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
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs font-mono text-slate-500">
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyCoord(
                      'preview',
                      previewItem.record.latitude as number,
                      previewItem.record.longitude as number
                    )
                  }
                  className="inline-flex items-center gap-1 hover:text-slate-900"
                  title="Copy coordinates"
                >
                  <MapPin className="w-3.5 h-3.5 text-emerald-600" />
                  <span>
                    {copiedKey === 'preview'
                      ? 'Copied!'
                      : `${previewItem.record.latitude.toFixed(5)}, ${previewItem.record.longitude.toFixed(5)}`}
                  </span>
                  <Copy className="w-3 h-3 opacity-60" />
                </button>
                <a
                  href={`https://www.google.com/maps/search/?api=1&query=${previewItem.record.latitude},${previewItem.record.longitude}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-sans font-semibold text-sky-700 hover:text-sky-900 hover:underline inline-flex items-center gap-1"
                >
                  Open in Maps
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return isFullscreen && typeof document !== 'undefined'
    ? createPortal(mapCard, document.body)
    : mapCard;
}
