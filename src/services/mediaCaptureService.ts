import {extractExifFromPhotoFile} from './exifGps';
import {idbCache} from './indexedDb';
import type {MediaRecord} from '../types/tracking';

export function pickSupportedVideoMimeType(hasAudio: boolean): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = hasAudio
    ? [
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4',
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ]
    : [
        'video/mp4;codecs=avc1.42E01E',
        'video/mp4',
        'video/webm;codecs=vp9',
        'video/webm;codecs=vp8',
        'video/webm',
      ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

export class InTripCameraController {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: BlobPart[] = [];
  private recordStartedAt = 0;
  private audioEnabled = false;

  isSupported(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia)
    );
  }

  isVideoRecorderSupported(): boolean {
    return typeof MediaRecorder !== 'undefined';
  }

  isStreamActive(): boolean {
    return Boolean(this.stream && this.stream.getTracks().some((t) => t.readyState === 'live'));
  }

  isRecordingVideo(): boolean {
    return Boolean(this.recorder && this.recorder.state === 'recording');
  }

  getAudioEnabled(): boolean {
    return this.audioEnabled;
  }

  async openCamera(audioEnabled: boolean): Promise<MediaStream> {
    if (!this.isSupported()) {
      throw new Error(
        'Camera API (getUserMedia) is unavailable in this browser. You can still attach photos/videos from your device library.'
      );
    }

    if (this.stream && this.audioEnabled === audioEnabled && this.isStreamActive()) {
      return this.stream;
    }

    this.closeCamera();
    this.audioEnabled = audioEnabled;

    const attempts: MediaStreamConstraints[] = [
      {
        video: {
          facingMode: {ideal: 'environment'},
          width: {ideal: 1280},
          height: {ideal: 720},
        },
        audio: audioEnabled,
      },
      {
        video: {facingMode: 'environment'},
        audio: audioEnabled,
      },
      {
        video: true,
        audio: audioEnabled,
      },
    ];
    if (audioEnabled) {
      attempts.push({video: true, audio: false});
    }

    let lastErr: unknown = null;
    for (let i = 0; i < attempts.length; i++) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia(attempts[i]);
        if (attempts[i].audio === false) {
          this.audioEnabled = false;
        }
        this.stream = stream;
        return stream;
      } catch (err) {
        lastErr = err;
        const name = err instanceof DOMException ? err.name : '';
        // If user explicitly denied camera permission, fail immediately without retrying.
        if (name === 'NotAllowedError' || name === 'SecurityError') {
          break;
        }
        // Brief delay before fallback lets camera hardware finish warming up after first permission grant.
        await new Promise((r) => window.setTimeout(r, 220));
      }
    }

    throw lastErr instanceof Error
      ? lastErr
      : new Error('Unable to start camera stream.');
  }

  async setAudioEnabled(audioEnabled: boolean): Promise<MediaStream | null> {
    this.audioEnabled = audioEnabled;
    if (!this.isStreamActive()) {
      return null;
    }
    return this.openCamera(audioEnabled);
  }

  closeCamera(): void {
    if (this.recorder && this.recorder.state === 'recording') {
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.recorder = null;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
  }

  async capturePhoto(params: {
    trackingId: string;
    videoElement: HTMLVideoElement;
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
  }): Promise<MediaRecord> {
    const {trackingId, videoElement, latitude, longitude, accuracy} = params;
    const width = videoElement.videoWidth;
    const height = videoElement.videoHeight;
    if (!width || !height) {
      throw new Error('Camera preview is still warming up. Wait a moment and tap Take Photo again.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not initialize camera capture canvas.');
    }
    ctx.drawImage(videoElement, 0, 0, width, height);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode photo JPEG blob.'))),
        'image/jpeg',
        0.86
      );
    });

    const record: MediaRecord = {
      id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      trackingId,
      timestamp: Date.now(),
      mediaType: 'photo',
      blob,
      mimeType: 'image/jpeg',
      latitude,
      longitude,
      accuracy,
      caption: 'Captured during trip',
      metadata: {width, height, source: 'camera'},
    };

    await idbCache.saveMediaRecord(record);
    return record;
  }

  startVideoRecording(audioEnabled: boolean): void {
    if (!this.stream || !this.isStreamActive()) {
      throw new Error('Camera preview must be open before starting video capture.');
    }
    if (!this.isVideoRecorderSupported()) {
      throw new Error('MediaRecorder is unavailable in this browser.');
    }
    if (this.recorder && this.recorder.state === 'recording') {
      return;
    }

    const mimeType = pickSupportedVideoMimeType(audioEnabled);
    this.recordedChunks = [];
    const recorder = mimeType
      ? new MediaRecorder(this.stream, {mimeType, videoBitsPerSecond: 2_500_000})
      : new MediaRecorder(this.stream);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.recordedChunks.push(ev.data);
      }
    };

    this.recordStartedAt = Date.now();
    this.recorder = recorder;
    recorder.start(500);
  }

  async stopAndSaveVideo(params: {
    trackingId: string;
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
  }): Promise<MediaRecord> {
    const rec = this.recorder;
    if (!rec || rec.state === 'inactive') {
      throw new Error('No active video recording to stop.');
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      rec.onstop = () => {
        const mime = rec.mimeType || pickSupportedVideoMimeType(this.audioEnabled) || 'video/webm';
        resolve(new Blob(this.recordedChunks, {type: mime}));
      };
      rec.onerror = () => reject(new Error('Failed finalizing captured video clip.'));
      rec.stop();
    });

    const durationSec = Math.max(
      1,
      Math.round((Date.now() - this.recordStartedAt) / 1000)
    );
    this.recorder = null;
    this.recordedChunks = [];

    const record: MediaRecord = {
      id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      trackingId: params.trackingId,
      timestamp: this.recordStartedAt,
      mediaType: 'video',
      blob,
      mimeType: blob.type || 'video/webm',
      durationSec,
      latitude: params.latitude,
      longitude: params.longitude,
      accuracy: params.accuracy,
      audioEnabled: this.audioEnabled,
      caption: `In-trip video (${durationSec}s)`,
      metadata: {source: 'camera'},
    };

    await idbCache.saveMediaRecord(record);
    return record;
  }
}

