import {
  Calendar,
  Camera,
  Download,
  ExternalLink,
  FileText,
  Film,
  Link2,
  Play,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import type {ActivityType, OwnerProfile, RideEvent} from '../types/cycling';
import {downloadEventPdf} from '../services/eventPdf';
import {downloadEventGpx, downloadEventJson, formatDuration, parseGpxText} from '../services/geoUtils';
import {idbCache} from '../services/indexedDb';
import {OwnerAuthRequiredError, ownerFetch} from '../services/ownerSession';

interface EventsArchiveViewProps {
  events: RideEvent[];
  ownerProfile?: OwnerProfile | null;
  initialActivityFilter?: 'all' | ActivityType;
  isOwner?: boolean;
  onOpenEvent: (event: RideEvent) => void;
  onEventImported: (event: RideEvent) => void;
  onEventDeleted?: (eventId: string) => void;
  onRequireOwnerAuth: () => void;
}

const REGIONS = ['all', 'Marin', 'Peninsula', 'East Bay', 'San Francisco', 'South Bay'] as const;
const ACTIVITY_FILTERS: Array<'all' | ActivityType> = [
  'all',
  'Cycling',
  'Hiking',
  'Golf',
  'Driving',
  'Boating',
  'Skiing',
  'Running',
  'Other Sport',
];

export function EventsArchiveView({
  events,
  ownerProfile,
  initialActivityFilter = 'all',
  isOwner = false,
  onOpenEvent,
  onEventImported,
  onEventDeleted,
  onRequireOwnerAuth,
}: EventsArchiveViewProps) {
  const [query, setQuery] = useState('');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [activityFilter, setActivityFilter] = useState<'all' | ActivityType>(
    initialActivityFilter
  );
  const [videoFilter, setVideoFilter] = useState<'all' | 'with-video' | 'needs-video'>('all');
  const [importActivity, setImportActivity] = useState<ActivityType>('Cycling');
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setActivityFilter(initialActivityFilter);
  }, [initialActivityFilter]);

  const filteredEvents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      const evActivity = ev.activityType ?? 'Cycling';
      if (regionFilter !== 'all' && ev.region !== regionFilter) return false;
      if (activityFilter !== 'all' && evActivity !== activityFilter) return false;
      if (videoFilter === 'with-video' && !ev.youtubeUrl) return false;
      if (videoFilter === 'needs-video' && Boolean(ev.youtubeUrl)) return false;
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.routeName.toLowerCase().includes(q) ||
        ev.region.toLowerCase().includes(q) ||
        evActivity.toLowerCase().includes(q) ||
        ev.date.includes(q) ||
        ev.notes.toLowerCase().includes(q) ||
        (ev.recordedBy ?? '').toLowerCase().includes(q)
      );
    });
  }, [events, query, regionFilter, activityFilter, videoFilter]);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportStatus(null);
    try {
      const text = await file.text();
      const isGpx =
        file.name.toLowerCase().endsWith('.gpx') || text.trimStart().startsWith('<');

      if (isGpx) {
        const parsed = parseGpxText(text);
        const avgSpeedMph = Number(
          (parsed.distanceMi / Math.max(0.1, parsed.durationMin / 60)).toFixed(1)
        );
        const res = await ownerFetch('/api/events', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            title: parsed.name,
            activityType: importActivity,
            date: parsed.date,
            startTime: '07:30 AM',
            region: 'Marin',
            routeId: 'imported-gpx',
            routeName: parsed.name,
            distanceMi: parsed.distanceMi,
            elevationGainFt: parsed.elevationGainFt,
            durationMin: parsed.durationMin,
            avgSpeedMph,
            riderCount: 1,
            notes: `Imported ${importActivity} GPX (${file.name}).`,
            path: parsed.points.map((pt) => ({lat: pt.lat, lng: pt.lng})),
            elevationProfile: parsed.elevationProfile,
            ...(parsed.avgHeartRateBpm !== undefined
              ? {avgHeartRateBpm: parsed.avgHeartRateBpm}
              : {}),
            ...(parsed.maxHeartRateBpm !== undefined
              ? {maxHeartRateBpm: parsed.maxHeartRateBpm}
              : {}),
            ...(parsed.biometricSamples ? {biometricSamples: parsed.biometricSamples} : {}),
            status: 'completed',
            attendeeIds: [],
          }),
        });
        if (!res.ok) {
          const body = (await res.json()) as {error?: string};
          throw new Error(body.error ?? 'Failed to save imported GPX trip');
        }
        const imported = (await res.json()) as RideEvent;
        await idbCache.saveEvent(imported);
        onEventImported(imported);
        setImportStatus(
          `Imported ${imported.activityType ?? 'Cycling'} GPX: ${imported.title} (${imported.distanceMi} mi, +${imported.elevationGainFt} ft${
            imported.avgHeartRateBpm ? `, ${imported.avgHeartRateBpm} bpm` : ''
          })`
        );
      } else {
        const parsed = JSON.parse(text) as Partial<RideEvent>;
        const res = await ownerFetch('/api/events/import', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(parsed),
        });
        if (!res.ok) {
          const body = (await res.json()) as {error?: string};
          throw new Error(body.error ?? 'Failed to import trip JSON');
        }
        const imported = (await res.json()) as RideEvent;
        await idbCache.saveEvent(imported);
        onEventImported(imported);
        setImportStatus(`Imported trip JSON: ${imported.title}`);
      }
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setImportStatus(
          err instanceof Error ? err.message : 'Invalid JSON or GPX trip file.'
        );
      }
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    setDeletingId(eventId);
    setImportStatus(null);
    try {
      const res = await ownerFetch(`/api/events/${encodeURIComponent(eventId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to delete event');
      }
      await idbCache.deleteEvent(eventId);
      setConfirmDeleteId(null);
      onEventDeleted?.(eventId);
      setImportStatus('Event removed from archive.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setImportStatus(err instanceof Error ? err.message : 'Unable to delete event.');
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Trip Archive &amp; Biometrics
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Search cycling, hiking, driving, boating, and skiing logs with elevation, wearable biometrics, and YouTube recaps.
          </p>
        </div>

        {isOwner && (
          <div className="flex items-center gap-2">
            <select
              value={importActivity}
              onChange={(e) => setImportActivity(e.target.value as ActivityType)}
              aria-label="GPX import sport"
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700"
            >
              {ACTIVITY_FILTERS.filter((f): f is ActivityType => f !== 'all').map((act) => (
                <option key={act} value={act}>
                  {act} GPX
                </option>
              ))}
            </select>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.gpx,application/json,application/gpx+xml"
              onChange={(e) => void handleImportFile(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5 text-amber-600" />
              Import JSON / GPX
            </button>
          </div>
        )}
      </div>

      {importStatus && (
        <div className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700">
          {importStatus}
        </div>
      )}

      {/* Search & Filter Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search trips by route, sport, date (e.g. 2026-11), Bay Area region, or notes..."
              className="w-full min-h-[42px] rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0 overflow-x-auto">
            {(
              [
                {id: 'all', label: 'All Trips'},
                {id: 'with-video', label: 'Has YouTube'},
                {id: 'needs-video', label: 'Needs Video'},
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVideoFilter(opt.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                  videoFilter === opt.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {ACTIVITY_FILTERS.map((act) => (
            <button
              key={act}
              type="button"
              onClick={() => setActivityFilter(act)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                activityFilter === act
                  ? 'bg-amber-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {act === 'all' ? 'All Sports' : act}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {REGIONS.map((reg) => (
            <button
              key={reg}
              type="button"
              onClick={() => setRegionFilter(reg)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                regionFilter === reg
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {reg === 'all' ? 'All Regions' : reg}
            </button>
          ))}
        </div>
      </div>

      {/* Results List */}
      {filteredEvents.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-900">
            No logged trips match your current filters
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Try clearing your search query or switching sport or region filters.
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {filteredEvents.map((ev) => (
            <article
              key={ev.id}
              className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                  <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                    <Calendar className="w-3.5 h-3.5" />
                    {ev.date}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-semibold text-slate-700">
                    {ev.activityType ?? 'Cycling'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{ev.region}</span>
                  <span aria-hidden="true">·</span>
                  <span>{ev.riderCount} {ev.riderCount === 1 ? 'person' : 'participants'}</span>
                </div>

                <h2 className="text-base font-semibold text-slate-900">
                  {ev.routeName}
                </h2>

                <div className="flex flex-wrap items-center gap-2.5 text-xs font-mono font-semibold text-slate-700 tabular-nums">
                  <span>{ev.distanceMi} mi</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700">
                    +{ev.elevationGainFt.toLocaleString()} ft
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDuration(ev.durationMin)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{ev.avgSpeedMph} mph</span>
                  {ev.avgHeartRateBpm !== undefined && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-rose-700">{ev.avgHeartRateBpm} bpm avg</span>
                    </>
                  )}
                  {ev.avgSystolicMmHg !== undefined && ev.avgDiastolicMmHg !== undefined && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-slate-700">
                        {ev.avgSystolicMmHg}/{ev.avgDiastolicMmHg} mmHg
                      </span>
                    </>
                  )}
                  {(ev.photos?.length ?? 0) > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 text-slate-700">
                        <Camera className="w-3 h-3 text-amber-600" />
                        {ev.photos!.length} {ev.photos!.length === 1 ? 'photo' : 'photos'}
                      </span>
                    </>
                  )}
                  {(() => {
                    const approvedAlbums = (ev.externalPhotoLinks ?? []).filter(
                      (l) => l.status === 'approved'
                    ).length;
                    const pendingAlbums = (ev.externalPhotoLinks ?? []).filter(
                      (l) => l.status === 'pending'
                    ).length;
                    return (
                      <>
                        {approvedAlbums > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[11px] font-semibold text-amber-900">
                              <Link2 className="w-3 h-3 text-amber-600" />
                              +{approvedAlbums} multi-angle {approvedAlbums === 1 ? 'album' : 'albums'}
                            </span>
                          </>
                        )}
                        {isOwner && pendingAlbums > 0 && (
                          <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-950">
                            {pendingAlbums} pending review
                          </span>
                        )}
                      </>
                    );
                  })()}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {ev.youtubeUrl && (
                  <a
                    href={ev.youtubeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[38px] rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    YouTube
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => onOpenEvent(ev)}
                  className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Film className="w-3.5 h-3.5" />
                  {ev.youtubeUrl ? 'Map & Video' : 'Recap Video'}
                </button>

                <button
                  type="button"
                  onClick={() => downloadEventGpx(ev)}
                  className="min-h-[38px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1"
                  aria-label={`Download ${ev.id}.gpx`}
                  title="Download GPX file"
                >
                  <Download className="w-3.5 h-3.5" />
                  GPX
                </button>

                <button
                  type="button"
                  onClick={() => downloadEventJson(ev)}
                  className="min-h-[38px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1"
                  aria-label={`Download ${ev.id}.json`}
                  title="Download trip JSON"
                >
                  <Download className="w-3.5 h-3.5" />
                  JSON
                </button>

                <button
                  type="button"
                  disabled={downloadingPdfId === ev.id}
                  onClick={async () => {
                    setDownloadingPdfId(ev.id);
                    try {
                      await downloadEventPdf({
                        event: ev,
                        ownerProfile,
                      });
                    } finally {
                      setDownloadingPdfId(null);
                    }
                  }}
                  className="min-h-[38px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center justify-center gap-1 disabled:opacity-50"
                  aria-label={`Download ${ev.id}.pdf`}
                  title="Download PDF flyer with event details & GitHub clone guide for new users"
                >
                  <FileText className="w-3.5 h-3.5 text-amber-700" />
                  {downloadingPdfId === ev.id ? 'PDF...' : 'PDF'}
                </button>

                {isOwner &&
                  (confirmDeleteId === ev.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={deletingId === ev.id}
                        onClick={() => void handleDeleteEvent(ev.id)}
                        className="min-h-[38px] rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {deletingId === ev.id ? '...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(ev.id)}
                      className="min-h-[38px] min-w-[38px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-500 hover:text-red-700 hover:border-red-200 inline-flex items-center justify-center"
                      aria-label={`Delete ${ev.title}`}
                      title="Delete event"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
