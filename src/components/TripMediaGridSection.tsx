import {FolderPlus, Trash2, Youtube} from 'lucide-react';
import type {RefObject} from 'react';
import type {MediaRecord} from '../types/tracking';

interface TripMediaGridSectionProps {
  mediaList: MediaRecord[];
  mediaUrls: Record<string, string>;
  videoMediaMode: 'all' | 'none' | 'photos' | 'selected';
  selectedVideoMediaIds: Set<string>;
  confirmClearVideos: boolean;
  setConfirmClearVideos: (value: boolean) => void;
  confirmDeleteMediaId: string | null;
  setConfirmDeleteMediaId: (id: string | null) => void;
  addMediaInputRef: RefObject<HTMLInputElement | null>;
  onClearTripVideos: () => Promise<void>;
  onAddExternalMedia: (files: FileList | null) => Promise<void>;
  onToggleMediaForVideo: (id: string) => void;
  onSelectClipForYouTube: (clipId: string) => void;
  onDeleteMedia: (id: string) => Promise<void>;
}

export function TripMediaGridSection({
  mediaList,
  mediaUrls,
  videoMediaMode,
  selectedVideoMediaIds,
  confirmClearVideos,
  setConfirmClearVideos,
  confirmDeleteMediaId,
  setConfirmDeleteMediaId,
  addMediaInputRef,
  onClearTripVideos,
  onAddExternalMedia,
  onToggleMediaForVideo,
  onSelectClipForYouTube,
  onDeleteMedia,
}: TripMediaGridSectionProps) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-base font-bold text-slate-900">
          Trip Media ({mediaList.length})
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {mediaList.some((m) => m.mediaType === 'video') &&
            (confirmClearVideos ? (
              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => void onClearTripVideos()}
                  className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white font-semibold"
                >
                  Confirm Clear Videos
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearVideos(false)}
                  className="min-h-[36px] px-2.5 rounded-lg text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearVideos(true)}
                className="min-h-[40px] px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100 inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear Videos
              </button>
            ))}
          <button
            type="button"
            onClick={() => addMediaInputRef.current?.click()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <FolderPlus className="w-4 h-4 text-amber-600" />
            Add Photos / Videos
          </button>
        </div>
        <input
          ref={addMediaInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void onAddExternalMedia(e.target.files);
            e.currentTarget.value = '';
          }}
        />
      </div>

      {mediaList.length === 0 ? (
        <p className="text-sm text-slate-500 py-4">
          No photos or videos attached yet. Capture live during tracking or add external media above.
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {mediaList.map((m) => {
            const url = mediaUrls[m.id];
            return (
              <div
                key={m.id}
                className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50"
              >
                {url &&
                  (m.mediaType === 'video' ? (
                    <video
                      src={url}
                      controls
                      playsInline
                      className="w-full h-44 object-cover bg-black"
                    />
                  ) : (
                    <img
                      src={url}
                      alt={m.caption || 'Trip photo'}
                      className="w-full h-44 object-cover bg-slate-200"
                    />
                  ))}
                <div className="p-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 space-y-1">
                    <div className="font-semibold text-slate-900 truncate">
                      {m.mediaType === 'video' ? 'Video Clip' : 'Photo'}{' '}
                      {m.durationSec ? `(${m.durationSec}s)` : ''}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {new Date(m.timestamp).toLocaleTimeString()}
                      {m.latitude !== null && m.longitude !== null
                        ? ` · ${m.latitude.toFixed(4)}, ${m.longitude.toFixed(4)}`
                        : ''}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={
                            videoMediaMode === 'all' ||
                            (videoMediaMode === 'photos' && m.mediaType === 'photo') ||
                            (videoMediaMode === 'selected' && selectedVideoMediaIds.has(m.id))
                          }
                          onChange={() => onToggleMediaForVideo(m.id)}
                        />
                        <span>Include in video</span>
                      </label>
                      {m.mediaType === 'video' && (
                        <button
                          type="button"
                          onClick={() => onSelectClipForYouTube(m.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 hover:underline"
                        >
                          <Youtube className="w-3.5 h-3.5" />
                          {m.youtubeUrl ? 'Published' : 'YouTube'}
                        </button>
                      )}
                    </div>
                  </div>
                  {confirmDeleteMediaId === m.id ? (
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteMediaId(null);
                          void onDeleteMedia(m.id);
                        }}
                        className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteMediaId(null)}
                        className="px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteMediaId(m.id)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                      aria-label="Remove media"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