export async function importExternalMediaFiles(params: {
  files: File[];
  trackingId: string;
  fallbackLat: number | null;
  fallbackLng: number | null;
}): Promise<MediaRecord[]> {
  const saved: MediaRecord[] = [];
  for (const file of params.files) {
    const isVideo = file.type.startsWith('video/');
    const isImage = file.type.startsWith('image/');
    if (!isVideo && !isImage) continue;

    let lat = params.fallbackLat;
    let lng = params.fallbackLng;
    let timestamp =
      Number.isFinite(file.lastModified) && file.lastModified > 0
        ? file.lastModified
        : Date.now();
    let source: 'exif' | 'import' = 'import';

    if (isImage) {
      const exif = await extractExifFromPhotoFile(file);
      if (exif.lat !== undefined && exif.lng !== undefined) {
        lat = exif.lat;
        lng = exif.lng;
        source = 'exif';
      }
      if (exif.takenAtIso) {
        const parsed = Date.parse(exif.takenAtIso);
        if (Number.isFinite(parsed)) timestamp = parsed;
      }
    }

    const record: MediaRecord = {
      id: `${isVideo ? 'clip' : 'photo'}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      trackingId: params.trackingId,
      timestamp,
      mediaType: isVideo ? 'video' : 'photo',
      blob: file,
      mimeType: file.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
      latitude: lat,
      longitude: lng,
      caption: file.name.replace(/\.[^.]+$/, ''),
      metadata: {source, fileName: file.name},
    };
    await idbCache.saveMediaRecord(record);
    saved.push(record);
  }
  return saved;
}

export function getMediaFileExtension(mimeType: string, mediaType: 'photo' | 'video'): string {
  const lower = mimeType.toLowerCase();
  if (mediaType === 'photo') {
    if (lower.includes('png')) return 'png';
    if (lower.includes('webp')) return 'webp';
    return 'jpg';
  }
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('quicktime') || lower.includes('mov')) return 'mov';
  return 'webm';
}

export function formatMediaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadMediaRecord(record: MediaRecord): void {
  const ext = getMediaFileExtension(record.mimeType, record.mediaType);
  const stamp = new Date(record.timestamp)
    .toISOString()
    .replace(/[:.]/g, '-')
    .slice(0, 19);
  const fileName = `weekend-pulse-${record.mediaType}-${stamp}.${ext}`;
  const url = URL.createObjectURL(record.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

