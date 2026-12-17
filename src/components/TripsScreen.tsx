import {
  CheckSquare,
  Download,
  FileUp,
  MapPin,
  Package,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {
  exportSessionsToZipArchive,
  importGpxFileToTrackingSession,
  importSessionsFromZipArchive,
} from '../services/syncArchiveService';
import type {SpeedUnit, SyncJobRecord, TrackingSession} from '../types/tracking';
import {TripSummaryView} from './TripSummaryView';

interface TripsScreenProps {
  speedUnit: SpeedUnit;
  selectedSessionId: string | null;
  onSelectSession: (id: string | null) => void;
  onStartNewTrip: () => void;
}

export function TripsScreen({
  speedUnit,
  selectedSessionId,
  onSelectSession,
  onStartNewTrip,
}: TripsScreenProps) {
  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [syncJobs, setSyncJobs] = useState<SyncJobRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [busyZip, setBusyZip] = useState(false);

  const importZipRef = useRef<HTMLInputElement | null>(null);
  const importGpxRef = useRef<HTMLInputElement | null>(null);

  const loadTrips = useCallback(async () => {
    setLoading(true);
    try {
      const [all, jobs] = await Promise.all([
        idbCache.getAllTrackingSessions(),
        idbCache.getAllSyncJobs(),
      ]);
      setSessions(all);
      setSyncJobs(jobs);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTrips();
  }, [loadTrips, selectedSessionId]);

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExportZip = async () => {
    const targetIds =
      checkedIds.size > 0
        ? Array.from(checkedIds)
        : sessions.map((s) => s.id);
    if (targetIds.length === 0) return;

    setBusyZip(true);
    setSyncError(null);
    try {
      const res = await exportSessionsToZipArchive(targetIds);
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      a.click();
      URL.revokeObjectURL(url);
      setSyncNotice(
        `Exported ${targetIds.length} trip(s) into ${res.fileName} (${res.totalFiles} files, SHA-256 verified).`
      );
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'ZIP export failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleImportZip = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusyZip(true);
    setSyncError(null);
    try {
      const res = await importSessionsFromZipArchive(file);
      await loadTrips();
      setSyncNotice(
        `Imported ${res.importedSessions.length} trip(s), ${res.totalPoints} GPS points, and ${res.totalMedia} media file(s).`
      );
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'ZIP import failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleImportGpx = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setBusyZip(true);
    setSyncError(null);
    try {
      const res = await importGpxFileToTrackingSession(file);
      await loadTrips();
      onSelectSession(res.session.id);
      setSyncNotice(`Imported "${res.session.title}" (${res.pointsCount} GPS points).`);
      window.setTimeout(() => setSyncNotice(null), 5000);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'GPX import failed.');
    } finally {
      setBusyZip(false);
    }
  };

  const handleDeleteTrip = async (id: string) => {
    await idbCache.deleteTrackingSessionCascade(id);
    setConfirmDeleteId(null);
    setCheckedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    await loadTrips();
  };

  if (selectedSessionId) {
    return (
      <TripSummaryView
        sessionId={selectedSessionId}
        speedUnit={speedUnit}
        onBack={() => onSelectSession(null)}
        onSessionUpdated={(updated) => {
          setSessions((prev) =>
            prev.map((s) => (s.id === updated.id ? updated : s))
          );
        }}
      />
    );
  }

  const filtered = sessions.filter((s) =>
    s.title.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  return (
    <div className="space-y-4">
      {/* Top Phone -> Laptop Sync & Trips Header */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Recorded Trips</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Saved locally · Export ZIP or GPX anytime.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyZip || sessions.length === 0}
              onClick={() => void handleExportZip()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-45 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              {checkedIds.size > 0
                ? `Export ${checkedIds.size} ZIP`
                : 'Export All ZIP'}
            </button>

            <button
              type="button"
              disabled={busyZip}
              onClick={() => importZipRef.current?.click()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <FileUp className="w-3.5 h-3.5 text-emerald-600" />
              Import ZIP
            </button>
            <input
              ref={importZipRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => {
                void handleImportZip(e.target.files);
                e.currentTarget.value = '';
              }}
            />

            <button
              type="button"
              disabled={busyZip}
              onClick={() => importGpxRef.current?.click()}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <FileUp className="w-3.5 h-3.5 text-sky-600" />
              Import GPX
            </button>
            <input
              ref={importGpxRef}
              type="file"
              accept=".gpx,application/gpx+xml"
              className="hidden"
              onChange={(e) => {
                void handleImportGpx(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search saved trips..."
              className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 pl-10 pr-4 text-sm text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
            />
          </div>

          {sessions.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (checkedIds.size === sessions.length) {
                  setCheckedIds(new Set());
                } else {
                  setCheckedIds(new Set(sessions.map((s) => s.id)));
                }
              }}
              className="min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              {checkedIds.size === sessions.length ? 'Clear Selection' : 'Select All'}
            </button>
          )}
        </div>
      </section>

      {syncNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-950">
          {syncNotice}
        </div>
      )}
      {syncError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900">
          {syncError}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading saved trips...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-3">
          <Package className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-medium text-slate-700">
            {sessions.length === 0
              ? 'No tracked trips yet.'
              : 'No trips match your search.'}
          </p>
          <button
            type="button"
            onClick={onStartNewTrip}
            className="min-h-[44px] px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
          >
            Go to Start Tracking
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((s) => {
            const isChecked = checkedIds.has(s.id);
            return (
              <div
                key={s.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm hover:border-slate-300 transition-colors"
              >
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => toggleChecked(s.id)}
                    className="mt-1 text-slate-500 hover:text-slate-900"
                    aria-label="Select trip for ZIP export"
                  >
                    {isChecked ? (
                      <CheckSquare className="w-5 h-5 text-amber-600" />
                    ) : (
                      <Square className="w-5 h-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onSelectSession(s.id)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-base font-bold text-slate-900 truncate">
                        {s.title}
                      </h2>
                      <span className="text-xs font-mono text-slate-500">
                        {new Date(s.startTime).toLocaleDateString()} · {s.status}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-700">
                      <span>
                        {formatDistance(s.totalDistanceM, speedUnit)} {distanceUnitLabel(speedUnit)}
                      </span>
                      <span>{formatElapsedClock(s.totalDurationSec)}</span>
                      <span>
                        Avg {formatSpeed(s.averageSpeedMps, speedUnit)} {speedUnitLabel(speedUnit)}
                      </span>
                      {s.startCoordinates && (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <MapPin className="w-3 h-3" />
                          {s.startAddress ||
                            `${s.startCoordinates.latitude.toFixed(3)}, ${s.startCoordinates.longitude.toFixed(3)}`}
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="shrink-0 flex items-center gap-1">
                    {confirmDeleteId === s.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDeleteTrip(s.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(s.id)}
                        className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                        aria-label="Delete trip"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {syncJobs.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
            Recent ZIP Sync Transfers ({syncJobs.length})
          </h2>
          <div className="divide-y divide-slate-100 text-xs font-mono text-slate-700">
            {syncJobs.slice(0, 5).map((job) => (
              <div key={job.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {job.direction.toUpperCase()} · {job.trackingId} · {job.fileCount} files
                </span>
                <span className="text-slate-500">
                  SHA-256 {job.checksum.slice(0, 12)}... ·{' '}
                  {new Date(job.lastSyncTime).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
