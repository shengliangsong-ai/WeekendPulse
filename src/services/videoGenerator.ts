import {
  distanceUnitLabel,
  formatDistance,
  formatElevation,
  formatElapsedClock,
  formatSpeed,
  speedUnitLabel,
} from './gpsFilter';
import {loadStoredOfflineMapFeatures} from './offlineMapPackService';
import type {EventPhoto,RideEvent} from '../types/cycling';
import type {
  GpsPointRecord,
  MediaRecord,
  SpeedUnit,
  TrackingSession,
  VideoExportConfig,
} from '../types/tracking';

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
  preferMp4?: boolean;
}

interface LoadedRecapPhoto {
  index: number;
  img: HTMLImageElement;
  caption?: string;
  tagLabel: string;
  coordsLabel?: string;
  lat?: number;
  lng?: number;
  pathIdx?: number;
}

async function preloadSafeEventPhotos(photos?: EventPhoto[]): Promise<LoadedRecapPhoto[]> {
  if (!photos || photos.length === 0) return [];
  const validPhotos = photos.filter(
    (p) => typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')
  );
  // Put Meet Point group photos first, followed by en-route GPS photos (up to 16 total)
  const ordered = [
    ...validPhotos.filter((p) => p.meetPointId || p.photoType === 'meetpoint'),
    ...validPhotos.filter((p) => !p.meetPointId && p.photoType !== 'meetpoint'),
  ].slice(0, 16);

  const results = await Promise.all(
    ordered.map(
      (p, idx) =>
        new Promise<LoadedRecapPhoto | null>((resolve) => {
          const img = new Image();
          img.onload = () =>
            resolve({
              index: idx + 1,
              img,
              caption: p.caption,
              tagLabel: p.meetPointName
                ? `Meet Point: ${p.meetPointName}`
                : p.gpsSource === 'exif-gps'
                  ? 'EXIF GPS Mark'
                  : 'En-Route GPS Shot',
              coordsLabel:
                typeof p.lat === 'number' && typeof p.lng === 'number'
                  ? `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`
                  : undefined,
              ...(typeof p.lat === 'number' && typeof p.lng === 'number'
                ? {lat: p.lat, lng: p.lng}
                : {}),
            });
          img.onerror = () => resolve(null);
          img.src = p.dataUrl;
        })
    )
  );
  return results.filter((item): item is LoadedRecapPhoto => item !== null);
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

async function setupRecapAudioStream(
  durationSec: number,
  options?: RecapVideoOptions
): Promise<{
  audioTrack: MediaStreamTrack | null;
  cleanup: () => void;
}> {
  if (options?.includeSoundtrack === false && !options?.audioFile) {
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
  const scheduledOscs: OscillatorNode[] = [];

  try {
    audioCtx = new AudioCtx();
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    const dest = audioCtx.createMediaStreamDestination();
    const masterGain = audioCtx.createGain();
    masterGain.gain.setValueAtTime(0.001, audioCtx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(0.32, audioCtx.currentTime + 0.6);
    masterGain.gain.setValueAtTime(0.32, Math.max(audioCtx.currentTime + 0.8, audioCtx.currentTime + durationSec - 0.8));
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
      // Built-in warm cycling ambient chord pulse progression (Cmaj7 -> Am9 -> Fmaj7 -> G6)
      const chords = [
        [261.63, 329.63, 392.0, 493.88],
        [220.0, 261.63, 329.63, 493.88],
        [174.61, 261.63, 329.63, 440.0],
        [196.0, 293.66, 392.0, 493.88],
      ];
      const barSec = 2.0;
      const startTime = audioCtx.currentTime;
      const barsCount = Math.ceil((durationSec + 1) / barSec);

      for (let bar = 0; bar < barsCount; bar++) {
        const chord = chords[bar % chords.length];
        const barStart = startTime + bar * barSec;
        chord.forEach((freq, noteIdx) => {
          const osc = audioCtx!.createOscillator();
          const noteGain = audioCtx!.createGain();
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

export async function generateEventRecapVideo(
  event: RideEvent,
  onProgress?: (pct: number) => void,
  options?: RecapVideoOptions
): Promise<GeneratedVideoResult> {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize video rendering canvas.');
  }

  const loadedPhotos = await preloadSafeEventPhotos(event.photos);
  const photoSlides: LoadedRecapPhoto[][] = [];
  for (let i = 0; i < loadedPhotos.length; i += 4) {
    photoSlides.push(loadedPhotos.slice(i, i + 4));
  }
  const hasPhotoFinale = photoSlides.length > 0;
  const fps = 30;
  const routeSeconds = hasPhotoFinale ? 7 : 8;
  const secondsPerPhotoSlide = 2;
  const durationSec = routeSeconds + photoSlides.length * secondsPerPhotoSlide;
  const routeFrames = routeSeconds * fps;
  const totalFrames = durationSec * fps;

  const {audioTrack, cleanup: cleanupAudio} = await setupRecapAudioStream(
    durationSec,
    options
  );
  const hasAudio = audioTrack !== null;
  const mimeType = getSupportedMimeType(hasAudio, options?.preferMp4 ?? true);

  const canvasStream = canvas.captureStream(fps);
  const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  if (audioTrack) tracks.push(audioTrack);
  const combinedStream = new MediaStream(tracks);

  const recorder = mimeType
    ? new MediaRecorder(combinedStream, {
        mimeType,
        videoBitsPerSecond: 3_200_000,
        ...(hasAudio ? {audioBitsPerSecond: 128_000} : {}),
      })
    : new MediaRecorder(combinedStream, {videoBitsPerSecond: 3_200_000});

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      chunks.push(e.data);
    }
  };

  // Normalize path points into map canvas box
  const path =
    event.path.length >= 2
      ? event.path
      : [
          {lat: 37.8591, lng: -122.4853},
          {lat: 37.8266, lng: -122.4995},
          {lat: 37.8591, lng: -122.4853},
        ];

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of path) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);
  }
  const latSpan = Math.max(0.01, maxLat - minLat);
  const lngSpan = Math.max(0.01, maxLng - minLng);

  const mapBox = {x: 68, y: 158, w: 690, h: 325};
  const projectPt = (p: {lat: number; lng: number}) => {
    const nx = (p.lng - minLng) / lngSpan;
    const ny = 1 - (p.lat - minLat) / latSpan;
    return {
      x: mapBox.x + 36 + nx * (mapBox.w - 72),
      y: mapBox.y + 32 + ny * (mapBox.h - 64),
    };
  };
  const projected = path.map(projectPt);

  // Elevation profile samples
  const profile =
    event.elevationProfile.length >= 2
      ? event.elevationProfile
      : [
          {distanceMi: 0, elevationFt: 40, lat: path[0].lat, lng: path[0].lng},
          {
            distanceMi: event.distanceMi,
            elevationFt: 40,
            lat: path[path.length - 1].lat,
            lng: path[path.length - 1].lng,
          },
        ];
  const minElev = Math.min(...profile.map((s) => s.elevationFt));
  const maxElev = Math.max(...profile.map((s) => s.elevationFt), minElev + 100);
  const elevBox = {x: 68, y: 508, w: 690, h: 152};

  const hours = Math.floor(event.durationMin / 60);
  const mins = event.durationMin % 60;

  const drawFrame = (progress: number) => {
    // Background
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 1280, 720);

    // Subtle grid texture
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let gx = 0; gx < 1280; gx += 64) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, 720);
      ctx.stroke();
    }
    for (let gy = 0; gy < 720; gy += 64) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(1280, gy);
      ctx.stroke();
    }

    // Header
    const sportLabel = (event.activityType ?? 'Cycling').toUpperCase();
    ctx.fillStyle = '#F59E0B';
    ctx.font = '600 18px sans-serif';
    ctx.fillText(
      `WEEKEND PULSE  ·  ${sportLabel}  ·  ${event.date}  ·  ${event.region.toUpperCase()}`,
      68,
      64
    );

    ctx.fillStyle = '#F8FAFC';
    ctx.font = '700 38px sans-serif';
    ctx.fillText(event.routeName.slice(0, 44), 68, 114);

    // Map Panel
    ctx.fillStyle = '#1E293B';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(mapBox.x, mapBox.y, mapBox.w, mapBox.h, 16);
    ctx.fill();
    ctx.stroke();

    // Base Ghost Route
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    projected.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.stroke();

    // Animated Active Route Trace
    const activeCount = Math.max(
      2,
      Math.floor(progress * (projected.length - 1)) + 1
    );
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 6;
    ctx.beginPath();
    for (let i = 0; i < activeCount; i++) {
      const pt = projected[i];
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();

    // GPS Photo Marks along the animated route map
    loadedPhotos.forEach((photo) => {
      if (photo.lat === undefined || photo.lng === undefined) return;
      if (photo.pathIdx === undefined) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < path.length; i++) {
          const dLat = path[i].lat - photo.lat;
          const dLng = path[i].lng - photo.lng;
          const d = dLat * dLat + dLng * dLng;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        photo.pathIdx = bestIdx;
      }

      if (photo.pathIdx <= activeCount - 1) {
        const pinPt = projectPt({lat: photo.lat, lng: photo.lng});
        const clampedX = Math.max(mapBox.x + 18, Math.min(mapBox.x + mapBox.w - 18, pinPt.x));
        const clampedY = Math.max(mapBox.y + 18, Math.min(mapBox.y + mapBox.h - 18, pinPt.y));

        ctx.fillStyle = photo.tagLabel.startsWith('Meet Point') ? '#10B981' : '#0284C7';
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(clampedX, clampedY, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.font = '700 10px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`P${photo.index}`, clampedX, clampedY + 3.5);
        ctx.textAlign = 'left';
      }
    });

    // Lead Rider Marker
    const headPt = projected[Math.min(activeCount - 1, projected.length - 1)];
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(headPt.x, headPt.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#EA580C';
    ctx.beginPath();
    ctx.arc(headPt.x, headPt.y, 5, 0, Math.PI * 2);
    ctx.fill();

    // Elevation Profile Panel
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.roundRect(elevBox.x, elevBox.y, elevBox.w, elevBox.h, 16);
    ctx.fill();
    ctx.stroke();

    const activeProfCount = Math.max(
      2,
      Math.floor(progress * (profile.length - 1)) + 1
    );
    const getProfXY = (i: number) => {
      const s = profile[i];
      const px =
        elevBox.x + 24 + (i / Math.max(1, profile.length - 1)) * (elevBox.w - 48);
      const normY = (s.elevationFt - minElev) / (maxElev - minElev);
      const py = elevBox.y + elevBox.h - 26 - normY * (elevBox.h - 56);
      return {x: px, y: py, elevFt: s.elevationFt};
    };

    // Filled Elevation Area
    ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
    ctx.beginPath();
    const firstP = getProfXY(0);
    ctx.moveTo(firstP.x, elevBox.y + elevBox.h - 26);
    for (let i = 0; i < activeProfCount; i++) {
      const p = getProfXY(i);
      ctx.lineTo(p.x, p.y);
    }
    const lastP = getProfXY(activeProfCount - 1);
    ctx.lineTo(lastP.x, elevBox.y + elevBox.h - 26);
    ctx.closePath();
    ctx.fill();

    // Elevation Line
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let i = 0; i < activeProfCount; i++) {
      const p = getProfXY(i);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();

    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px monospace';
    ctx.fillText(
      `ELEVATION: ${Math.round(lastP.elevFt).toLocaleString()} ft`,
      elevBox.x + 24,
      elevBox.y + 24
    );

    // Right Column Stats Cards
    const rx = 796;
    const rw = 416;
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.roundRect(rx, 158, rw, 502, 16);
    ctx.fill();
    ctx.stroke();

    const curMiles = (event.distanceMi * progress).toFixed(1);
    const curGain = Math.round(event.elevationGainFt * progress).toLocaleString();

    const drawStat = (label: string, val: string, yPos: number) => {
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 15px sans-serif';
      ctx.fillText(label, rx + 32, yPos);
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '700 40px monospace';
      ctx.fillText(val, rx + 32, yPos + 44);
    };

    drawStat('DISTANCE', `${curMiles} mi`, 212);
    drawStat('ELEVATION GAIN', `+${curGain} ft`, 316);
    drawStat('MOVING TIME · AVG PACE', `${hours}h ${mins}m · ${event.avgSpeedMph} mph`, 420);
    drawStat('WEEKEND CREW', `${event.riderCount} Participants`, 524);

    if (event.avgHeartRateBpm !== undefined || event.avgSystolicMmHg !== undefined) {
      const bioParts: string[] = [];
      if (event.avgHeartRateBpm !== undefined) {
        bioParts.push(
          event.maxHeartRateBpm
            ? `HR ${event.avgHeartRateBpm} AVG / ${event.maxHeartRateBpm} MAX BPM`
            : `AVG HR ${event.avgHeartRateBpm} BPM`
        );
      }
      if (event.avgSystolicMmHg !== undefined && event.avgDiastolicMmHg !== undefined) {
        bioParts.push(`BP ${event.avgSystolicMmHg}/${event.avgDiastolicMmHg}`);
      }
      ctx.fillStyle = '#FB7185';
      ctx.font = '600 14px sans-serif';
      ctx.fillText('WEARABLE BIOMETRICS', rx + 32, 594);
      ctx.fillStyle = '#F8FAFC';
      ctx.font = '600 15px monospace';
      ctx.fillText(bioParts.join(' · ').slice(0, 36), rx + 32, 622);
    } else if (event.topClimbers.length > 0) {
      ctx.fillStyle = '#F59E0B';
      ctx.font = '600 14px sans-serif';
      ctx.fillText('TOP CLIMBERS', rx + 32, 594);
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '400 15px sans-serif';
      const names = event.topClimbers.slice(0, 2).map((c) => c.name).join(' · ');
      ctx.fillText(names, rx + 32, 622);
    }
  };

  const drawPhotoCollageFrame = (slideIdx: number) => {
    const slidePhotos = photoSlides[slideIdx] ?? loadedPhotos.slice(0, 4);
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 1280, 720);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.lineWidth = 1;
    for (let gx = 0; gx < 1280; gx += 64) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, 720);
      ctx.stroke();
    }
    for (let gy = 0; gy < 720; gy += 64) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(1280, gy);
      ctx.stroke();
    }

    const sportLabel = (event.activityType ?? 'Cycling').toUpperCase();
    const slideBadge =
      photoSlides.length > 1
        ? `  ·  GALLERY ${slideIdx + 1}/${photoSlides.length}`
        : '';
    ctx.fillStyle = '#F59E0B';
    ctx.font = '600 18px sans-serif';
    ctx.fillText(
      `WEEKEND PULSE  ·  MEET POINTS & TRIP PHOTOS  ·  ${sportLabel}  ·  ${event.date}${slideBadge}`,
      68,
      64
    );

    ctx.fillStyle = '#F8FAFC';
    ctx.font = '700 36px sans-serif';
    ctx.fillText(event.routeName.slice(0, 44), 68, 112);

    const count = slidePhotos.length;
    const cols = count >= 3 ? 2 : count;
    const rows = count >= 3 ? 2 : 1;
    const gap = 20;
    const totalW = 1144;
    const totalH = 420;
    const cardW = (totalW - gap * (cols - 1)) / cols;
    const cardH = (totalH - gap * (rows - 1)) / rows;
    const startY = 144;

    slidePhotos.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const cardX = 68 + col * (cardW + gap);
      const cardY = startY + row * (cardH + gap);

      ctx.fillStyle = '#1E293B';
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 16);
      ctx.fill();
      ctx.stroke();

      const footerBandH = 44;
      const imgH = cardH - footerBandH - 8;

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(cardX + 4, cardY + 4, cardW - 8, imgH, 12);
      ctx.clip();

      const scale = Math.max(
        (cardW - 8) / Math.max(1, item.img.width),
        imgH / Math.max(1, item.img.height)
      );
      const drawW = item.img.width * scale;
      const drawH = item.img.height * scale;
      const drawX = cardX + (cardW - drawW) / 2;
      const drawY = cardY + 4 + (imgH - drawH) / 2;
      ctx.drawImage(item.img, drawX, drawY, drawW, drawH);
      ctx.restore();

      const labelLine = item.coordsLabel
        ? `${item.tagLabel} · ${item.coordsLabel}`
        : item.tagLabel;
      ctx.fillStyle = item.tagLabel.startsWith('Meet Point') ? '#34D399' : '#38BDF8';
      ctx.font = '600 12px monospace';
      ctx.fillText(labelLine.slice(0, 52), cardX + 12, cardY + imgH + 22);

      if (item.caption) {
        ctx.fillStyle = '#E2E8F0';
        ctx.font = '500 13px sans-serif';
        ctx.fillText(item.caption.slice(0, 52), cardX + 12, cardY + imgH + 40);
      }
    });

    // Footer summary strip
    ctx.fillStyle = '#1E293B';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(68, 594, 1144, 72, 14);
    ctx.fill();
    ctx.stroke();

    const summaryParts = [
      `${event.distanceMi} mi`,
      `+${event.elevationGainFt.toLocaleString()} ft`,
      `${hours}h ${mins}m`,
      `${event.riderCount} crew`,
      `${loadedPhotos.length} trip photos`,
    ];
    if (event.avgHeartRateBpm !== undefined) {
      summaryParts.push(`Avg HR ${event.avgHeartRateBpm} bpm`);
    }
    if (event.wellnessCheckIn) {
      summaryParts.push(
        `Reset ${event.wellnessCheckIn.stressReset}/5 · Joy ${event.wellnessCheckIn.joyScore}/5`
      );
    }
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '600 16px monospace';
    ctx.fillText(summaryParts.join('  ·  ').slice(0, 96), 96, 636);
  };

  return new Promise<GeneratedVideoResult>((resolve, reject) => {
    recorder.onstop = () => {
      cleanupAudio();
      const finalType = mimeType || 'video/webm';
      const blob = new Blob(chunks, {type: finalType});
      onProgress?.(100);
      resolve({blob, mimeType: finalType, durationSec, hasAudio});
    };
    recorder.onerror = () => {
      cleanupAudio();
      reject(new Error('Failed during video encoding.'));
    };

    recorder.start(250);
    let frame = 0;
    const interval = window.setInterval(() => {
      if (hasPhotoFinale && frame >= routeFrames) {
        const photoFrameIdx = frame - routeFrames;
        const slideIdx = Math.min(
          photoSlides.length - 1,
          Math.floor(photoFrameIdx / (secondsPerPhotoSlide * fps))
        );
        drawPhotoCollageFrame(slideIdx);
      } else {
        const progress = Math.min(1, frame / Math.max(1, routeFrames - 1));
        drawFrame(progress);
      }
      onProgress?.(Math.round((frame / Math.max(1, totalFrames - 1)) * 95));
      frame++;
      if (frame >= totalFrames) {
        window.clearInterval(interval);
        window.setTimeout(() => {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          }
        }, 250);
      }
    }, Math.round(1000 / fps));
  });
}

