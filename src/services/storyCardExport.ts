import {
  distanceUnitLabel,
  formatDistance,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from './gpsFilter';
import {
  formatCompactDuration,
  formatSpeedAsPace,
  getActivityMeta,
  inferActivityType,
} from './stravaAnalytics';
import type {GpsPointRecord, SpeedUnit, TrackingSession} from '../types/tracking';

/**
 * Renders a crisp 1080×1350 (4:5 social ratio) Trip Story Card PNG entirely on-device
 * using HTML Canvas, including route silhouette, key metrics, and optional HR/power.
 */
export async function exportTripStoryCardPng(
  session: TrackingSession,
  points: GpsPointRecord[],
  speedUnit: SpeedUnit,
  extraMetrics?: {avgPowerWatts?: number | null; avgCadenceRpm?: number | null}
): Promise<Blob> {
  const W = 1080;
  const H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable on this device.');

  const actType = inferActivityType(session);
  const meta = getActivityMeta(actType);
  const movingSec = session.movingDurationSec ?? session.totalDurationSec;

  // Deep alpine slate gradient background
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0F172A');
  bg.addColorStop(0.55, '#111827');
  bg.addColorStop(1, '#1E293B');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient warm glow behind route area
  const glow = ctx.createRadialGradient(W / 2, 540, 40, W / 2, 540, 460);
  glow.addColorStop(0, 'rgba(234, 88, 12, 0.22)');
  glow.addColorStop(1, 'rgba(234, 88, 12, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Subtle background grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 90) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 90) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Top Header
  ctx.fillStyle = '#F97316';
  ctx.font = '700 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(meta.label.toUpperCase(), 72, 92);

  const dateStr = new Date(session.startTime).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const dateWidth = ctx.measureText(dateStr).width;
  ctx.fillText(dateStr, W - 72 - dateWidth, 92);

  // Title
  ctx.fillStyle = '#F8FAFC';
  ctx.font = '800 54px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const rawTitle = (session.title || 'Weekend Pulse Activity').trim();
  const displayTitle = rawTitle.length > 28 ? `${rawTitle.slice(0, 27)}…` : rawTitle;
  ctx.fillText(displayTitle, 72, 162);

  if (session.startAddress) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 26px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const addr = session.startAddress.length > 44
      ? `${session.startAddress.slice(0, 43)}…`
      : session.startAddress;
    ctx.fillText(addr, 72, 206);
  }

  // Route Silhouette Frame
  const boxX = 72;
  const boxY = 260;
  const boxW = W - 144;
  const boxH = 540;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 28);
  ctx.stroke();

  if (points.length >= 2) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of points) {
      if (p.latitude < minLat) minLat = p.latitude;
      if (p.latitude > maxLat) maxLat = p.latitude;
      if (p.longitude < minLng) minLng = p.longitude;
      if (p.longitude > maxLng) maxLng = p.longitude;
    }
    const latSpan = Math.max(0.001, maxLat - minLat);
    const lngSpan = Math.max(0.001, maxLng - minLng);
    const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
    const lngScale = Math.cos(midLatRad);
    const geoW = lngSpan * lngScale;
    const geoH = latSpan;
    const pad = 64;
    const availW = boxW - pad * 2;
    const availH = boxH - pad * 2;
    const scale = Math.min(availW / geoW, availH / geoH);
    const drawW = geoW * scale;
    const drawH = geoH * scale;
    const offX = boxX + (boxW - drawW) / 2;
    const offY = boxY + (boxH - drawH) / 2;

    const toXY = (p: GpsPointRecord) => ({
      x: offX + (p.longitude - minLng) * lngScale * scale,
      y: offY + drawH - (p.latitude - minLat) * scale,
    });

    // Outer glow stroke
    ctx.beginPath();
    points.forEach((p, idx) => {
      const {x, y} = toXY(p);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.30)';
    ctx.lineWidth = 22;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Primary crisp route stroke
    ctx.beginPath();
    points.forEach((p, idx) => {
      const {x, y} = toXY(p);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#FB923C';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Start (Emerald) & Finish (White ring) markers
    const startXY = toXY(points[0]);
    const endXY = toXY(points[points.length - 1]);
    ctx.beginPath();
    ctx.arc(startXY.x, startXY.y, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#10B981';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0F172A';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(endXY.x, endXY.y, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#F8FAFC';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#EA580C';
    ctx.stroke();
  } else {
    ctx.fillStyle = '#64748B';
    ctx.font = '600 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Manual Activity', W / 2, boxY + boxH / 2 + 10);
    ctx.textAlign = 'left';
  }

  // Stats Grid (2 rows × 3 columns)
  const metrics: Array<{label: string; value: string}> = [
    {
      label: 'DISTANCE',
      value: `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
    },
    {
      label: 'MOVING TIME',
      value: formatCompactDuration(movingSec),
    },
    {
      label: meta.isPaceSport ? 'AVG PACE' : 'AVG SPEED',
      value: meta.isPaceSport
        ? formatSpeedAsPace(session.averageSpeedMps, speedUnit)
        : `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
    },
    {
      label: 'ELEV GAIN',
      value: `+${formatElevation(session.elevationGainM, speedUnit)}`,
    },
    session.avgHeartRateBpm
      ? {label: 'AVG HR', value: `${session.avgHeartRateBpm} bpm`}
      : {label: 'MAX SPEED', value: `${formatSpeed(session.maximumSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`},
    extraMetrics?.avgPowerWatts
      ? {label: 'AVG POWER', value: `${extraMetrics.avgPowerWatts} W`}
      : extraMetrics?.avgCadenceRpm
        ? {label: 'AVG CADENCE', value: `${extraMetrics.avgCadenceRpm} rpm`}
        : {label: 'CALORIES', value: `${Math.round(session.caloriesEst ?? Math.max(20, (session.totalDistanceM / 1000) * 32))} kcal`},
  ];

  const startY = 890;
  const colW = (W - 144) / 3;
  metrics.forEach((m, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = 72 + col * colW;
    const y = startY + row * 160;
    ctx.fillStyle = '#94A3B8';
    ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(m.label, x, y);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '800 50px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(m.value, x, y + 60);
  });

  // Footer
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(72, H - 108);
  ctx.lineTo(W - 72, H - 108);
  ctx.stroke();

  ctx.fillStyle = '#F97316';
  ctx.font = '800 28px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('WEEKEND PULSE', 72, H - 56);

  ctx.fillStyle = '#64748B';
  ctx.font = '500 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const tag = 'Local-First GPS · Zero Cloud Lock-In';
  const tagW = ctx.measureText(tag).width;
  ctx.fillText(tag, W - 72 - tagW, H - 56);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png', 1)
  );
  if (!blob) throw new Error('Failed to render PNG story card.');
  return blob;
}

