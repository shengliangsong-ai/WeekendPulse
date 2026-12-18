import {Camera, Check, Download, Edit3, Filter, FolderPlus, MapPin, Trash2, Video, X} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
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
  const [objectUrls, setObjectUrls] = useState<Record<string, string>>({});
  const [activePreview, setActivePreview] = useState<MediaRecord | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingCaption, setEditingCaption] = useState(false);
  const [draftCaption, setDraftCaption] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const item of media) {
      map[item.id] = URL.createObjectURL(item.blob);
    }
    setObjectUrls(map);
    return () => {
      Object.values(map).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [media]);

  const sessionMap = new Map(sessions.map((s) => [s.id, s.title]));

  const filtered = media.filter((m) => {
    if (tripFilter !== 'all' && m.trackingId !== tripFilter) return false;
    if (typeFilter !== 'all' && m.mediaType !== typeFilter) return false;
    return true;
  });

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
    if (!targetSessionId) return;
    const targetSession = sessions.find((s) => s.id === targetSessionId);
    await importExternalMediaFiles({
      files: Array.from(files),
      trackingId: targetSessionId,
      fallbackLat: targetSession?.startCoordinates?.latitude ?? null,
      fallbackLng: targetSession?.startCoordinates?.longitude ?? null,
    });
    await loadAll();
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
          <div className="inline-flex items-center gap-1.5 text-slate-500 mr-1">
            <Filter className="w-3.5 h-3.5" />
            Filter:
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
        </div>
      </section>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No captured photos or video clips yet. Start a trip to capture media.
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
