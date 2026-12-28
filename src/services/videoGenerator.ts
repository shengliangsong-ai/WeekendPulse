import {
  distanceUnitLabel,
  formatDistance,
  formatElevation,
  formatElapsedClock,
  formatSpeed,
  speedUnitLabel,
} from './gpsFilter';
import {loadStoredOfflineMapFeatures} from './offlineMapPackService';
import type {
  GpsPointRecord,
  MediaRecord,
  SoundtrackMood,
  SpeedUnit,
  TrackingSession,
  VideoExportConfig,
} from '../types/tracking';

export const SOUNDTRACK_MOODS: Array<{
  id: SoundtrackMood;
  label: string;
  description: string;
}> = [
  {id: 'warm-ambient', label: 'Warm Ambient', description: 'Soft cycling chords'},
  {id: 'upbeat-pulse', label: 'Upbeat Pulse', description: 'Energetic tempo & bass pulse'},
  {id: 'acoustic-calm', label: 'Acoustic Calm', description: 'Gentle plucked arpeggios'},
  {id: 'trail-cinema', label: 'Trail Cinema', description: 'Wide atmospheric swells'},
];

export interface GeneratedVideoResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
  hasAudio?: boolean;
  isMp4?: boolean;
}

export interface RecapVideoOptions {
  audioFile?: File | null;
  includeSoundtrack?: boolean;
  soundtrackMood?: SoundtrackMood;
  musicVolume?: number; // 0..1
  preferMp4?: boolean;
}

function getSupportedMimeType(hasAudio: boolean, preferMp4 = true): string {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is not supported in this browser.');
  }
  const mp4Candidates = hasAudio
    ? [
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4;codecs=avc1,mp4a',
        'video/mp4',
      ]
    : ['video/mp4;codecs=avc1.42E01E', 'video/mp4'];
  const webmCandidates = hasAudio
    ? [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
      ]
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

  const candidates = preferMp4
    ? [...mp4Candidates, ...webmCandidates]
    : [...webmCandidates, ...mp4Candidates];

  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

function clampVolume(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function scheduleSoundtrackMood(
  audioCtx: AudioContext,
  masterGain: GainNode,
  durationSec: number,
  mood: SoundtrackMood
): OscillatorNode[] {
  const scheduledOscs: OscillatorNode[] = [];
  const startTime = audioCtx.currentTime;

  if (mood === 'upbeat-pulse') {
    const chords = [
      [130.81, 261.63, 329.63, 392.0], // C
      [146.83, 293.66, 349.23, 440.0], // Dm
      [164.81, 329.63, 392.0, 493.88], // Em
      [174.61, 349.23, 440.0, 523.25], // F
    ];
    const beatSec = 0.5; // 120 BPM
    const totalBeats = Math.ceil((durationSec + 1) / beatSec);
    for (let beat = 0; beat < totalBeats; beat++) {
      const bar = Math.floor(beat / 4);
      const chord = chords[bar % chords.length];
      const t = startTime + beat * beatSec;

      // Bass pulse on every beat
      const bass = audioCtx.createOscillator();
      const bassGain = audioCtx.createGain();
      bass.type = 'triangle';
      bass.frequency.setValueAtTime(chord[0], t);
      bassGain.gain.setValueAtTime(0.0001, t);
      bassGain.gain.linearRampToValueAtTime(beat % 2 === 0 ? 0.24 : 0.14, t + 0.02);
      bassGain.gain.exponentialRampToValueAtTime(0.01, t + beatSec * 0.85);
      bass.connect(bassGain);
      bassGain.connect(masterGain);
      bass.start(t);
      bass.stop(t + beatSec * 0.9);
      scheduledOscs.push(bass);

      // Arpeggiated bright upper note
      const arpNote = chord[1 + (beat % 3)];
      const arp = audioCtx.createOscillator();
      const arpGain = audioCtx.createGain();
      arp.type = 'sine';
      arp.frequency.setValueAtTime(arpNote, t + 0.01);
      arpGain.gain.setValueAtTime(0.0001, t + 0.01);
      arpGain.gain.linearRampToValueAtTime(0.11, t + 0.04);
      arpGain.gain.exponentialRampToValueAtTime(0.005, t + beatSec * 0.72);
      arp.connect(arpGain);
      arpGain.connect(masterGain);
      arp.start(t + 0.01);
      arp.stop(t + beatSec * 0.8);
      scheduledOscs.push(arp);
    }
    return scheduledOscs;
  }

  if (mood === 'acoustic-calm') {
    const chords = [
      [196.0, 246.94, 293.66, 392.0], // G
      [164.81, 196.0, 246.94, 329.63], // Em
      [130.81, 196.0, 261.63, 329.63], // C
      [146.83, 220.0, 293.66, 369.99], // D
    ];
    const stepSec = 0.65;
    const totalSteps = Math.ceil((durationSec + 1) / stepSec);
    for (let step = 0; step < totalSteps; step++) {
      const chord = chords[Math.floor(step / 4) % chords.length];
      const t = startTime + step * stepSec;
      const freq = chord[step % chord.length];
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(step % 4 === 0 ? 0.19 : 0.12, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.008, t + stepSec * 1.6);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(t);
      osc.stop(t + stepSec * 1.7);
      scheduledOscs.push(osc);
    }
    return scheduledOscs;
  }

  if (mood === 'trail-cinema') {
    const chords = [
      [110.0, 164.81, 220.0, 261.63, 329.63], // Am
      [87.31, 174.61, 220.0, 261.63, 349.23], // F
      [130.81, 196.0, 261.63, 329.63, 392.0], // C
      [98.0, 146.83, 196.0, 246.94, 293.66], // G
    ];
    const barSec = 3.2;
    const barsCount = Math.ceil((durationSec + 1) / barSec);
    for (let bar = 0; bar < barsCount; bar++) {
      const chord = chords[bar % chords.length];
      const barStart = startTime + bar * barSec;
      chord.forEach((freq, noteIdx) => {
        const osc = audioCtx.createOscillator();
        const noteGain = audioCtx.createGain();
        osc.type = noteIdx === 0 ? 'sawtooth' : 'sine';
        osc.frequency.setValueAtTime(freq, barStart);
        noteGain.gain.setValueAtTime(0.0001, barStart);
        noteGain.gain.linearRampToValueAtTime(
          noteIdx === 0 ? 0.045 : 0.075,
          barStart + barSec * 0.42
        );
        noteGain.gain.exponentialRampToValueAtTime(0.008, barStart + barSec);
        osc.connect(noteGain);
        noteGain.connect(masterGain);
        osc.start(barStart);
        osc.stop(barStart + barSec + 0.08);
        scheduledOscs.push(osc);
      });
    }
    return scheduledOscs;
  }

  // Default: warm-ambient (Cmaj7 -> Am9 -> Fmaj7 -> G6)
  const chords = [
    [261.63, 329.63, 392.0, 493.88],
    [220.0, 261.63, 329.63, 493.88],
    [174.61, 261.63, 329.63, 440.0],
    [196.0, 293.66, 392.0, 493.88],
  ];
  const barSec = 2.0;
  const barsCount = Math.ceil((durationSec + 1) / barSec);
  for (let bar = 0; bar < barsCount; bar++) {
    const chord = chords[bar % chords.length];
    const barStart = startTime + bar * barSec;
    chord.forEach((freq, noteIdx) => {
      const osc = audioCtx.createOscillator();
      const noteGain = audioCtx.createGain();
      osc.type = noteIdx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, barStart);
      noteGain.gain.setValueAtTime(0.0001, barStart);
      noteGain.gain.linearRampToValueAtTime(
        noteIdx === 0 ? 0.16 : 0.08,
        barStart + 0.18
      );
      noteGain.gain.exponentialRampToValueAtTime(0.02, barStart + barSec - 0.05);
      osc.connect(noteGain);
      noteGain.connect(masterGain);
      osc.start(barStart);
      osc.stop(barStart + barSec);
      scheduledOscs.push(osc);
    });
  }
  return scheduledOscs;
}

/**
 * Plays a short in-browser preview of a built-in soundtrack mood or custom audio file.
 */