export function downloadEventSummaryPng(event: RideEvent): void {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image rendering canvas.');
  }

  const path =
    event.path.length >= 2
      ? event.path
      : [
          {lat: 37.8591, lng: -122.4853},
          {lat: 37.8266, lng: -122.4995},
          {lat: 37.8591, lng: -122.4853},
        ];

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of path) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);
  }
  const latSpan = Math.max(0.01, maxLat - minLat);
  const lngSpan = Math.max(0.01, maxLng - minLng);

  const mapBox = {x: 68, y: 158, w: 690, h: 325};
  const projectPt = (p: {lat: number; lng: number}) => {
    const nx = (p.lng - minLng) / lngSpan;
    const ny = 1 - (p.lat - minLat) / latSpan;
    return {
      x: mapBox.x + 36 + nx * (mapBox.w - 72),
      y: mapBox.y + 32 + ny * (mapBox.h - 64),
    };
  };
  const projected = path.map(projectPt);

  const profile =
    event.elevationProfile.length >= 2
      ? event.elevationProfile
      : [
          {distanceMi: 0, elevationFt: 40, lat: path[0].lat, lng: path[0].lng},
          {
            distanceMi: event.distanceMi,
            elevationFt: 40,
            lat: path[path.length - 1].lat,
            lng: path[path.length - 1].lng,
          },
        ];
  const minElev = Math.min(...profile.map((s) => s.elevationFt));
  const maxElev = Math.max(...profile.map((s) => s.elevationFt), minElev + 100);
  const elevBox = {x: 68, y: 508, w: 690, h: 152};

  const hours = Math.floor(event.durationMin / 60);
  const mins = event.durationMin % 60;

  // Background
  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, 1280, 720);

  // Subtle grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.08)';
  ctx.lineWidth = 1;
  for (let gx = 0; gx < 1280; gx += 64) {
    ctx.beginPath();
    ctx.moveTo(gx, 0);
    ctx.lineTo(gx, 720);
    ctx.stroke();
  }
  for (let gy = 0; gy < 720; gy += 64) {
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(1280, gy);
    ctx.stroke();
  }

  // Title Header
  const sportLabel = (event.activityType ?? 'Cycling').toUpperCase();
  ctx.fillStyle = '#F59E0B';
  ctx.font = '600 18px sans-serif';
  ctx.fillText(
    `WEEKEND PULSE  ·  ${sportLabel}  ·  ${event.date}  ·  ${event.region.toUpperCase()}`,
    68,
    64
  );

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '700 38px sans-serif';
  ctx.fillText(event.routeName.slice(0, 44), 68, 114);

  // Map Card
  ctx.fillStyle = '#1E293B';
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(mapBox.x, mapBox.y, mapBox.w, mapBox.h, 16);
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  projected.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.stroke();

  // Start (emerald) and Finish (amber) markers
  const startPt = projected[0];
  const endPt = projected[projected.length - 1];
  ctx.fillStyle = '#10B981';
  ctx.beginPath();
  ctx.arc(startPt.x, startPt.y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(endPt.x, endPt.y, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#EA580C';
  ctx.beginPath();
  ctx.arc(endPt.x, endPt.y, 4.5, 0, Math.PI * 2);
  ctx.fill();

  // Elevation Card
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.roundRect(elevBox.x, elevBox.y, elevBox.w, elevBox.h, 16);
  ctx.fill();
  ctx.stroke();

  const getProfXY = (i: number) => {
    const s = profile[i];
    const px =
      elevBox.x + 24 + (i / Math.max(1, profile.length - 1)) * (elevBox.w - 48);
    const normY = (s.elevationFt - minElev) / (maxElev - minElev);
    const py = elevBox.y + elevBox.h - 26 - normY * (elevBox.h - 56);
    return {x: px, y: py};
  };

  ctx.fillStyle = 'rgba(245, 158, 11, 0.22)';
  ctx.beginPath();
  const firstP = getProfXY(0);
  ctx.moveTo(firstP.x, elevBox.y + elevBox.h - 26);
  for (let i = 0; i < profile.length; i++) {
    const p = getProfXY(i);
    ctx.lineTo(p.x, p.y);
  }
  const lastP = getProfXY(profile.length - 1);
  ctx.lineTo(lastP.x, elevBox.y + elevBox.h - 26);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#F59E0B';
  ctx.lineWidth = 3;
  ctx.beginPath();
  for (let i = 0; i < profile.length; i++) {
    const p = getProfXY(i);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 14px monospace';
  ctx.fillText(
    `ELEVATION PROFILE  ·  PEAK ${Math.round(maxElev).toLocaleString()} ft`,
    elevBox.x + 24,
    elevBox.y + 24
  );

  // Right Stats Column
  const rx = 796;
  const rw = 416;
  ctx.fillStyle = '#1E293B';
  ctx.beginPath();
  ctx.roundRect(rx, 158, rw, 502, 16);
  ctx.fill();
  ctx.stroke();

  const drawStat = (label: string, val: string, yPos: number) => {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 15px sans-serif';
    ctx.fillText(label, rx + 32, yPos);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '700 40px monospace';
    ctx.fillText(val, rx + 32, yPos + 44);
  };

  drawStat('DISTANCE', `${event.distanceMi} mi`, 212);
  drawStat(
    'ELEVATION GAIN',
    `+${event.elevationGainFt.toLocaleString()} ft`,
    316
  );
  drawStat(
    'MOVING TIME · AVG PACE',
    `${hours}h ${mins}m · ${event.avgSpeedMph} mph`,
    420
  );
  drawStat('WEEKEND CREW', `${event.riderCount} Participants`, 524);

  if (event.avgHeartRateBpm !== undefined || event.avgSystolicMmHg !== undefined) {
    const bioParts: string[] = [];
    if (event.avgHeartRateBpm !== undefined) {
      bioParts.push(
        event.maxHeartRateBpm
          ? `HR ${event.avgHeartRateBpm} AVG / ${event.maxHeartRateBpm} MAX BPM`
          : `AVG HR ${event.avgHeartRateBpm} BPM`
      );
    }
    if (event.avgSystolicMmHg !== undefined && event.avgDiastolicMmHg !== undefined) {
      bioParts.push(`BP ${event.avgSystolicMmHg}/${event.avgDiastolicMmHg}`);
    }
    ctx.fillStyle = '#FB7185';
    ctx.font = '600 14px sans-serif';
    ctx.fillText('WEARABLE BIOMETRICS', rx + 32, 594);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '600 15px monospace';
    ctx.fillText(bioParts.join(' · ').slice(0, 36), rx + 32, 622);
  } else if (event.topClimbers.length > 0) {
    ctx.fillStyle = '#F59E0B';
    ctx.font = '600 14px sans-serif';
    ctx.fillText('TOP CLIMBERS', rx + 32, 594);
    ctx.fillStyle = '#CBD5E1';
    ctx.font = '400 15px sans-serif';
    const names = event.topClimbers
      .slice(0, 2)
      .map((c) => c.name)
      .join(' · ');
    ctx.fillText(names.slice(0, 38), rx + 32, 622);
  } else if (event.recordedBy) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 14px sans-serif';
    ctx.fillText(`Logged by ${event.recordedBy}`.slice(0, 38), rx + 32, 614);
  }

  const dataUrl = canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = `weekend-pulse-${event.id}-summary.png`;
  a.click();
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

  const {audioTrack, cleanup: cleanupAudio} = await setupRecapAudioStream(durationSec, {
    includeSoundtrack: config.includeSoundtrack,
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

        // Active glowing trail up to timestamp-interpolated position
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 6;
        ctx.beginPath();
        for (let i = 0; i <= segIdx; i++) {
          if (i === 0) ctx.moveTo(projected[i].x, projected[i].y);
          else ctx.lineTo(projected[i].x, projected[i].y);
        }
        let headX = projected[segIdx].x;
        let headY = projected[segIdx].y;
        if (segIdx < projected.length - 1) {
          const next = projected[segIdx + 1];
          headX = headX + (next.x - headX) * segFrac;
          headY = headY + (next.y - headY) * segFrac;
          ctx.lineTo(headX, headY);
        }
        ctx.stroke();

        // Start & Current Head Markers
        ctx.fillStyle = '#10B981';
        ctx.beginPath();
        ctx.arc(projected[0].x, projected[0].y, 7, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.accentSoft;
        ctx.beginPath();
        ctx.arc(headX, headY, 17, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.beginPath();
        ctx.arc(headX, headY, 7, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = palette.accent;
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

      // Picture-in-Picture / Synchronized Media Overlay
      let activeMedia: LoadedSessionMediaItem | null = null;
      if (loadedMedia.length > 0) {
        if (globalProgress < routeShare) {
          for (const m of loadedMedia) {
            if (Math.abs(routeProgress - m.normalizedProgress) <= 0.11) {
              activeMedia = m;
              break;
            }
          }
        } else {
          // Finale slideshow of captured photos & video clips
          const finaleFrac = (globalProgress - routeShare) / Math.max(0.01, 1 - routeShare);
          const idx = Math.min(
            loadedMedia.length - 1,
            Math.floor(finaleFrac * loadedMedia.length)
          );
          activeMedia = loadedMedia[idx];
        }
      }

      // Smoothly cross-fade clip audio to whichever video clip is currently visible
      if (clipGainById.size > 0 && clipAudioCtx) {
        const activeId = activeMedia?.record.mediaType === 'video' ? activeMedia.record.id : null;
        for (const [id, gainNode] of clipGainById.entries()) {
          const target = id === activeId ? 0.85 : 0;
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
        ctx.fillText(
          `${activeMedia.record.mediaType === 'video' ? 'CLIP' : 'PHOTO'} · ${
            activeMedia.timeLabel
          }`,
          pipX + 12,
          pipY + pipH - 14
        );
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


