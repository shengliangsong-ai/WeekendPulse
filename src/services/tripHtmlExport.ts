import {
  distanceUnitLabel,
  formatDistance,
  formatElapsedClock,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from './gpsFilter';
import type {
  GpsPointRecord,
  MediaRecord,
  SpeedUnit,
  TrackingSession,
} from '../types/tracking';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function downsample<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return [items[0]];
  const out: T[] = [];
  const step = (items.length - 1) / (maxCount - 1);
  for (let i = 0; i < maxCount; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

async function blobToCompactDataUrl(blob: Blob, maxEdge = 1000, quality = 0.78): Promise<string | null> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = objectUrl;
    });
    const natW = img.naturalWidth || 800;
    const natH = img.naturalHeight || 600;
    const scale = Math.min(1, maxEdge / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function buildRouteMapSvg(points: GpsPointRecord[], mediaList: MediaRecord[]): string {
  if (points.length < 2) {
    return `<div class="empty-chart">Route map unavailable (fewer than 2 GPS fixes).</div>`;
  }
  const sampled = downsample(points, 320);
  const w = 680;
  const h = 320;
  const pad = 28;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of sampled) {
    if (p.latitude < minLat) minLat = p.latitude;
    if (p.latitude > maxLat) maxLat = p.latitude;
    if (p.longitude < minLng) minLng = p.longitude;
    if (p.longitude > maxLng) maxLng = p.longitude;
  }
  const avgLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.25, Math.cos(avgLatRad));
  const latSpan = Math.max(0.0005, maxLat - minLat);
  const lngSpanScaled = Math.max(0.0005, (maxLng - minLng) * cosLat);
  const scale = Math.min((w - pad * 2) / lngSpanScaled, (h - pad * 2) / latSpan);
  const offsetX = (w - lngSpanScaled * scale) / 2;
  const offsetY = (h - latSpan * scale) / 2;
  const proj = (lat: number, lng: number) => ({
    x: offsetX + (lng - minLng) * cosLat * scale,
    y: h - offsetY - (lat - minLat) * scale,
  });

  const pathD = sampled
    .map((p, idx) => {
      const c = proj(p.latitude, p.longitude);
      return `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`;
    })
    .join(' ');
  const start = proj(sampled[0].latitude, sampled[0].longitude);
  const end = proj(sampled[sampled.length - 1].latitude, sampled[sampled.length - 1].longitude);

  const mediaDots = mediaList
    .filter((m) => m.latitude !== null && m.longitude !== null)
    .slice(0, 60)
    .map((m) => {
      const c = proj(m.latitude as number, m.longitude as number);
      const fill = m.mediaType === 'video' ? '#7c3aed' : '#2563eb';
      return `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.5" fill="${fill}" stroke="#ffffff" stroke-width="1.5" />`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" class="svg-panel" role="img" aria-label="Recorded GPS route map">
    <rect x="0" y="0" width="${w}" height="${h}" rx="12" fill="#f1f5f9" />
    <path d="M0 ${h * 0.25} H${w} M0 ${h * 0.5} H${w} M0 ${h * 0.75} H${w} M${w * 0.25} 0 V${h} M${w * 0.5} 0 V${h} M${w * 0.75} 0 V${h}" stroke="#e2e8f0" stroke-width="1" />
    <path d="${pathD}" fill="none" stroke="#d97706" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
    ${mediaDots}
    <circle cx="${start.x.toFixed(1)}" cy="${start.y.toFixed(1)}" r="7" fill="#059669" stroke="#ffffff" stroke-width="2" />
    <circle cx="${end.x.toFixed(1)}" cy="${end.y.toFixed(1)}" r="7" fill="#dc2626" stroke="#ffffff" stroke-width="2" />
  </svg>`;
}

function buildLineChartSvg(params: {
  values: number[];
  stroke: string;
  fill: string;
  label: string;
  minLabel: string;
  maxLabel: string;
}): string {
  const {values, stroke, fill, label, minLabel, maxLabel} = params;
  if (values.length < 2) {
    return `<div class="empty-chart">${escapeHtml(label)} data unavailable.</div>`;
  }
  const sampled = downsample(values, 180);
  const w = 520;
  const h = 190;
  const padL = 48;
  const padR = 14;
  const padT = 18;
  const padB = 20;
  const minVal = Math.min(...sampled);
  const maxVal = Math.max(...sampled);
  const span = Math.max(1e-3, maxVal - minVal);
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const coords = sampled.map((v, i) => ({
    x: padL + (i / (sampled.length - 1)) * plotW,
    y: padT + (1 - (v - minVal) / span) * plotH,
  }));
  const lineD = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');
  const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

  return `<svg viewBox="0 0 ${w} ${h}" class="svg-panel" role="img" aria-label="${escapeHtml(label)}">
    <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#e2e8f0" stroke-dasharray="3 3" />
    <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#cbd5e1" />
    <path d="${areaD}" fill="${fill}" />
    <path d="${lineD}" fill="none" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />
    <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#64748b" font-family="ui-monospace, monospace">${escapeHtml(maxLabel)}</text>
    <text x="${padL - 6}" y="${padT + plotH}" text-anchor="end" font-size="10" fill="#64748b" font-family="ui-monospace, monospace">${escapeHtml(minLabel)}</text>
  </svg>`;
}

export async function downloadStandaloneShowcaseHtml(params: {
  session: TrackingSession;
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  speedUnit: SpeedUnit;
  youtubeEmbedId: string | null;
}): Promise<void> {
  const {session, points, mediaList, speedUnit, youtubeEmbedId} = params;
  const distUnit = distanceUnitLabel(speedUnit);
  const spdUnit = speedUnitLabel(speedUnit);

  const sortedMedia = [...mediaList].sort((a, b) => a.timestamp - b.timestamp);
  const embeddedPhotos = await Promise.all(
    sortedMedia.map(async (m) => {
      let nearest: GpsPointRecord | null = null;
      if (points.length > 0) {
        let bestDelta = Infinity;
        for (const p of points) {
          const delta =
            m.latitude !== null && m.longitude !== null
              ? Math.hypot(p.latitude - m.latitude, p.longitude - m.longitude)
              : Math.abs(p.timestamp - m.timestamp) / 1_000_000;
          if (delta < bestDelta) {
            bestDelta = delta;
            nearest = p;
          }
        }
      }
      const dataUrl =
        m.mediaType === 'photo' ? await blobToCompactDataUrl(m.blob) : null;
      return {
        record: m,
        dataUrl,
        elevM: nearest?.altitude ?? null,
        speedMps: nearest?.speed ?? null,
        timeText: new Date(m.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
    })
  );

  const elevValues = points
    .filter((p) => p.altitude !== null && Number.isFinite(p.altitude))
    .map((p) => (speedUnit === 'mph' ? Math.round((p.altitude as number) * 3.28084) : Math.round(p.altitude as number)));
  const speedValues = points.map((p) =>
    Number(((p.speed ?? 0) * (speedUnit === 'mph' ? 2.23694 : 3.6)).toFixed(1))
  );

  const elevChartSvg = buildLineChartSvg({
    values: elevValues,
    stroke: '#d97706',
    fill: 'rgba(217, 119, 6, 0.14)',
    label: 'Elevation profile',
    minLabel: elevValues.length ? `${Math.min(...elevValues)} ${speedUnit === 'mph' ? 'ft' : 'm'}` : '',
    maxLabel: elevValues.length ? `${Math.max(...elevValues)} ${speedUnit === 'mph' ? 'ft' : 'm'}` : '',
  });
  const speedChartSvg = buildLineChartSvg({
    values: speedValues,
    stroke: '#0284c7',
    fill: 'rgba(2, 132, 199, 0.14)',
    label: 'Speed profile',
    minLabel: speedValues.length ? `${Math.min(...speedValues)} ${spdUnit}` : '',
    maxLabel: speedValues.length ? `${Math.max(...speedValues)} ${spdUnit}` : '',
  });

  const routeMapSvg = buildRouteMapSvg(points, sortedMedia);
  const startDateLabel = new Date(session.startTime).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const startTimeLabel = new Date(session.startTime).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const safeYoutubeUrl = safeHttpUrl(session.youtubeUrl);
  const photoCount = sortedMedia.filter((m) => m.mediaType === 'photo').length;
  const clipCount = sortedMedia.filter((m) => m.mediaType === 'video').length;

  const videoHeroHtml = youtubeEmbedId
    ? `<section class="video-card">
        <div class="video-frame">
          <iframe
            src="https://www.youtube-nocookie.com/embed/${escapeHtml(youtubeEmbedId)}"
            title="${escapeHtml(session.youtubeTitle || session.title)}"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowfullscreen
          ></iframe>
        </div>
        ${
          safeYoutubeUrl
            ? `<div class="video-bar"><span>${escapeHtml(session.youtubeTitle || session.title)}</span><a href="${escapeHtml(safeYoutubeUrl)}" target="_blank" rel="noreferrer">Open on YouTube ↗</a></div>`
            : ''
        }
      </section>`
    : '';

  const publishedClips = sortedMedia
    .filter((m) => m.mediaType === 'video' && Boolean(safeHttpUrl(m.youtubeUrl)))
    .map((m, idx) => {
      const safeUrl = safeHttpUrl(m.youtubeUrl);
      let embedId: string | null = null;
      if (m.youtubeVideoId && /^[A-Za-z0-9_-]{6,15}$/.test(m.youtubeVideoId)) {
        embedId = m.youtubeVideoId;
      } else if (safeUrl) {
        try {
          const parsed = new URL(safeUrl);
          const host = parsed.hostname.toLowerCase();
          const candidate =
            host === 'youtu.be'
              ? parsed.pathname.slice(1).split('/')[0]
              : host.endsWith('youtube.com')
                ? parsed.searchParams.get('v')
                : null;
          if (candidate && /^[A-Za-z0-9_-]{6,15}$/.test(candidate)) embedId = candidate;
        } catch {
          embedId = null;
        }
      }
      return {
        record: m,
        safeUrl,
        embedId,
        label: m.youtubeTitle || m.caption || `Original Clip #${idx + 1}`,
      };
    });

  const publishedClipsHtml =
    publishedClips.length > 0
      ? `<section class="clips-section" aria-label="Published original clips on YouTube">
          <div class="moments-head">
            <h2>Published Original Clips on YouTube</h2>
            <span class="eyebrow">${publishedClips.length} clip${publishedClips.length === 1 ? '' : 's'}</span>
          </div>
          <div class="clips-grid">
            ${publishedClips
              .map(
                ({record, safeUrl, embedId, label}) => `<div class="video-card" style="margin-bottom:0;">
                  ${
                    embedId
                      ? `<div class="video-frame"><iframe src="https://www.youtube-nocookie.com/embed/${escapeHtml(embedId)}" title="${escapeHtml(label)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>`
                      : ''
                  }
                  <div class="video-bar">
                    <span>${escapeHtml(label)}${record.durationSec ? ` (${record.durationSec}s)` : ''}</span>
                    ${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noreferrer">Watch ↗</a>` : ''}
                  </div>
                </div>`
              )
              .join('')}
          </div>
        </section>`
      : '';

  const momentsHtml =
    embeddedPhotos.length === 0
      ? `<p class="muted">No photos or video clips were saved for this trip.</p>`
      : `<div class="moments-grid">${embeddedPhotos
          .map((item) => {
            const mediaBox = item.dataUrl
              ? `<img src="${item.dataUrl}" alt="${escapeHtml(item.record.caption || `Trip photo from ${item.timeText}`)}" />`
              : `<div class="clip-placeholder"><strong>${item.record.mediaType === 'video' ? 'Video Clip' : 'Photo'}</strong><span>${item.record.durationSec ? `${item.record.durationSec}s · ` : ''}Kept in original trip archive</span></div>`;
            const metaParts = [
              escapeHtml(item.timeText),
              item.record.mediaType === 'video'
                ? `Clip${item.record.durationSec ? ` (${item.record.durationSec}s)` : ''}`
                : 'Photo',
              item.elevM !== null ? escapeHtml(formatElevation(item.elevM, speedUnit)) : '',
              item.speedMps !== null
                ? escapeHtml(`${formatSpeed(item.speedMps, speedUnit)} ${spdUnit}`)
                : '',
            ].filter(Boolean);
            const coordsLine =
              item.record.latitude !== null && item.record.longitude !== null
                ? `<div class="coords">${item.record.latitude.toFixed(5)}, ${item.record.longitude.toFixed(5)}</div>`
                : '';
            const captionLine = item.record.caption?.trim()
              ? `<div class="caption">${escapeHtml(item.record.caption.trim())}</div>`
              : '';
            return `<figure class="moment-card">
              <div class="moment-media">${mediaBox}</div>
              <figcaption>
                <div class="moment-meta">${metaParts.join(' · ')}</div>
                ${captionLine}
                ${coordsLine}
              </figcaption>
            </figure>`;
          })
          .join('')}</div>`;

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(session.title)} — Weekend Pulse Showcase</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    .container { max-width: 1040px; margin: 0 auto; padding: 32px 20px 56px; }
    header { border-bottom: 1px solid #e2e8f0; padding-bottom: 20px; margin-bottom: 24px; }
    .eyebrow { font-size: 12px; color: #64748b; }
    h1 { margin: 8px 0 6px; font-size: clamp(28px, 4vw, 40px); line-height: 1.15; letter-spacing: -0.02em; }
    h2 { margin: 0 0 12px; font-size: 16px; }
    .sub { margin: 0; font-size: 14px; color: #475569; }
    .notes { margin-top: 14px; padding: 14px 16px; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; font-size: 14px; color: #334155; white-space: pre-wrap; }
    .video-card { margin-bottom: 24px; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; background: #0f172a; }
    .video-frame { aspect-ratio: 16 / 9; width: 100%; }
    .video-frame iframe { width: 100%; height: 100%; border: 0; }
    .video-bar { padding: 10px 16px; display: flex; justify-content: space-between; align-items: center; gap: 12px; color: #e2e8f0; font-size: 12px; }
    .video-bar a { color: #fbbf24; text-decoration: none; font-weight: 600; }
    .clips-section { margin-bottom: 24px; }
    .clips-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 16px; padding: 18px 0; border-top: 1px solid #e2e8f0; border-bottom: 1px solid #e2e8f0; margin-bottom: 24px; }
    .stat-label { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .stat-value { margin-top: 4px; font-size: 22px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .stat-unit { font-size: 12px; font-weight: 400; color: #64748b; margin-left: 3px; }
    .grid-2 { display: grid; grid-template-columns: 1.2fr 1fr; gap: 18px; margin-bottom: 28px; }
    .panel { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 16px; }
    .svg-panel { width: 100%; height: auto; display: block; }
    .empty-chart { padding: 36px 12px; text-align: center; font-size: 13px; color: #64748b; background: #f1f5f9; border-radius: 10px; }
    .moments-head { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; margin-bottom: 16px; }
    .moments-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 18px; }
    .moment-card { margin: 0; }
    .moment-media { aspect-ratio: 4 / 3; border-radius: 14px; overflow: hidden; background: #0f172a; border: 1px solid #e2e8f0; display: flex; align-items: center; justify-content: center; }
    .moment-media img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .clip-placeholder { text-align: center; color: #cbd5e1; padding: 16px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
    .moment-meta { margin-top: 8px; font-size: 11px; color: #64748b; font-family: ui-monospace, monospace; }
    .caption { margin-top: 3px; font-size: 14px; font-weight: 600; color: #0f172a; }
    .coords { margin-top: 2px; font-size: 11px; color: #94a3b8; font-family: ui-monospace, monospace; }
    .muted { color: #64748b; font-size: 14px; }
    footer { margin-top: 36px; border-top: 1px solid #e2e8f0; padding-top: 18px; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; font-size: 12px; color: #475569; }
    footer strong { color: #0f172a; display: block; margin-bottom: 3px; }
    .mono { font-family: ui-monospace, monospace; }
    @media (max-width: 780px) { .grid-2 { grid-template-columns: 1fr; } }
    @media print { body { background: #ffffff; } .container { padding: 12px; } .moment-card, .panel { break-inside: avoid; } }
  </style>
</head>
<body>
  <main class="container">
    <header>
      <div class="eyebrow">${escapeHtml(startDateLabel)} · Started ${escapeHtml(startTimeLabel)} · ${points.length} GPS fixes · ${photoCount} photo${photoCount === 1 ? '' : 's'}${clipCount ? `, ${clipCount} clip${clipCount === 1 ? '' : 's'}` : ''}</div>
      <h1>${escapeHtml(session.title)}</h1>
      ${
        session.startAddress || session.endAddress
          ? `<p class="sub">${escapeHtml(session.startAddress ?? 'Start point')}${session.endAddress && session.endAddress !== session.startAddress ? ` to ${escapeHtml(session.endAddress)}` : ''}</p>`
          : ''
      }
      ${session.notes?.trim() ? `<div class="notes">${escapeHtml(session.notes.trim())}</div>` : ''}
    </header>

    ${videoHeroHtml}
    ${publishedClipsHtml}

    <section class="stats" aria-label="Trip summary metrics">
      <div><div class="stat-label">Distance</div><div class="stat-value">${escapeHtml(formatDistance(session.totalDistanceM, speedUnit))}<span class="stat-unit">${escapeHtml(distUnit)}</span></div></div>
      <div><div class="stat-label">Duration</div><div class="stat-value">${escapeHtml(formatElapsedClock(session.totalDurationSec))}</div></div>
      <div><div class="stat-label">Avg Speed</div><div class="stat-value">${escapeHtml(formatSpeed(session.averageSpeedMps, speedUnit))}<span class="stat-unit">${escapeHtml(spdUnit)}</span></div></div>
      <div><div class="stat-label">Max Speed</div><div class="stat-value">${escapeHtml(formatSpeed(session.maximumSpeedMps, speedUnit))}<span class="stat-unit">${escapeHtml(spdUnit)}</span></div></div>
      <div><div class="stat-label">Elev Gain</div><div class="stat-value">${session.elevationSource === 'unavailable' && session.elevationGainM === 0 ? '—' : `+${escapeHtml(formatElevation(session.elevationGainM, speedUnit))}`}</div></div>
      <div><div class="stat-label">Elev Loss</div><div class="stat-value">${session.elevationSource === 'unavailable' && session.elevationLossM === 0 ? '—' : `-${escapeHtml(formatElevation(session.elevationLossM, speedUnit))}`}</div></div>
    </section>

    <section class="grid-2">
      <div class="panel">
        <h2>Route Map</h2>
        ${routeMapSvg}
      </div>
      <div style="display:flex; flex-direction:column; gap:14px;">
        <div class="panel">
          <h2>Elevation Profile <span class="muted" style="font-weight:400; font-size:12px;">(${escapeHtml(session.elevationSource)})</span></h2>
          ${elevChartSvg}
        </div>
        <div class="panel">
          <h2>Speed Profile</h2>
          ${speedChartSvg}
        </div>
      </div>
    </section>

    <section>
      <div class="moments-head">
        <h2>Trip Timeline &amp; Moments</h2>
        <span class="eyebrow">${embeddedPhotos.length} captured item${embeddedPhotos.length === 1 ? '' : 's'}</span>
      </div>
      ${momentsHtml}
    </section>

    <footer>
      <div>
        <strong>Start Coordinates</strong>
        <div class="mono">${session.startCoordinates ? `${session.startCoordinates.latitude.toFixed(5)}, ${session.startCoordinates.longitude.toFixed(5)}` : 'Unavailable'}</div>
        ${session.startAddress ? `<div>${escapeHtml(session.startAddress)}</div>` : ''}
      </div>
      <div>
        <strong>End Coordinates</strong>
        <div class="mono">${session.endCoordinates ? `${session.endCoordinates.latitude.toFixed(5)}, ${session.endCoordinates.longitude.toFixed(5)}` : 'Unavailable'}</div>
        ${session.endAddress ? `<div>${escapeHtml(session.endAddress)}</div>` : ''}
      </div>
      <div>
        <strong>Recorded Telemetry</strong>
        <div class="mono">${points.length} GPS samples · Elevation: ${escapeHtml(session.elevationSource)}</div>
        ${
          session.avgHeartRateBpm != null
            ? `<div class="mono">Heart Rate: ${session.avgHeartRateBpm} bpm avg${session.maxHeartRateBpm != null ? ` / ${session.maxHeartRateBpm} bpm max` : ''}</div>`
            : ''
        }
        <div class="eyebrow" style="margin-top:4px;">Exported from Weekend Pulse</div>
      </div>
    </footer>
  </main>
</body>
</html>`;

  const blob = new Blob([html], {type: 'text/html;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${session.id}-showcase.html`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