export async function downloadTripStoryCardPng(
  session: TrackingSession,
  points: GpsPointRecord[],
  speedUnit: SpeedUnit,
  extraMetrics?: {avgPowerWatts?: number | null; avgCadenceRpm?: number | null}
): Promise<'shared' | 'downloaded'> {
  const blob = await exportTripStoryCardPng(session, points, speedUnit, extraMetrics);
  const safeName = (session.title || 'weekend_pulse')
    .replace(/[^a-z0-9_-]+/gi, '_')
    .toLowerCase();
  const fileName = `${safeName}_card.png`;

  // Use native mobile share sheet when file sharing is supported
  if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
    const file = new File([blob], fileName, {type: 'image/png'});
    if (navigator.canShare({files: [file]})) {
      try {
        await navigator.share({files: [file], title: session.title});
        return 'shared';
      } catch {
        // User canceled or share sheet unavailable; fall back to download
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}

/**
 * Captures the currently displayed frame of a <video> element as a crisp 1280x720 JPEG thumbnail (<2 MB).
 */
export async function captureVideoFrameThumbnail(videoEl: HTMLVideoElement): Promise<Blob> {
  const W = 1280;
  const H = 720;
  const srcW = videoEl.videoWidth || 0;
  const srcH = videoEl.videoHeight || 0;
  if (!srcW || !srcH) {
    throw new Error('Wait for the video preview to load (or scrub to a frame) first.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable on this device.');

  ctx.fillStyle = '#0F172A';
  ctx.fillRect(0, 0, W, H);
  const scale = srcW >= srcH ? Math.max(W / srcW, H / srcH) : Math.min(W / srcW, H / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  ctx.drawImage(videoEl, (W - drawW) / 2, (H - drawH) / 2, drawW, drawH);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not capture frame from video.'));
      },
      'image/jpeg',
      0.88
    );
  });
}

/**
 * Renders a crisp 1280x720 (16:9 YouTube thumbnail ratio) JPEG card straight from trip route & stats.
 */
