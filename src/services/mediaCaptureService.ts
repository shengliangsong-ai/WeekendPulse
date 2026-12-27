import {extractExifFromPhotoFile} from './exifGps';
import {idbCache} from './indexedDb';
import {getAppPlatform} from './nativeBridge';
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

export interface CameraZoomCapabilities {
  min: number;
  max: number;
  step: number;
  current: number;
  mode: 'hardware' | 'digital';
}

export class InTripCameraController {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: BlobPart[] = [];
  private recordStartedAt = 0;
  private audioEnabled = false;
  private facingMode: 'environment' | 'user' = 'environment';
  private torchSupported = false;
  private torchEnabled = false;

  // Zoom state (hardware optical/sensor zoom when supported, digital crop fallback for iOS Safari)
  private zoomLevel = 1;
  private zoomMin = 1;
  private zoomMax = 4;
  private zoomStep = 0.1;
  private hardwareZoomSupported = false;

  // Offscreen canvas pipeline for baking digital zoom live into recorded video
  private zoomRecordTimer: number | null = null;
  private zoomRecordStream: MediaStream | null = null;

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
    return Boolean(
      this.stream && this.stream.getVideoTracks().some((t) => t.readyState === 'live')
    );
  }

  isRecordingVideo(): boolean {
    return Boolean(this.recorder && this.recorder.state === 'recording');
  }

  getAudioEnabled(): boolean {
    return this.audioEnabled;
  }

  getFacingMode(): 'environment' | 'user' {
    return this.facingMode;
  }

  isTorchSupported(): boolean {
    return this.torchSupported;
  }

  getTorchEnabled(): boolean {
    return this.torchEnabled;
  }

  async setTorchEnabled(enabled: boolean): Promise<boolean> {
    if (!this.torchSupported || !this.stream) {
      this.torchEnabled = false;
      return false;
    }
    const track = this.stream.getVideoTracks()[0];
    if (!track) return false;
    try {
      await track.applyConstraints({
        advanced: [{torch: enabled} as MediaTrackConstraintSet],
      });
      this.torchEnabled = enabled;
    } catch {
      this.torchEnabled = false;
    }
    return this.torchEnabled;
  }

  getZoomCapabilities(): CameraZoomCapabilities {
    return {
      min: this.zoomMin,
      max: this.zoomMax,
      step: this.zoomStep,
      current: this.zoomLevel,
      mode: this.hardwareZoomSupported ? 'hardware' : 'digital',
    };
  }

  getDigitalPreviewScale(): number {
    return this.hardwareZoomSupported ? 1 : this.zoomLevel;
  }

  private detectZoomCapabilities(stream: MediaStream): void {
    const track = stream.getVideoTracks()[0];
    this.hardwareZoomSupported = false;
    this.torchSupported = false;
    this.torchEnabled = false;
    this.zoomMin = 1;
    this.zoomMax = 4;
    this.zoomStep = 0.1;
    this.zoomLevel = 1;

    if (!track || typeof track.getCapabilities !== 'function') return;

    try {
      const caps = track.getCapabilities() as MediaTrackCapabilities & {
        zoom?: {min?: number; max?: number; step?: number};
        torch?: boolean;
      };
      if (caps.torch === true) {
        this.torchSupported = true;
      }
      const zoomCap = caps.zoom;
      if (
        zoomCap &&
        typeof zoomCap.min === 'number' &&
        typeof zoomCap.max === 'number' &&
        zoomCap.max > zoomCap.min
      ) {
        const settings = track.getSettings() as MediaTrackSettings & {zoom?: number};
        this.hardwareZoomSupported = true;
        this.zoomMin = Math.max(0.5, Number(zoomCap.min.toFixed(2)));
        this.zoomMax = Math.min(8, Number(zoomCap.max.toFixed(2)));
        this.zoomStep =
          typeof zoomCap.step === 'number' && zoomCap.step > 0 ? zoomCap.step : 0.1;
        this.zoomLevel =
          typeof settings.zoom === 'number'
            ? Math.max(this.zoomMin, Math.min(this.zoomMax, settings.zoom))
            : Math.max(this.zoomMin, Math.min(this.zoomMax, 1));
      }
    } catch {
      // Stick with digital zoom fallback
    }
  }

  async setZoom(requested: number): Promise<CameraZoomCapabilities> {
    const clamped = Number(
      Math.max(this.zoomMin, Math.min(this.zoomMax, requested)).toFixed(2)
    );
    this.zoomLevel = clamped;

    if (this.hardwareZoomSupported && this.stream) {
      const track = this.stream.getVideoTracks()[0];
      if (track) {
        try {
          await track.applyConstraints({
            advanced: [{zoom: clamped} as MediaTrackConstraintSet],
          });
        } catch {
          // If hardware constraint fails mid-stream, fall back cleanly to digital zoom
          this.hardwareZoomSupported = false;
          this.zoomMin = 1;
          this.zoomMax = Math.max(4, clamped);
          this.zoomLevel = Math.max(1, Math.min(this.zoomMax, clamped));
        }
      }
    }

    return this.getZoomCapabilities();
  }

  private stopZoomRecordPipeline(): void {
    if (this.zoomRecordTimer !== null) {
      window.clearInterval(this.zoomRecordTimer);
      this.zoomRecordTimer = null;
    }
    if (this.zoomRecordStream) {
      for (const t of this.zoomRecordStream.getTracks()) {
        if (t.kind === 'video') {
          t.stop();
        }
      }
      this.zoomRecordStream = null;
    }
  }

  async openCamera(
    audioEnabled: boolean,
    facingMode: 'environment' | 'user' = this.facingMode
  ): Promise<MediaStream> {
    if (!this.isSupported()) {
      const platform = getAppPlatform();
      if (platform === 'ios') {
        throw new Error(
          'Live camera is unavailable in this iOS shell. On a real iPhone, add both NSCameraUsageDescription and NSMicrophoneUsageDescription to ios/App/App/Info.plist and reinstall. Note: the Xcode iOS Simulator has no camera hardware — use Attach from Library to test media there.'
        );
      }
      if (platform === 'android') {
        throw new Error(
          'Live camera is unavailable in this Android shell. Confirm camera permissions are granted in app settings. You can still attach photos/videos from your device library.'
        );
      }
      throw new Error(
        'Camera API (getUserMedia) is unavailable in this browser. You can still attach photos/videos from your device library.'
      );
    }

    if (
      this.stream &&
      this.audioEnabled === audioEnabled &&
      this.facingMode === facingMode &&
      this.isStreamActive()
    ) {
      return this.stream;
    }

    this.closeCamera();
    this.audioEnabled = audioEnabled;
    this.facingMode = facingMode;

    const attempts: MediaStreamConstraints[] = [
      {
        video: {
          facingMode: {ideal: facingMode},
          width: {ideal: 1280},
          height: {ideal: 720},
        },
        audio: audioEnabled,
      },
      {
        video: {facingMode},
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
        this.detectZoomCapabilities(stream);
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
    return this.openCamera(audioEnabled, this.facingMode);
  }

  async flipCamera(): Promise<MediaStream> {
    const nextFacing: 'environment' | 'user' =
      this.facingMode === 'environment' ? 'user' : 'environment';
    return this.openCamera(this.audioEnabled, nextFacing);
  }

  closeCamera(): void {
    this.stopZoomRecordPipeline();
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
    this.zoomLevel = 1;
    this.hardwareZoomSupported = false;
    this.torchSupported = false;
    this.torchEnabled = false;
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

    // Apply center-crop digital zoom when hardware zoom isn't active
    const scale = this.getDigitalPreviewScale();
    if (scale > 1) {
      const cropW = width / scale;
      const cropH = height / scale;
      const sx = (width - cropW) / 2;
      const sy = (height - cropH) / 2;
      ctx.drawImage(videoElement, sx, sy, cropW, cropH, 0, 0, width, height);
    } else {
      ctx.drawImage(videoElement, 0, 0, width, height);
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode photo JPEG blob.'))),
        'image/jpeg',
        0.86
      );
    });

    const zoomLabel = this.zoomLevel > 1.05 ? ` (${this.zoomLevel.toFixed(1)}×)` : '';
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
      caption: `Captured during trip${zoomLabel}`,
      metadata: {width, height, source: 'camera'},
    };

    await idbCache.saveMediaRecord(record);
    return record;
  }

  startVideoRecording(audioEnabled: boolean, videoElement?: HTMLVideoElement | null): void {
    if (!this.stream || !this.isStreamActive()) {
      throw new Error('Camera preview must be open before starting video capture.');
    }
    if (!this.isVideoRecorderSupported()) {
      throw new Error('MediaRecorder is unavailable in this browser.');
    }
    if (this.recorder && this.recorder.state === 'recording') {
      return;
    }

    this.stopZoomRecordPipeline();
    let recordStream: MediaStream = this.stream;

    // When hardware zoom isn't available (e.g. iPhone Safari), pipe video through a canvas
    // so live zoom in/out during recording is baked directly into the saved clip.
    if (
      !this.hardwareZoomSupported &&
      videoElement &&
      videoElement.videoWidth > 0 &&
      videoElement.videoHeight > 0 &&
      typeof document.createElement('canvas').captureStream === 'function'
    ) {
      const width = videoElement.videoWidth;
      const height = videoElement.videoHeight;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const drawFrame = () => {
          const scale = this.getDigitalPreviewScale();
          if (scale > 1) {
            const cropW = width / scale;
            const cropH = height / scale;
            const sx = (width - cropW) / 2;
            const sy = (height - cropH) / 2;
            ctx.drawImage(videoElement, sx, sy, cropW, cropH, 0, 0, width, height);
          } else {
            ctx.drawImage(videoElement, 0, 0, width, height);
          }
        };
        drawFrame();
        const canvasStream = canvas.captureStream(30);
        if (audioEnabled) {
          for (const audioTrack of this.stream.getAudioTracks()) {
            canvasStream.addTrack(audioTrack);
          }
        }
        this.zoomRecordStream = canvasStream;
        this.zoomRecordTimer = window.setInterval(drawFrame, 33);
        recordStream = canvasStream;
      }
    }

    const mimeType = pickSupportedVideoMimeType(audioEnabled);
    this.recordedChunks = [];
    const recorder = mimeType
      ? new MediaRecorder(recordStream, {mimeType, videoBitsPerSecond: 2_500_000})
      : new MediaRecorder(recordStream);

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
      this.stopZoomRecordPipeline();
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

    this.stopZoomRecordPipeline();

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

