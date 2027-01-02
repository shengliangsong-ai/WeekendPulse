import {Camera, Copy, Film, Image, ListOrdered, Save, Unlink, Upload, X, Youtube} from 'lucide-react';
import {type Dispatch, type RefObject, type SetStateAction, useEffect, useRef, useState} from 'react';
import {copyTextToClipboard} from '../services/clipboard';
import {formatElapsedClock} from '../services/gpsFilter';
import {
  captureVideoFrameThumbnail,
  exportYouTubeThumbnailJpeg,
} from '../services/storyCardExport';
import type {GeneratedVideoResult} from '../services/videoGenerator';
import {
  compressYouTubeThumbnail,
  isYouTubeAuthConfigured,
  MAX_YOUTUBE_THUMBNAIL_BYTES,
  signOutYouTube,
} from '../services/youtubeAuth';
import type {GpsPointRecord, MediaRecord, SpeedUnit, TrackingSession} from '../types/tracking';

interface YouTubePublishPanelProps {
  sectionRef?: RefObject<HTMLElement | null>;
  session: TrackingSession;
  points: GpsPointRecord[];
  speedUnit: SpeedUnit;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  generatedVideo: GeneratedVideoResult | null;
  videoClips: MediaRecord[];
  mediaUrls: Record<string, string>;
  selectedTarget: string; // 'recap' or MediaRecord.id
  onSelectTarget: (target: string) => void;
  onSaveClipCaption: (clipId: string, caption: string) => Promise<void>;
  ytUser: {email: string | null; displayName: string | null} | null;
  ytToken: string | null;
  onSignedOut: () => void;
  onSignIn: () => Promise<void>;
  ytTitle: string;
  setYtTitle: Dispatch<SetStateAction<string>>;
  ytDesc: string;
  onChangeYtDesc: (val: string) => void;
  ytDescCopied: boolean;
  onCopyDescription: (text: string) => Promise<void>;
  onRefreshChapters: () => void;
  onSaveDraft: () => Promise<void>;
  ytDraftSaving: boolean;
  ytDraftSavedNotice: boolean;
  defaultDescription: string;
  ytTagsText: string;
  onChangeYtTags: (val: string) => void;
  ytPrivacy: 'unlisted' | 'public' | 'private';
  setYtPrivacy: Dispatch<SetStateAction<'unlisted' | 'public' | 'private'>>;
  ytThumbFile: Blob | null;
  setYtThumbFile: Dispatch<SetStateAction<Blob | null>>;
  ytThumbNote: string | null;
  setYtThumbNote: Dispatch<SetStateAction<string | null>>;
  ytThumbWarning: string | null;
  setYtThumbWarning: Dispatch<SetStateAction<string | null>>;
  ytUploading: boolean;
  ytConfirmOpen: boolean;
  setYtConfirmOpen: Dispatch<SetStateAction<boolean>>;
  ytProgress: number;
  ytError: string | null;
  ytTokenExpired: boolean;
  ytUnauthorizedDomain: string | null;
  ytUnauthorizedProjectId: string | null;
  ytCheckingDomain: boolean;
  ytDomainCopied: boolean;
  onCopyUnauthorizedDomain: () => Promise<void>;
  onRecheckYouTubeDomain: () => Promise<void>;
  onUpload: () => Promise<void>;
  onCancelUpload: () => void;
  manualYtUrl: string;
  setManualYtUrl: Dispatch<SetStateAction<string>>;
  onSaveManualUrl: () => Promise<void>;
  onUnlinkYouTube: () => Promise<void>;
}

