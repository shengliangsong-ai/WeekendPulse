import {
  ArrowLeft,
  Check,
  ExternalLink,
  FileCode2,
  Film,
  Link2,
  MapPin,
  Printer,
  Video,
} from 'lucide-react';
import {useMemo, useState} from 'react';
import {copyTextToClipboard} from '../services/clipboard';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import type {GeneratedVideoResult} from '../services/videoGenerator';
import type {ElevationSample} from '../types/cycling';
import type {
  GpsPointRecord,
  MediaRecord,
  SpeedUnit,
  TrackingSession,
} from '../types/tracking';
import {ElevationProfileChart} from './ElevationProfileChart';
import {OfflineTrailMap} from './OfflineTrailMap';
import {SpeedProfileChart, type SpeedSample} from './SpeedProfileChart';

interface TripShowcaseViewProps {
  session: TrackingSession;
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  mediaUrls: Record<string, string>;
  speedUnit: SpeedUnit;
  generatedVideo: GeneratedVideoResult | null;
  generatedVideoUrl: string | null;
  onBackToStudio: (focus?: 'video') => void;
  onPrintPdf: () => void;
  onExportHtml?: () => Promise<void>;
}

interface EnrichedMediaItem {
  record: MediaRecord;
  url?: string;
  nearestElevationM: number | null;
  nearestSpeedMps: number | null;
  timeText: string;
}

