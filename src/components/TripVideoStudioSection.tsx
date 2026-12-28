import {
  Download,
  Film,
  ListOrdered,
  Music,
  Play,
  Share2,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {type Dispatch, type RefObject, type SetStateAction, useEffect, useRef, useState} from 'react';
import {formatElapsedClock} from '../services/gpsFilter';
import {
  computeTargetVideoBitrate,
  computeVideoDurationSec,
  previewSoundtrack,
  SOUNDTRACK_MOODS,
  type GeneratedVideoResult,
} from '../services/videoGenerator';
import type {
  GpsPointRecord,
  MediaRecord,
  SoundtrackMood,
  TrackingSession,
  VideoExportConfig,
} from '../types/tracking';

export type VideoSpeedPresetMode =
  | '10'
  | '25'
  | '50'
  | '100'
  | '200'
  | '400'
  | 'custom'
  | 'fixed';

interface TripVideoStudioSectionProps {
  sectionRef: RefObject<HTMLElement | null>;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  session: TrackingSession;
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  videoMediaList: MediaRecord[];
  videoConfig: VideoExportConfig;
  setVideoConfig: Dispatch<SetStateAction<VideoExportConfig>>;
  speedPresetMode: VideoSpeedPresetMode;
  setSpeedPresetMode: Dispatch<SetStateAction<VideoSpeedPresetMode>>;
  videoMediaMode: 'all' | 'photos' | 'selected' | 'none';
  setVideoMediaMode: Dispatch<SetStateAction<'all' | 'photos' | 'selected' | 'none'>>;
  selectedVideoMediaIdsCount: number;
  generatingVideo: boolean;
  videoProgress: number;
  generatedVideo: GeneratedVideoResult | null;
  generatedVideoUrl: string | null;
  videoError: string | null;
  videoSavedLocally: boolean;
  confirmDeleteVideo: boolean;
  setConfirmDeleteVideo: Dispatch<SetStateAction<boolean>>;
  onGenerateVideo: () => Promise<void>;
  onCancelVideo: () => void;
  onShareGeneratedVideo: () => Promise<void>;
  onDownloadGeneratedVideo: () => void;
  onDeleteSavedVideo: () => Promise<void>;
  ytDesc: string;
  ytDescCopied: boolean;
  defaultDescription: string;
  onRegenerateDescription: () => void;
  onCopyDescription: (text: string) => Promise<void>;
}

export function TripVideoStudioSection({
  sectionRef,
  videoElementRef,
  session,
  mediaList,
  videoMediaList,
  videoConfig,
  setVideoConfig,
  speedPresetMode,
  setSpeedPresetMode,
  videoMediaMode,
  setVideoMediaMode,
  selectedVideoMediaIdsCount,
  generatingVideo,
  videoProgress,
  generatedVideo,
  generatedVideoUrl,
  videoError,
  videoSavedLocally,
  confirmDeleteVideo,
  setConfirmDeleteVideo,
  onGenerateVideo,
  onCancelVideo,
  onShareGeneratedVideo,
  onDownloadGeneratedVideo,
  onDeleteSavedVideo,
  ytDesc,
  ytDescCopied,
  defaultDescription,
  onRegenerateDescription,
  onCopyDescription,
}: TripVideoStudioSectionProps) {
  const [previewingAudio, setPreviewingAudio] = useState(false);
  const [audioPreviewError, setAudioPreviewError] = useState<string | null>(null);
  const previewStopRef = useRef<(() => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      previewStopRef.current?.();
      previewStopRef.current = null;
    };
  }, []);

  const stopPreview = () => {
    previewStopRef.current?.();
    previewStopRef.current = null;
    setPreviewingAudio(false);
  };

  const handleToggleAudioPreview = async () => {
    setAudioPreviewError(null);
    if (previewingAudio) {
      stopPreview();
      return;
    }
    try {
      setPreviewingAudio(true);
      const ctrl = await previewSoundtrack({
        mood: videoConfig.soundtrackMood ?? 'warm-ambient',
        volume: videoConfig.musicVolume ?? 0.35,
        audioFile: videoConfig.audioFile ?? null,
        previewSec: 8,
        onEnded: () => {
          previewStopRef.current = null;
          setPreviewingAudio(false);
        },
      });
      previewStopRef.current = ctrl.stop;
    } catch (err) {
      setPreviewingAudio(false);
      setAudioPreviewError(err instanceof Error ? err.message : 'Unable to preview audio.');
    }
  };

  const handleClearAudioFile = () => {
    stopPreview();
    setVideoConfig((c) => ({...c, audioFile: null}));
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const musicVolPct = Math.round((videoConfig.musicVolume ?? 0.35) * 100);
  const clipVolPct = Math.round((videoConfig.clipAudioVolume ?? 0.85) * 100);
  const effectiveDescription = ytDesc || defaultDescription;

  const timing = computeVideoDurationSec(
    session.totalDurationSec,
    videoConfig,
    videoMediaList.length > 0
  );
  const videoClipCount = videoMediaList.filter((m) => m.mediaType === 'video').length;
  const hasAnyAudio =
    videoConfig.includeSoundtrack ||
    Boolean(videoConfig.audioFile) ||
    Boolean(videoConfig.includeClipAudio && videoClipCount > 0);
  const bitrate = computeTargetVideoBitrate(
    timing.totalDurationSec,
    videoConfig.maxFileSizeMb,
    hasAnyAudio
  );
  const mins = Math.floor(timing.totalDurationSec / 60);
  const secs = timing.totalDurationSec % 60;
  const outLenLabel = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;

  return (
    <section
      ref={sectionRef}
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4 scroll-mt-20"
    >
      <div>
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <Film className="w-5 h-5 text-amber-600" />
          Trip Video Studio
        </h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Create an animated route and media recap video with music and a ready-to-share description.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Aspect Ratio</span>
          <select
            value={videoConfig.aspectRatio}
            onChange={(e) =>
              setVideoConfig((c) => ({
                ...c,
                aspectRatio: e.target.value as VideoExportConfig['aspectRatio'],
              }))
            }
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="16:9">16:9 Landscape (YouTube / Desktop)</option>
            <option value="9:16">9:16 Portrait (Reels / Shorts)</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Speed Scale</span>
          <select
            value={speedPresetMode}
            onChange={(e) => {
              const mode = e.target.value as VideoSpeedPresetMode;
              setSpeedPresetMode(mode);
              if (mode === 'fixed') {
                setVideoConfig((c) => ({...c, pacingMode: 'fixed'}));
              } else if (mode === 'custom') {
                setVideoConfig((c) => ({...c, pacingMode: 'time-scale'}));
              } else {
                setVideoConfig((c) => ({
                  ...c,
                  pacingMode: 'time-scale',
                  timeScale: Number(mode),
                }));
              }
            }}
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="10">10× Fast-Forward</option>
            <option value="25">25× Fast-Forward</option>
            <option value="50">50× Fast-Forward</option>
            <option value="100">100× Fast-Forward (Default)</option>
            <option value="200">200× Hyperlapse</option>
            <option value="400">400× Express</option>
            <option value="custom">Custom Scale (×)</option>
            <option value="fixed">Fixed Length</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Map Theme</span>
          <select
            value={videoConfig.mapStyle}
            onChange={(e) =>
              setVideoConfig((c) => ({
                ...c,
                mapStyle: e.target.value as VideoExportConfig['mapStyle'],
              }))
            }
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="dark-topo">Dark Topo Amber</option>
            <option value="midnight-slate">Midnight Slate Cyan</option>
            <option value="light-trail">Daylight Clean</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Route Line Color</span>
          <select
            value={videoConfig.routeColorMode ?? 'accent'}
            onChange={(e) =>
              setVideoConfig((c) => ({
                ...c,
                routeColorMode: e.target.value as NonNullable<VideoExportConfig['routeColorMode']>,
              }))
            }
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="accent">Theme Accent</option>
            <option value="speed">By Speed (Slow → Fast)</option>
            <option value="elevation">By Elevation (Low → Peak)</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Media Included</span>
          <select
            value={videoMediaMode}
            onChange={(e) =>
              setVideoMediaMode(e.target.value as 'all' | 'photos' | 'selected' | 'none')
            }
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="all">All Captured ({mediaList.length})</option>
            <option value="photos">
              Photos Only ({mediaList.filter((m) => m.mediaType === 'photo').length})
            </option>
            <option value="selected">Selected Checkboxes ({selectedVideoMediaIdsCount})</option>
            <option value="none">Map &amp; Stats Only (0)</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Max File Size</span>
          <select
            value={videoConfig.maxFileSizeMb ?? 'auto'}
            onChange={(e) => {
              const raw = e.target.value;
              setVideoConfig((c) => ({
                ...c,
                maxFileSizeMb: raw === 'auto' ? null : Number(raw),
              }));
            }}
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
          >
            <option value="auto">Auto (Best Quality)</option>
            <option value="10">10 MB (Compact)</option>
            <option value="25">25 MB (Balanced)</option>
            <option value="50">50 MB (High Quality)</option>
            <option value="100">100 MB (Max Detail)</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={videoConfig.showStatsOverlay}
            onChange={(e) =>
              setVideoConfig((c) => ({...c, showStatsOverlay: e.target.checked}))
            }
          />
          Show Stats Overlay
        </label>
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={videoConfig.showDateTitleOverlay}
            onChange={(e) =>
              setVideoConfig((c) => ({...c, showDateTitleOverlay: e.target.checked}))
            }
          />
          Show Date &amp; Title
        </label>
        <label className="inline-flex items-center gap-1.5">
          <span>Outro hold:</span>
          <select
            value={videoConfig.photoHoldSec}
            onChange={(e) =>
              setVideoConfig((c) => ({
                ...c,
                photoHoldSec: Number(e.target.value) as VideoExportConfig['photoHoldSec'],
              }))
            }
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
          >
            <option value={2}>2s</option>
            <option value={3}>3s</option>
            <option value={4}>4s</option>
          </select>
        </label>
      </div>

      {/* Music & Audio Controls */}
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-slate-900 inline-flex items-center gap-1.5">
            <Music className="w-4 h-4 text-amber-600" />
            Background Music &amp; Audio Mix
          </span>
          <button
            type="button"
            disabled={!videoConfig.includeSoundtrack && !videoConfig.audioFile}
            onClick={() => void handleToggleAudioPreview()}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-800 font-semibold hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            {previewingAudio ? (
              <>
                <Square className="w-3 h-3 fill-rose-600 text-rose-600" />
                Stop Preview
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-emerald-600 text-emerald-600" />
                Preview Music
              </>
            )}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
            <input
              type="checkbox"
              checked={videoConfig.includeSoundtrack}
              onChange={(e) => {
                if (!e.target.checked) stopPreview();
                setVideoConfig((c) => ({...c, includeSoundtrack: e.target.checked}));
              }}
            />
            Include Background Music
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
            <input
              type="checkbox"
              checked={videoConfig.includeClipAudio ?? true}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, includeClipAudio: e.target.checked}))
              }
            />
            Blend Video Clip Audio
          </label>
          <label className="block space-y-1">
            <span className="font-semibold text-slate-700">Built-in Mood Preset</span>
            <select
              disabled={Boolean(videoConfig.audioFile) || !videoConfig.includeSoundtrack}
              value={videoConfig.soundtrackMood ?? 'warm-ambient'}
              onChange={(e) => {
                stopPreview();
                setVideoConfig((c) => ({
                  ...c,
                  soundtrackMood: e.target.value as SoundtrackMood,
                  includeSoundtrack: true,
                }));
              }}
              className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-slate-900 disabled:opacity-50"
            >
              {SOUNDTRACK_MOODS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} — {m.description}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
            <span className="font-semibold">Custom Audio:</span>
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/mpeg,audio/mp3,audio/*"
              onChange={(e) => {
                stopPreview();
                setVideoConfig((c) => ({
                  ...c,
                  audioFile: e.target.files?.[0] ?? null,
                  includeSoundtrack: true,
                }));
              }}
              className="text-[11px] max-w-[220px]"
            />
          </label>
          {videoConfig.audioFile && (
            <button
              type="button"
              onClick={handleClearAudioFile}
              className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1"
            >
              <X className="w-3 h-3" />
              Clear ({videoConfig.audioFile.name.slice(0, 22)})
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
              <span className="inline-flex items-center gap-1">
                <Volume2 className="w-3.5 h-3.5 text-slate-500" />
                Music Volume
              </span>
              <span className="font-mono">{musicVolPct}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={musicVolPct}
              disabled={!videoConfig.includeSoundtrack && !videoConfig.audioFile}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, musicVolume: Number(e.target.value) / 100}))
              }
              className="w-full accent-amber-600 disabled:opacity-50"
            />
          </label>
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
              <span className="inline-flex items-center gap-1">
                <Volume2 className="w-3.5 h-3.5 text-slate-500" />
                Clip Audio Volume
              </span>
              <span className="font-mono">{clipVolPct}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={clipVolPct}
              disabled={!(videoConfig.includeClipAudio ?? true)}
              onChange={(e) =>
                setVideoConfig((c) => ({...c, clipAudioVolume: Number(e.target.value) / 100}))
              }
              className="w-full accent-sky-600 disabled:opacity-50"
            />
          </label>
        </div>

        {audioPreviewError && (
          <p className="text-[11px] text-rose-700">{audioPreviewError}</p>
        )}
      </div>

      {(speedPresetMode === 'custom' || speedPresetMode === 'fixed') && (
        <div className="flex flex-wrap items-center gap-3 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
          {speedPresetMode === 'custom' ? (
            <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
              <span>Custom Fast-Forward Scale:</span>
              <input
                type="number"
                min={1}
                max={2000}
                value={videoConfig.timeScale}
                onChange={(e) =>
                  setVideoConfig((c) => ({
                    ...c,
                    pacingMode: 'time-scale',
                    timeScale: Math.max(1, Math.min(2000, Number(e.target.value) || 1)),
                  }))
                }
                className="w-24 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-slate-900"
              />
              <span className="font-mono text-slate-500">× real time</span>
            </label>
          ) : (
            <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
              <span>Fixed Video Length:</span>
              <select
                value={videoConfig.durationSec}
                onChange={(e) =>
                  setVideoConfig((c) => ({
                    ...c,
                    pacingMode: 'fixed',
                    durationSec: Number(e.target.value) as VideoExportConfig['durationSec'],
                  }))
                }
                className="min-h-[36px] rounded-lg border border-slate-300 px-2.5 bg-white text-slate-900"
              >
                <option value={12}>12 seconds</option>
                <option value={20}>20 seconds</option>
                <option value={30}>30 seconds</option>
                <option value={45}>45 seconds</option>
              </select>
            </label>
          )}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
        <span>
          Trip <strong>{formatElapsedClock(session.totalDurationSec)}</strong> → Video{' '}
          <strong>{outLenLabel}</strong> ({timing.routeDurationSec}s route at{' '}
          <strong>{timing.effectiveScale}×</strong> + {timing.finaleSec}s outro) ·{' '}
          <strong>
            {videoMediaList.length} of {mediaList.length}
          </strong>{' '}
          media · Est. <strong>~{bitrate.estimatedMb} MB</strong> (
          {(bitrate.videoBitsPerSecond / 1_000_000).toFixed(1)} Mbps)
        </span>
        {bitrate.constrainedByFloor && (
          <span className="text-amber-700 font-medium">
            Raise speed scale for a smaller file at good quality
          </span>
        )}
        {!bitrate.constrainedByFloor && timing.clampedReason === 'min' && (
          <span className="text-slate-500">Minimum 6s route floor applied</span>
        )}
        {!bitrate.constrainedByFloor && timing.clampedReason === 'max' && (
          <span className="text-amber-700 font-medium">
            Capped at 3m route length for browser encoding
          </span>
        )}
      </div>

      {videoClipCount > 12 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
          {videoClipCount} video clips selected. Rendering preloads them into browser memory, so consider switching to &ldquo;Photos Only&rdquo; or selecting highlights for faster mobile exports.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={generatingVideo}
          onClick={() => {
            stopPreview();
            void onGenerateVideo();
          }}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-sm font-bold inline-flex items-center gap-2"
        >
          <Film className="w-4 h-4" />
          {generatingVideo
            ? `Rendering Video (${videoProgress}% · ${outLenLabel})...`
            : `GENERATE ${outLenLabel.toUpperCase()} VIDEO`}
        </button>

        {generatingVideo && (
          <button
            type="button"
            onClick={onCancelVideo}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-rose-300 bg-rose-50 text-rose-800 text-sm font-semibold hover:bg-rose-100"
          >
            Cancel Render
          </button>
        )}

        {generatedVideo && generatedVideoUrl && !generatingVideo && (
          <>
            <button
              type="button"
              onClick={() => void onShareGeneratedVideo()}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-sky-200 bg-sky-50 text-sky-900 text-sm font-semibold hover:bg-sky-100 inline-flex items-center gap-2"
            >
              <Share2 className="w-4 h-4 text-sky-600" />
              Share
            </button>
            <button
              type="button"
              onClick={onDownloadGeneratedVideo}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-900 text-sm font-semibold hover:bg-slate-50 inline-flex items-center gap-2"
            >
              <Download className="w-4 h-4 text-emerald-600" />
              Download ({generatedVideo.isMp4 ? 'MP4' : 'WebM'})
            </button>
          </>
        )}
      </div>

      {videoError && (
        <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5">
          {videoError}
        </p>
      )}

      {generatedVideoUrl && generatedVideo && (
        <div className="space-y-2 pt-2">
          <video
            ref={videoElementRef}
            src={generatedVideoUrl}
            controls
            playsInline
            className="w-full max-h-[420px] rounded-xl bg-black"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">
              Encoded format: {generatedVideo.mimeType} ·{' '}
              {(generatedVideo.blob.size / (1024 * 1024)).toFixed(2)} MB
              {videoSavedLocally ? ' · Saved offline in this browser' : ''}
              {!generatedVideo.isMp4
                ? ' (MP4 MediaRecorder unavailable in this browser; WebM fallback produced automatically.)'
                : ''}
            </p>
            {videoSavedLocally &&
              (confirmDeleteVideo ? (
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDeleteVideo(false);
                      void onDeleteSavedVideo();
                    }}
                    className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                  >
                    Confirm Remove Video
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteVideo(false)}
                    className="text-[11px] font-semibold text-slate-600 hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteVideo(true)}
                  className="text-[11px] font-semibold text-rose-700 hover:underline inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove saved video
                </button>
              ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 mt-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900">
                Generated Trip Description (ready for YouTube)
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onRegenerateDescription}
                  className="text-[11px] font-semibold text-amber-700 hover:underline inline-flex items-center gap-1"
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  Regenerate
                </button>
                <button
                  type="button"
                  onClick={() => void onCopyDescription(effectiveDescription)}
                  className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
                >
                  {ytDescCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-slate-700 bg-white border border-slate-200 rounded-lg p-2.5 max-h-48 overflow-y-auto">
              {effectiveDescription}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}
