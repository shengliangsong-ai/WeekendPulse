import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Filter,
  FolderPlus,
  MapPin,
  Search,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {idbCache} from '../services/indexedDb';
import {
  downloadMediaRecord,
  formatMediaBytes,
  importExternalMediaFiles,
} from '../services/mediaCaptureService';
import type {MediaRecord, TrackingSession} from '../types/tracking';

export function MediaGalleryScreen() {
  const [media, setMedia] = useState<MediaRecord[]>([]);
  const [sessions, setSessions] = useState<TrackingSession[]>([]);
  const [tripFilter, setTripFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'photo' | 'video'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'largest'>('newest');
  const [importNotice, setImportNotice] = useState<{kind: 'ok' | 'err'; text: string} | null>(null);
  const [objectUrls, setObjectUrls] = useState<Record<string, string>>({});
  const [activePreview, setActivePreview] = useState<MediaRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingCaption, setEditingCaption] = useState(false);
  const [draftCaption, setDraftCaption] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlCacheRef = useRef<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    const [allMedia, allSessions] = await Promise.all([
      idbCache.getAllMedia(),
      idbCache.getAllTrackingSessions(),
    ]);
    setMedia(allMedia);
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
        if (q) {
          const tripTitle = (sessionMap.get(m.trackingId) ?? '').toLowerCase();
          const caption = (m.caption ?? '').toLowerCase();
          if (!tripTitle.includes(q) && !caption.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'oldest') return a.timestamp - b.timestamp;
        if (sortBy === 'largest') return b.blob.size - a.blob.size;
        return b.timestamp - a.timestamp;
      });
  }, [media, tripFilter, typeFilter, searchQuery, sortBy, sessionMap]);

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
      setConfirmDeleteId(null);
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
          setConfirmDeleteId(null);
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

  const handleDelete = async (id: string) => {
    await idbCache.deleteMediaRecord(id);
    setConfirmDeleteId(null);
    if (activePreview?.id === id) {
      setActivePreview(null);
      setEditingCaption(false);
    }
    await loadAll();
  };

  const handleSaveCaption = async () => {
    if (!activePreview) return;
    const updated: MediaRecord = {
      ...activePreview,
      caption: draftCaption.trim() || undefined,
    };
    await idbCache.saveMediaRecord(updated);
    setActivePreview(updated);
    setMedia((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    setEditingCaption(false);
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
              Photos and videos saved locally per trip.
            </p>
          </div>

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

        {importNotice && (
          <p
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
            return (
              <div
                key={item.id}
                className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm flex flex-col"
              >
                <button
                  type="button"
                  onClick={() => {
                    setActivePreview(item);
                    setDraftCaption(item.caption ?? '');
                    setEditingCaption(false);
                    setConfirmDeleteId(null);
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
                      <div className="text-[11px] text-slate-500 font-mono inline-flex items-center gap-1 mt-0.5">
                        <MapPin className="w-3 h-3 text-emerald-600" />
                        {item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => downloadMediaRecord(item)}
                      className="p-2 rounded-lg text-slate-400 hover:text-slate-900 hover:bg-slate-100"
                      aria-label="Download media"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    {confirmDeleteId === item.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleDelete(item.id)}
                          className="px-2 py-1 rounded-md bg-rose-600 text-white text-[11px] font-semibold"
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-1.5 py-1 rounded-md text-[11px] text-slate-600 hover:bg-slate-100"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(item.id)}
                        className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                        aria-label="Delete media"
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

      {activePreview && objectUrls[activePreview.id] && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {sessionMap.get(activePreview.trackingId) || 'Trip Media'}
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
                  onClick={() => downloadMediaRecord(activePreview)}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                {confirmDeleteId === activePreview.id ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleDelete(activePreview.id)}
                      className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="min-h-[36px] px-2.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteId(activePreview.id)}
                    className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setActivePreview(null);
                    setEditingCaption(false);
                    setConfirmDeleteId(null);
                  }}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="relative">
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
                  className="w-full max-h-[65vh] object-contain rounded-xl bg-slate-100"
                />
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
          </div>
        </div>
      )}
    </div>
  );
}