export async function previewSoundtrack(options: {
  mood: SoundtrackMood;
  volume?: number;
  audioFile?: File | null;
  previewSec?: number;
  onEnded?: () => void;
}): Promise<{stop: () => void}> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    throw new Error('Audio preview is unavailable in this browser.');
  }
  const durationSec = options.previewSec ?? 8;
  const targetGain = Math.max(0.001, clampVolume(options.volume, 0.35));
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }
  const masterGain = audioCtx.createGain();
  masterGain.gain.setValueAtTime(0.001, audioCtx.currentTime);
  masterGain.gain.exponentialRampToValueAtTime(targetGain, audioCtx.currentTime + 0.25);
  masterGain.gain.setValueAtTime(
    targetGain,
    Math.max(audioCtx.currentTime + 0.3, audioCtx.currentTime + durationSec - 0.6)
  );
  masterGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationSec);
  masterGain.connect(audioCtx.destination);

  let sourceNode: AudioBufferSourceNode | null = null;
  let scheduledOscs: OscillatorNode[] = [];
  let decodedCustom = false;

  if (options.audioFile) {
    try {
      const arrBuf = await options.audioFile.arrayBuffer();
      const decoded = await audioCtx.decodeAudioData(arrBuf);
      sourceNode = audioCtx.createBufferSource();
      sourceNode.buffer = decoded;
      sourceNode.loop = true;
      sourceNode.connect(masterGain);
      sourceNode.start(audioCtx.currentTime);
      decodedCustom = true;
    } catch {
      decodedCustom = false;
    }
  }
  if (!decodedCustom) {
    scheduledOscs = scheduleSoundtrackMood(audioCtx, masterGain, durationSec, options.mood);
  }

  let stopped = false;
  let timer = 0;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    try {
      sourceNode?.stop();
    } catch {
      // ignore
    }
    scheduledOscs.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        // ignore
      }
    });
    void audioCtx.close().catch(() => {});
    options.onEnded?.();
  };
  timer = window.setTimeout(stop, durationSec * 1000 + 80);
  return {stop};
}

async function setupRecapAudioStream(
  durationSec: number,
  options?: RecapVideoOptions
): Promise<{
  audioTrack: MediaStreamTrack | null;
  cleanup: () => void;
}> {
  const targetGain = clampVolume(options?.musicVolume, 0.32);
  if ((options?.includeSoundtrack === false && !options?.audioFile) || targetGain <= 0.001) {
    return {audioTrack: null, cleanup: () => {}};
  }
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    return {audioTrack: null, cleanup: () => {}};
  }

  let audioCtx: AudioContext | null = null;
  let sourceNode: AudioBufferSourceNode | null = null;
  let scheduledOscs: OscillatorNode[] = [];

  try {
    audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const dest = audioCtx.createMediaStreamDestination();
    const masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(0.001, audioCtx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(targetGain, audioCtx.currentTime + 0.6);
    masterGain.gain.setValueAtTime(targetGain, Math.max(audioCtx.currentTime + 0.8, audioCtx.currentTime + durationSec - 0.8));
    masterGain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + durationSec + 0.25);
    masterGain.connect(dest);

    let decodedCustom = false;
    if (options?.audioFile) {
      try {
        const arrBuf = await options.audioFile.arrayBuffer();
        const decoded = await audioCtx.decodeAudioData(arrBuf);
        sourceNode = audioCtx.createBufferSource();
        sourceNode.buffer = decoded;
        sourceNode.loop = true;
        sourceNode.connect(masterGain);
        sourceNode.start(audioCtx.currentTime);
        decodedCustom = true;
      } catch {
        decodedCustom = false;
      }
    }

    if (!decodedCustom) {
      scheduledOscs = scheduleSoundtrackMood(
        audioCtx,
        masterGain,
        durationSec,
        options?.soundtrackMood ?? 'warm-ambient'
      );
    }

    const audioTrack = dest.stream.getAudioTracks()[0] ?? null;
    const cleanup = () => {
      try {
        sourceNode?.stop();
      } catch {
        // ignore stop errors
      }
      scheduledOscs.forEach((osc) => {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      });
      void audioCtx?.close().catch(() => {});
    };

    return {audioTrack, cleanup};
  } catch {
    void audioCtx?.close().catch(() => {});
    return {audioTrack: null, cleanup: () => {}};
  }
}

interface LoadedSessionMediaItem {
  record: MediaRecord;
  objectUrl: string;
  img?: HTMLImageElement;
  video?: HTMLVideoElement;
  normalizedProgress: number; // 0..1 along route/timeline
  timeLabel: string;
}

interface VideoPalette {
  bg: string;
  card: string;
  cardBorder: string;
  grid: string;
  textPrimary: string;
  textMuted: string;
  accent: string;
  accentSoft: string;
  trailBase: string;
  chipBg: string;
}

function getThemePalette(style: VideoExportConfig['mapStyle']): VideoPalette {
  if (style === 'light-trail') {
    return {
      bg: '#F8FAFC',
      card: '#FFFFFF',
      cardBorder: '#CBD5E1',
      grid: 'rgba(15, 23, 42, 0.06)',
      textPrimary: '#0F172A',
      textMuted: '#475569',
      accent: '#EA580C',
      accentSoft: 'rgba(234, 88, 12, 0.16)',
      trailBase: 'rgba(100, 116, 139, 0.35)',
      chipBg: 'rgba(15, 23, 42, 0.88)',
    };
  }
  if (style === 'midnight-slate') {
    return {
      bg: '#090D16',
      card: '#131B2E',
      cardBorder: '#28354E',
      grid: 'rgba(56, 189, 248, 0.07)',
      textPrimary: '#F8FAFC',
      textMuted: '#94A3B8',
      accent: '#38BDF8',
      accentSoft: 'rgba(56, 189, 248, 0.20)',
      trailBase: 'rgba(148, 163, 184, 0.32)',
      chipBg: 'rgba(9, 13, 22, 0.90)',
    };
  }
  return {
    bg: '#0F172A',
    card: '#1E293B',
    cardBorder: '#334155',
    grid: 'rgba(245, 158, 11, 0.06)',
    textPrimary: '#F8FAFC',
    textMuted: '#94A3B8',
    accent: '#F59E0B',
    accentSoft: 'rgba(245, 158, 11, 0.20)',
    trailBase: 'rgba(148, 163, 184, 0.34)',
    chipBg: 'rgba(15, 23, 42, 0.90)',
  };
}

function drawAspectCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLVideoElement,
  srcW: number,
  srcH: number,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number
) {
  if (srcW <= 0 || srcH <= 0) return;
  const imgRatio = srcW / srcH;
  const boxRatio = boxW / boxH;
  let drawW = boxW;
  let drawH = boxH;
  let drawX = boxX;
  let drawY = boxY;
  if (imgRatio > boxRatio) {
    drawH = boxH;
    drawW = boxH * imgRatio;
    drawX = boxX - (drawW - boxW) / 2;
  } else {
    drawW = boxW;
    drawH = boxW / imgRatio;
    drawY = boxY - (drawH - boxH) / 2;
  }
  ctx.drawImage(source, drawX, drawY, drawW, drawH);
}

async function preloadSessionMedia(
  session: TrackingSession,
  points: GpsPointRecord[],
  mediaList: MediaRecord[]
): Promise<LoadedSessionMediaItem[]> {
  const sorted = [...mediaList].sort((a, b) => a.timestamp - b.timestamp).slice(0, 80);
  const startMs = session.startTime;
  const endMs = session.endTime ?? Math.max(startMs + 1000, session.lastUpdated);
  const spanMs = Math.max(1000, endMs - startMs);

  const loaded = await Promise.all(
    sorted.map(
      (record) =>
        new Promise<LoadedSessionMediaItem | null>((resolve) => {
          const objectUrl = URL.createObjectURL(record.blob);
          const timeLabel = new Date(record.timestamp).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          });

          const ptsStartMs = points.length > 0 ? points[0].timestamp : startMs;
          const ptsSpanMs =
            points.length > 1 ? Math.max(0, points[points.length - 1].timestamp - ptsStartMs) : 0;

          // Match nearest GPS point index when coordinates exist, else normalize by timestamp
          let norm = Math.max(0.05, Math.min(0.95, (record.timestamp - startMs) / spanMs));
          if (
            points.length > 1 &&
            record.latitude !== null &&
            record.longitude !== null
          ) {
            let bestIdx = 0;
            let bestDist = Infinity;
            for (let i = 0; i < points.length; i++) {
              const dLat = points[i].latitude - record.latitude;
              const dLng = points[i].longitude - record.longitude;
              const d2 = dLat * dLat + dLng * dLng;
              if (d2 < bestDist) {
                bestDist = d2;
                bestIdx = i;
              }
            }
            norm =
              ptsSpanMs > 0
                ? (points[bestIdx].timestamp - ptsStartMs) / ptsSpanMs
                : bestIdx / Math.max(1, points.length - 1);
          }

          if (record.mediaType === 'video') {
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.loop = true;
            video.preload = 'auto';
            const timer = window.setTimeout(() => {
              URL.revokeObjectURL(objectUrl);
              resolve(null);
            }, 6000);
            video.onloadeddata = () => {
              window.clearTimeout(timer);
              resolve({
                record,
                objectUrl,
                video,
                normalizedProgress: norm,
                timeLabel,
              });
            };
            video.onerror = () => {
              window.clearTimeout(timer);
              URL.revokeObjectURL(objectUrl);
              resolve(null);
            };
            video.src = objectUrl;
            video.load();
          } else {
            const img = new Image();
            img.onload = () =>
              resolve({
                record,
                objectUrl,
                img,
                normalizedProgress: norm,
                timeLabel,
              });
            img.onerror = () => {
              URL.revokeObjectURL(objectUrl);
              resolve(null);
            };
            img.src = objectUrl;
          }
        })
    )
  );

  return loaded.filter((m): m is LoadedSessionMediaItem => m !== null);
}

