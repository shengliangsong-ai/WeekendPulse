import {
  Camera,
  Check,
  Download,
  ExternalLink,
  FileText,
  Film,
  Heart,
  ImageDown,
  Link2,
  MapPin,
  Music,
  Pencil,
  Play,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import type {
  ActivityType,
  AiSessionDebrief,
  BayAreaRegion,
  EventPhoto,
  ExternalPhotoLink,
  LatLngPoint,
  OwnerProfile,
  RideEvent,
} from '../types/cycling';
import {downloadEventPdf} from '../services/eventPdf';
import {
  extractExifFromPhotoFile,
  matchPhotoTimestampToTrack,
} from '../services/exifGps';
import {
  downloadEventGpx,
  downloadEventJson,
  formatDuration,
  parseHealthCsvText,
} from '../services/geoUtils';
import {idbCache} from '../services/indexedDb';
import {parseUploadedStructuredTrip} from '../services/tripRecording';
import {downloadEventSummaryPng, generateEventRecapVideo} from '../services/videoGenerator';
import {isLikelyOfflineError} from '../services/offlineSync';
import {
  buildOwnerHeaders,
  OwnerAuthRequiredError,
  ownerFetch,
} from '../services/ownerSession';
import {
  getYouTubeAccessToken,
  getYouTubeUserInfo,
  isYouTubeAuthConfigured,
  signInForYouTube,
  signOutYouTube,
  uploadVideoToYouTube,
} from '../services/youtubeAuth';
import {BayAreaMap} from './BayAreaMap';
import {ElevationProfileChart} from './ElevationProfileChart';

interface EventDetailModalProps {
  event: RideEvent;
  ownerProfile?: OwnerProfile | null;
  isOwner?: boolean;
  onClose: () => void;
  onEventUpdated: (updated: RideEvent) => void;
  onEventDeleted?: (eventId: string) => void;
  onShareEvent?: (event: RideEvent) => void;
  onRequireOwnerAuth: () => void;
  onOutboxChanged?: () => void;
}

function safeExternalHref(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

async function resizeImageToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a JPEG, PNG, or WebP image.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode the selected image.'));
      el.src = objectUrl;
    });
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize image canvas.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    let dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    if (dataUrl.length > 460_000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.6);
    }
    if (dataUrl.length > 495_000) {
      throw new Error('Image is still too large after compression. Try a smaller photo.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function EventDetailModal({
  event,
  ownerProfile,
  isOwner = false,
  onClose,
  onEventUpdated,
  onEventDeleted,
  onShareEvent,
  onRequireOwnerAuth,
  onOutboxChanged,
}: EventDetailModalProps) {
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoBlob, setVideoBlob] = useState<Blob | null>(null);
  const [videoMime, setVideoMime] = useState<string>('video/webm');
  const [genProgress, setGenProgress] = useState<number>(0);
  const [isGenerating, setIsGenerating] = useState(false);

  const [ytPrivacy, setYtPrivacy] = useState<'unlisted' | 'public' | 'private'>('unlisted');
  const [ytTitle, setYtTitle] = useState(event.title);
  const [isUploadingYt, setIsUploadingYt] = useState(false);
  const [ytUploadProgress, setYtUploadProgress] = useState(0);
  const [manualUrlInput, setManualUrlInput] = useState(event.youtubeUrl ?? '');
  const [pendingOverwriteUrl, setPendingOverwriteUrl] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [editingEvent, setEditingEvent] = useState(false);
  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState(false);
  const [savingEventEdit, setSavingEventEdit] = useState(false);
  const [editTitle, setEditTitle] = useState(event.title);
  const [editActivityType, setEditActivityType] = useState<ActivityType>(
    event.activityType ?? 'Cycling'
  );
  const [editRouteName, setEditRouteName] = useState(event.routeName);
  const [editDate, setEditDate] = useState(event.date);
  const [editStartTime, setEditStartTime] = useState(event.startTime);
  const [editRegion, setEditRegion] = useState<BayAreaRegion>(event.region);
  const [editRiderCount, setEditRiderCount] = useState(event.riderCount);
  const [editNotes, setEditNotes] = useState(event.notes);
  const [includeEditWellness, setIncludeEditWellness] = useState(
    Boolean(event.wellnessCheckIn)
  );
  const [editStressReset, setEditStressReset] = useState(
    event.wellnessCheckIn?.stressReset ?? 4
  );
  const [editJoyScore, setEditJoyScore] = useState(
    event.wellnessCheckIn?.joyScore ?? 5
  );
  const [editMondayReadiness, setEditMondayReadiness] = useState(
    event.wellnessCheckIn?.mondayReadiness ?? 4
  );
  const [editWellnessNote, setEditWellnessNote] = useState(
    event.wellnessCheckIn?.note ?? ''
  );

  const csvAttachInputRef = useRef<HTMLInputElement | null>(null);
  const trackOverlayInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const [attachingCsv, setAttachingCsv] = useState(false);
  const [attachingTrack, setAttachingTrack] = useState(false);
  const [recapAudioFile, setRecapAudioFile] = useState<File | null>(null);
  const [includeSoundtrack, setIncludeSoundtrack] = useState(true);
  const [photoCaption, setPhotoCaption] = useState('');
  const [photoUploadedBy, setPhotoUploadedBy] = useState('');
  const [selectedPhotoTag, setSelectedPhotoTag] = useState<string>('enroute');
  const [photoFilter, setPhotoFilter] = useState<'all' | 'meetpoint' | 'enroute'>('all');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkTitle, setLinkTitle] = useState('');
  const [linkSubmittedBy, setLinkSubmittedBy] = useState('');
  const [linkAngleTag, setLinkAngleTag] = useState('');
  const [linkMeetPointId, setLinkMeetPointId] = useState('');
  const [submittingLink, setSubmittingLink] = useState(false);
  const [moderatingLinkId, setModeratingLinkId] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSuccess, setLinkSuccess] = useState<string | null>(null);

  const [debrief, setDebrief] = useState<AiSessionDebrief | null>(
    event.aiDebrief ?? null
  );
  const [generatingDebrief, setGeneratingDebrief] = useState(false);
  const [debriefError, setDebriefError] = useState<string | null>(null);

  useEffect(() => {
    setDebrief(event.aiDebrief ?? null);
    setDebriefError(null);
  }, [event.id, event.aiDebrief]);

  // Load cached generated video blob from IndexedDB if available
  useEffect(() => {
    let createdObjectUrl: string | null = null;
    void idbCache.getVideo(event.id).then((cached) => {
      if (cached) {
        setVideoBlob(cached.blob);
        setVideoMime(cached.mimeType);
        createdObjectUrl = URL.createObjectURL(cached.blob);
        setVideoUrl(createdObjectUrl);
      }
    });
    return () => {
      if (createdObjectUrl) {
        URL.revokeObjectURL(createdObjectUrl);
      }
    };
  }, [event.id]);

  const handleGenerateDebrief = async () => {
    setDebriefError(null);
    setGeneratingDebrief(true);
    try {
      const res = await fetch('/api/coach/debrief', {
        method: 'POST',
        headers: buildOwnerHeaders({'Content-Type': 'application/json'}),
        body: JSON.stringify({
          eventId: event.id,
          event,
          saveToEvent: isOwner,
        }),
      });
      const data = (await res.json()) as {
        debrief?: AiSessionDebrief;
        saved?: boolean;
        updatedEvent?: RideEvent;
        error?: string;
      };
      if (!res.ok || !data.debrief) {
        throw new Error(data.error ?? 'Could not generate AI Pulse Debrief.');
      }
      setDebrief(data.debrief);
      if (data.updatedEvent) {
        await idbCache.saveEvent(data.updatedEvent);
        onEventUpdated(data.updatedEvent);
        setStatusMessage('AI Pulse Debrief generated and saved to this session.');
      } else {
        setStatusMessage('AI Pulse Debrief generated for this session.');
      }
    } catch (err) {
      setDebriefError(
        err instanceof Error ? err.message : 'Unable to generate AI Pulse Debrief.'
      );
    } finally {
      setGeneratingDebrief(false);
    }
  };

  const handleGenerateVideo = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsGenerating(true);
    setGenProgress(0);
    try {
      const result = await generateEventRecapVideo(event, setGenProgress, {
        audioFile: recapAudioFile,
        includeSoundtrack,
        preferMp4: true,
      });
      await idbCache.saveVideo({
        eventId: event.id,
        blob: result.blob,
        mimeType: result.mimeType,
        createdAt: new Date().toISOString(),
        durationSec: result.durationSec,
      });
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      const nextUrl = URL.createObjectURL(result.blob);
      setVideoBlob(result.blob);
      setVideoMime(result.mimeType);
      setVideoUrl(nextUrl);
      setStatusMessage(
        `Trip memory video rendered (${result.mimeType.includes('mp4') ? 'MP4' : 'WebM'}${
          result.hasAudio ? ' with synchronized audio' : ''
        }) and cached in IndexedDB.`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Unable to generate recap video.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDownloadVideo = () => {
    if (!videoUrl) return;
    const ext = videoMime.includes('mp4') ? 'mp4' : 'webm';
    const a = document.createElement('a');
    a.href = videoUrl;
    a.download = `${event.id}-recap.${ext}`;
    a.click();
  };

  const handleUploadToYouTube = async () => {
    if (!videoBlob) {
      setErrorMessage('Generate the ride recap video first before uploading to YouTube.');
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    setIsUploadingYt(true);
    setYtUploadProgress(2);

    try {
      let token = getYouTubeAccessToken();
      if (!token) {
        const authResult = await signInForYouTube();
        token = authResult.accessToken;
      }

      const description = [
        `${event.routeName} (${event.date})`,
        `Distance: ${event.distanceMi} miles | Elevation Gain: +${event.elevationGainFt.toLocaleString()} ft`,
        `Duration: ${formatDuration(event.durationMin)} | Avg Speed: ${event.avgSpeedMph} mph`,
        `Group Turnout: ${event.riderCount} Weekend Crew members`,
        event.notes,
      ]
        .filter(Boolean)
        .join('\n');

      const uploaded = await uploadVideoToYouTube({
        accessToken: token,
        videoBlob,
        title: ytTitle.trim() || event.title,
        description,
        privacyStatus: ytPrivacy,
        onProgress: setYtUploadProgress,
      });

      try {
        await persistYouTubeUrl(uploaded.youtubeUrl, uploaded.title);
        setStatusMessage(`Uploaded to YouTube: ${uploaded.youtubeUrl}`);
      } catch (persistErr) {
        if (persistErr instanceof OwnerAuthRequiredError) {
          setManualUrlInput(uploaded.youtubeUrl);
          setStatusMessage(
            `Uploaded to your YouTube (${uploaded.youtubeUrl}). Unlock Owner Access to save this link onto this website.`
          );
          onRequireOwnerAuth();
        } else {
          throw persistErr;
        }
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'YouTube upload failed.'
      );
    } finally {
      setIsUploadingYt(false);
    }
  };

  const persistYouTubeUrl = async (url: string, title?: string) => {
    try {
      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}/video`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          youtubeUrl: url,
          youtubeTitle: title ?? event.title,
        }),
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to save YouTube link to event JSON.');
      }
      const updated = (await res.json()) as RideEvent;
      await idbCache.saveEvent(updated);
      setManualUrlInput(updated.youtubeUrl ?? '');
      onEventUpdated(updated);
    } catch (err) {
      if (isLikelyOfflineError(err)) {
        const updated: RideEvent = {
          ...event,
          youtubeUrl: url,
          youtubeTitle: title ?? event.title,
        };
        await idbCache.saveEvent(updated);
        await idbCache.enqueueOutbox({
          id: `outbox-video-${Date.now()}`,
          kind: 'attach-video',
          label: `YouTube link for ${event.routeName}`,
          payload: {
            eventId: event.id,
            youtubeUrl: url,
            youtubeTitle: title ?? event.title,
          },
          createdAt: new Date().toISOString(),
        });
        setManualUrlInput(url);
        onEventUpdated(updated);
        onOutboxChanged?.();
        setStatusMessage('Offline: Saved YouTube link locally and queued sync.');
        return;
      }
      throw err;
    }
  };

  const handleSaveManualUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const trimmed = manualUrlInput.trim();
    if (!trimmed) return;
    if (event.youtubeUrl && event.youtubeUrl !== trimmed) {
      // Explicit confirmation before overwriting an existing YouTube link
      setPendingOverwriteUrl(trimmed);
      return;
    }
    try {
      await persistYouTubeUrl(trimmed);
      setStatusMessage('YouTube link saved to trip JSON.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Invalid YouTube URL.');
      }
    }
  };

  const confirmOverwriteUrl = async () => {
    if (!pendingOverwriteUrl) return;
    try {
      await persistYouTubeUrl(pendingOverwriteUrl);
      setPendingOverwriteUrl(null);
      setStatusMessage('YouTube video link updated.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to update YouTube link.');
      }
    }
  };

  const openEventEditor = () => {
    setEditTitle(event.title);
    setEditActivityType(event.activityType ?? 'Cycling');
    setEditRouteName(event.routeName);
    setEditDate(event.date);
    setEditStartTime(event.startTime);
    setEditRegion(event.region);
    setEditRiderCount(event.riderCount);
    setEditNotes(event.notes);
    setIncludeEditWellness(Boolean(event.wellnessCheckIn));
    setEditStressReset(event.wellnessCheckIn?.stressReset ?? 4);
    setEditJoyScore(event.wellnessCheckIn?.joyScore ?? 5);
    setEditMondayReadiness(event.wellnessCheckIn?.mondayReadiness ?? 4);
    setEditWellnessNote(event.wellnessCheckIn?.note ?? '');
    setConfirmDeleteEvent(false);
    setEditingEvent(true);
  };

  const handleSaveEventEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEventEdit(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          title: editTitle.trim(),
          activityType: editActivityType,
          routeName: editRouteName.trim(),
          date: editDate,
          startTime: editStartTime.trim(),
          region: editRegion,
          riderCount: editRiderCount,
          notes: editNotes.trim(),
          wellnessCheckIn: includeEditWellness
            ? {
                stressReset: editStressReset,
                joyScore: editJoyScore,
                mondayReadiness: editMondayReadiness,
                note: editWellnessNote.trim() || undefined,
              }
            : undefined,
        }),
      });
      const data = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to update event.');
      }
      await idbCache.saveEvent(data);
      onEventUpdated(data);
      setEditingEvent(false);
      setStatusMessage('Weekend session details updated.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Could not update event.');
      }
    } finally {
      setSavingEventEdit(false);
    }
  };

  const handleAttachBiometricsCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachingCsv(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const text = await file.text();
      const parsed = parseHealthCsvText(
        text,
        event.path,
        event.elevationProfile,
        `${event.date}T08:00:00Z`
      );
      const mergedSamples = [...(event.biometricSamples ?? []), ...parsed.samples];
      const hrValues = mergedSamples
        .map((s) => s.heartRateBpm)
        .filter((v): v is number => v !== undefined);
      const sysValues = mergedSamples
        .map((s) => s.systolicMmHg)
        .filter((v): v is number => v !== undefined);
      const diaValues = mergedSamples
        .map((s) => s.diastolicMmHg)
        .filter((v): v is number => v !== undefined);

      const payload = {
        biometricSamples: mergedSamples,
        elevationProfile: parsed.updatedElevationProfile,
        avgHeartRateBpm:
          hrValues.length > 0
            ? Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length)
            : undefined,
        maxHeartRateBpm: hrValues.length > 0 ? Math.max(...hrValues) : undefined,
        avgSystolicMmHg:
          sysValues.length > 0
            ? Math.round(sysValues.reduce((a, b) => a + b, 0) / sysValues.length)
            : undefined,
        avgDiastolicMmHg:
          diaValues.length > 0
            ? Math.round(diaValues.reduce((a, b) => a + b, 0) / diaValues.length)
            : undefined,
      };

      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Failed to attach CSV biometrics.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setStatusMessage(
        `Attached ${parsed.importedCount} wearable CSV readings onto this session's GPS & elevation profile.`
      );
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(
          err instanceof Error ? err.message : 'Unable to import wearable CSV.'
        );
      }
    } finally {
      setAttachingCsv(false);
    }
  };

  const handleOverlayStructuredTrack = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachingTrack(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const parsed = parseUploadedStructuredTrip(await file.text(), file.name);
      const combinedBios = [
        ...(event.biometricSamples ?? []),
        ...parsed.biometricSamples,
      ].slice(0, 160);
      const payload: Record<string, unknown> = {
        path: parsed.points.map((p) => ({lat: p.lat, lng: p.lng})),
        elevationProfile: parsed.elevationProfile,
        distanceMi: Math.max(0.2, parsed.distanceMi),
        elevationGainFt: parsed.elevationGainFt,
        durationMin: parsed.durationMin,
        ...(parsed.avgSpeedMph > 0 ? {avgSpeedMph: parsed.avgSpeedMph} : {}),
        ...(combinedBios.length > 0 ? {biometricSamples: combinedBios} : {}),
        ...(parsed.avgHeartRateBpm !== undefined
          ? {avgHeartRateBpm: parsed.avgHeartRateBpm}
          : {}),
        ...(parsed.maxHeartRateBpm !== undefined
          ? {maxHeartRateBpm: parsed.maxHeartRateBpm}
          : {}),
      };
      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
      });
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Failed to overlay uploaded recording.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setStatusMessage(
        `Overlaid ${parsed.sourceFormat.toUpperCase()} trip (${parsed.distanceMi} mi · +${parsed.elevationGainFt.toLocaleString()} ft${
          parsed.avgHeartRateBpm ? ` · Avg ${parsed.avgHeartRateBpm} bpm` : ''
        }) onto Google Map.`
      );
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to overlay recorded file (.json / .gpx / .csv).'
        );
      }
    } finally {
      setAttachingTrack(false);
    }
  };

  const handleAddMemoryPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    const currentCount = event.photos?.length ?? 0;
    const remainingSlots = Math.max(0, 16 - currentCount);
    if (remainingSlots === 0) {
      setErrorMessage('Maximum 16 photos per weekend event.');
      return;
    }

    const files = fileList.slice(0, remainingSlots);
    setUploadingPhoto(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const matchedMp =
        selectedPhotoTag !== 'enroute'
          ? event.meetPoints?.find((mp) => mp.id === selectedPhotoTag)
          : undefined;

      // Reconstruct approximate timeline from event date/startTime + durationMin for timeline-matching fallback
      const startMs = Date.parse(`${event.date}T08:00:00`) || Date.now();
      const durationMs = Math.max(15, event.durationMin) * 60_000;
      const syntheticTimedTrack: LatLngPoint[] = event.path.map((pt, idx) => ({
        lat: pt.lat,
        lng: pt.lng,
        timestamp: Math.round(
          startMs +
            (event.path.length > 1 ? idx / (event.path.length - 1) : 0) * durationMs
        ),
      }));

      const newPhotos: EventPhoto[] = [];
      let exifGpsCount = 0;
      let timelineCount = 0;

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const [dataUrl, exifMeta] = await Promise.all([
          resizeImageToDataUrl(file),
          extractExifFromPhotoFile(file),
        ]);

        let photoLat: number | undefined;
        let photoLng: number | undefined;
        let gpsSource: EventPhoto['gpsSource'] = undefined;

        if (exifMeta.lat !== undefined && exifMeta.lng !== undefined) {
          photoLat = exifMeta.lat;
          photoLng = exifMeta.lng;
          gpsSource = 'exif-gps';
          exifGpsCount += 1;
        } else {
          const timeMatch = matchPhotoTimestampToTrack(
            exifMeta.takenAtIso,
            syntheticTimedTrack
          );
          if (timeMatch) {
            photoLat = timeMatch.lat;
            photoLng = timeMatch.lng;
            gpsSource = 'timeline';
            timelineCount += 1;
          }
        }

        if (photoLat === undefined || photoLng === undefined) {
          if (matchedMp?.lat !== undefined && matchedMp?.lng !== undefined) {
            photoLat = matchedMp.lat;
            photoLng = matchedMp.lng;
            gpsSource = 'meetpoint';
          } else if (
            files.length === 1 &&
            typeof navigator !== 'undefined' &&
            'geolocation' in navigator
          ) {
            const pos = await new Promise<{lat: number; lng: number} | null>((resolve) => {
              navigator.geolocation.getCurrentPosition(
                (p) => resolve({lat: p.coords.latitude, lng: p.coords.longitude}),
                () => resolve(null),
                {enableHighAccuracy: true, timeout: 2500, maximumAge: 60_000}
              );
            });
            if (pos) {
              photoLat = pos.lat;
              photoLng = pos.lng;
              gpsSource = 'live-gps';
            }
          }
        }

        if ((photoLat === undefined || photoLng === undefined) && event.path.length > 0) {
          const fallbackIdx = Math.min(
            event.path.length - 1,
            Math.floor(event.path.length * 0.5)
          );
          photoLat = event.path[fallbackIdx]?.lat;
          photoLng = event.path[fallbackIdx]?.lng;
          gpsSource = matchedMp ? 'meetpoint' : 'live-gps';
        }

        newPhotos.push({
          id: `photo-${Date.now()}-${i}`,
          dataUrl,
          caption:
            photoCaption.trim() ||
            (matchedMp
              ? `${matchedMp.name} group photo`
              : gpsSource === 'exif-gps'
                ? `EXIF GPS photo mark${exifMeta.elevationFt ? ` (${exifMeta.elevationFt} ft)` : ''}`
                : undefined),
          ...(photoUploadedBy.trim()
            ? {uploadedBy: photoUploadedBy.trim().slice(0, 50)}
            : {}),
          takenAt: exifMeta.takenAtIso ?? new Date().toISOString(),
          photoType: matchedMp ? 'meetpoint' : 'enroute',
          ...(matchedMp ? {meetPointId: matchedMp.id, meetPointName: matchedMp.name} : {}),
          ...(photoLat !== undefined && photoLng !== undefined
            ? {lat: Number(photoLat.toFixed(6)), lng: Number(photoLng.toFixed(6))}
            : {}),
          ...(gpsSource ? {gpsSource} : {}),
        });
      }

      let updated: RideEvent = event;
      if (isOwner) {
        const nextPhotos = [...(event.photos ?? []), ...newPhotos].slice(0, 16);
        const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({photos: nextPhotos}),
        });
        const body = (await res.json()) as RideEvent & {error?: string};
        if (!res.ok) {
          throw new Error(body.error ?? 'Failed to save memory photos.');
        }
        updated = body;
      } else {
        for (const photo of newPhotos) {
          const res = await fetch(`/api/events/${encodeURIComponent(event.id)}/photos`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(photo),
          });
          const body = (await res.json()) as RideEvent & {error?: string};
          if (!res.ok) {
            throw new Error(body.error ?? 'Failed to save memory photo.');
          }
          updated = body;
        }
      }

      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setPhotoCaption('');

      const gpsNotes: string[] = [];
      if (exifGpsCount > 0) gpsNotes.push(`${exifGpsCount} from EXIF GPS`);
      if (timelineCount > 0) gpsNotes.push(`${timelineCount} matched by time`);
      setStatusMessage(
        `Added ${newPhotos.length} photo mark${newPhotos.length === 1 ? '' : 's'} onto Google Map${
          gpsNotes.length > 0 ? ` (${gpsNotes.join(', ')})` : ''
        }. Regenerate the recap video to include them.`
      );
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to upload photo.');
      }
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleDeleteMemoryPhoto = async (photoId: string) => {
    setUploadingPhoto(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const nextPhotos = (event.photos ?? []).filter((p) => p.id !== photoId);
      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({photos: nextPhotos}),
      });
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Failed to remove memory photo.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setStatusMessage('Memory photo removed.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to delete photo.');
      }
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmitPhotoLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setLinkError(null);
    setLinkSuccess(null);

    const parsedHref = safeExternalHref(linkUrl);
    if (!parsedHref) {
      setLinkError('Please paste a valid public https:// or http:// share link.');
      return;
    }
    if (linkTitle.trim().length < 2) {
      setLinkError('Please enter a short album or angle title.');
      return;
    }
    if (linkSubmittedBy.trim().length < 2) {
      setLinkError('Please enter your name so members know who shared this view.');
      return;
    }

    setSubmittingLink(true);
    try {
      const matchedMp = (event.meetPoints ?? []).find(
        (mp) => mp.id === linkMeetPointId
      );
      const res = await fetch(
        `/api/events/${encodeURIComponent(event.id)}/photo-links`,
        {
          method: 'POST',
          headers: buildOwnerHeaders({'Content-Type': 'application/json'}),
          body: JSON.stringify({
            url: linkUrl.trim(),
            title: linkTitle.trim(),
            submittedBy: linkSubmittedBy.trim(),
            angleTag: linkAngleTag.trim() || undefined,
            meetPointId: matchedMp?.id,
            meetPointName: matchedMp?.name,
          }),
        }
      );
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Could not submit shared photo link.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setLinkUrl('');
      setLinkTitle('');
      setLinkAngleTag('');
      setLinkMeetPointId('');
      setShowLinkForm(false);
      setLinkSuccess(
        isOwner
          ? 'Public photo album added and visible to all members.'
          : 'Request submitted! It will appear for all members once the organizer approves it.'
      );
    } catch (err) {
      setLinkError(
        err instanceof Error ? err.message : 'Unable to submit shared photo link.'
      );
    } finally {
      setSubmittingLink(false);
    }
  };

  const handleApprovePhotoLink = async (linkId: string) => {
    setModeratingLinkId(linkId);
    setLinkError(null);
    setLinkSuccess(null);
    try {
      const res = await ownerFetch(
        `/api/events/${encodeURIComponent(event.id)}/photo-links/${encodeURIComponent(linkId)}`,
        {
          method: 'PATCH',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({status: 'approved'}),
        }
      );
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Could not approve photo link.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setLinkSuccess('Album approved and published for all members.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setLinkError(err instanceof Error ? err.message : 'Approval failed.');
      }
    } finally {
      setModeratingLinkId(null);
    }
  };

  const handleDeletePhotoLink = async (linkId: string, actionLabel = 'removed') => {
    setModeratingLinkId(linkId);
    setLinkError(null);
    setLinkSuccess(null);
    try {
      const res = await ownerFetch(
        `/api/events/${encodeURIComponent(event.id)}/photo-links/${encodeURIComponent(linkId)}`,
        {method: 'DELETE'}
      );
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Could not remove photo link.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated(updated);
      setLinkSuccess(`Shared album link ${actionLabel}.`);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setLinkError(err instanceof Error ? err.message : 'Failed to update link.');
      }
    } finally {
      setModeratingLinkId(null);
    }
  };

  const handleDeleteEvent = async () => {
    setSavingEventEdit(true);
    setErrorMessage(null);
    try {
      const res = await ownerFetch(`/api/events/${encodeURIComponent(event.id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to delete event.');
      }
      await idbCache.deleteEvent(event.id);
      onEventDeleted?.(event.id);
      onClose();
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMessage(err instanceof Error ? err.message : 'Delete failed.');
      }
    } finally {
      setSavingEventEdit(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 sm:p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="event-modal-title"
    >
      <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Modal Sticky Header */}
        <div className="sticky top-0 z-20 flex items-start justify-between gap-4 border-b border-slate-200 bg-white/95 px-6 py-4 backdrop-blur-md">
          <div>
            <p className="text-xs font-mono text-amber-700 font-semibold">
              {event.date} · {event.activityType ?? 'Cycling'} · {event.region} · {event.riderCount} Participants
            </p>
            <h2
              id="event-modal-title"
              className="mt-0.5 text-lg sm:text-xl font-bold text-slate-900"
            >
              {event.routeName}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onShareEvent && (
              <button
                type="button"
                onClick={() => onShareEvent(event)}
                className="min-h-[40px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                title="Share ride link & QR code"
              >
                <Share2 className="w-3.5 h-3.5 text-amber-600" />
                Share
              </button>
            )}
            <button
              type="button"
              onClick={() => downloadEventGpx(event)}
              className="min-h-[40px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              title="Download GPX track file"
            >
              <Download className="w-3.5 h-3.5" />
              GPX
            </button>
            <button
              type="button"
              onClick={() => downloadEventJson(event)}
              className="min-h-[40px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              title="Download structured trip JSON file"
            >
              <Download className="w-3.5 h-3.5" />
              JSON
            </button>
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={async () => {
                setDownloadingPdf(true);
                setErrorMessage(null);
                try {
                  const filename = await downloadEventPdf({
                    event,
                    ownerProfile,
                  });
                  setStatusMessage(
                    `Downloaded ${filename} with event details & GitHub clone guide for new users.`
                  );
                } catch {
                  setErrorMessage('Could not generate PDF for this event.');
                } finally {
                  setDownloadingPdf(false);
                }
              }}
              className="min-h-[40px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1.5 disabled:opacity-50"
              title="Download printable PDF with event details & GitHub clone instructions for 1st-time users"
            >
              <FileText className="w-3.5 h-3.5 text-amber-700" />
              {downloadingPdf ? 'PDF...' : 'PDF'}
            </button>
            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={openEventEditor}
                  className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center"
                  title="Edit event details"
                  aria-label="Edit event"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingEvent(false);
                    setConfirmDeleteEvent((v) => !v);
                  }}
                  className="min-h-[40px] min-w-[40px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-red-700 hover:border-red-200 inline-flex items-center justify-center"
                  title="Delete event"
                  aria-label="Delete event"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
              aria-label="Close modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6">
          {confirmDeleteEvent && isOwner && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-red-900">
              <span className="font-semibold">
                Permanently remove &ldquo;{event.title}&rdquo; from this archive?
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteEvent(false)}
                  className="min-h-[36px] rounded-lg border border-red-200 bg-white px-3 font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingEventEdit}
                  onClick={() => void handleDeleteEvent()}
                  className="min-h-[36px] rounded-lg bg-red-600 px-3.5 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {savingEventEdit ? 'Deleting...' : 'Confirm Delete'}
                </button>
              </div>
            </div>
          )}

          {editingEvent && isOwner && (
            <form
              onSubmit={(e) => void handleSaveEventEdit(e)}
              className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900">Edit Event Details</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Event Title
                  </label>
                  <input
                    type="text"
                    required
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Route Name
                  </label>
                  <input
                    type="text"
                    required
                    value={editRouteName}
                    onChange={(e) => setEditRouteName(e.target.value)}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Date
                    </label>
                    <input
                      type="date"
                      required
                      value={editDate}
                      onChange={(e) => setEditDate(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Start Time
                    </label>
                    <input
                      type="text"
                      value={editStartTime}
                      onChange={(e) => setEditStartTime(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Sport
                    </label>
                    <select
                      value={editActivityType}
                      onChange={(e) => setEditActivityType(e.target.value as ActivityType)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    >
                      <option value="Cycling">Cycling</option>
                      <option value="Hiking">Hiking</option>
                      <option value="Golf">Golf</option>
                      <option value="Driving">Driving</option>
                      <option value="Boating">Boating</option>
                      <option value="Skiing">Skiing</option>
                      <option value="Running">Running</option>
                      <option value="Other Sport">Other Sport</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Region
                    </label>
                    <select
                      value={editRegion}
                      onChange={(e) => setEditRegion(e.target.value as BayAreaRegion)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                    >
                      <option value="Marin">Marin</option>
                      <option value="Peninsula">Peninsula</option>
                      <option value="East Bay">East Bay</option>
                      <option value="San Francisco">San Francisco</option>
                      <option value="South Bay">South Bay</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Participants
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={150}
                      value={editRiderCount}
                      onChange={(e) => setEditRiderCount(Number(e.target.value))}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono"
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Notes
                </label>
                <textarea
                  rows={2}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs"
                />
              </div>

              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeEditWellness}
                    onChange={(e) => setIncludeEditWellness(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Include Work-Life Recharge Check-In
                </label>
                {includeEditWellness && (
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Stress Reset (1-5)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={editStressReset}
                        onChange={(e) => setEditStressReset(Number(e.target.value))}
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Joy &amp; Social (1-5)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={editJoyScore}
                        onChange={(e) => setEditJoyScore(Number(e.target.value))}
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Monday Ready (1-5)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={editMondayReadiness}
                        onChange={(e) => setEditMondayReadiness(Number(e.target.value))}
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Reflection
                      </label>
                      <input
                        type="text"
                        value={editWellnessNote}
                        onChange={(e) => setEditWellnessNote(e.target.value)}
                        placeholder="Optional note..."
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEvent(false)}
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEventEdit}
                  className="min-h-[36px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {savingEventEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          )}

          {/* Stats Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11px] text-slate-500">Distance</p>
              <p className="text-lg font-bold font-mono text-slate-900 tabular-nums">
                {event.distanceMi} mi
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11px] text-slate-500">Elevation Gain</p>
              <p className="text-lg font-bold font-mono text-amber-700 tabular-nums">
                +{event.elevationGainFt.toLocaleString()} ft
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11px] text-slate-500">Duration</p>
              <p className="text-lg font-bold font-mono text-slate-900 tabular-nums">
                {formatDuration(event.durationMin)}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <p className="text-[11px] text-slate-500">Avg Pace</p>
              <p className="text-lg font-bold font-mono text-slate-900 tabular-nums">
                {event.avgSpeedMph} mph
              </p>
            </div>
          </div>

          {/* Map & Elevation Profile */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-amber-600" />
                Google Map Track &amp; Photo Marks ({event.photos?.filter((p) => p.lat !== undefined).length ?? 0} pinned)
              </span>
              {isOwner && (
                <div>
                  <input
                    ref={trackOverlayInputRef}
                    type="file"
                    accept=".json,.gpx,.csv,application/json,application/gpx+xml,text/csv"
                    onChange={(e) => void handleOverlayStructuredTrack(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={attachingTrack}
                    onClick={() => trackOverlayInputRef.current?.click()}
                    className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5 text-amber-600" />
                    {attachingTrack
                      ? 'Overlaying Track...'
                      : 'Overlay Recorded Data (.json / .gpx / .csv)'}
                  </button>
                </div>
              )}
            </div>
            <BayAreaMap
              routePath={event.path}
              waypoints={
                event.meetPoints
                  ?.filter((mp) => mp.lat !== undefined && mp.lng !== undefined)
                  .map((mp, idx) => ({
                    label: `MP${idx + 1}: ${mp.name} (${mp.arrivalTime})`,
                    lat: mp.lat!,
                    lng: mp.lng!,
                  })) ?? []
              }
              photos={event.photos ?? []}
              heightClassName="h-[260px] sm:h-[320px]"
            />
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="text-xs font-semibold text-slate-700 mb-2">
                Route Elevation &amp; Heart Rate Profile
              </h3>
              <ElevationProfileChart samples={event.elevationProfile} height={145} />
            </div>
          </div>

          {/* Wearable Biometrics & Elevation Correlation */}
          {(event.avgHeartRateBpm !== undefined ||
            event.avgSystolicMmHg !== undefined ||
            (event.biometricSamples?.length ?? 0) > 0 ||
            isOwner) && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                    <Heart className="w-4 h-4 text-rose-600" />
                    Wearable Biometrics &amp; Elevation Correlation
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                    Linked to GPS coordinates &amp; altitude
                  </p>
                </div>

                {isOwner && (
                  <div className="flex items-center gap-2">
                    <input
                      ref={csvAttachInputRef}
                      type="file"
                      accept=".csv,.txt,text/csv"
                      onChange={(e) => void handleAttachBiometricsCsv(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={attachingCsv}
                      onClick={() => csvAttachInputRef.current?.click()}
                      className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5 text-rose-600" />
                      {attachingCsv ? 'Importing CSV...' : 'Import Watch / BP CSV'}
                    </button>
                  </div>
                )}
              </div>

              {event.avgHeartRateBpm !== undefined ||
              event.avgSystolicMmHg !== undefined ||
              (event.biometricSamples?.length ?? 0) > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <p className="text-[11px] text-slate-500">Avg Heart Rate</p>
                    <p className="text-base font-bold font-mono text-rose-700 tabular-nums">
                      {event.avgHeartRateBpm !== undefined ? `${event.avgHeartRateBpm} bpm` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Peak Heart Rate</p>
                    <p className="text-base font-bold font-mono text-slate-900 tabular-nums">
                      {event.maxHeartRateBpm !== undefined ? `${event.maxHeartRateBpm} bpm` : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Avg Blood Pressure</p>
                    <p className="text-base font-bold font-mono text-slate-900 tabular-nums">
                      {event.avgSystolicMmHg !== undefined && event.avgDiastolicMmHg !== undefined
                        ? `${event.avgSystolicMmHg}/${event.avgDiastolicMmHg} mmHg`
                        : '—'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Logged Readings</p>
                    <p className="text-base font-bold font-mono text-slate-900 tabular-nums">
                      {event.biometricSamples?.length ?? 0} check-ins
                    </p>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  No wearable biometrics attached yet. Import an Apple Watch HR or Omron blood pressure CSV to map heart rate and BP onto this session&apos;s elevation chart.
                </p>
              )}

              {event.biometricSamples && event.biometricSamples.length > 0 && (
                <div className="overflow-x-auto border-t border-slate-100 pt-3">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="text-[11px] text-slate-500 border-b border-slate-200">
                        <th className="py-1.5 pr-3 font-semibold">Mile</th>
                        <th className="py-1.5 pr-3 font-semibold">Elevation</th>
                        <th className="py-1.5 pr-3 font-semibold">Heart Rate</th>
                        <th className="py-1.5 pr-3 font-semibold">Blood Pressure</th>
                        <th className="py-1.5 pr-3 font-semibold">GPS</th>
                        <th className="py-1.5 font-semibold font-sans">Note / Source</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {event.biometricSamples.slice(0, 20).map((bio, idx) => (
                        <tr key={`${bio.timestamp}-${idx}`}>
                          <td className="py-1.5 pr-3">{(bio.distanceMi ?? 0).toFixed(1)} mi</td>
                          <td className="py-1.5 pr-3 text-amber-700">
                            {bio.elevationFt.toLocaleString()} ft
                          </td>
                          <td className="py-1.5 pr-3 text-rose-700">
                            {bio.heartRateBpm !== undefined ? `${bio.heartRateBpm} bpm` : '—'}
                          </td>
                          <td className="py-1.5 pr-3">
                            {bio.systolicMmHg !== undefined && bio.diastolicMmHg !== undefined
                              ? `${bio.systolicMmHg}/${bio.diastolicMmHg} mmHg`
                              : '—'}
                          </td>
                          <td className="py-1.5 pr-3 text-slate-500">
                            {bio.lat.toFixed(4)}, {bio.lng.toFixed(4)}
                          </td>
                          <td className="py-1.5 font-sans text-slate-600">
                            {bio.note || bio.source || 'Wearable'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Work-Life Recharge Check-In */}
          {event.wellnessCheckIn && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-600" />
                  Work-Life Recharge Check-In
                </h3>
                <span className="text-[11px] font-mono text-slate-500">
                  Weekend recovery pulse
                </span>
              </div>
              <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-lg bg-slate-50 p-3">
                <div className="pr-3">
                  <p className="text-[11px] text-slate-500">Stress Reset</p>
                  <p className="text-base font-bold font-mono text-slate-900 tabular-nums">
                    {event.wellnessCheckIn.stressReset}/5
                  </p>
                </div>
                <div className="px-3">
                  <p className="text-[11px] text-slate-500">Joy &amp; Social</p>
                  <p className="text-base font-bold font-mono text-amber-700 tabular-nums">
                    {event.wellnessCheckIn.joyScore}/5
                  </p>
                </div>
                <div className="pl-3">
                  <p className="text-[11px] text-slate-500">Monday Ready</p>
                  <p className="text-base font-bold font-mono text-emerald-700 tabular-nums">
                    {event.wellnessCheckIn.mondayReadiness}/5
                  </p>
                </div>
              </div>
              {event.wellnessCheckIn.note && (
                <p className="text-xs text-slate-600 leading-relaxed">
                  &ldquo;{event.wellnessCheckIn.note}&rdquo;
                </p>
              )}
            </div>
          )}

          {/* Meet Point Group Photos & En-Route GPS Shots */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                    <Camera className="w-4 h-4 text-amber-600" />
                    Meet Point Group Photos &amp; En-Route GPS Shots
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Target at least 1 group photo per Meet Point plus random en-route GPS snapshots ({event.photos?.length ?? 0}/16 photos · members can add photos).
                  </p>
                </div>
                {(event.photos?.length ?? 0) > 0 && (() => {
                  const allPhotos = event.photos ?? [];
                  const mpTotal = allPhotos.filter(
                    (p) => Boolean(p.meetPointId || p.photoType === 'meetpoint')
                  ).length;
                  const enrouteTotal = allPhotos.length - mpTotal;
                  return (
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setPhotoFilter('all')}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          photoFilter === 'all'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        All ({allPhotos.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhotoFilter('meetpoint')}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          photoFilter === 'meetpoint'
                            ? 'bg-emerald-700 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Meet Points ({mpTotal})
                      </button>
                      <button
                        type="button"
                        onClick={() => setPhotoFilter('enroute')}
                        className={`rounded-md px-2.5 py-1 transition-colors ${
                          photoFilter === 'enroute'
                            ? 'bg-amber-600 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        En-Route GPS ({enrouteTotal})
                      </button>
                    </div>
                  );
                })()}
              </div>

              {(event.meetPoints?.length ?? 0) > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {event.meetPoints!.map((mp, idx) => {
                    const mpCount = (event.photos ?? []).filter(
                      (p) => p.meetPointId === mp.id
                    ).length;
                    return (
                      <div
                        key={mp.id}
                        className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-2 text-xs ${
                          mpCount > 0
                            ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                            : 'border-amber-200 bg-amber-50/60 text-amber-900'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-semibold truncate">
                            {idx + 1}. {mp.name}
                          </p>
                          <p className="text-[11px] font-mono opacity-80">
                            {mp.arrivalTime} · {mp.stopDurationMin}m stop
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1 font-mono font-semibold text-[11px] shrink-0">
                          {mpCount > 0 ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              {mpCount} photo{mpCount === 1 ? '' : 's'}
                            </>
                          ) : (
                            'Needs photo'
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {(event.photos?.length ?? 0) > 0 && (() => {
                const visiblePhotos = (event.photos ?? []).filter((photo) => {
                  const isMp = Boolean(photo.meetPointId || photo.photoType === 'meetpoint');
                  if (photoFilter === 'meetpoint') return isMp;
                  if (photoFilter === 'enroute') return !isMp;
                  return true;
                });
                if (visiblePhotos.length === 0) {
                  return (
                    <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-center text-xs text-slate-500">
                      No photos in this category yet.
                    </p>
                  );
                }
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {visiblePhotos.map((photo) => (
                      <div
                        key={photo.id}
                        className="group relative overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
                      >
                        <img
                          src={photo.dataUrl}
                          alt={photo.caption || `${event.routeName} weekend memory`}
                          className="aspect-video w-full object-cover"
                        />
                        {isOwner && (
                          <button
                            type="button"
                            disabled={uploadingPhoto}
                            onClick={() => void handleDeleteMemoryPhoto(photo.id)}
                            aria-label="Remove memory photo"
                            className="absolute top-2 right-2 min-h-[28px] min-w-[28px] rounded-lg bg-slate-900/75 text-white hover:bg-red-600 inline-flex items-center justify-center transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <div className="px-3 py-2 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono">
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                photo.meetPointId || photo.photoType === 'meetpoint'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {photo.meetPointName
                                ? `Meet Point: ${photo.meetPointName}`
                                : photo.gpsSource === 'exif-gps'
                                  ? 'EXIF GPS Mark'
                                  : photo.gpsSource === 'timeline'
                                    ? 'Timeline GPS'
                                    : 'En-Route GPS'}
                            </span>
                            {photo.lat !== undefined && photo.lng !== undefined && (
                              <span className="text-slate-500 inline-flex items-center gap-0.5">
                                <MapPin className="w-2.5 h-2.5" />
                                {photo.lat.toFixed(4)}, {photo.lng.toFixed(4)}
                              </span>
                            )}
                          </div>
                          {photo.caption && (
                            <p className="text-xs text-slate-700 truncate">
                              {photo.caption}
                            </p>
                          )}
                          {photo.uploadedBy && (
                            <p className="text-[10px] text-slate-500 truncate">
                              Captured by {photo.uploadedBy}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}

              {(event.photos?.length ?? 0) < 16 && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                  {(event.meetPoints?.length ?? 0) > 0 && (
                    <select
                      value={selectedPhotoTag}
                      onChange={(e) => setSelectedPhotoTag(e.target.value)}
                      className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
                    >
                      <option value="enroute">En-Route GPS Photo</option>
                      {event.meetPoints!.map((mp, idx) => (
                        <option key={mp.id} value={mp.id}>
                          Group Photo · {idx + 1}. {mp.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    maxLength={50}
                    value={photoUploadedBy}
                    onChange={(e) => setPhotoUploadedBy(e.target.value)}
                    placeholder="Your name (optional)"
                    className="w-36 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  />
                  <input
                    type="text"
                    maxLength={120}
                    value={photoCaption}
                    onChange={(e) => setPhotoCaption(e.target.value)}
                    placeholder="Optional caption (e.g. Summit coffee stop with the crew)"
                    className="flex-1 min-w-[180px] min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                  />
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={(e) => void handleAddMemoryPhoto(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={uploadingPhoto}
                    onClick={() => photoInputRef.current?.click()}
                    className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    {uploadingPhoto ? 'Pinning EXIF GPS...' : 'Add Photos (Auto EXIF GPS)'}
                  </button>
                </div>
              )}
          </div>

          {/* Community Multi-Angle Public Photo Albums & Organizer Moderation */}
          {(() => {
            const allLinks: ExternalPhotoLink[] = event.externalPhotoLinks ?? [];
            const approvedLinks = allLinks.filter((l) => l.status === 'approved');
            const pendingLinks = allLinks.filter((l) => l.status === 'pending');

            return (
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-amber-600" />
                      Multi-Angle Photo Albums &amp; Public Share Links
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Upload photos to Google Photos, iCloud, Drive, or Dropbox, create a public share link, and request to add your perspective so all members can browse multiple camera angles.
                    </p>
                  </div>
                  {allLinks.length < 30 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLinkError(null);
                        setLinkSuccess(null);
                        setShowLinkForm((v) => !v);
                      }}
                      className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Link2 className="w-3.5 h-3.5 text-amber-400" />
                      {showLinkForm ? 'Close Form' : 'Request Album Link'}
                    </button>
                  )}
                </div>

                {linkError && (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                    {linkError}
                  </p>
                )}
                {linkSuccess && (
                  <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                    {linkSuccess}
                  </p>
                )}

                {showLinkForm && (
                  <form
                    onSubmit={(e) => void handleSubmitPhotoLink(e)}
                    className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-slate-900">
                        {isOwner
                          ? 'Add Public Photo Album Link (Auto-Published)'
                          : 'Request to Add Your Public Photo Album'}
                      </p>
                      <span className="text-[11px] font-mono text-slate-500">
                        {allLinks.length}/30 links
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block space-y-1 sm:col-span-2">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Public Share URL (Google Photos, iCloud, Google Drive, Dropbox, etc.) *
                        </span>
                        <input
                          type="url"
                          required
                          maxLength={500}
                          value={linkUrl}
                          onChange={(e) => setLinkUrl(e.target.value)}
                          placeholder="https://photos.app.goo.gl/..."
                          className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Album / View Title *
                        </span>
                        <input
                          type="text"
                          required
                          maxLength={100}
                          value={linkTitle}
                          onChange={(e) => setLinkTitle(e.target.value)}
                          placeholder="e.g. Hawk Hill Summit & Coast Descent"
                          className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Your Name *
                        </span>
                        <input
                          type="text"
                          required
                          maxLength={50}
                          value={linkSubmittedBy}
                          onChange={(e) => setLinkSubmittedBy(e.target.value)}
                          placeholder="e.g. Maya Chen"
                          className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                        />
                      </label>

                      <label className="block space-y-1">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Camera Angle / Perspective (optional)
                        </span>
                        <input
                          type="text"
                          maxLength={60}
                          value={linkAngleTag}
                          onChange={(e) => setLinkAngleTag(e.target.value)}
                          placeholder="e.g. Rear Peloton, Summit Panorama, Drone"
                          className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 text-xs"
                        />
                      </label>

                      {(event.meetPoints?.length ?? 0) > 0 && (
                        <label className="block space-y-1">
                          <span className="text-[11px] font-semibold text-slate-700">
                            Meet Point (optional)
                          </span>
                          <select
                            value={linkMeetPointId}
                            onChange={(e) => setLinkMeetPointId(e.target.value)}
                            className="w-full min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-800"
                          >
                            <option value="">Full Route / Multiple Angles</option>
                            {event.meetPoints!.map((mp, idx) => (
                              <option key={mp.id} value={mp.id}>
                                #{idx + 1} · {mp.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <p className="text-[11px] text-slate-500">
                        Make sure link sharing is set to &ldquo;Anyone with the link can view&rdquo; before submitting.
                      </p>
                      <button
                        type="submit"
                        disabled={submittingLink}
                        className="min-h-[38px] rounded-lg bg-amber-600 px-4 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        {submittingLink
                          ? 'Submitting...'
                          : isOwner
                            ? 'Publish Album Link'
                            : 'Submit Link Request'}
                      </button>
                    </div>
                  </form>
                )}

                {approvedLinks.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {approvedLinks.map((link) => {
                      const safeHref = safeExternalHref(link.url);
                      return (
                        <div
                          key={link.id}
                          className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                              <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5 font-semibold text-slate-700">
                                {link.provider}
                              </span>
                              {link.angleTag && (
                                <span className="rounded-md bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                                  {link.angleTag}
                                </span>
                              )}
                              {link.meetPointName && (
                                <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800 truncate max-w-[180px]">
                                  {link.meetPointName}
                                </span>
                              )}
                            </div>
                            <p className="text-sm font-bold text-slate-900 truncate">
                              {link.title}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              Shared by {link.submittedBy}
                            </p>
                          </div>

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/80">
                            {safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[34px] rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5"
                              >
                                Open Album
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : (
                              <span className="text-xs text-slate-400">Invalid URL</span>
                            )}
                            {isOwner && (
                              <button
                                type="button"
                                disabled={moderatingLinkId === link.id}
                                onClick={() => void handleDeletePhotoLink(link.id, 'removed')}
                                className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:border-red-200 inline-flex items-center justify-center disabled:opacity-50"
                                title="Remove shared album link"
                                aria-label="Remove shared album link"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-xs text-slate-500">
                    No multi-angle album links published yet. Request your Google Photos, iCloud, or Drive share link so everyone can explore different angles from this event.
                  </p>
                )}

                {pendingLinks.length > 0 && (
                  isOwner ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-amber-950">
                          Organizer Approval Queue ({pendingLinks.length})
                        </h4>
                        <span className="text-[11px] font-mono text-amber-800">
                          Review member share links before publishing
                        </span>
                      </div>
                      <div className="space-y-2.5">
                        {pendingLinks.map((link) => {
                          const safeHref = safeExternalHref(link.url);
                          const isBusy = moderatingLinkId === link.id;
                          return (
                            <div
                              key={link.id}
                              className="rounded-lg border border-amber-200 bg-white p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">
                                    {link.provider}
                                  </span>
                                  {link.angleTag && (
                                    <span className="rounded-md bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                                      {link.angleTag}
                                    </span>
                                  )}
                                  {link.meetPointName && (
                                    <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                                      {link.meetPointName}
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs font-bold text-slate-900 truncate">
                                  {link.title}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  Requested by {link.submittedBy}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {safeHref && (
                                  <a
                                    href={safeHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                                  >
                                    Inspect
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleApprovePhotoLink(link.id)}
                                  className="min-h-[34px] rounded-lg bg-emerald-600 px-3 text-[11px] font-semibold text-white hover:bg-emerald-700 inline-flex items-center gap-1 disabled:opacity-50"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  Approve &amp; Publish
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDeletePhotoLink(link.id, 'rejected')}
                                  className="min-h-[34px] rounded-lg border border-red-200 bg-red-50 px-2.5 text-[11px] font-semibold text-red-700 hover:bg-red-100 inline-flex items-center gap-1 disabled:opacity-50"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  Reject
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <p className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs font-medium text-amber-900">
                      {pendingLinks.length} community album{' '}
                      {pendingLinks.length === 1 ? 'request is' : 'requests are'} waiting for organizer approval.
                    </p>
                  )
                )}
              </div>
            );
          })()}

          {/* Event Notes & Top Climbers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-xs font-semibold text-slate-700">Weekend Notes</h3>
              <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                {event.notes}
              </p>
              {event.recordedBy && (
                <p className="mt-2 text-xs text-slate-500">
                  Logged by {event.recordedBy}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 p-4">
              <h3 className="text-xs font-semibold text-slate-700">
                Top Climbers on This Session
              </h3>
              <div className="mt-2 divide-y divide-slate-100">
                {event.topClimbers.length > 0 ? (
                  event.topClimbers.map((c, idx) => (
                    <div
                      key={c.riderId}
                      className="py-1.5 flex items-center justify-between text-xs"
                    >
                      <span className="font-medium text-slate-800">
                        {idx + 1}. {c.name}
                      </span>
                      <span className="font-mono text-slate-600 tabular-nums">
                        +{c.elevationFt.toLocaleString()} ft · {c.avgMph} mph
                      </span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-500 mt-1">
                    Open weekend crew · {event.riderCount} participants
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* AI Pulse Debrief */}
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-600" />
                  AI Pulse Debrief
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Cardiovascular effort analysis, recovery guidance, and next-weekend progression powered by your session telemetry.
                </p>
              </div>
              <button
                type="button"
                disabled={generatingDebrief}
                onClick={() => void handleGenerateDebrief()}
                className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                {generatingDebrief
                  ? 'Analyzing Session...'
                  : debrief
                    ? 'Refresh Debrief'
                    : 'Generate AI Debrief'}
              </button>
            </div>

            {debriefError && (
              <p className="text-xs font-medium text-red-700">{debriefError}</p>
            )}

            {debrief && (
              <div className="space-y-3 pt-2 border-t border-amber-200/70">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-bold text-slate-900">{debrief.headline}</p>
                  <span className="rounded-md bg-white border border-amber-200 px-2.5 py-1 text-[11px] font-mono font-semibold text-amber-800">
                    {debrief.targetHrZone}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <p className="font-semibold text-slate-900">Effort &amp; Pacing</p>
                    <p className="mt-1 text-slate-600 leading-relaxed">
                      {debrief.effortZoneAssessment}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <p className="font-semibold text-slate-900">Biometrics &amp; Recharge</p>
                    <p className="mt-1 text-slate-600 leading-relaxed">
                      {debrief.biometricNotes}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <p className="font-semibold text-slate-900">Recovery Guidance</p>
                    <p className="mt-1 text-slate-600 leading-relaxed">
                      {debrief.recoveryGuidance}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <p className="font-semibold text-slate-900">Next Weekend Idea</p>
                    <p className="mt-1 text-slate-600 leading-relaxed">
                      {debrief.nextWeekendSuggestion}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Video Recap & YouTube Upload Studio */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Film className="w-4 h-4 text-amber-600" />
                  Event Recap Video &amp; YouTube Link
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Generate an animated GPS &amp; elevation recap video in-browser and upload it straight to YouTube.
                </p>
              </div>

              {event.youtubeUrl && (
                <a
                  href={event.youtubeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 transition-colors min-h-[40px]"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Watch on YouTube
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>

            {/* Embedded YouTube Player when linked */}
            {event.youtubeVideoId && (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-black aspect-video">
                <iframe
                  title={event.youtubeTitle ?? event.title}
                  src={`https://www.youtube.com/embed/${event.youtubeVideoId}`}
                  className="w-full h-full"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                />
              </div>
            )}

            {/* Audio / MP3 Soundtrack Selector */}
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 min-w-0">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeSoundtrack}
                    onChange={(e) => setIncludeSoundtrack(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                  />
                  <Music className="w-3.5 h-3.5 text-amber-600" />
                  <span>
                    {recapAudioFile
                      ? `MP3 Soundtrack: ${recapAudioFile.name}`
                      : includeSoundtrack
                        ? 'Include Built-In Cycling Soundtrack'
                        : 'Silent Video (No Audio)'}
                  </span>
                </label>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/mpeg,audio/mp3,audio/mp4,audio/wav,.mp3,.m4a,.wav"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setRecapAudioFile(f);
                    if (f) setIncludeSoundtrack(true);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="min-h-[34px] rounded-lg border border-slate-300 bg-slate-50 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-600" />
                  {recapAudioFile ? 'Change .MP3' : 'Upload .MP3 Track'}
                </button>
                {recapAudioFile && (
                  <button
                    type="button"
                    onClick={() => setRecapAudioFile(null)}
                    className="min-h-[34px] rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                  >
                    Use Built-In
                  </button>
                )}
              </div>
            </div>

            {/* Step 1: Generate Recap Video */}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void handleGenerateVideo()}
                className="min-h-[42px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-2"
              >
                <Film className="w-4 h-4" />
                {isGenerating
                  ? `Rendering Video (${genProgress}%)...`
                  : videoUrl
                    ? 'Regenerate Memory Video'
                    : 'Generate Memory Video'}
              </button>

              <button
                type="button"
                onClick={() => {
                  try {
                    downloadEventSummaryPng(event);
                    setStatusMessage('Weekend Session Summary PNG card downloaded.');
                  } catch (err) {
                    setErrorMessage(
                      err instanceof Error
                        ? err.message
                        : 'Could not generate summary PNG.'
                    );
                  }
                }}
                className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-2"
              >
                <ImageDown className="w-4 h-4 text-amber-600" />
                Summary Card (PNG)
              </button>

              {videoUrl && (
                <button
                  type="button"
                  onClick={handleDownloadVideo}
                  className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  Download Video ({videoMime.includes('mp4') ? 'MP4' : 'WebM'})
                </button>
              )}
            </div>

            {videoUrl && (
              <div className="space-y-3">
                <video
                  src={videoUrl}
                  controls
                  playsInline
                  className="w-full rounded-xl border border-slate-200 bg-slate-950 aspect-video"
                />

                {/* Step 2: Direct YouTube Upload */}
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        YouTube Video Title
                      </label>
                      <input
                        type="text"
                        value={ytTitle}
                        onChange={(e) => setYtTitle(e.target.value)}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Visibility
                      </label>
                      <select
                        value={ytPrivacy}
                        onChange={(e) =>
                          setYtPrivacy(e.target.value as 'unlisted' | 'public' | 'private')
                        }
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                      >
                        <option value="unlisted">Unlisted (Club Link)</option>
                        <option value="public">Public</option>
                        <option value="private">Private</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {!isYouTubeAuthConfigured() ? (
                      <p className="text-xs text-slate-600">
                        Direct YouTube upload sign-in is disabled until{' '}
                        <code className="font-mono text-[11px]">VITE_FIREBASE_API_KEY</code>,{' '}
                        <code className="font-mono text-[11px]">VITE_FIREBASE_AUTH_DOMAIN</code>,{' '}
                        <code className="font-mono text-[11px]">VITE_FIREBASE_PROJECT_ID</code>, and{' '}
                        <code className="font-mono text-[11px]">VITE_FIREBASE_APP_ID</code> are set in Secrets. Download the video above or paste a YouTube link below.
                      </p>
                    ) : !getYouTubeAccessToken() ? (
                      <button
                        type="button"
                        disabled={isUploadingYt}
                        onClick={() => void handleUploadToYouTube()}
                        className="gsi-material-button"
                      >
                        <div className="gsi-material-button-content-wrapper">
                          <div className="gsi-material-button-icon">
                            <svg
                              version="1.1"
                              xmlns="http://www.w3.org/2000/svg"
                              viewBox="0 0 48 48"
                              style={{display: 'block'}}
                            >
                              <path
                                fill="#EA4335"
                                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                              />
                              <path
                                fill="#4285F4"
                                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                              />
                              <path
                                fill="#FBBC05"
                                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                              />
                              <path
                                fill="#34A853"
                                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                              />
                            </svg>
                          </div>
                          <span>Sign in with Your YouTube Account &amp; Upload</span>
                        </div>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={isUploadingYt}
                          onClick={() => void handleUploadToYouTube()}
                          className="min-h-[40px] rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 inline-flex items-center gap-2"
                        >
                          <Upload className="w-4 h-4" />
                          {isUploadingYt
                            ? `Uploading (${ytUploadProgress}%)...`
                            : 'Upload Video to My YouTube'}
                        </button>
                        <span className="text-[11px] text-slate-600">
                          Account: <strong>{getYouTubeUserInfo()?.email ?? 'Connected'}</strong>
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void signOutYouTube().then(() => {
                              setStatusMessage('Disconnected YouTube account. Sign in to use another account.');
                            });
                          }}
                          className="text-[11px] font-semibold text-slate-600 underline hover:text-slate-900"
                        >
                          Switch YouTube Account
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Manual YouTube Link Attach / Update */}
            <form
              onSubmit={(e) => void handleSaveManualUrl(e)}
              className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200"
            >
              <div className="relative flex-1 min-w-[220px]">
                <Link2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="url"
                  value={manualUrlInput}
                  onChange={(e) => setManualUrlInput(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs"
                />
              </div>
              <button
                type="submit"
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                Save YouTube Link
              </button>
            </form>

            {pendingOverwriteUrl && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
                <span>
                  Replace the existing YouTube link ({event.youtubeUrl}) with {pendingOverwriteUrl}?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingOverwriteUrl(null)}
                    className="rounded-md border border-amber-300 bg-white px-3 py-1 font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void confirmOverwriteUrl()}
                    className="rounded-md bg-amber-700 px-3 py-1 font-semibold text-white"
                  >
                    Confirm Replace
                  </button>
                </div>
              </div>
            )}

            {statusMessage && (
              <p className="text-xs font-medium text-emerald-700">{statusMessage}</p>
            )}
            {errorMessage && (
              <p className="text-xs font-medium text-red-700">{errorMessage}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
