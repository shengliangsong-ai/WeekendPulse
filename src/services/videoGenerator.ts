import type {EventPhoto, RideEvent} from '../types/cycling';

export interface GeneratedVideoResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
}

interface LoadedRecapPhoto {
  img: HTMLImageElement;
  caption?: string;
  tagLabel: string;
  coordsLabel?: string;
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
      (p) =>
        new Promise<LoadedRecapPhoto | null>((resolve) => {
          const img = new Image();
          img.onload = () =>
            resolve({
              img,
              caption: p.caption,
              tagLabel: p.meetPointName
                ? `Meet Point: ${p.meetPointName}`
                : 'En-Route GPS Shot',
              coordsLabel:
                typeof p.lat === 'number' && typeof p.lng === 'number'
                  ? `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`
                  : undefined,
            });
          img.onerror = () => resolve(null);
          img.src = p.dataUrl;
        })
    )
  );
  return results.filter((item): item is LoadedRecapPhoto => item !== null);
}

function getSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video recording is not supported in this browser.');
  }
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

export async function generateEventRecapVideo(
  event: RideEvent,
  onProgress?: (pct: number) => void
): Promise<GeneratedVideoResult> {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize video rendering canvas.');
  }

  const mimeType = getSupportedMimeType();
  const stream = canvas.captureStream(30);
  const recorder = mimeType
    ? new MediaRecorder(stream, {mimeType, videoBitsPerSecond: 3_200_000})
    : new MediaRecorder(stream, {videoBitsPerSecond: 3_200_000});

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      chunks.push(e.data);
    }
  };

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
      const finalType = mimeType || 'video/webm';
      const blob = new Blob(chunks, {type: finalType});
      onProgress?.(100);
      resolve({blob, mimeType: finalType, durationSec});
    };
    recorder.onerror = () => reject(new Error('Failed during video encoding.'));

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

