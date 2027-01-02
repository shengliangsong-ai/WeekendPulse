import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Filter,
  FolderPlus,
  MapPin,
  Search,
  Share2,
  Trash2,
  Undo2,
  Video,
  X,
  Youtube,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {copyTextToClipboard} from '../services/clipboard';
import {idbCache} from '../services/indexedDb';
import {
  downloadMediaRecord,
  formatMediaBytes,
  importExternalMediaFiles,
} from '../services/mediaCaptureService';
import {shareMediaRecords} from '../services/shareHelper';
import type {MediaRecord, TrackingSession} from '../types/tracking';

interface MediaGalleryScreenProps {
  onPublishClipToYouTube?: (trackingId: string, clipId: string) => void;
}

export function MediaGalleryScreen({onPublishClipToYouTube}: MediaGalleryScreenProps = {}) {
  const [media, setMedia] = useState<MediaRecord[]>([]);
  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [tripFilter, setTripFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'photo' | 'video'>('all');
  const [gpsFilter, setGpsFilter] = useState<'all' | 'with' | 'without'>('all');
  const [youtubeFilter, setYoutubeFilter] = useState<'all' | 'published' | 'unpublished'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'largest'>('newest');
  const [importNotice, setImportNotice] = useState<{kind: 'ok' | 'err'; text: string} | null>(null);
  const [objectUrls, setObjectUrls] = useState<Record<string, string>>({});
  const [activePreview, setActivePreview] = useState<MediaRecord | null>(null);
  const [editingCaption, setEditingCaption] = useState(false);
  const [draftCaption, setDraftCaption] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<{count: number; label: string} | null>(null);
  const [sharingBusy, setSharingBusy] = useState(false);
  const [copiedCoordId, setCopiedCoordId] = useState<string | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewPan, setPreviewPan] = useState<{x: number; y: number}>({x: 0, y: 0});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlCacheRef = useRef<Record<string, string>>({});
  const pendingDeleteRef = useRef<MediaRecord[] | null>(null);
  const pendingDeleteTimerRef = useRef<number | null>(null);
  const swipeStartRef = useRef<{x: number; y: number} | null>(null);
  const pinchRef = useRef<{dist: number; zoom: number} | null>(null);
  const panTouchRef = useRef<{x: number; y: number; panX: number; panY: number} | null>(null);
  const lastTapRef = useRef<number>(0);

  const resetPreviewZoom = useCallback(() => {
    setPreviewZoom(1);
    setPreviewPan({x: 0, y: 0});
    pinchRef.current = null;
    panTouchRef.current = null;
  }, []);

  useEffect(() => {
    resetPreviewZoom();
  }, [activePreview?.id, resetPreviewZoom]);

  const handleCopyCoords = async (record: MediaRecord) => {
    if (record.latitude === null || record.longitude === null) return;
    const text = `${record.latitude.toFixed(5)}, ${record.longitude.toFixed(5)}`;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedCoordId(record.id);
      window.setTimeout(() => {
        setCopiedCoordId((prev) => (prev === record.id ? null : prev));
      }, 1800);
    }
  };

  const touchTripTimestamps = useCallback(async (tripIds: Iterable<string>) => {
    const uniqueIds = Array.from(new Set(tripIds)).filter(Boolean);
    const now = Date.now();
    await Promise.all(
      uniqueIds.map(async (tid) => {
        const s = await idbCache.getTrackingSession(tid).catch(() => null);
        if (s) {
          await idbCache.saveTrackingSession({...s, lastUpdated: now}).catch(() => {});
        }
      })
    );
  }, []);

  const commitPendingDelete = useCallback(async () => {
    if (pendingDeleteTimerRef.current !== null) {
      window.clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const items = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    if (!items || items.length === 0) return;
    await Promise.all(items.map((r) => idbCache.deleteMediaRecord(r.id).catch(() => {})));
    await touchTripTimestamps(items.map((r) => r.trackingId));
  }, [touchTripTimestamps]);

  useEffect(() => {
    return () => {
      if (pendingDeleteTimerRef.current !== null) {
        window.clearTimeout(pendingDeleteTimerRef.current);
        pendingDeleteTimerRef.current = null;
      }
      const items = pendingDeleteRef.current;
      pendingDeleteRef.current = null;
      if (items && items.length > 0) {
        for (const r of items) {
          void idbCache.deleteMediaRecord(r.id).catch(() => {});
        }
        void touchTripTimestamps(items.map((r) => r.trackingId));
      }
    };
  }, [touchTripTimestamps]);

  const loadAll = useCallback(async () => {
    const [allMedia, allSessions] = await Promise.all([
      idbCache.getAllMedia(),
      idbCache.getAllTrackingSessions(),
    ]);
    const pendingIds = new Set((pendingDeleteRef.current ?? []).map((r) => r.id));
    setMedia(pendingIds.size > 0 ? allMedia.filter((m) => !pendingIds.has(m.id)) : allMedia);
    setSessions(allSessions);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const sessionMap = useMemo(
    () => new Map(sessions.map((s) => [s.id, s.title])),
    [sessions]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return media
      .filter((m) => {
        if (tripFilter !== 'all' && m.trackingId !== tripFilter) return false;
        if (typeFilter !== 'all' && m.mediaType !== typeFilter) return false;
        const hasGps = m.latitude !== null && m.longitude !== null;
        if (gpsFilter === 'with' && !hasGps) return false;
        if (gpsFilter === 'without' && hasGps) return false;
        if (youtubeFilter === 'published' && !m.youtubeUrl) return false;
        if (youtubeFilter === 'unpublished' && (m.mediaType !== 'video' || Boolean(m.youtubeUrl))) {
          return false;
        }
        if (q) {
          const tripTitle = (sessionMap.get(m.trackingId) ?? '').toLowerCase();
          const caption = (m.caption ?? '').toLowerCase();
          const ytTitle = (m.youtubeTitle ?? '').toLowerCase();
          if (!tripTitle.includes(q) && !caption.includes(q) && !ytTitle.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'oldest') return a.timestamp - b.timestamp;
        if (sortBy === 'largest') return b.blob.size - a.blob.size;
        return b.timestamp - a.timestamp;
      });
  }, [media, tripFilter, typeFilter, gpsFilter, youtubeFilter, searchQuery, sortBy, sessionMap]);

  const filteredTotalBytes = useMemo(
    () => filtered.reduce((sum, m) => sum + m.blob.size, 0),
    [filtered]
  );

  // Incrementally manage ObjectURLs for filtered items (plus active preview) to avoid flicker while browsing
  useEffect(() => {
    const cache = urlCacheRef.current;
    const activeItems = [...filtered];
    if (activePreview && !activeItems.some((m) => m.id === activePreview.id)) {
      activeItems.push(activePreview);
    }
    const activeIds = new Set(activeItems.map((m) => m.id));
    let changed = false;

    for (const id of Object.keys(cache)) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(cache[id]);
        delete cache[id];
        changed = true;
      }
    }
    for (const item of activeItems) {
      if (!cache[item.id]) {
        cache[item.id] = URL.createObjectURL(item.blob);
        changed = true;
      }
    }
    if (changed) {
      setObjectUrls({...cache});
    }
  }, [filtered, activePreview]);

  useEffect(() => {
    return () => {
      Object.values(urlCacheRef.current).forEach((u) => URL.revokeObjectURL(u));
      urlCacheRef.current = {};
    };
  }, []);

  const activeIndex = activePreview
    ? filtered.findIndex((m) => m.id === activePreview.id)
    : -1;

  const stepPreview = useCallback(
    (delta: number) => {
      if (filtered.length === 0 || activeIndex < 0) return;
      const nextIdx = (activeIndex + delta + filtered.length) % filtered.length;
      const nextItem = filtered[nextIdx];
      setActivePreview(nextItem);
      setDraftCaption(nextItem.caption ?? '');
      setEditingCaption(false);
    },
    [filtered, activeIndex]
  );

  // Keyboard shortcuts inside preview modal (Esc to close, Left/Right to browse)
  useEffect(() => {
    if (!activePreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingCaption) {
          setEditingCaption(false);
        } else {
          setActivePreview(null);
        }
      } else if (!editingCaption && e.key === 'ArrowRight') {
        stepPreview(1);
      } else if (!editingCaption && e.key === 'ArrowLeft') {
        stepPreview(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePreview, editingCaption, stepPreview]);

  const scheduleSoftDelete = useCallback(
    (targets: MediaRecord[]) => {
      if (targets.length === 0) return;
      // Flush any previous pending delete before queueing a new batch.
      if (pendingDeleteRef.current && pendingDeleteRef.current.length > 0) {
        void commitPendingDelete();
      }
      const idSet = new Set(targets.map((r) => r.id));
      setMedia((prev) => prev.filter((m) => !idSet.has(m.id)));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of idSet) next.delete(id);
        return next;
      });
      if (activePreview && idSet.has(activePreview.id)) {
        setActivePreview(null);
        setEditingCaption(false);
      }
      pendingDeleteRef.current = targets;
      const label =
        targets.length === 1
          ? `${targets[0].mediaType === 'video' ? 'Video' : 'Photo'} deleted`
          : `${targets.length} items deleted`;
      setPendingDelete({count: targets.length, label});
      pendingDeleteTimerRef.current = window.setTimeout(() => {
        void commitPendingDelete();
      }, 6000);
    },
    [activePreview, commitPendingDelete]
  );

  const handleUndoDelete = useCallback(() => {
    if (pendingDeleteTimerRef.current !== null) {
      window.clearTimeout(pendingDeleteTimerRef.current);
      pendingDeleteTimerRef.current = null;
    }
    const items = pendingDeleteRef.current;
    pendingDeleteRef.current = null;
    setPendingDelete(null);
    if (!items || items.length === 0) return;
    setMedia((prev) => {
      const existing = new Set(prev.map((m) => m.id));
      const restored = items.filter((r) => !existing.has(r.id));
      return [...restored, ...prev];
    });
  }, []);

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleShareRecords = async (records: MediaRecord[]) => {
    if (records.length === 0 || sharingBusy) return;
    setSharingBusy(true);
    try {
      const outcome = await shareMediaRecords(records, 'Weekend Pulse Media');
      if (outcome === 'downloaded') {
        setImportNotice({
          kind: 'ok',
          text: `Downloaded ${records.length} file${records.length === 1 ? '' : 's'} (native share sheet unavailable in this browser).`,
        });
        window.setTimeout(() => setImportNotice(null), 3500);
      }
    } finally {
      setSharingBusy(false);
    }
  };

  const handleBatchDelete = () => {
    const targets = media.filter((m) => selectedIds.has(m.id));
    if (targets.length === 0) return;
    setSelectMode(false);
    setSelectedIds(new Set());
    scheduleSoftDelete(targets);
  };

  const handleBatchMoveToTrip = async (targetTripId: string) => {
    if (!targetTripId) return;
    const targets = media.filter(
      (m) => selectedIds.has(m.id) && m.trackingId !== targetTripId
    );
    if (targets.length === 0) {
      setImportNotice({kind: 'ok', text: 'Selected items are already in that trip.'});
      window.setTimeout(() => setImportNotice(null), 2500);
      return;
    }
    const targetIds = new Set(targets.map((m) => m.id));
    const affectedTrips = [targetTripId, ...targets.map((m) => m.trackingId)];
    await Promise.all(
      targets.map((m) => idbCache.saveMediaRecord({...m, trackingId: targetTripId}))
    );
    await touchTripTimestamps(affectedTrips);
    setMedia((prev) =>
      prev.map((m) => (targetIds.has(m.id) ? {...m, trackingId: targetTripId} : m))
    );
    setSelectMode(false);
    setSelectedIds(new Set());
    const targetTitle = sessionMap.get(targetTripId) || 'selected trip';
    setImportNotice({
      kind: 'ok',
      text: `Moved ${targets.length} item${targets.length === 1 ? '' : 's'} to "${targetTitle}".`,
    });
    window.setTimeout(() => setImportNotice(null), 3500);
  };

  const handleSaveCaption = async () => {
    if (!activePreview) return;
    const updated: MediaRecord = {
      ...activePreview,
      caption: draftCaption.trim() || undefined,
    };
    await idbCache.saveMediaRecord(updated);
    await touchTripTimestamps([updated.trackingId]);
    setActivePreview(updated);
    setMedia((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    setEditingCaption(false);
  };

  const handleMoveToTrip = async (targetTripId: string) => {
    if (!activePreview || targetTripId === activePreview.trackingId) return;
    const updated: MediaRecord = {
      ...activePreview,
      trackingId: targetTripId,
    };
    const prevTripId = activePreview.trackingId;
    await idbCache.saveMediaRecord(updated);
    await touchTripTimestamps([prevTripId, targetTripId]);
    setMedia((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    const targetTitle = sessionMap.get(targetTripId) || 'selected trip';
    if (tripFilter !== 'all' && tripFilter !== targetTripId) {
      setActivePreview(null);
      setEditingCaption(false);
    } else {
      setActivePreview(updated);
    }
    setImportNotice({kind: 'ok', text: `Moved to "${targetTitle}".`});
    window.setTimeout(() => setImportNotice(null), 3000);
  };

  const handleImportExternal = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const targetSessionId =
      tripFilter !== 'all' ? tripFilter : sessions[0]?.id;
    if (!targetSessionId) {
      setImportNotice({kind: 'err', text: 'Create or record a trip before importing media.'});
      return;
    }
    const targetSession = sessions.find((s) => s.id === targetSessionId);
    setImportNotice(null);
    try {
      const imported = await importExternalMediaFiles({
        files: Array.from(files),
        trackingId: targetSessionId,
        fallbackLat: targetSession?.startCoordinates?.latitude ?? null,
        fallbackLng: targetSession?.startCoordinates?.longitude ?? null,
      });
      await loadAll();
      setImportNotice({
        kind: 'ok',
        text: `Imported ${imported.length} file${imported.length === 1 ? '' : 's'} into "${targetSession?.title ?? 'trip'}".`,
      });
      window.setTimeout(() => setImportNotice(null), 4000);
    } catch (err) {
      setImportNotice({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not import selected media files.',
      });
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Captured Media</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Photos and videos saved locally per trip
              {filtered.length > 0 && (
                <>
                  {' · '}
                  <span className="font-mono font-semibold text-slate-700">
                    {filtered.length} item{filtered.length === 1 ? '' : 's'} · {formatMediaBytes(filteredTotalBytes)}
                  </span>
                </>
              )}
              .
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filtered.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectMode((v) => {
                    if (v) setSelectedIds(new Set());
                    return !v;
                  });
                }}
                className={`min-h-[42px] px-3.5 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  selectMode
                    ? 'border-amber-400 bg-amber-50 text-amber-900'
                    : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
                {selectMode ? 'Done' : 'Select'}
              </button>
            )}
            {sessions.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <FolderPlus className="w-4 h-4 text-amber-600" />
                  Import Media into Trip
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleImportExternal(e.target.files);
                    e.currentTarget.value = '';
                  }}
                />
              </>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search captions or trip names..."
              className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 pl-8 pr-8 text-slate-900 focus:bg-white focus:border-amber-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear media search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 text-slate-500 mr-0.5">
            <Filter className="w-3.5 h-3.5" />
          </div>

          <select
            value={tripFilter}
            onChange={(e) => setTripFilter(e.target.value)}
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-800"
          >
            <option value="all">All Trips ({media.length})</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) =>
              setTypeFilter(e.target.value as 'all' | 'photo' | 'video')
            }
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-800"
          >
            <option value="all">Photos &amp; Videos</option>
            <option value="photo">Photos Only</option>
            <option value="video">Videos Only</option>
          </select>

          <select
            aria-label="Filter by GPS location"
            value={gpsFilter}
            onChange={(e) => setGpsFilter(e.target.value as 'all' | 'with' | 'without')}
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-800"
          >
            <option value="all">GPS: All</option>
            <option value="with">Has GPS</option>
            <option value="without">No GPS</option>
          </select>

          <select
            aria-label="Filter by YouTube status"
            value={youtubeFilter}
            onChange={(e) =>
              setYoutubeFilter(e.target.value as 'all' | 'published' | 'unpublished')
            }
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-800"
          >
            <option value="all">YouTube: All</option>
            <option value="published">Published on YouTube</option>
            <option value="unpublished">Unpublished Videos</option>
          </select>

          <select
            aria-label="Sort media"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'newest' | 'oldest' | 'largest')}
            className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-800"
          >
            <option value="newest">Sort: Newest</option>
            <option value="oldest">Sort: Oldest</option>
            <option value="largest">Sort: Largest File</option>
          </select>
        </div>

        {selectMode && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-semibold text-amber-950">
              <span>{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => {
                  if (selectedIds.size === filtered.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(filtered.map((m) => m.id)));
                  }
                }}
                className="px-2 py-1 rounded-md border border-amber-300 bg-white text-amber-900 hover:bg-amber-100 font-semibold"
              >
                {selectedIds.size === filtered.length ? 'Clear All' : 'Select All'}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {sessions.length > 1 && (
                <select
                  aria-label="Move selected media to trip"
                  value=""
                  disabled={selectedIds.size === 0}
                  onChange={(e) => {
                    const target = e.target.value;
                    if (target) void handleBatchMoveToTrip(target);
                  }}
                  className="max-w-[160px] min-h-[32px] rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">Move to trip…</option>
                  {sessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={selectedIds.size === 0 || sharingBusy}
                onClick={() => {
                  const chosen = filtered.filter((m) => selectedIds.has(m.id));
                  void handleShareRecords(chosen);
                }}
                className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <Share2 className="w-3.5 h-3.5 text-sky-600" />
                Share
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  const chosen = filtered.filter((m) => selectedIds.has(m.id));
                  chosen.forEach((rec, idx) => {
                    window.setTimeout(() => downloadMediaRecord(rec), idx * 180);
                  });
                  setImportNotice({
                    kind: 'ok',
                    text: `Downloading ${chosen.length} selected file${chosen.length === 1 ? '' : 's'}.`,
                  });
                  window.setTimeout(() => setImportNotice(null), 3500);
                }}
                className="min-h-[32px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5 text-emerald-600" />
                Download
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={handleBatchDelete}
                className="min-h-[32px] px-2.5 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 disabled:opacity-40 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectMode(false);
                  setSelectedIds(new Set());
                }}
                className="min-h-[32px] px-2 rounded-lg text-slate-600 hover:bg-amber-100 font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {importNotice && (
          <p
            role={importNotice.kind === 'err' ? 'alert' : 'status'}
            aria-live={importNotice.kind === 'err' ? 'assertive' : 'polite'}
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              importNotice.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {importNotice.text}
          </p>
        )}
      </section>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 space-y-3">
          <p>
            {media.length === 0
              ? 'No captured photos or video clips yet. Start a trip to capture media.'
              : 'No media matches your current search or filters.'}
          </p>
          {media.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setTripFilter('all');
                setTypeFilter('all');
                setGpsFilter('all');
              }}
              className="min-h-[36px] px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800"
            >
              Clear filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((item) => {
            const url = objectUrls[item.id];
            const tripName = sessionMap.get(item.trackingId) || item.trackingId;
            const isSelected = selectedIds.has(item.id);
            return (
              <div
                key={item.id}
                className={`rounded-2xl border bg-white overflow-hidden shadow-sm flex flex-col transition-all ${
                  isSelected
                    ? 'border-amber-500 ring-2 ring-amber-400/50'
                    : 'border-slate-200'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (selectMode) {
                      toggleSelectId(item.id);
                      return;
                    }
                    setActivePreview(item);
                    setDraftCaption(item.caption ?? '');
                    setEditingCaption(false);
                  }}
                  className="relative w-full h-52 bg-slate-100 text-left"
                >
                  {url &&
                    (item.mediaType === 'video' ? (
                      <video
                        src={url}
                        muted
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <img
                        src={url}
                        alt={item.caption || 'Trip photo'}
                        className="w-full h-full object-cover"
                      />
                    ))}
                  <div className="absolute top-2.5 left-2.5 rounded-md bg-white/90 border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-900 inline-flex items-center gap-1 shadow-sm">
                    {item.mediaType === 'video' ? (
                      <>
                        <Video className="w-3 h-3 text-rose-500" />
                        Video{item.durationSec ? ` · ${item.durationSec}s` : ''}
                      </>
                    ) : (
                      <>
                        <Camera className="w-3 h-3 text-sky-600" />
                        Photo
                      </>
                    )}
                  </div>
                  {item.mediaType === 'video' && item.youtubeUrl && !selectMode && (
                    <div className="absolute top-2.5 right-2.5 rounded-md bg-rose-600 px-2 py-1 text-[10px] font-bold text-white inline-flex items-center gap-1 shadow-sm">
                      <Youtube className="w-3 h-3" />
                      YouTube
                    </div>
                  )}
                  {selectMode && (
                    <div
                      className={`absolute top-2.5 right-2.5 w-6 h-6 rounded-full border-2 flex items-center justify-center shadow-sm ${
                        isSelected
                          ? 'border-amber-500 bg-amber-500 text-white'
                          : 'border-white bg-slate-900/45 text-transparent'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                    </div>
                  )}
                  <div className="absolute bottom-2 right-2 rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-mono text-white">
                    {formatMediaBytes(item.blob.size)}
                  </div>
                </button>

                <div className="p-3 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      {item.caption || tripName}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      {item.caption ? `${tripName} · ` : ''}
                      <span className="font-mono">{new Date(item.timestamp).toLocaleString()}</span>
                    </div>
                    {item.latitude !== null && item.longitude !== null && (
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-slate-500">
                        <button
                          type="button"
                          onClick={() => void handleCopyCoords(item)}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                          title="Copy coordinates"
                        >
                          <MapPin className="w-3 h-3 text-emerald-600 shrink-0" />
                          <span>
                            {copiedCoordId === item.id
                              ? 'Copied!'
                              : `${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)}`}
                          </span>
                          <Copy className="w-2.5 h-2.5 opacity-60" />
                        </button>
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${item.latitude},${item.longitude}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-sans inline-flex items-center gap-0.5 text-sky-700 hover:text-sky-900 hover:underline font-semibold"
                          title="Open location in Google Maps"
                        >
                          Maps
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                    )}
                    {item.youtubeUrl ? (
                      <div className="mt-1">
                        <a
                          href={item.youtubeUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 hover:underline"
                        >
                          <Youtube className="w-3 h-3" />
                          Open on YouTube
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </div>
                    ) : item.mediaType === 'video' && onPublishClipToYouTube ? (
                      <div className="mt-1">
                        <button
                          type="button"
                          onClick={() => onPublishClipToYouTube(item.trackingId, item.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 hover:underline"
                        >
                          <Youtube className="w-3 h-3" />
                          Publish to YouTube
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={sharingBusy}
                      onClick={() => void handleShareRecords([item])}
                      className="p-2 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50 disabled:opacity-40"
                      aria-label="Share media"
                      title="Share"
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadMediaRecord(item)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100"
                      aria-label="Download media"
                      title="Download"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => scheduleSoftDelete([item])}
                      className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      aria-label="Delete media"
                      title="Delete (can undo)"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activePreview && objectUrls[activePreview.id] && (
        <div
          className="my-3 flex justify-center"
          role="region"
          aria-label="Media preview"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-4 shadow-md space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="text-sm font-semibold text-slate-900 truncate">
                    {sessionMap.get(activePreview.trackingId) || 'Trip Media'}
                  </div>
                  {sessions.length > 1 && (
                    <select
                      aria-label="Move media to trip"
                      value={activePreview.trackingId}
                      onChange={(e) => void handleMoveToTrip(e.target.value)}
                      className="max-w-[200px] min-h-[28px] rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-medium text-slate-700 hover:border-slate-300 focus:border-emerald-500 focus:outline-none"
                    >
                      {sessions.map((s) => (
                        <option key={s.id} value={s.id}>
                          Move to: {s.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="text-xs font-mono text-slate-500">
                  {new Date(activePreview.timestamp).toLocaleString()} ·{' '}
                  {formatMediaBytes(activePreview.blob.size)}
                  {activePreview.durationSec ? ` · ${activePreview.durationSec}s` : ''}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={sharingBusy}
                  onClick={() => void handleShareRecords([activePreview])}
                  className="min-h-[36px] px-3 rounded-lg border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share
                </button>
                <button
                  type="button"
                  onClick={() => downloadMediaRecord(activePreview)}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => scheduleSoftDelete([activePreview])}
                  className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100 inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActivePreview(null);
                    setEditingCaption(false);
                  }}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              className={`relative overflow-hidden rounded-xl select-none ${
                previewZoom > 1.05 ? 'touch-none' : 'touch-pan-y'
              }`}
              onTouchStart={(e) => {
                if (activePreview.mediaType === 'photo' && e.touches.length === 2) {
                  const dist = Math.hypot(
                    e.touches[1].clientX - e.touches[0].clientX,
                    e.touches[1].clientY - e.touches[0].clientY
                  );
                  pinchRef.current = {dist: Math.max(1, dist), zoom: previewZoom};
                  swipeStartRef.current = null;
                  panTouchRef.current = null;
                  return;
                }
                if (e.touches.length === 1) {
                  if (activePreview.mediaType === 'photo' && previewZoom > 1.05) {
                    panTouchRef.current = {
                      x: e.touches[0].clientX,
                      y: e.touches[0].clientY,
                      panX: previewPan.x,
                      panY: previewPan.y,
                    };
                    swipeStartRef.current = null;
                    return;
                  }
                  if (filtered.length > 1) {
                    swipeStartRef.current = {
                      x: e.touches[0].clientX,
                      y: e.touches[0].clientY,
                    };
                  }
                }
              }}
              onTouchMove={(e) => {
                if (activePreview.mediaType === 'photo' && e.touches.length === 2 && pinchRef.current) {
                  const dist = Math.hypot(
                    e.touches[1].clientX - e.touches[0].clientX,
                    e.touches[1].clientY - e.touches[0].clientY
                  );
                  const nextZ = Math.max(1, Math.min(4, pinchRef.current.zoom * (dist / pinchRef.current.dist)));
                  setPreviewZoom(nextZ);
                  if (nextZ <= 1.05) setPreviewPan({x: 0, y: 0});
                  return;
                }
                if (activePreview.mediaType === 'photo' && e.touches.length === 1 && panTouchRef.current) {
                  const dx = e.touches[0].clientX - panTouchRef.current.x;
                  const dy = e.touches[0].clientY - panTouchRef.current.y;
                  setPreviewPan({
                    x: Math.max(-320, Math.min(320, panTouchRef.current.panX + dx)),
                    y: Math.max(-320, Math.min(320, panTouchRef.current.panY + dy)),
                  });
                }
              }}
              onTouchEnd={(e) => {
                if (pinchRef.current && e.touches.length < 2) {
                  pinchRef.current = null;
                }
                if (panTouchRef.current) {
                  panTouchRef.current = null;
                }
                // Double-tap zoom toggle for photos
                if (activePreview.mediaType === 'photo' && e.touches.length === 0 && e.changedTouches.length === 1) {
                  const now = Date.now();
                  if (now - lastTapRef.current < 280) {
                    lastTapRef.current = 0;
                    swipeStartRef.current = null;
                    if (previewZoom > 1.05) resetPreviewZoom();
                    else setPreviewZoom(2.5);
                    return;
                  }
                  lastTapRef.current = now;
                }
                const start = swipeStartRef.current;
                swipeStartRef.current = null;
                if (
                  !start ||
                  previewZoom > 1.05 ||
                  e.changedTouches.length === 0 ||
                  filtered.length <= 1
                ) {
                  return;
                }
                const dx = e.changedTouches[0].clientX - start.x;
                const dy = e.changedTouches[0].clientY - start.y;
                if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                  stepPreview(dx < 0 ? 1 : -1);
                }
              }}
              onTouchCancel={() => {
                swipeStartRef.current = null;
                pinchRef.current = null;
                panTouchRef.current = null;
              }}
            >
              {activePreview.mediaType === 'video' ? (
                <video
                  src={objectUrls[activePreview.id]}
                  controls
                  playsInline
                  autoPlay
                  className="w-full max-h-[65vh] rounded-xl bg-black"
                />
              ) : (
                <img
                  src={objectUrls[activePreview.id]}
                  alt={activePreview.caption || 'Trip capture'}
                  draggable={false}
                  onDoubleClick={() => {
                    if (previewZoom > 1.05) resetPreviewZoom();
                    else setPreviewZoom(2.5);
                  }}
                  style={{
                    transform: `translate(${previewPan.x}px, ${previewPan.y}px) scale(${previewZoom})`,
                    transformOrigin: 'center center',
                  }}
                  className={`w-full max-h-[65vh] object-contain rounded-xl bg-slate-100 transition-transform duration-150 ${
                    previewZoom > 1.05 ? 'cursor-zoom-out' : 'cursor-zoom-in'
                  }`}
                />
              )}
              {activePreview.mediaType === 'photo' && previewZoom > 1.05 && (
                <button
                  type="button"
                  onClick={resetPreviewZoom}
                  className="absolute top-2.5 right-2.5 z-10 px-2.5 py-1 rounded-full bg-slate-900/80 text-white text-[11px] font-mono font-semibold shadow hover:bg-slate-900"
                >
                  {previewZoom.toFixed(1)}× · Reset
                </button>
              )}
              {filtered.length > 1 && activeIndex >= 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepPreview(-1)}
                    aria-label="Previous media item"
                    className="absolute left-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/90 border border-slate-200 text-slate-900 shadow flex items-center justify-center hover:bg-white"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepPreview(1)}
                    aria-label="Next media item"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/90 border border-slate-200 text-slate-900 shadow flex items-center justify-center hover:bg-white"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>

            {/* Caption editor */}
            <div className="pt-1 border-t border-slate-100 flex items-center gap-2 text-xs">
              {editingCaption ? (
                <>
                  <input
                    autoFocus
                    type="text"
                    value={draftCaption}
                    onChange={(e) => setDraftCaption(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveCaption();
                    }}
                    placeholder="Add a caption..."
                    maxLength={120}
                    className="flex-1 min-h-[36px] rounded-lg border border-slate-300 px-3 text-slate-900 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveCaption()}
                    className="min-h-[36px] px-3 rounded-lg bg-emerald-600 text-white font-semibold inline-flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingCaption(false)}
                    className="min-h-[36px] px-2 rounded-lg text-slate-600 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-slate-700 truncate">
                    {activePreview.caption || 'No caption yet'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setDraftCaption(activePreview.caption ?? '');
                      setEditingCaption(true);
                    }}
                    className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 font-semibold hover:bg-slate-100 inline-flex items-center gap-1 shrink-0"
                  >
                    <Edit3 className="w-3 h-3" />
                    Edit Caption
                  </button>
                </>
              )}
            </div>
            {activePreview.youtubeUrl ? (
              <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-rose-700 truncate">
                  <Youtube className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    {activePreview.youtubeTitle || 'Published on YouTube'}
                  </span>
                </span>
                <a
                  href={activePreview.youtubeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-rose-700 hover:underline shrink-0"
                >
                  Watch
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            ) : activePreview.mediaType === 'video' && onPublishClipToYouTube ? (
              <div className="pt-1 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
                <span className="text-slate-600">Not published to YouTube yet</span>
                <button
                  type="button"
                  onClick={() => {
                    const {trackingId, id} = activePreview;
                    setActivePreview(null);
                    onPublishClipToYouTube(trackingId, id);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700 shrink-0"
                >
                  <Youtube className="w-3.5 h-3.5" />
                  Publish to YouTube
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}
      {pendingDelete && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-[9500] flex items-center gap-3 rounded-2xl bg-slate-900 text-white px-4 py-2.5 shadow-2xl border border-slate-700 text-xs max-w-[92vw]"
        >
          <span className="font-medium truncate">{pendingDelete.label}</span>
          <button
            type="button"
            onClick={handleUndoDelete}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold hover:bg-amber-400"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            onClick={() => void commitPendingDelete()}
            aria-label="Dismiss delete notice"
            className="shrink-0 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