function extractYouTubeIdFromFields(
  youtubeVideoId?: string | null,
  youtubeUrl?: string | null
): string | null {
  if (youtubeVideoId && /^[A-Za-z0-9_-]{6,15}$/.test(youtubeVideoId)) {
    return youtubeVideoId;
  }
  if (!youtubeUrl) return null;
  try {
    const parsed = new URL(youtubeUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0];
      return id && /^[A-Za-z0-9_-]{6,15}$/.test(id) ? id : null;
    }
    if (host.endsWith('youtube.com')) {
      const id = parsed.searchParams.get('v');
      return id && /^[A-Za-z0-9_-]{6,15}$/.test(id) ? id : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractYouTubeEmbedId(session: TrackingSession): string | null {
  return extractYouTubeIdFromFields(session.youtubeVideoId, session.youtubeUrl);
}

export function TripShowcaseView({
  session,
  points,
  mediaList,
  mediaUrls,
  speedUnit,
  generatedVideo,
  generatedVideoUrl,
  onBackToStudio,
  onPrintPdf,
  onExportHtml,
}: TripShowcaseViewProps) {
  const [chartTab, setChartTab] = useState<'elevation' | 'speed'>('elevation');
  const [highlightCoord, setHighlightCoord] = useState<{lat: number; lng: number} | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [exportingHtml, setExportingHtml] = useState(false);

  const elevationSamples: ElevationSample[] = useMemo(() => {
    if (points.length < 2) return [];
    const totalM = Math.max(1, session.totalDistanceM);
    const out: ElevationSample[] = [];
    let accDistM = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (i > 0) {
        const prev = points[i - 1];
        accDistM += Math.hypot(
          (pt.latitude - prev.latitude) * 111_111,
          (pt.longitude - prev.longitude) * 88_000
        );
      }
      if (pt.altitude !== null && Number.isFinite(pt.altitude)) {
        const distMi =
          speedUnit === 'mph'
            ? Number((accDistM / 1609.344 || (i / (points.length - 1)) * (totalM / 1609.344)).toFixed(2))
            : Number((accDistM / 1000 || (i / (points.length - 1)) * (totalM / 1000)).toFixed(2));
        const elevDisplay = speedUnit === 'mph' ? Math.round(pt.altitude * 3.28084) : Math.round(pt.altitude);
        out.push({
          distanceMi: distMi,
          elevationFt: elevDisplay,
          lat: pt.latitude,
          lng: pt.longitude,
          gradePct: 0,
        });
      }
    }
    return out;
  }, [points, session.totalDistanceM, speedUnit]);

  const speedSamples: SpeedSample[] = useMemo(() => {
    if (points.length < 2) return [];
    const out: SpeedSample[] = [];
    let accDistM = 0;
    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      if (i > 0) {
        const prev = points[i - 1];
        accDistM += Math.hypot(
          (pt.latitude - prev.latitude) * 111_111,
          (pt.longitude - prev.longitude) * 88_000
        );
      }
      out.push({
        distanceM: accDistM,
        speedMps: pt.speed ?? 0,
        timestamp: pt.timestamp,
        lat: pt.latitude,
        lng: pt.longitude,
      });
    }
    return out;
  }, [points]);

  const timelineItems: EnrichedMediaItem[] = useMemo(() => {
    const sorted = [...mediaList].sort((a, b) => a.timestamp - b.timestamp);
    return sorted.map((record) => {
      let nearest: GpsPointRecord | null = null;
      if (points.length > 0) {
        let bestDelta = Infinity;
        for (const p of points) {
          const delta =
            record.latitude !== null && record.longitude !== null
              ? Math.hypot(p.latitude - record.latitude, p.longitude - record.longitude)
              : Math.abs(p.timestamp - record.timestamp) / 1_000_000;
          if (delta < bestDelta) {
            bestDelta = delta;
            nearest = p;
          }
        }
      }
      return {
        record,
        url: mediaUrls[record.id],
        nearestElevationM: nearest?.altitude ?? null,
        nearestSpeedMps: nearest?.speed ?? null,
        timeText: new Date(record.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
    });
  }, [mediaList, mediaUrls, points]);

  const youtubeEmbedId = extractYouTubeEmbedId(session);
  const publishedOriginalClips = useMemo(
    () =>
      mediaList
        .filter((m) => m.mediaType === 'video' && Boolean(m.youtubeUrl))
        .map((m) => ({
          record: m,
          embedId: extractYouTubeIdFromFields(m.youtubeVideoId, m.youtubeUrl),
        })),
    [mediaList]
  );
  const startDateLabel = new Date(session.startTime).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const startTimeLabel = new Date(session.startTime).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const photoCount = mediaList.filter((m) => m.mediaType === 'photo').length;
  const clipCount = mediaList.filter((m) => m.mediaType === 'video').length;

  const handleCopyShareLink = async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('trip', session.id);
    url.searchParams.set('view', 'showcase');
    const ok = await copyTextToClipboard(url.toString());
    setCopiedLink(ok);
    if (ok) {
      window.setTimeout(() => setCopiedLink(false), 2500);
    }
  };

  return (
    <article className="space-y-8 pb-8">
      {/* Action Bar (hidden when printing) */}
      <div className="print:hidden flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onBackToStudio()}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Studio
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyShareLink()}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            {copiedLink ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                Link Copied
              </>
            ) : (
              <>
                <Link2 className="w-3.5 h-3.5 text-slate-600" />
                Copy Device Link
              </>
            )}
          </button>
          {onExportHtml && (
            <button
              type="button"
              disabled={exportingHtml}
              onClick={() => {
                setExportingHtml(true);
                void onExportHtml().finally(() => setExportingHtml(false));
              }}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <FileCode2 className="w-3.5 h-3.5 text-slate-600" />
              {exportingHtml ? 'Exporting...' : 'Export HTML'}
            </button>
          )}
          <button
            type="button"
            onClick={onPrintPdf}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Printer className="w-3.5 h-3.5 text-slate-600" />
            Export PDF
          </button>
        </div>
      </div>

      {/* Editorial Trip Header */}
      <header className="space-y-3 border-b border-slate-200 pb-6">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <span>{startDateLabel}</span>
          <span aria-hidden="true">·</span>
          <span>Started {startTimeLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{points.length} GPS fixes</span>
          {mediaList.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {photoCount} photo{photoCount === 1 ? '' : 's'}
                {clipCount > 0 ? `, ${clipCount} clip${clipCount === 1 ? '' : 's'}` : ''}
              </span>
            </>
          )}
        </div>

        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
          {session.title}
        </h1>

        {(session.startAddress || session.endAddress) && (
          <p className="text-sm text-slate-600 max-w-3xl">
            {session.startAddress ?? 'Start point'}
            {session.endAddress && session.endAddress !== session.startAddress
              ? ` to ${session.endAddress}`
              : ''}
          </p>
        )}
      </header>

      {/* Featured Short Video Hero */}
      <section aria-label="Trip recap video" className="space-y-2.5">
        {generatedVideoUrl && generatedVideo ? (
          <div className="rounded-2xl overflow-hidden bg-slate-950 border border-slate-200">
            <video
              src={generatedVideoUrl}
              controls
              playsInline
              className="w-full max-h-[520px] bg-black"
            />
            <div className="px-4 py-2.5 bg-slate-900 text-xs text-slate-200 flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">Generated Trip Short Video</span>
              <span className="font-mono tabular-nums text-slate-400">
                {generatedVideo.durationSec}s · {(generatedVideo.blob.size / (1024 * 1024)).toFixed(1)} MB ·{' '}
                {generatedVideo.isMp4 ? 'MP4' : 'WebM'}
              </span>
            </div>
          </div>
        ) : youtubeEmbedId ? (
          <div className="rounded-2xl overflow-hidden bg-slate-950 border border-slate-200">
            <div className="aspect-video w-full">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${youtubeEmbedId}`}
                title={session.youtubeTitle || session.title}
                className="w-full h-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
            {session.youtubeUrl && (
              <div className="px-4 py-2.5 bg-slate-900 text-xs text-slate-200 flex items-center justify-between gap-2">
                <span className="font-medium truncate">
                  {session.youtubeTitle || session.title}
                </span>
                <a
                  href={session.youtubeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-amber-400 hover:underline whitespace-nowrap shrink-0"
                >
                  Open on YouTube
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            )}
          </div>
        ) : (
          <div className="print:hidden rounded-2xl border border-slate-200 bg-white px-6 py-8 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1 max-w-xl">
              <h2 className="text-base font-bold text-slate-900">
                No recap video attached yet
              </h2>
              <p className="text-sm text-slate-600">
                Generate a fast-forward route video with your selected photos and clips in the studio, or link an uploaded YouTube video to feature it here.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onBackToStudio('video')}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <Film className="w-4 h-4" />
              Open Video Studio
            </button>
          </div>
        )}
      </section>

      {/* Published Original Clips on YouTube */}
      {publishedOriginalClips.length > 0 && (
        <section aria-label="Published original clips on YouTube" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Published Original Clips on YouTube
            </h2>
            <span className="text-xs text-slate-500">
              {publishedOriginalClips.length} clip{publishedOriginalClips.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {publishedOriginalClips.map(({record, embedId}, idx) => {
              const label = record.youtubeTitle || record.caption || `Original Clip #${idx + 1}`;
              return (
                <div
                  key={record.id}
                  className="rounded-2xl overflow-hidden bg-slate-950 border border-slate-200 flex flex-col"
                >
                  {embedId && (
                    <div className="aspect-video w-full">
                      <iframe
                        src={`https://www.youtube-nocookie.com/embed/${embedId}`}
                        title={label}
                        className="w-full h-full border-0"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                      />
                    </div>
                  )}
                  <div className="px-4 py-2.5 bg-slate-900 text-xs text-slate-200 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium truncate">{label}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {new Date(record.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        {record.durationSec ? ` · ${record.durationSec}s` : ''}
                      </div>
                    </div>
                    {record.youtubeUrl && (
                      <a
                        href={record.youtubeUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-amber-400 hover:underline whitespace-nowrap shrink-0"
                      >
                        Watch
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Primary Metrics Strip */}
      <section
        aria-label="Trip summary metrics"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-5 py-5 border-y border-slate-200"
      >
        <div>
          <div className="text-xs text-slate-500">Distance</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatDistance(session.totalDistanceM, speedUnit)}
            <span className="ml-1 text-sm font-normal text-slate-500">
              {distanceUnitLabel(speedUnit)}
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Duration</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatElapsedClock(session.totalDurationSec)}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Average Speed</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatSpeed(session.averageSpeedMps, speedUnit)}
            <span className="ml-1 text-sm font-normal text-slate-500">
              {speedUnitLabel(speedUnit)}
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Max Speed</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {formatSpeed(session.maximumSpeedMps, speedUnit)}
            <span className="ml-1 text-sm font-normal text-slate-500">
              {speedUnitLabel(speedUnit)}
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Elevation Gain</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {session.elevationSource === 'unavailable' && session.elevationGainM === 0
              ? '—'
              : `+${formatElevation(session.elevationGainM, speedUnit)}`}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Elevation Loss</div>
          <div className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {session.elevationSource === 'unavailable' && session.elevationLossM === 0
              ? '—'
              : `-${formatElevation(session.elevationLossM, speedUnit)}`}
          </div>
        </div>
      </section>

      {/* Route Map + Elevation / Speed Profile */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-7 flex flex-col">
          <OfflineTrailMap
            points={points}
            mediaList={mediaList}
            highlightCoord={highlightCoord}
            heightClassName="h-80 lg:h-full lg:min-h-[340px]"
            speedUnit={speedUnit}
          />
        </div>
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                {chartTab === 'elevation' ? 'Elevation Profile' : 'Speed Profile'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {chartTab === 'elevation'
                  ? `Source: ${session.elevationSource}`
                  : `Peak ${formatSpeed(session.maximumSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              <button
                type="button"
                onClick={() => setChartTab('elevation')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  chartTab === 'elevation'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Elevation
              </button>
              <button
                type="button"
                onClick={() => setChartTab('speed')}
                className={`min-h-[32px] px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  chartTab === 'speed'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Speed
              </button>
            </div>
          </div>

          {chartTab === 'elevation' ? (
            elevationSamples.length >= 2 ? (
              <div className="mt-4">
                <ElevationProfileChart
                  samples={elevationSamples}
                  speedUnit={speedUnit}
                  height={230}
                  onHoverSample={(sample) =>
                    setHighlightCoord(
                      sample?.lat !== undefined && sample?.lng !== undefined
                        ? {lat: sample.lat, lng: sample.lng}
                        : null
                    )
                  }
                />
              </div>
            ) : (
              <div className="my-auto py-10 text-center text-sm text-slate-500">
                Elevation data unavailable for this trip.
              </div>
            )
          ) : (
            <div className="mt-4">
              <SpeedProfileChart
                samples={speedSamples}
                speedUnit={speedUnit}
                height={230}
                onHoverSample={(sample) =>
                  setHighlightCoord(sample ? {lat: sample.lat, lng: sample.lng} : null)
                }
              />
            </div>
          )}
        </div>
      </section>

      {/* Chronological Moments Timeline */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2">
          <h2 className="text-lg font-bold text-slate-900">Trip Timeline &amp; Moments</h2>
          <span className="text-xs text-slate-500">
            {timelineItems.length} captured item{timelineItems.length === 1 ? '' : 's'}
          </span>
        </div>

        {timelineItems.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            No photos or video clips were saved for this trip.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {timelineItems.map((item) => {
              const coord =
                item.record.latitude !== null && item.record.longitude !== null
                  ? {lat: item.record.latitude, lng: item.record.longitude}
                  : null;
              return (
                <figure
                  key={item.record.id}
                  onMouseEnter={() => coord && setHighlightCoord(coord)}
                  onMouseLeave={() => setHighlightCoord(null)}
                  className="space-y-2.5"
                >
                  <div className="rounded-2xl overflow-hidden bg-slate-900 aspect-[4/3] border border-slate-200 flex items-center justify-center">
                    {item.url ? (
                      item.record.mediaType === 'video' ? (
                        <video
                          src={item.url}
                          controls
                          playsInline
                          className="w-full h-full object-cover bg-black"
                        />
                      ) : (
                        <img
                          src={item.url}
                          alt={item.record.caption || `Trip photo from ${item.timeText}`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      )
                    ) : (
                      <div className="text-slate-400 text-xs flex flex-col items-center gap-1.5">
                        <Video className="w-6 h-6" />
                        <span>Media preview unavailable</span>
                      </div>
                    )}
                  </div>
                  <figcaption className="space-y-1 px-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-slate-500">
                      <span>{item.timeText}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.record.mediaType === 'video'
                          ? `Clip${item.record.durationSec ? ` (${item.record.durationSec}s)` : ''}`
                          : 'Photo'}
                      </span>
                      {item.nearestElevationM !== null && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatElevation(item.nearestElevationM, speedUnit)}</span>
                        </>
                      )}
                      {item.nearestSpeedMps !== null && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {formatSpeed(item.nearestSpeedMps, speedUnit)} {speedUnitLabel(speedUnit)}
                          </span>
                        </>
                      )}
                    </div>
                    {item.record.caption?.trim() && (
                      <p className="text-sm font-medium text-slate-900">
                        {item.record.caption.trim()}
                      </p>
                    )}
                    {coord && (
                      <p className="text-[11px] font-mono tabular-nums text-slate-400">
                        {coord.lat.toFixed(5)}, {coord.lng.toFixed(5)}
                      </p>
                    )}
                  </figcaption>
                </figure>
              );
            })}
          </div>
        )}
      </section>

      {/* Structured Trip Details Ledger */}
      <footer className="border-t border-slate-200 pt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs text-slate-600">
        <div className="flex items-start gap-2">
          <MapPin className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-slate-900">Start Coordinates</div>
            <div className="font-mono tabular-nums mt-0.5">
              {session.startCoordinates
                ? `${session.startCoordinates.latitude.toFixed(5)}, ${session.startCoordinates.longitude.toFixed(5)}`
                : 'Unavailable'}
            </div>
            {session.startAddress && <div className="mt-0.5">{session.startAddress}</div>}
          </div>
        </div>
        <div className="flex items-start gap-2">
          <MapPin className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-semibold text-slate-900">End Coordinates</div>
            <div className="font-mono tabular-nums mt-0.5">
              {session.endCoordinates
                ? `${session.endCoordinates.latitude.toFixed(5)}, ${session.endCoordinates.longitude.toFixed(5)}`
                : 'Unavailable'}
            </div>
            {session.endAddress && <div className="mt-0.5">{session.endAddress}</div>}
          </div>
        </div>
        <div className="space-y-1">
          <div className="font-semibold text-slate-900">Recorded Telemetry</div>
          <div className="font-mono tabular-nums">
            {points.length} GPS samples · Elevation: {session.elevationSource}
          </div>
          {session.avgHeartRateBpm != null && (
            <div className="font-mono tabular-nums text-rose-700">
              Heart Rate: {session.avgHeartRateBpm} bpm avg
              {session.maxHeartRateBpm != null ? ` / ${session.maxHeartRateBpm} bpm max` : ''}
            </div>
          )}
          {session.notes?.trim() && <p className="text-slate-700 pt-1">{session.notes.trim()}</p>}
        </div>
      </footer>
    </article>
  );
}