export interface ComputedVideoTiming {
  totalDurationSec: number;
  routeDurationSec: number;
  finaleSec: number;
  routeShare: number;
  effectiveScale: number;
  clampedReason: 'min' | 'max' | null;
}

/**
 * Computes output video duration from trip duration and requested fast-forward scale (default 100x),
 * clamping route playback between 6s and 180s so both short test trips and 2h+ adventures render reliably.
 */
export function computeVideoDurationSec(
  tripDurationSec: number,
  config: Pick<VideoExportConfig, 'pacingMode' | 'timeScale' | 'durationSec' | 'photoHoldSec'>,
  hasMedia: boolean
): ComputedVideoTiming {
  const safeTripSec = Math.max(1, tripDurationSec);
  const finaleSec = hasMedia ? Math.min((config.photoHoldSec ?? 3) + 2, 7) : 2;

  if (config.pacingMode === 'fixed') {
    const totalDurationSec = config.durationSec;
    const routeDurationSec = Math.max(4, totalDurationSec - finaleSec);
    return {
      totalDurationSec,
      routeDurationSec,
      finaleSec: totalDurationSec - routeDurationSec,
      routeShare: Math.max(0.55, routeDurationSec / totalDurationSec),
      effectiveScale: Number((safeTripSec / routeDurationSec).toFixed(1)),
      clampedReason: null,
    };
  }

  const requestedScale = Math.max(1, Math.min(2000, Number(config.timeScale) || 100));
  const rawRouteSec = safeTripSec / requestedScale;
  const routeDurationSec = Math.max(6, Math.min(180, Math.round(rawRouteSec)));
  const totalDurationSec = routeDurationSec + finaleSec;
  const clampedReason: 'min' | 'max' | null =
    rawRouteSec < 6 ? 'min' : rawRouteSec > 180 ? 'max' : null;

  return {
    totalDurationSec,
    routeDurationSec,
    finaleSec,
    routeShare: routeDurationSec / totalDurationSec,
    effectiveScale: Number((safeTripSec / routeDurationSec).toFixed(1)),
    clampedReason,
  };
}

export interface ComputedVideoBitrate {
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  estimatedMb: number;
  constrainedByFloor: boolean;
}

const DEFAULT_VIDEO_BPS = 4_500_000;
const MIN_VIDEO_BPS = 400_000;
const DEFAULT_AUDIO_BPS = 128_000;

/**
 * Evenly downsamples an array while always preserving both the first and last entries.
 */
export function downsampleEvenly<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount || maxCount < 2) return items;
  const result: T[] = [];
  const step = (items.length - 1) / (maxCount - 1);
  for (let i = 0; i < maxCount; i++) {
    result.push(items[Math.round(i * step)]);
  }
  return result;
}

/**
 * Calculates MediaRecorder video/audio bitrates to respect an optional max file size cap (MB).
 */
export function computeTargetVideoBitrate(
  durationSec: number,
  maxFileSizeMb: number | null | undefined,
  hasAudio: boolean
): ComputedVideoBitrate {
  const safeDuration = Math.max(1, durationSec);
  if (!maxFileSizeMb || !Number.isFinite(maxFileSizeMb) || maxFileSizeMb <= 0) {
    const audioBitsPerSecond = hasAudio ? DEFAULT_AUDIO_BPS : 0;
    const estimatedMb = ((DEFAULT_VIDEO_BPS + audioBitsPerSecond) * safeDuration) / (8 * 1024 * 1024);
    return {
      videoBitsPerSecond: DEFAULT_VIDEO_BPS,
      audioBitsPerSecond,
      estimatedMb: Number(estimatedMb.toFixed(1)),
      constrainedByFloor: false,
    };
  }

  // Reserve ~10% headroom for container/VBR overhead so actual output stays under target cap
  const totalBudgetBps = (maxFileSizeMb * 1024 * 1024 * 8 * 0.9) / safeDuration;
  const audioBitsPerSecond = hasAudio
    ? Math.max(64_000, Math.min(DEFAULT_AUDIO_BPS, Math.round(totalBudgetBps * 0.18)))
    : 0;
  const rawVideoBps = Math.floor(totalBudgetBps - audioBitsPerSecond);
  const constrainedByFloor = rawVideoBps < MIN_VIDEO_BPS;
  const videoBitsPerSecond = Math.max(MIN_VIDEO_BPS, Math.min(DEFAULT_VIDEO_BPS, rawVideoBps));
  const estimatedMb = ((videoBitsPerSecond + audioBitsPerSecond) * safeDuration) / (8 * 1024 * 1024);

  return {
    videoBitsPerSecond,
    audioBitsPerSecond,
    estimatedMb: Number(estimatedMb.toFixed(1)),
    constrainedByFloor,
  };
}

function formatChapterTimestamp(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function computeNormalizedMediaProgress(
  record: MediaRecord,
  session: TrackingSession,
  points: GpsPointRecord[]
): number {
  const startMs = session.startTime;
  const endMs = session.endTime ?? Math.max(startMs + 1000, session.lastUpdated);
  const spanMs = Math.max(1000, endMs - startMs);
  const ptsStartMs = points.length > 0 ? points[0].timestamp : startMs;
  const ptsSpanMs =
    points.length > 1 ? Math.max(0, points[points.length - 1].timestamp - ptsStartMs) : 0;

  let norm = Math.max(0.05, Math.min(0.95, (record.timestamp - startMs) / spanMs));
  if (points.length > 1 && record.latitude !== null && record.longitude !== null) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dLat = points[i].latitude - record.latitude;
      const dLng = points[i].longitude - record.longitude;
      const d2 = dLat * dLat + dLng * dLng;
      if (d2 < bestDist) {
        bestDist = d2;
        bestIdx = i;
      }
    }
    norm =
      ptsSpanMs > 0
        ? (points[bestIdx].timestamp - ptsStartMs) / ptsSpanMs
        : bestIdx / Math.max(1, points.length - 1);
  }
  return Math.max(0, Math.min(1, norm));
}

/**
 * Generates ascending YouTube chapter timestamps scaled to the exported video timing.
 */