export async function exportYouTubeThumbnailJpeg(
  session: TrackingSession,
  points: GpsPointRecord[],
  speedUnit: SpeedUnit
): Promise<Blob> {
  const W = 1280;
  const H = 720;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D is unavailable on this device.');

  const actType = inferActivityType(session);
  const meta = getActivityMeta(actType);
  const movingSec = session.movingDurationSec ?? session.totalDurationSec;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0F172A');
  bg.addColorStop(0.55, '#111827');
  bg.addColorStop(1, '#1E293B');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W * 0.72, H * 0.48, 30, W * 0.72, H * 0.48, 380);
  glow.addColorStop(0, 'rgba(249, 115, 22, 0.25)');
  glow.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.07)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 80) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 80) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  const valid = points.filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude));
  if (valid.length >= 2) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    for (const p of valid) {
      if (p.latitude < minLat) minLat = p.latitude;
      if (p.latitude > maxLat) maxLat = p.latitude;
      if (p.longitude < minLng) minLng = p.longitude;
      if (p.longitude > maxLng) maxLng = p.longitude;
    }
    const latSpan = Math.max(maxLat - minLat, 0.0008);
    const lngSpan = Math.max(maxLng - minLng, 0.0008);
    const boxX = 680;
    const boxY = 84;
    const boxW = 520;
    const boxH = 552;
    const pad = 42;
    const scale = Math.min((boxW - pad * 2) / lngSpan, (boxH - pad * 2) / latSpan);
    const offsetX = boxX + (boxW - lngSpan * scale) / 2;
    const offsetY = boxY + (boxH - latSpan * scale) / 2;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const drawPath = () => {
      ctx.beginPath();
      valid.forEach((p, idx) => {
        const x = offsetX + (p.longitude - minLng) * scale;
        const y = offsetY + (maxLat - p.latitude) * scale;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
    };

    drawPath();
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.32)';
    ctx.lineWidth = 22;
    ctx.stroke();

    drawPath();
    ctx.strokeStyle = '#F97316';
    ctx.lineWidth = 8;
    ctx.stroke();

    const first = valid[0];
    const last = valid[valid.length - 1];
    ctx.beginPath();
    ctx.arc(
      offsetX + (first.longitude - minLng) * scale,
      offsetY + (maxLat - first.latitude) * scale,
      11,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = '#10B981';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0F172A';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(
      offsetX + (last.longitude - minLng) * scale,
      offsetY + (maxLat - last.latitude) * scale,
      11,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = '#F43F5E';
    ctx.fill();
    ctx.stroke();
  }

  ctx.fillStyle = '#F97316';
  ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`WEEKEND PULSE · ${meta.label.toUpperCase()}`, 68, 108);

  const rawTitle = (session.title || 'Trip Recap').trim();
  const titleLines: string[] = [];
  let current = '';
  for (const word of rawTitle.split(/\s+/)) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > 20 && current) {
      titleLines.push(current);
      current = word;
      if (titleLines.length >= 2) break;
    } else {
      current = candidate;
    }
  }
  if (current && titleLines.length < 3) titleLines.push(current);

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '800 58px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  titleLines.forEach((line, idx) => {
    ctx.fillText(line.slice(0, 26), 68, 198 + idx * 66);
  });

  const dateStr = new Date(session.startTime).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(dateStr, 68, 198 + titleLines.length * 66 + 18);

  const stats = [
    {
      label: 'DISTANCE',
      value: `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`,
    },
    {
      label: 'TIME',
      value: formatCompactDuration(movingSec),
    },
    {
      label: 'ELEVATION',
      value: `+${formatElevation(session.elevationGainM, speedUnit)}`,
    },
    {
      label: actType === 'run' || actType === 'walk' || actType === 'hike' ? 'AVG PACE' : 'AVG SPEED',
      value:
        actType === 'run' || actType === 'walk' || actType === 'hike'
          ? formatSpeedAsPace(session.averageSpeedMps, speedUnit)
          : `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
    },
  ];

  stats.forEach((st, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 68 + col * 290;
    const y = 456 + row * 112;
    ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, 268, 92, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#94A3B8';
    ctx.font = '700 15px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(st.label, x + 20, y + 31);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 30px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(st.value, x + 20, y + 70);
  });

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not generate route card thumbnail.'));
      },
      'image/jpeg',
      0.88
    );
  });
}