export function YouTubePublishPanel({
  sectionRef,
  session,
  points,
  speedUnit,
  videoElementRef,
  generatedVideo,
  videoClips,
  mediaUrls,
  selectedTarget,
  onSelectTarget,
  onSaveClipCaption,
  ytUser,
  ytToken,
  onSignedOut,
  onSignIn,
  ytTitle,
  setYtTitle,
  ytDesc,
  onChangeYtDesc,
  ytDescCopied,
  onCopyDescription,
  onRefreshChapters,
  onSaveDraft,
  ytDraftSaving,
  ytDraftSavedNotice,
  defaultDescription,
  ytTagsText,
  onChangeYtTags,
  ytPrivacy,
  setYtPrivacy,
  ytThumbFile,
  setYtThumbFile,
  ytThumbNote,
  setYtThumbNote,
  ytThumbWarning,
  setYtThumbWarning,
  ytUploading,
  ytConfirmOpen,
  setYtConfirmOpen,
  ytProgress,
  ytError,
  ytTokenExpired,
  ytUnauthorizedDomain,
  ytUnauthorizedProjectId,
  ytCheckingDomain,
  ytDomainCopied,
  onCopyUnauthorizedDomain,
  onRecheckYouTubeDomain,
  onUpload,
  onCancelUpload,
  manualYtUrl,
  setManualYtUrl,
  onSaveManualUrl,
  onUnlinkYouTube,
}: YouTubePublishPanelProps) {
  const [thumbPreviewUrl, setThumbPreviewUrl] = useState<string | null>(null);
  const [capturingThumb, setCapturingThumb] = useState(false);
  const [clipCaptionDraft, setClipCaptionDraft] = useState('');
  const [savingClipCaption, setSavingClipCaption] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [copiedTitle, setCopiedTitle] = useState(false);
  const [copiedTags, setCopiedTags] = useState(false);
  const originalClipVideoRef = useRef<HTMLVideoElement | null>(null);

  const selectedClip =
    selectedTarget === 'recap'
      ? null
      : videoClips.find((c) => c.id === selectedTarget) ?? null;
  const selectedClipIndex = selectedClip
    ? videoClips.findIndex((c) => c.id === selectedClip.id)
    : -1;
  const selectedClipUrl = selectedClip ? mediaUrls[selectedClip.id] ?? null : null;
  const activeVideoBlob = selectedClip ? selectedClip.blob : generatedVideo?.blob ?? null;
  const activeVideoSizeMb = activeVideoBlob ? activeVideoBlob.size / (1024 * 1024) : 0;
  const activeVideoLabel = selectedClip
    ? selectedClip.caption?.trim() || `Original Video Clip ${selectedClipIndex + 1}`
    : 'Generated Trip Recap Video';
  const hasSelectedVideo = Boolean(activeVideoBlob);
  const activePublishedUrl = selectedClip ? selectedClip.youtubeUrl : session.youtubeUrl;

  useEffect(() => {
    setClipCaptionDraft(selectedClip?.caption ?? '');
    setConfirmUnlink(false);
  }, [selectedClip?.id, selectedClip?.caption]);

  useEffect(() => {
    if (!ytThumbFile) {
      setThumbPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(ytThumbFile);
    setThumbPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [ytThumbFile]);

  const effectiveDescription = ytDesc.trim() || defaultDescription;

  const handleUseVideoFrame = async () => {
    const el = selectedClip ? originalClipVideoRef.current : videoElementRef.current;
    if (!el) {
      setYtThumbWarning(
        selectedClip
          ? 'Wait for the selected clip preview to load before grabbing a frame.'
          : 'Generate a video above first before grabbing a frame.'
      );
      return;
    }
    setCapturingThumb(true);
    setYtThumbWarning(null);
    try {
      const blob = await captureVideoFrameThumbnail(el);
      setYtThumbFile(blob);
      const kb = Math.round(blob.size / 1024);
      setYtThumbNote(`Captured video frame as 1280×720 thumbnail (${kb} KB).`);
    } catch (err) {
      setYtThumbWarning(err instanceof Error ? err.message : 'Unable to capture video frame.');
    } finally {
      setCapturingThumb(false);
    }
  };

  const handleUseRouteCard = async () => {
    setCapturingThumb(true);
    setYtThumbWarning(null);
    try {
      const blob = await exportYouTubeThumbnailJpeg(session, points, speedUnit);
      setYtThumbFile(blob);
      const kb = Math.round(blob.size / 1024);
      setYtThumbNote(`Generated 1280×720 route card thumbnail (${kb} KB).`);
    } catch (err) {
      setYtThumbWarning(err instanceof Error ? err.message : 'Unable to build route card thumbnail.');
    } finally {
      setCapturingThumb(false);
    }
  };

  return (
    <section
      ref={sectionRef}
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4 scroll-mt-20"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Youtube className="w-5 h-5 text-rose-600" />
            Publish to YouTube
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Generate a video above, customize description &amp; thumbnail, then review before uploading.
          </p>
        </div>

        {isYouTubeAuthConfigured() && (
          <div>
            {ytToken && ytUser ? (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-700 font-medium">
                  Signed in: {ytUser.email || ytUser.displayName}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void signOutYouTube();
                    onSignedOut();
                  }}
                  className="px-2.5 py-1 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void onSignIn()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
              >
                Connect Google / YouTube
              </button>
            )}
          </div>
        )}
      </div>

      {activePublishedUrl && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span>
              {selectedClip
                ? `Clip ${selectedClipIndex + 1} already published to YouTube:`
                : 'Recap video published to YouTube:'}
            </span>
            <a
              href={activePublishedUrl}
              target="_blank"
              rel="noreferrer"
              className="font-mono font-semibold text-emerald-800 underline truncate"
            >
              {activePublishedUrl}
            </a>
          </div>
          {confirmUnlink ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={unlinking}
                onClick={async () => {
                  setUnlinking(true);
                  try {
                    await onUnlinkYouTube();
                    setConfirmUnlink(false);
                  } finally {
                    setUnlinking(false);
                  }
                }}
                className="px-2.5 py-1 rounded-md bg-rose-600 text-white font-semibold hover:bg-rose-700 disabled:opacity-50"
              >
                {unlinking ? 'Removing...' : 'Confirm Unlink'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmUnlink(false)}
                className="px-2 py-1 rounded-md border border-emerald-300 bg-white text-emerald-900 font-semibold hover:bg-emerald-100"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmUnlink(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 bg-white text-emerald-900 font-semibold hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 shrink-0"
              title="Clear this saved YouTube link from the app (does not delete the video on YouTube)"
            >
              <Unlink className="w-3 h-3" />
              Unlink
            </button>
          )}
        </div>
      )}

      {(videoClips.length > 0 || generatedVideo) && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-900 inline-flex items-center gap-1.5">
              <Film className="w-4 h-4 text-rose-600" />
              Video to Publish
            </span>
            <span className="text-[11px] text-slate-500">
              {videoClips.length > 0
                ? `${videoClips.filter((c) => c.youtubeUrl).length}/${videoClips.length} original clips published`
                : 'Generated recap ready'}
            </span>
          </div>
          <select
            value={selectedTarget}
            onChange={(e) => onSelectTarget(e.target.value)}
            className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-slate-900 font-medium"
          >
            <option value="recap">
              {generatedVideo
                ? `${session.youtubeUrl ? '✓ ' : ''}Generated Trip Recap Video (${(generatedVideo.blob.size / (1024 * 1024)).toFixed(2)} MB · ${generatedVideo.isMp4 ? 'MP4' : 'WebM'})`
                : 'Generated Trip Recap Video (generate above first)'}
            </option>
            {videoClips.map((clip, idx) => {
              const t = new Date(clip.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              });
              const len =
                typeof clip.durationSec === 'number' && clip.durationSec > 0
                  ? ` · ${formatElapsedClock(Math.round(clip.durationSec))}`
                  : '';
              const mb = (clip.blob.size / (1024 * 1024)).toFixed(2);
              const name = clip.caption?.trim() || `Original Clip ${idx + 1}`;
              const badge = clip.youtubeUrl ? '✓ Published · ' : '';
              return (
                <option key={clip.id} value={clip.id}>
                  {badge}Original Video: {name} ({t}{len} · {mb} MB)
                </option>
              );
            })}
          </select>

          {selectedClip && (
            <div className="space-y-2 pt-1">
              {selectedClipUrl && (
                <video
                  ref={originalClipVideoRef}
                  key={selectedClip.id}
                  src={selectedClipUrl}
                  controls
                  playsInline
                  className="w-full max-h-[300px] rounded-lg bg-black"
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={clipCaptionDraft}
                  onChange={(e) => setClipCaptionDraft(e.target.value)}
                  maxLength={90}
                  placeholder={`Clip ${selectedClipIndex + 1} caption (e.g. Summit overlook view)`}
                  className="flex-1 min-w-[200px] min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                />
                <button
                  type="button"
                  disabled={savingClipCaption || clipCaptionDraft.trim() === (selectedClip.caption ?? '').trim()}
                  onClick={async () => {
                    setSavingClipCaption(true);
                    try {
                      await onSaveClipCaption(selectedClip.id, clipCaptionDraft.trim());
                    } finally {
                      setSavingClipCaption(false);
                    }
                  }}
                  className="min-h-[36px] px-3 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingClipCaption ? 'Saving...' : 'Update Caption'}
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Original file: {selectedClip.mimeType || 'video/*'} ·{' '}
                {(selectedClip.blob.size / (1024 * 1024)).toFixed(2)} MB — updating the caption refreshes its title &amp; description automatically.
              </p>
            </div>
          )}

          {activeVideoSizeMb > 100 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
              Large file ({activeVideoSizeMb.toFixed(0)} MB). Uploading over mobile data may be slow or time out—consider using Wi-Fi before publishing.
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="yt-title-input" className="font-semibold text-slate-700">
              YouTube Title
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!ytTitle.trim()}
                onClick={async () => {
                  const ok = await copyTextToClipboard(ytTitle);
                  if (ok) {
                    setCopiedTitle(true);
                    window.setTimeout(() => setCopiedTitle(false), 1800);
                  }
                }}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-40"
              >
                <Copy className="w-3 h-3" />
                {copiedTitle ? 'Copied' : 'Copy'}
              </button>
              <span
                className={`font-mono text-[10px] ${
                  ytTitle.length >= 100
                    ? 'text-rose-600'
                    : ytTitle.length >= 85
                      ? 'text-amber-700'
                      : 'text-slate-400'
                }`}
              >
                {ytTitle.length} / 100
              </span>
            </div>
          </div>
          <input
            id="yt-title-input"
            type="text"
            value={ytTitle}
            onChange={(e) => setYtTitle(e.target.value)}
            maxLength={100}
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-slate-900"
          />
        </div>
        <label className="block space-y-1">
          <span className="font-semibold text-slate-700">Visibility</span>
          <select
            value={ytPrivacy}
            onChange={(e) =>
              setYtPrivacy(e.target.value as 'unlisted' | 'public' | 'private')
            }
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 bg-white text-slate-900"
          >
            <option value="unlisted">Unlisted (link only)</option>
            <option value="private">Private</option>
            <option value="public">Public</option>
          </select>
        </label>
        <div className="space-y-1 sm:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-700">
              Description &amp; Chapters{' '}
              <span className="text-[11px] font-normal text-slate-500">
                {selectedClip ? '(clip draft)' : '(saved with trip)'}
              </span>{' '}
              <span
                className={`font-mono text-[10px] ml-1 ${
                  effectiveDescription.length >= 4500
                    ? 'text-rose-600'
                    : effectiveDescription.length >= 4000
                      ? 'text-amber-700'
                      : 'text-slate-400'
                }`}
              >
                {effectiveDescription.length.toLocaleString()} / 4,500
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-3">
              {!selectedClip && (
                <button
                  type="button"
                  disabled={ytDraftSaving}
                  onClick={() => void onSaveDraft()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:underline disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {ytDraftSaving ? 'Saving...' : ytDraftSavedNotice ? 'Saved' : 'Save draft'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void onCopyDescription(effectiveDescription)}
                className="text-[11px] font-semibold text-slate-700 hover:underline"
              >
                {ytDescCopied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={onRefreshChapters}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 hover:underline"
              >
                <ListOrdered className="w-3.5 h-3.5" />
                {selectedClip ? 'Regenerate Description' : 'Refresh Chapters'}
              </button>
            </div>
          </div>
          <textarea
            rows={5}
            value={ytDesc}
            maxLength={4500}
            onChange={(e) => onChangeYtDesc(e.target.value)}
            onBlur={() => {
              if (!selectedClip) void onSaveDraft();
            }}
            className="w-full rounded-lg border border-slate-300 p-2.5 text-slate-900 font-mono text-[11px]"
          />
        </div>
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="yt-tags-input" className="font-semibold text-slate-700">
              Tags (comma-separated)
            </label>
            <button
              type="button"
              disabled={!ytTagsText.trim()}
              onClick={async () => {
                const ok = await copyTextToClipboard(ytTagsText);
                if (ok) {
                  setCopiedTags(true);
                  window.setTimeout(() => setCopiedTags(false), 1800);
                }
              }}
              className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 hover:text-slate-900 disabled:opacity-40"
            >
              <Copy className="w-3 h-3" />
              {copiedTags ? 'Copied' : 'Copy'}
            </button>
          </div>
          <input
            id="yt-tags-input"
            type="text"
            value={ytTagsText}
            onChange={(e) => onChangeYtTags(e.target.value)}
            onBlur={() => void onSaveDraft()}
            className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-slate-900"
          />
        </div>
        <div className="space-y-1.5">
          <span className="block font-semibold text-slate-700">
            Thumbnail Image (1280×720, max 2 MB)
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={capturingThumb}
              onClick={() => void handleUseRouteCard()}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1"
            >
              <Image className="w-3.5 h-3.5 text-amber-600" />
              Use Route Card
            </button>
            {hasSelectedVideo && (
              <button
                type="button"
                disabled={capturingThumb}
                onClick={() => void handleUseVideoFrame()}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1"
              >
                <Camera className="w-3.5 h-3.5 text-sky-600" />
                Use Video Frame
              </button>
            )}
            {ytThumbFile && (
              <button
                type="button"
                onClick={() => {
                  setYtThumbFile(null);
                  setYtThumbNote(null);
                  setYtThumbWarning(null);
                }}
                className="px-2 py-1 rounded-md border border-slate-300 bg-white text-[11px] font-semibold text-slate-600 hover:bg-slate-100 inline-flex items-center gap-1"
              >
                <X className="w-3 h-3" />
                Clear
              </button>
            )}
          </div>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              setYtThumbWarning(null);
              setYtThumbNote(null);
              if (!file) {
                setYtThumbFile(null);
                return;
              }
              if (
                file.size <= MAX_YOUTUBE_THUMBNAIL_BYTES &&
                (file.type === 'image/jpeg' || file.type === 'image/png')
              ) {
                setYtThumbFile(file);
                setYtThumbNote(`Selected ${file.name} (${Math.round(file.size / 1024)} KB).`);
                return;
              }
              void compressYouTubeThumbnail(file)
                .then((prepared) => {
                  setYtThumbFile(prepared.blob);
                  const beforeMb = (prepared.originalBytes / (1024 * 1024)).toFixed(1);
                  const afterMb = (prepared.blob.size / (1024 * 1024)).toFixed(2);
                  setYtThumbNote(`Resized thumbnail from ${beforeMb} MB to ${afterMb} MB.`);
                })
                .catch((err) => {
                  setYtThumbFile(null);
                  setYtThumbWarning(
                    err instanceof Error ? err.message : 'Unable to process thumbnail image.'
                  );
                });
            }}
            className="text-[11px] w-full"
          />
          {thumbPreviewUrl && (
            <img
              src={thumbPreviewUrl}
              alt="YouTube thumbnail preview"
              className="w-44 aspect-video rounded-lg border border-slate-200 object-cover mt-1"
            />
          )}
        </div>
      </div>

      {ytThumbNote && (
        <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5">
          {ytThumbNote}
        </p>
      )}

      {ytThumbWarning && (
        <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
          {ytThumbWarning}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {isYouTubeAuthConfigured() ? (
          ytConfirmOpen ? (
            <div className="w-full rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs space-y-2.5">
              <div className="font-bold text-slate-900">Confirm YouTube Upload</div>
              {activePublishedUrl && (
                <p className="text-[11px] font-medium text-amber-900 bg-amber-100 border border-amber-300 rounded-md px-2 py-1">
                  This video was already published to YouTube. Confirming again uploads a separate new copy.
                </p>
              )}
              <p className="text-slate-700">
                Video: <strong>{activeVideoLabel}</strong> · Title:{' '}
                <strong>{ytTitle || session.title}</strong> · Visibility:{' '}
                <strong>{ytPrivacy}</strong> · Size:{' '}
                <strong>
                  {activeVideoBlob
                    ? `${(activeVideoBlob.size / (1024 * 1024)).toFixed(2)} MB`
                    : '—'}
                </strong>{' '}
                · Description: <strong>{effectiveDescription.length} chars</strong>
                {ytThumbFile ? ' · Custom thumbnail ready' : ''}
              </p>
              <pre className="whitespace-pre-wrap break-words font-mono text-[10px] text-slate-700 bg-white/80 border border-amber-200 rounded-lg p-2 max-h-28 overflow-y-auto">
                {effectiveDescription}
              </pre>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={ytUploading}
                  onClick={() => void onUpload()}
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {ytUploading ? `Uploading (${ytProgress}%)...` : 'Confirm & Publish Now'}
                </button>
                {ytUploading ? (
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="min-h-[40px] px-3 py-2 rounded-lg border border-rose-300 bg-white text-rose-700 font-semibold"
                  >
                    Cancel Upload
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setYtConfirmOpen(false)}
                    className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {ytUploading && (
                <div className="h-2 w-full rounded-full bg-amber-200 overflow-hidden">
                  <div
                    className="h-full bg-rose-600 transition-all duration-150"
                    style={{width: `${ytProgress}%`}}
                  />
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              disabled={!hasSelectedVideo || !ytToken}
              onClick={() => setYtConfirmOpen(true)}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-2"
            >
              <Upload className="w-4 h-4" />
              {hasSelectedVideo
                ? selectedClip
                  ? `Review & Publish Clip ${selectedClipIndex + 1} to YouTube`
                  : 'Review & Publish to YouTube'
                : 'Generate Video or Pick a Clip Above'}
            </button>
          )
        ) : (
          <div className="w-full space-y-2.5">
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
              Direct YouTube sign-in isn&apos;t configured on this host. Generate &amp; download the
              video above, upload to YouTube Studio, then save its link below:
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={manualYtUrl}
                onChange={(e) => setManualYtUrl(e.target.value)}
                placeholder="https://youtu.be/..."
                className="flex-1 min-w-[200px] min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-900"
              />
              <button
                type="button"
                onClick={() => void onSaveManualUrl()}
                className="min-h-[40px] px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
              >
                Save YouTube Link
              </button>
            </div>
          </div>
        )}
      </div>

      {ytError && (
        <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2">
          <span>{ytError}</span>
          <div className="flex flex-wrap items-center gap-2">
            {ytUnauthorizedDomain && (
              <>
                <button
                  type="button"
                  onClick={() => void onCopyUnauthorizedDomain()}
                  className="px-3 py-1 rounded-md bg-white border border-rose-300 text-rose-800 font-semibold hover:bg-rose-100 whitespace-nowrap"
                >
                  {ytDomainCopied ? 'Copied' : 'Copy domain'}
                </button>
                {ytUnauthorizedProjectId && (
                  <a
                    href={`https://console.firebase.google.com/project/${encodeURIComponent(ytUnauthorizedProjectId)}/authentication/settings`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1 rounded-md bg-white border border-rose-300 text-rose-800 font-semibold hover:bg-rose-100 whitespace-nowrap"
                  >
                    Open Firebase Settings
                  </a>
                )}
                <button
                  type="button"
                  disabled={ytCheckingDomain}
                  onClick={() => void onRecheckYouTubeDomain()}
                  className="px-3 py-1 rounded-md bg-slate-900 text-white font-semibold hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
                >
                  {ytCheckingDomain ? 'Checking...' : 'Re-check'}
                </button>
              </>
            )}
            {ytTokenExpired && isYouTubeAuthConfigured() && (
              <button
                type="button"
                onClick={() => void onSignIn()}
                className="px-3 py-1 rounded-md bg-slate-900 text-white font-semibold hover:bg-slate-800 whitespace-nowrap"
              >
                Reconnect Google
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