export function buildYouTubeChapters(
  session: TrackingSession,
  points: GpsPointRecord[],
  mediaList: MediaRecord[],
  config: Pick<VideoExportConfig, 'pacingMode' | 'timeScale' | 'durationSec' | 'photoHoldSec'>
): string {
  const sortedMedia = [...mediaList].sort((a, b) => a.timestamp - b.timestamp).slice(0, 80);
  const timing = computeVideoDurationSec(
    session.totalDurationSec,
    config,
    sortedMedia.length > 0
  );
  const routeSec = timing.routeDurationSec;
  const totalSec = timing.totalDurationSec;
  const lines: Array<{sec: number; label: string}> = [{sec: 0, label: 'Start'}];

  if (sortedMedia.length > 0) {
    const picked = downsampleEvenly(sortedMedia, Math.min(8, sortedMedia.length));
    for (const m of picked) {
      const norm = computeNormalizedMediaProgress(m, session, points);
      const sec = Math.round(norm * routeSec);
      const prevSec = lines[lines.length - 1]?.sec ?? 0;
      if (sec <= prevSec || sec >= routeSec - 1) continue;
      const timeStr = new Date(m.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      const base = m.caption?.trim()
        ? m.caption.trim().slice(0, 36)
        : m.mediaType === 'video'
          ? `Video Clip (${timeStr})`
          : `Photo (${timeStr})`;
      lines.push({sec, label: base});
    }
  } else if (routeSec >= 12) {
    const midSec = Math.round(routeSec / 2);
    if (midSec > 0 && midSec < routeSec - 1) {
      lines.push({sec: midSec, label: 'Mid-Trip Progress'});
    }
  }

  const prevLast = lines[lines.length - 1]?.sec ?? 0;
  if (routeSec > prevLast && routeSec < totalSec) {
    lines.push({
      sec: routeSec,
      label: sortedMedia.length > 0 ? 'Photo & Clip Highlights' : 'Trip Summary',
    });
  }

  return lines.map((l) => `${formatChapterTimestamp(l.sec)} ${l.label}`).join('\n');
}

function sanitizeAngleBrackets(text: string): string {
  return text.replace(/</g, '‹').replace(/>/g, '›');
}

/**
 * Builds a complete, YouTube-ready trip description block including trip date,
 * route, stats, highlights, notes, video chapters, and hashtags.
 */
export function buildTripVideoDescription(
  session: TrackingSession,
  points: GpsPointRecord[],
  mediaList: MediaRecord[],
  config: Pick<VideoExportConfig, 'pacingMode' | 'timeScale' | 'durationSec' | 'photoHoldSec'>,
  speedUnit: SpeedUnit,
  activityLabel?: string
): string {
  const startDate = new Date(session.startTime);
  const dateStr = startDate.toLocaleDateString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  const startTimeStr = startDate.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const endTimeStr = session.endTime
    ? new Date(session.endTime).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';

  const lines: string[] = [];
  lines.push(session.title.trim() || 'Trip Recap');

  const metaParts: string[] = [];
  if (activityLabel?.trim()) metaParts.push(activityLabel.trim());
  metaParts.push(endTimeStr ? `${dateStr} (${startTimeStr} – ${endTimeStr})` : `${dateStr} at ${startTimeStr}`);
  lines.push(metaParts.join(' · '));

  const startAddr = session.startAddress?.trim();
  const endAddr = session.endAddress?.trim();
  if (startAddr && endAddr && startAddr !== endAddr) {
    lines.push(`Route: ${startAddr} -> ${endAddr}`);
  } else if (startAddr || endAddr) {
    lines.push(`Location: ${startAddr || endAddr}`);
  }

  const statLines: string[] = [];
  statLines.push(
    `• Distance: ${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`
  );
  const movingSec =
    typeof session.movingDurationSec === 'number' &&
    session.movingDurationSec > 0 &&
    Math.abs(session.movingDurationSec - session.totalDurationSec) >= 30
      ? ` (Moving: ${formatElapsedClock(session.movingDurationSec)})`
      : '';
  statLines.push(`• Duration: ${formatElapsedClock(session.totalDurationSec)}${movingSec}`);
  const maxSpeedPart =
    session.maximumSpeedMps > 0
      ? ` · Max ${formatSpeed(session.maximumSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`
      : '';
  statLines.push(
    `• Speed: Avg ${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}${maxSpeedPart}`
  );
  if (session.elevationGainM > 0 || session.elevationLossM > 0) {
    statLines.push(
      `• Elevation: +${formatElevation(session.elevationGainM, speedUnit)} / -${formatElevation(session.elevationLossM, speedUnit)}`
    );
  }
  const photoCount = mediaList.filter((m) => m.mediaType !== 'video').length;
  const clipCount = mediaList.filter((m) => m.mediaType === 'video').length;
  if (photoCount > 0 || clipCount > 0) {
    const parts: string[] = [];
    if (photoCount > 0) parts.push(`${photoCount} photo${photoCount === 1 ? '' : 's'}`);
    if (clipCount > 0) parts.push(`${clipCount} video clip${clipCount === 1 ? '' : 's'}`);
    statLines.push(`• Media: ${parts.join(', ')}`);
  }
  if (typeof session.caloriesEst === 'number' && session.caloriesEst > 0) {
    statLines.push(`• Calories: ~${Math.round(session.caloriesEst)} kcal`);
  }
  if (typeof session.avgHeartRateBpm === 'number' && session.avgHeartRateBpm > 0) {
    const maxHr =
      typeof session.maxHeartRateBpm === 'number' && session.maxHeartRateBpm > 0
        ? ` (Max ${Math.round(session.maxHeartRateBpm)} bpm)`
        : '';
    statLines.push(`• Heart Rate: Avg ${Math.round(session.avgHeartRateBpm)} bpm${maxHr}`);
  }

  lines.push('', 'Trip Stats', ...statLines);

  if (session.notes?.trim()) {
    lines.push('', session.notes.trim().slice(0, 1200));
  }

  const chapters = buildYouTubeChapters(session, points, mediaList, config);
  if (chapters) {
    lines.push('', 'Chapters:', chapters);
  }

  const activityTag = activityLabel
    ? activityLabel.replace(/[^A-Za-z0-9]/g, '')
    : '';
  const hashtags = ['#WeekendPulse', '#GPSTrack', activityTag ? `#${activityTag}` : '']
    .filter(Boolean)
    .join(' ');
  lines.push('', `Tracked with Weekend Pulse`, hashtags);

  return sanitizeAngleBrackets(lines.join('\n')).slice(0, 4500);
}

/**
 * Builds a tailored, YouTube-ready description for publishing an original video clip
 * captured or imported during a trip.
 */
export function buildOriginalClipYouTubeDescription(
  session: TrackingSession,
  clip: MediaRecord,
  clipIndex: number,
  totalClips: number,
  speedUnit: SpeedUnit,
  activityLabel?: string
): string {
  const clipDate = new Date(clip.timestamp);
  const dateStr = clipDate.toLocaleDateString([], {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
  const timeStr = clipDate.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  const clipTitle =
    clip.caption?.trim() ||
    `${session.title.trim() || 'Trip'} — Clip ${clipIndex + 1}${totalClips > 1 ? ` of ${totalClips}` : ''}`;

  const lines: string[] = [clipTitle];
  const metaParts: string[] = [];
  if (activityLabel?.trim()) metaParts.push(activityLabel.trim());
  metaParts.push(`Recorded ${dateStr} at ${timeStr}`);
  if (typeof clip.durationSec === 'number' && clip.durationSec > 0) {
    metaParts.push(`Length ${formatElapsedClock(Math.round(clip.durationSec))}`);
  }
  lines.push(metaParts.join(' · '));

  if (
    typeof clip.latitude === 'number' &&
    typeof clip.longitude === 'number' &&
    Number.isFinite(clip.latitude) &&
    Number.isFinite(clip.longitude)
  ) {
    const locPrefix = session.startAddress?.trim()
      ? `${session.startAddress.trim()} · `
      : '';
    lines.push(`Location: ${locPrefix}${clip.latitude.toFixed(5)}, ${clip.longitude.toFixed(5)}`);
  } else if (session.startAddress?.trim()) {
    lines.push(`Location: ${session.startAddress.trim()}`);
  }

  if (clip.caption?.trim()) {
    lines.push('', clip.caption.trim().slice(0, 600));
  }

  const tripStats: string[] = [
    `• Trip: ${session.title.trim() || 'Weekend Pulse Trip'}`,
    `• Distance: ${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
    `• Total Time: ${formatElapsedClock(session.totalDurationSec)}`,
    `• Avg Speed: ${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
  ];
  if (session.elevationGainM > 0 || session.elevationLossM > 0) {
    tripStats.push(
      `• Elevation: +${formatElevation(session.elevationGainM, speedUnit)} / -${formatElevation(session.elevationLossM, speedUnit)}`
    );
  }
  lines.push('', 'Trip Context', ...tripStats);

  if (session.notes?.trim()) {
    lines.push('', session.notes.trim().slice(0, 800));
  }

  const activityTag = activityLabel
    ? activityLabel.replace(/[^A-Za-z0-9]/g, '')
    : '';
  const hashtags = [
    '#WeekendPulse',
    '#GPSTrack',
    '#TripClip',
    activityTag ? `#${activityTag}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  lines.push('', 'Captured with Weekend Pulse', hashtags);

  return sanitizeAngleBrackets(lines.join('\n')).slice(0, 4500);
}

function getRouteGradientColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  // Emerald (#10B981) -> Amber (#F59E0B) -> Rose (#E11D48)
  if (c < 0.5) {
    const u = c * 2;
    const r = Math.round(16 + (245 - 16) * u);
    const g = Math.round(185 + (158 - 185) * u);
    const b = Math.round(129 + (11 - 129) * u);
    return `rgb(${r}, ${g}, ${b})`;
  }
  const u = (c - 0.5) * 2;
  const r = Math.round(245 + (225 - 245) * u);
  const g = Math.round(158 + (29 - 158) * u);
  const b = Math.round(11 + (72 - 11) * u);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Generates an animated trip memory video directly from an IndexedDB TrackingSession,
 * its recorded GPS path, captured/imported photos & video clips, custom aspect ratio
 * (16:9 or 9:16), fast-forward time scale (default 100x), map theme, and optional soundtrack.
 */
export async function generateSessionMemoryVideo(
  session: TrackingSession,
  points: GpsPointRecord[],
  mediaList: MediaRecord[],
  config: VideoExportConfig,
  speedUnit: SpeedUnit,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal
): Promise<GeneratedVideoResult> {
  const isPortrait = config.aspectRatio === '9:16';
  const width = isPortrait ? 720 : 1280;
  const height = isPortrait ? 1280 : 720;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable in this browser.');
  }

  const palette = getThemePalette(config.mapStyle);
  const [loadedMedia, storedFeatures] = await Promise.all([
    preloadSessionMedia(session, points, mediaList),
    loadStoredOfflineMapFeatures().catch(() => []),
  ]);

  if (signal?.aborted) {
    for (const m of loadedMedia) {
      URL.revokeObjectURL(m.objectUrl);
    }
    throw new DOMException('Video generation canceled.', 'AbortError');
  }

  const timing = computeVideoDurationSec(
    session.totalDurationSec,
    config,
    loadedMedia.length > 0
  );
  const durationSec = timing.totalDurationSec;
  const fps = 30;
  const totalFrames = durationSec * fps;
  const routeShare = timing.routeShare;
  const speedBadgeText =
    timing.effectiveScale >= 10
      ? `${Math.round(timing.effectiveScale)}×`
      : `${timing.effectiveScale.toFixed(1)}×`;

  // Prepare normalized map geometry (single dot if < 2 points)
  const rawPts =
    points.length > 0
      ? points
      : session.startCoordinates
        ? [
            {
              id: 'fallback-0',
              trackingId: session.id,
              timestamp: session.startTime,
              latitude: session.startCoordinates.latitude,
              longitude: session.startCoordinates.longitude,
              altitude: session.currentElevationM,
              accuracy: 10,
              altitudeAccuracy: null,
              speed: 0,
              heading: null,
            },
          ]
        : [];

  const lats = rawPts.map((p) => p.latitude);
  const lngs = rawPts.map((p) => p.longitude);
  const minLat = lats.length ? Math.min(...lats) : 37.77;
  const maxLat = lats.length ? Math.max(...lats) : 37.82;
  const minLng = lngs.length ? Math.min(...lngs) : -122.49;
  const maxLng = lngs.length ? Math.max(...lngs) : -122.39;
  const latSpan = Math.max(0.0025, maxLat - minLat);
  const lngSpan = Math.max(0.0025, maxLng - minLng);

  const mapBox = isPortrait
    ? {x: 36, y: 156, w: width - 72, h: 640}
    : {x: 48, y: 136, w: 760, h: 420};

  const elevBox = isPortrait
    ? {x: 36, y: 814, w: width - 72, h: 170}
    : {x: 48, y: 574, w: 760, h: 112};

  const statsBox = isPortrait
    ? {x: 36, y: 1002, w: width - 72, h: 240}
    : {x: 832, y: 136, w: 400, h: 550};

  const projected = rawPts.map((pt) => {
    const padX = 48;
    const padY = 44;
    const nx = (pt.longitude - minLng) / lngSpan;
    const ny = (pt.latitude - minLat) / latSpan;
    return {
      x: mapBox.x + padX + nx * (mapBox.w - padX * 2),
      y: mapBox.y + mapBox.h - padY - ny * (mapBox.h - padY * 2),
      point: pt,
    };
  });

  // Precompute cumulative distance and timestamp span for accurate fast-forward playback
  const cumDistM: number[] = [0];
  for (let i = 1; i < rawPts.length; i++) {
    const p0 = rawPts[i - 1];
    const p1 = rawPts[i];
    const segM = Math.hypot(
      (p1.latitude - p0.latitude) * 111_111,
      (p1.longitude - p0.longitude) * 88_000
    );
    cumDistM.push(cumDistM[i - 1] + segM);
  }
  const totalGeomDistM = cumDistM[cumDistM.length - 1] || 0;
  const firstPtTs = rawPts.length > 0 ? rawPts[0].timestamp : session.startTime;
  const lastPtTs =
    rawPts.length > 1 ? rawPts[rawPts.length - 1].timestamp : session.endTime ?? firstPtTs;
  const ptTimeSpanMs = Math.max(0, lastPtTs - firstPtTs);

  // Elevation profile samples evenly downsampled across the ENTIRE trip (no truncation)
  const altPts = rawPts.filter((p) => p.altitude !== null && Number.isFinite(p.altitude));
  const hasRealElevation = altPts.length >= 2;
  const elevSamples = hasRealElevation ? downsampleEvenly(altPts, 180) : [];
  const minAltM = hasRealElevation ? Math.min(...elevSamples.map((p) => p.altitude as number)) : 0;
  const maxAltM = hasRealElevation
    ? Math.max(...elevSamples.map((p) => p.altitude as number), minAltM + 10)
    : 100;

  // Compute speed bounds across full trip for optional speed-colored route line
  const speedVals = rawPts
    .map((p) => p.speed)
    .filter((s): s is number => s !== null && Number.isFinite(s) && s >= 0);
  const hasRealSpeed = speedVals.length >= 2;
  const minSpeedMps = hasRealSpeed ? Math.min(...speedVals) : 0;
  const maxSpeedMps = hasRealSpeed ? Math.max(...speedVals, minSpeedMps + 0.5) : 1;
  const activeRouteColorMode =
    config.routeColorMode === 'speed' && hasRealSpeed
      ? 'speed'
      : config.routeColorMode === 'elevation' && hasRealElevation
        ? 'elevation'
        : 'accent';

  const getSegmentColor = (idx: number): string => {
    if (activeRouteColorMode === 'speed') {
      const s0 = rawPts[idx]?.speed ?? session.averageSpeedMps;
      const s1 = rawPts[Math.min(rawPts.length - 1, idx + 1)]?.speed ?? s0;
      const avgS = (s0 + s1) / 2;
      return getRouteGradientColor((avgS - minSpeedMps) / Math.max(0.1, maxSpeedMps - minSpeedMps));
    }
    if (activeRouteColorMode === 'elevation') {
      const a0 = rawPts[idx]?.altitude ?? minAltM;
      const a1 = rawPts[Math.min(rawPts.length - 1, idx + 1)]?.altitude ?? a0;
      const avgA = (a0 + a1) / 2;
      return getRouteGradientColor((avgA - minAltM) / Math.max(1, maxAltM - minAltM));
    }
    return palette.accent;
  };

  const clipAudioVideos = config.includeClipAudio
    ? loadedMedia.filter((m) => Boolean(m.video && m.record.audioEnabled !== false))
    : [];

  let clipAudioCtx: AudioContext | null = null;
  let clipAudioTrack: MediaStreamTrack | null = null;
  const clipGainById = new Map<string, GainNode>();
  if (clipAudioVideos.length > 0 && typeof window !== 'undefined') {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (AudioCtx) {
      try {
        clipAudioCtx = new AudioCtx();
        if (clipAudioCtx.state === 'suspended') {
          await clipAudioCtx.resume();
        }
        const dest = clipAudioCtx.createMediaStreamDestination();
        for (const m of clipAudioVideos) {
          if (!m.video) continue;
          try {
            const srcNode = clipAudioCtx.createMediaElementSource(m.video);
            const gain = clipAudioCtx.createGain();
            gain.gain.value = 0;
            srcNode.connect(gain);
            gain.connect(dest);
            m.video.muted = false;
            clipGainById.set(m.record.id, gain);
          } catch {
            m.video.muted = true;
          }
        }
        clipAudioTrack = dest.stream.getAudioTracks()[0] ?? null;
      } catch {
        // Fallback silently if AudioContext cannot bind clip audio
      }
    }
  }

  // Filter stored offline vector trail features to those overlapping the trip bounding box
  const viewPadLat = latSpan * 0.25;
  const viewPadLng = lngSpan * 0.25;
  const nearbyFeatures = storedFeatures.filter((f) =>
    f.coordinates.some(
      ([lng, lat]) =>
        lat >= minLat - viewPadLat &&
        lat <= maxLat + viewPadLat &&
        lng >= minLng - viewPadLng &&
        lng <= maxLng + viewPadLng
    )
  );
  const projectCoord = (lng: number, lat: number) => {
    const padX = 48;
    const padY = 44;
    const nx = (lng - minLng) / lngSpan;
    const ny = (lat - minLat) / latSpan;
    return {
      x: mapBox.x + padX + nx * (mapBox.w - padX * 2),
      y: mapBox.y + mapBox.h - padY - ny * (mapBox.h - padY * 2),
    };
  };

  const clipVolumeTarget = clampVolume(config.clipAudioVolume, 0.85);
  const {audioTrack, cleanup: cleanupAudio} = await setupRecapAudioStream(durationSec, {
    includeSoundtrack: config.includeSoundtrack,
    soundtrackMood: config.soundtrackMood ?? 'warm-ambient',
    musicVolume: config.musicVolume ?? 0.35,
    audioFile: config.audioFile ?? null,
    preferMp4: config.preferMp4,
  });

  const canvasStream = canvas.captureStream(fps);
  let finalAudioTrack: MediaStreamTrack | null = audioTrack ?? clipAudioTrack;
  if (audioTrack && clipAudioTrack && clipAudioCtx) {
    try {
      const mixDest = clipAudioCtx.createMediaStreamDestination();
      const bgSource = clipAudioCtx.createMediaStreamSource(new MediaStream([audioTrack]));
      const bgGain = clipAudioCtx.createGain();
      bgGain.gain.value = 0.65;
      bgSource.connect(bgGain);
      bgGain.connect(mixDest);

      const clipSource = clipAudioCtx.createMediaStreamSource(new MediaStream([clipAudioTrack]));
      clipSource.connect(mixDest);

      finalAudioTrack = mixDest.stream.getAudioTracks()[0] ?? audioTrack;
    } catch {
      finalAudioTrack = audioTrack;
    }
  }
  if (finalAudioTrack) {
    canvasStream.addTrack(finalAudioTrack);
  }

  const mimeType = getSupportedMimeType(Boolean(finalAudioTrack), config.preferMp4);
  const bitrate = computeTargetVideoBitrate(
    durationSec,
    config.maxFileSizeMb,
    Boolean(finalAudioTrack)
  );
  const recorderOptions: MediaRecorderOptions = {
    ...(mimeType ? {mimeType} : {}),
    videoBitsPerSecond: bitrate.videoBitsPerSecond,
    ...(finalAudioTrack && bitrate.audioBitsPerSecond > 0
      ? {audioBitsPerSecond: bitrate.audioBitsPerSecond}
      : {}),
  };
  const recorder = new MediaRecorder(canvasStream, recorderOptions);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      chunks.push(e.data);
    }
  };

  const stopPromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      resolve(
        new Blob(chunks, {
          type: recorder.mimeType || mimeType || 'video/webm',
        })
      );
    };
  });

  // Start playback for any preloaded video clips so frames advance smoothly
  for (const m of loadedMedia) {
    if (m.video) {
      try {
        m.video.currentTime = 0;
        await m.video.play();
      } catch {
        // Browsers allow drawing muted offscreen video even if autoplay promise rejects
      }
    }
  }

  const dateLabel = new Date(session.startTime).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  recorder.start(250);
  const frameIntervalMs = 1000 / fps;
  const renderStartPerf = performance.now();
  let lastActiveVideoId: string | null = null;

  try {
    for (let frame = 0; frame <= totalFrames; frame++) {
      if (signal?.aborted) {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
        await stopPromise;
        throw new DOMException('Video generation canceled.', 'AbortError');
      }
      const globalProgress = frame / totalFrames;
      const routeProgress = Math.min(1, globalProgress / routeShare);

      // Compute exact GPS segment index and fraction by elapsed timestamp when available
      let segIdx = 0;
      let segFrac = 0;
      if (projected.length >= 2) {
        if (ptTimeSpanMs > 0) {
          const targetTs = firstPtTs + routeProgress * ptTimeSpanMs;
          let lo = 0;
          let hi = rawPts.length - 1;
          while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (rawPts[mid].timestamp <= targetTs) lo = mid;
            else hi = mid;
          }
          segIdx = lo;
          const dt = Math.max(1, rawPts[lo + 1].timestamp - rawPts[lo].timestamp);
          segFrac = Math.max(0, Math.min(1, (targetTs - rawPts[lo].timestamp) / dt));
        } else {
          const exactFloat = routeProgress * (projected.length - 1);
          segIdx = Math.min(projected.length - 2, Math.floor(exactFloat));
          segFrac = exactFloat - segIdx;
        }
      }

      // Draw Background & subtle grid
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = palette.grid;
      ctx.lineWidth = 1;
      for (let gx = 0; gx < width; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
        ctx.stroke();
      }
      for (let gy = 0; gy < height; gy += 48) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      // Header Overlay
      if (config.showDateTitleOverlay) {
        ctx.fillStyle = palette.accent;
        ctx.font = '700 16px sans-serif';
        ctx.fillText(
          `WEEKEND PULSE  ·  ${dateLabel.toUpperCase()}  ·  ${speedBadgeText} SPEED`,
          mapBox.x,
          54
        );

        ctx.fillStyle = palette.textPrimary;
        ctx.font = isPortrait ? '700 32px sans-serif' : '700 36px sans-serif';
        ctx.fillText(session.title.slice(0, isPortrait ? 30 : 46), mapBox.x, 98);
      } else {
        ctx.fillStyle = palette.textMuted;
        ctx.font = '600 15px monospace';
        ctx.fillText(`WEEKEND PULSE · ${speedBadgeText} FAST-FORWARD`, mapBox.x, 62);
      }

      // Map Card
      ctx.fillStyle = palette.card;
      ctx.strokeStyle = palette.cardBorder;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(mapBox.x, mapBox.y, mapBox.w, mapBox.h, 18);
      ctx.fill();
      ctx.stroke();

      // Draw cached offline vector trail / shoreline / road backdrop clipped to mapCard
      if (nearbyFeatures.length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(mapBox.x + 2, mapBox.y + 2, mapBox.w - 4, mapBox.h - 4, 16);
        ctx.clip();
        for (const feat of nearbyFeatures) {
          if (feat.coordinates.length < 2) continue;
          ctx.strokeStyle =
            feat.kind === 'water'
              ? config.mapStyle === 'light-trail'
                ? 'rgba(56, 189, 248, 0.35)'
                : 'rgba(56, 189, 248, 0.25)'
              : feat.kind === 'road'
                ? config.mapStyle === 'light-trail'
                  ? 'rgba(100, 116, 139, 0.32)'
                  : 'rgba(148, 163, 184, 0.26)'
                : feat.kind === 'trail'
                  ? config.mapStyle === 'light-trail'
                    ? 'rgba(16, 185, 129, 0.35)'
                    : 'rgba(52, 211, 153, 0.25)'
                  : 'rgba(148, 163, 184, 0.22)';
          ctx.lineWidth = feat.kind === 'water' ? 4 : feat.kind === 'road' ? 2.5 : 1.75;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          feat.coordinates.forEach(([lng, lat], ci) => {
            const p = projectCoord(lng, lat);
            if (ci === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          });
          ctx.stroke();
        }
        ctx.restore();
      }

      if (projected.length >= 2) {
        // Unlit base trail
        ctx.strokeStyle = palette.trailBase;
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        projected.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();

        // Active trail up to timestamp-interpolated position (flat accent or speed/elevation gradient)
        let headX = projected[segIdx].x;
        let headY = projected[segIdx].y;
        if (segIdx < projected.length - 1) {
          const next = projected[segIdx + 1];
          headX = headX + (next.x - headX) * segFrac;
          headY = headY + (next.y - headY) * segFrac;
        }

        if (activeRouteColorMode === 'accent') {
          ctx.strokeStyle = palette.accent;
          ctx.lineWidth = 6;
          ctx.beginPath();
          for (let i = 0; i <= segIdx; i++) {
            if (i === 0) ctx.moveTo(projected[i].x, projected[i].y);
            else ctx.lineTo(projected[i].x, projected[i].y);
          }
          if (segIdx < projected.length - 1) {
            ctx.lineTo(headX, headY);
          }
          ctx.stroke();
        } else {
          ctx.lineWidth = 6;
          ctx.lineCap = 'round';
          for (let i = 0; i < segIdx; i++) {
            ctx.strokeStyle = getSegmentColor(i);
            ctx.beginPath();
            ctx.moveTo(projected[i].x, projected[i].y);
            ctx.lineTo(projected[i + 1].x, projected[i + 1].y);
            ctx.stroke();
          }
          if (segIdx < projected.length - 1) {
            ctx.strokeStyle = getSegmentColor(segIdx);
            ctx.beginPath();
            ctx.moveTo(projected[segIdx].x, projected[segIdx].y);
            ctx.lineTo(headX, headY);
            ctx.stroke();
          }

          // Subtle gradient legend chip inside top-left of mapBox
          const lx = mapBox.x + 16;
          const ly = mapBox.y + 16;
          const lw = 148;
          const lh = 26;
          ctx.fillStyle = palette.chipBg;
          ctx.beginPath();
          ctx.roundRect(lx, ly, lw, lh, 8);
          ctx.fill();
          ctx.fillStyle = '#F8FAFC';
          ctx.font = '600 10px monospace';
          ctx.fillText(activeRouteColorMode === 'speed' ? 'SLOW' : 'LOW', lx + 9, ly + 17);
          const grad = ctx.createLinearGradient(lx + 42, 0, lx + lw - 42, 0);
          grad.addColorStop(0, '#10B981');
          grad.addColorStop(0.5, '#F59E0B');
          grad.addColorStop(1, '#E11D48');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.roundRect(lx + 42, ly + 10, lw - 84, 6, 3);
          ctx.fill();
          ctx.fillStyle = '#F8FAFC';
          ctx.fillText(activeRouteColorMode === 'speed' ? 'FAST' : 'PEAK', lx + lw - 35, ly + 17);
        }

        // Start & Current Head Markers
        ctx.fillStyle = '#10B981';
        ctx.beginPath();
        ctx.arc(projected[0].x, projected[0].y, 7, 0, Math.PI * 2);
        ctx.fill();

        const headColor = activeRouteColorMode === 'accent' ? palette.accent : getSegmentColor(segIdx);
        ctx.fillStyle = palette.accentSoft;
        ctx.beginPath();
        ctx.arc(headX, headY, 17, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(headX, headY, 7, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = headColor;
        ctx.beginPath();
        ctx.arc(headX, headY, 4, 0, Math.PI * 2);
        ctx.fill();
      } else if (projected.length === 1) {
        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(projected[0].x, projected[0].y, 9, 0, Math.PI * 2);
        ctx.fill();
      }

      // Media Pins on Map
      for (const m of loadedMedia) {
        let pinPt = projected[0];
        if (projected.length > 1) {
          if (ptTimeSpanMs > 0) {
            const targetTs = firstPtTs + m.normalizedProgress * ptTimeSpanMs;
            let bestI = 0;
            let bestDt = Infinity;
            for (let i = 0; i < rawPts.length; i++) {
              const dt = Math.abs(rawPts[i].timestamp - targetTs);
              if (dt < bestDt) {
                bestDt = dt;
                bestI = i;
              }
            }
            pinPt = projected[bestI];
          } else {
            const pinIdx = Math.min(
              Math.max(0, projected.length - 1),
              Math.round(m.normalizedProgress * Math.max(0, projected.length - 1))
            );
            pinPt = projected[pinIdx];
          }
        }
        if (!pinPt) continue;
        const reached = routeProgress >= m.normalizedProgress - 0.02;
        ctx.fillStyle = reached
          ? m.record.mediaType === 'video'
            ? '#E11D48'
            : '#38BDF8'
          : 'rgba(148,163,184,0.45)';
        ctx.beginPath();
        ctx.arc(pinPt.x, pinPt.y, reached ? 6 : 4, 0, Math.PI * 2);
        ctx.fill();
      }

      // Picture-in-Picture / Synchronized Media Selection
      let activeMedia: LoadedSessionMediaItem | null = null;
      const inFinale = globalProgress >= routeShare;
      let finaleFade = 1;
      if (loadedMedia.length > 0) {
        if (!inFinale) {
          // Pick the CLOSEST media item within a window scaled to media density
          // so clustered photos/clips taken near the same overlook all get shown.
          const halfWindow =
            loadedMedia.length > 1
              ? Math.max(0.025, Math.min(0.11, 0.48 / loadedMedia.length))
              : 0.14;
          let bestDist = Infinity;
          for (const m of loadedMedia) {
            const dist = Math.abs(routeProgress - m.normalizedProgress);
            if (dist <= halfWindow && dist < bestDist) {
              bestDist = dist;
              activeMedia = m;
            }
          }
        } else {
          // Full-frame finale slideshow of selected photos & video clips
          const finaleFrac = Math.min(
            0.9999,
            (globalProgress - routeShare) / Math.max(0.01, 1 - routeShare)
          );
          const idx = Math.min(
            loadedMedia.length - 1,
            Math.floor(finaleFrac * loadedMedia.length)
          );
          activeMedia = loadedMedia[idx];
          const slideLocal = finaleFrac * loadedMedia.length - idx;
          const entryFade = Math.min(1, finaleFrac * loadedMedia.length * 4);
          finaleFade = Math.min(1, entryFade, slideLocal < 0.08 ? slideLocal / 0.08 + 0.35 : 1);
        }
      }

      // Smoothly cross-fade clip audio to whichever video clip is currently visible
      if (clipGainById.size > 0 && clipAudioCtx) {
        const activeId = activeMedia?.record.mediaType === 'video' ? activeMedia.record.id : null;
        for (const [id, gainNode] of clipGainById.entries()) {
          const target = id === activeId ? clipVolumeTarget : 0;
          if (Math.abs(gainNode.gain.value - target) > 0.01) {
            gainNode.gain.setTargetAtTime(target, clipAudioCtx.currentTime, 0.08);
          }
        }
      }

      if (activeMedia) {
        if (activeMedia.video && lastActiveVideoId !== activeMedia.record.id) {
          lastActiveVideoId = activeMedia.record.id;
          if (activeMedia.video.paused) {
            void activeMedia.video.play().catch(() => {});
          }
        }

        if (inFinale) {
          // Full-frame outro showcase over the canvas
          const finaleAlpha = Math.max(0, Math.min(1, (globalProgress - routeShare) / Math.max(0.01, 1 - routeShare) * 5));
          ctx.save();
          ctx.globalAlpha = finaleAlpha;
          ctx.fillStyle = palette.bg;
          ctx.fillRect(0, 0, width, height);

          ctx.strokeStyle = palette.grid;
          ctx.lineWidth = 1;
          for (let gx = 0; gx < width; gx += 48) {
            ctx.beginPath();
            ctx.moveTo(gx, 0);
            ctx.lineTo(gx, height);
            ctx.stroke();
          }

          const padX = isPortrait ? 36 : 56;
          const headerY = 58;
          ctx.fillStyle = palette.accent;
          ctx.font = '700 15px sans-serif';
          ctx.fillText(
            `WEEKEND PULSE  ·  HIGHLIGHTS  ·  ${dateLabel.toUpperCase()}`,
            padX,
            headerY
          );
          ctx.fillStyle = palette.textPrimary;
          ctx.font = isPortrait ? '700 28px sans-serif' : '700 32px sans-serif';
          ctx.fillText(session.title.slice(0, isPortrait ? 30 : 48), padX, headerY + 38);

          const mediaBoxX = padX;
          const mediaBoxY = headerY + 58;
          const mediaBoxW = width - padX * 2;
          const footerH = 68;
          const mediaBoxH = height - mediaBoxY - footerH - 36;

          ctx.globalAlpha = finaleAlpha * finaleFade;
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(mediaBoxX, mediaBoxY, mediaBoxW, mediaBoxH, 20);
          ctx.clip();

          ctx.fillStyle = '#0F172A';
          ctx.fillRect(mediaBoxX, mediaBoxY, mediaBoxW, mediaBoxH);

          if (activeMedia.img) {
            drawAspectCover(
              ctx,
              activeMedia.img,
              activeMedia.img.naturalWidth || 1280,
              activeMedia.img.naturalHeight || 720,
              mediaBoxX,
              mediaBoxY,
              mediaBoxW,
              mediaBoxH
            );
          } else if (activeMedia.video && activeMedia.video.readyState >= 2) {
            drawAspectCover(
              ctx,
              activeMedia.video,
              activeMedia.video.videoWidth || 1280,
              activeMedia.video.videoHeight || 720,
              mediaBoxX,
              mediaBoxY,
              mediaBoxW,
              mediaBoxH
            );
          }

          // Bottom caption scrim for crisp readability
          const scrimGrad = ctx.createLinearGradient(0, mediaBoxY + mediaBoxH - 96, 0, mediaBoxY + mediaBoxH);
          scrimGrad.addColorStop(0, 'rgba(15, 23, 42, 0)');
          scrimGrad.addColorStop(1, 'rgba(15, 23, 42, 0.85)');
          ctx.fillStyle = scrimGrad;
          ctx.fillRect(mediaBoxX, mediaBoxY + mediaBoxH - 96, mediaBoxW, 96);

          const slideIdx = Math.max(0, loadedMedia.indexOf(activeMedia));
          ctx.fillStyle = '#F8FAFC';
          ctx.font = '600 15px monospace';
          const captionTitle = activeMedia.record.caption?.trim()
            ? activeMedia.record.caption.trim().slice(0, 60)
            : activeMedia.record.mediaType === 'video'
              ? 'Recorded Video Clip'
              : 'Trip Photo';
          ctx.fillText(
            `${slideIdx + 1}/${loadedMedia.length}  ·  ${activeMedia.timeLabel}  ·  ${captionTitle}`,
            mediaBoxX + 24,
            mediaBoxY + mediaBoxH - 24
          );
          ctx.restore();

          ctx.strokeStyle = palette.accent;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.roundRect(mediaBoxX, mediaBoxY, mediaBoxW, mediaBoxH, 20);
          ctx.stroke();

          // Finale summary footer strip
          ctx.globalAlpha = finaleAlpha;
          const fy = height - footerH - 20;
          ctx.fillStyle = palette.card;
          ctx.strokeStyle = palette.cardBorder;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.roundRect(padX, fy, mediaBoxW, footerH, 14);
          ctx.fill();
          ctx.stroke();

          const summaryLine = [
            `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
            formatElapsedClock(session.totalDurationSec),
            `Avg ${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
            hasRealElevation || session.elevationGainM > 0
              ? `+${formatElevation(session.elevationGainM, speedUnit)}`
              : 'Elev N/A',
            `${loadedMedia.length} moment${loadedMedia.length === 1 ? '' : 's'}`,
          ].join('   ·   ');
          ctx.fillStyle = palette.textPrimary;
          ctx.font = isPortrait ? '600 14px monospace' : '600 18px monospace';
          ctx.fillText(summaryLine.slice(0, isPortrait ? 48 : 84), padX + 24, fy + Math.round(footerH / 2) + 6);
          ctx.restore();

          // Skip drawing the background map stats/elev cards underneath the full-frame outro
          if (frame % 5 === 0) {
            onProgress?.(Math.min(99, Math.round((frame / totalFrames) * 100)));
          }
          const nextFrameAt = renderStartPerf + (frame + 1) * frameIntervalMs;
          const delayMs = Math.max(0, nextFrameAt - performance.now());
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }

        const pipW = isPortrait ? 310 : 320;
        const pipH = isPortrait ? 230 : 210;
        const pipX = mapBox.x + mapBox.w - pipW - 20;
        const pipY = mapBox.y + 20;

        ctx.save();
        ctx.beginPath();
        ctx.roundRect(pipX, pipY, pipW, pipH, 14);
        ctx.clip();

        if (activeMedia.img) {
          drawAspectCover(
            ctx,
            activeMedia.img,
            activeMedia.img.naturalWidth || 640,
            activeMedia.img.naturalHeight || 480,
            pipX,
            pipY,
            pipW,
            pipH
          );
        } else if (activeMedia.video && activeMedia.video.readyState >= 2) {
          drawAspectCover(
            ctx,
            activeMedia.video,
            activeMedia.video.videoWidth || 640,
            activeMedia.video.videoHeight || 480,
            pipX,
            pipY,
            pipW,
            pipH
          );
        } else {
          ctx.fillStyle = palette.bg;
          ctx.fillRect(pipX, pipY, pipW, pipH);
        }

        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.fillRect(pipX, pipY + pipH - 38, pipW, 38);
        ctx.fillStyle = '#F8FAFC';
        ctx.font = '600 13px monospace';
        const pipLabel = activeMedia.record.caption?.trim()
          ? `${activeMedia.timeLabel} · ${activeMedia.record.caption.trim().slice(0, 22)}`
          : `${activeMedia.record.mediaType === 'video' ? 'CLIP' : 'PHOTO'} · ${activeMedia.timeLabel}`;
        ctx.fillText(pipLabel, pipX + 12, pipY + pipH - 14);
        ctx.restore();

        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(pipX, pipY, pipW, pipH, 14);
        ctx.stroke();
      }

      // Elevation Profile Card
      ctx.fillStyle = palette.card;
      ctx.strokeStyle = palette.cardBorder;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(elevBox.x, elevBox.y, elevBox.w, elevBox.h, 16);
      ctx.fill();
      ctx.stroke();

      if (hasRealElevation && elevSamples.length >= 2) {
        const elevStartTs = elevSamples[0].timestamp;
        const elevSpanMs = Math.max(0, elevSamples[elevSamples.length - 1].timestamp - elevStartTs);
        const getXY = (i: number) => {
          const timeFrac =
            elevSpanMs > 0
              ? (elevSamples[i].timestamp - elevStartTs) / elevSpanMs
              : i / Math.max(1, elevSamples.length - 1);
          const px = elevBox.x + 20 + timeFrac * (elevBox.w - 40);
          const normY = ((elevSamples[i].altitude as number) - minAltM) / (maxAltM - minAltM);
          const py = elevBox.y + elevBox.h - 22 - normY * (elevBox.h - 48);
          return {x: px, y: py};
        };

        // Determine synced elevation cursor position matching routeProgress / active timestamp
        const targetElevTs =
          ptTimeSpanMs > 0 ? firstPtTs + routeProgress * ptTimeSpanMs : elevStartTs;
        let curElevIdx = 0;
        let curElevFrac = 0;
        if (elevSpanMs > 0) {
          let lo = 0;
          let hi = elevSamples.length - 1;
          while (lo < hi - 1) {
            const mid = (lo + hi) >> 1;
            if (elevSamples[mid].timestamp <= targetElevTs) lo = mid;
            else hi = mid;
          }
          curElevIdx = lo;
          const dt = Math.max(1, elevSamples[lo + 1].timestamp - elevSamples[lo].timestamp);
          curElevFrac = Math.max(0, Math.min(1, (targetElevTs - elevSamples[lo].timestamp) / dt));
        } else {
          const fl = routeProgress * (elevSamples.length - 1);
          curElevIdx = Math.min(elevSamples.length - 2, Math.floor(fl));
          curElevFrac = fl - curElevIdx;
        }
        const curP0 = getXY(curElevIdx);
        const curP1 = getXY(Math.min(elevSamples.length - 1, curElevIdx + 1));
        const cursorX = curP0.x + (curP1.x - curP0.x) * curElevFrac;
        const cursorY = curP0.y + (curP1.y - curP0.y) * curElevFrac;
        const curAltM =
          (elevSamples[curElevIdx].altitude as number) +
          ((elevSamples[Math.min(elevSamples.length - 1, curElevIdx + 1)].altitude as number) -
            (elevSamples[curElevIdx].altitude as number)) *
            curElevFrac;

        // Subtle base fill & unlit curve across full trip
        ctx.fillStyle = palette.accentSoft;
        ctx.beginPath();
        const f0 = getXY(0);
        ctx.moveTo(f0.x, elevBox.y + elevBox.h - 22);
        for (let i = 0; i < elevSamples.length; i++) {
          const p = getXY(i);
          ctx.lineTo(p.x, p.y);
        }
        const fEnd = getXY(elevSamples.length - 1);
        ctx.lineTo(fEnd.x, elevBox.y + elevBox.h - 22);
        ctx.closePath();
        ctx.fill();

        ctx.strokeStyle = palette.trailBase;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < elevSamples.length; i++) {
          const p = getXY(i);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();

        // Active glowing curve up to synced cursor
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 2.75;
        ctx.beginPath();
        for (let i = 0; i <= curElevIdx; i++) {
          const p = getXY(i);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.lineTo(cursorX, cursorY);
        ctx.stroke();

        // Vertical guide line + synced marker dot
        ctx.strokeStyle = palette.accentSoft;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cursorX, elevBox.y + 30);
        ctx.lineTo(cursorX, elevBox.y + elevBox.h - 20);
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = palette.accent;
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, 3, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.textMuted;
        ctx.font = '600 13px monospace';
        ctx.fillText(
          `ELEVATION GAIN +${formatElevation(session.elevationGainM, speedUnit)}  ·  NOW ${formatElevation(
            curAltM,
            speedUnit
          )}`,
          elevBox.x + 20,
          elevBox.y + 24
        );
      } else {
        ctx.fillStyle = palette.textMuted;
        ctx.font = '600 14px sans-serif';
        ctx.fillText(
          'Elevation unavailable for this session',
          elevBox.x + 24,
          elevBox.y + Math.round(elevBox.h / 2) + 5
        );
      }

      // Stats Card
      if (config.showStatsOverlay) {
        ctx.fillStyle = palette.card;
        ctx.strokeStyle = palette.cardBorder;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(statsBox.x, statsBox.y, statsBox.w, statsBox.h, 18);
        ctx.fill();
        ctx.stroke();

        let liveDistM = session.totalDistanceM * routeProgress;
        if (projected.length >= 2 && totalGeomDistM > 0) {
          const curGeomM =
            cumDistM[segIdx] +
            ((cumDistM[segIdx + 1] ?? cumDistM[segIdx]) - cumDistM[segIdx]) * segFrac;
          liveDistM = session.totalDistanceM * Math.min(1, curGeomM / totalGeomDistM);
        }
        const liveElapsedSec = Math.round(session.totalDurationSec * routeProgress);
        const curPtIdx = segIdx;
        const liveSpeedMps =
          rawPts[curPtIdx]?.speed !== null && rawPts[curPtIdx]?.speed !== undefined
            ? (rawPts[curPtIdx].speed as number)
            : session.averageSpeedMps;

        const distUnit = distanceUnitLabel(speedUnit);
        const speedUnitText = speedUnitLabel(speedUnit);
        const stats: Array<[string, string]> = [
          ['DISTANCE', `${formatDistance(liveDistM, speedUnit)} ${distUnit}`],
          ['TRIP TIME', `${formatElapsedClock(liveElapsedSec)} (${speedBadgeText})`],
          [
            'SPEED / AVG',
            `${formatSpeed(liveSpeedMps, speedUnit)} ${speedUnitText} · Avg ${formatSpeed(
              session.averageSpeedMps,
              speedUnit
            )}`,
          ],
          [
            'ELEVATION GAIN',
            hasRealElevation || session.elevationGainM > 0
              ? `+${formatElevation(session.elevationGainM, speedUnit)}`
              : 'Unavailable',
          ],
        ];

        if (isPortrait) {
          // 2x2 Grid
          const colW = (statsBox.w - 48) / 2;
          stats.forEach(([label, val], idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const sx = statsBox.x + 24 + col * (colW + 12);
            const sy = statsBox.y + 44 + row * 105;
            ctx.fillStyle = palette.textMuted;
            ctx.font = '600 13px sans-serif';
            ctx.fillText(label, sx, sy);
            ctx.fillStyle = palette.textPrimary;
            ctx.font = val.length > 14 ? '700 20px monospace' : '700 24px monospace';
            ctx.fillText(val, sx, sy + 36);
          });
        } else {
          stats.forEach(([label, val], idx) => {
            const sy = statsBox.y + 56 + idx * 124;
            ctx.fillStyle = palette.textMuted;
            ctx.font = '600 14px sans-serif';
            ctx.fillText(label, statsBox.x + 28, sy);
            ctx.fillStyle = palette.textPrimary;
            ctx.font = val.length > 15 ? '700 22px monospace' : '700 28px monospace';
            ctx.fillText(val, statsBox.x + 28, sy + 42);
          });
        }
      }

      if (frame % 5 === 0) {
        onProgress?.(Math.min(99, Math.round((frame / totalFrames) * 100)));
      }
      const nextFrameAt = renderStartPerf + (frame + 1) * frameIntervalMs;
      const delayMs = Math.max(0, nextFrameAt - performance.now());
      await new Promise((r) => setTimeout(r, delayMs));
    }

    recorder.stop();
    const blob = await stopPromise;
    onProgress?.(100);
    const outMime = blob.type || mimeType || 'video/webm';
    return {
      blob,
      mimeType: outMime,
      durationSec,
      hasAudio: Boolean(finalAudioTrack),
      isMp4: outMime.toLowerCase().includes('mp4'),
    };
  } finally {
    cleanupAudio();
    if (clipAudioCtx) {
      void clipAudioCtx.close().catch(() => {});
    }
    for (const m of loadedMedia) {
      if (m.video) {
        try {
          m.video.pause();
          m.video.removeAttribute('src');
          m.video.load();
        } catch {
          // ignore
        }
      }
      URL.revokeObjectURL(m.objectUrl);
    }
  }
}


