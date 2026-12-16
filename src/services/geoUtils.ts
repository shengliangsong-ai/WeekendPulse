import type {
  BiometricSample,
  CyclingRoute,
  ElevationSample,
  LatLngPoint,
  RideEvent,
  RiderMember,
} from '../types/cycling';

export function haversineMiles(
  a: {lat: number; lng: number},
  b: {lat: number; lng: number}
): number {
  const R = 3958.8; // Earth radius in miles
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function computeTrackDistanceMi(points: Array<{lat: number; lng: number}>): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMiles(points[i - 1], points[i]);
  }
  return Number(total.toFixed(2));
}

export function metersToFeet(meters: number): number {
  return meters * 3.28084;
}

export function computeElevationGainFt(samples: ElevationSample[]): number {
  if (samples.length < 2) return 0;
  let gain = 0;
  // Smooth micro-jitter (< 3 ft) while preserving authentic climb totals
  for (let i = 1; i < samples.length; i++) {
    const diff = samples[i].elevationFt - samples[i - 1].elevationFt;
    if (diff > 2.5) {
      gain += diff;
    }
  }
  return Math.round(gain);
}

export function interpolateElevationFromProfile(
  lat: number,
  lng: number,
  profile: ElevationSample[]
): number | null {
  if (!profile || profile.length === 0) return null;
  let bestDist = Infinity;
  let bestElev: number | null = null;
  for (const s of profile) {
    const d = haversineMiles({lat, lng}, {lat: s.lat, lng: s.lng});
    if (d < bestDist) {
      bestDist = d;
      bestElev = s.elevationFt;
    }
  }
  // Use cached route elevation if rider is within 0.6 miles of the route
  return bestDist <= 0.6 ? bestElev : null;
}

export function buildElevationSamplesFromPoints(
  points: LatLngPoint[]
): ElevationSample[] {
  if (points.length === 0) return [];
  let runningDistMi = 0;
  let lastKnownElevFt = 0;
  for (const pt of points) {
    if (pt.elevationM != null) {
      lastKnownElevFt = Math.round(metersToFeet(pt.elevationM));
      break;
    }
  }

  return points.map((pt, i) => {
    if (i > 0) {
      runningDistMi += haversineMiles(points[i - 1], pt);
    }
    const elevFt =
      pt.elevationM != null ? Math.round(metersToFeet(pt.elevationM)) : lastKnownElevFt;
    lastKnownElevFt = elevFt;
    return {
      distanceMi: Number(runningDistMi.toFixed(2)),
      elevationFt: elevFt,
      lat: pt.lat,
      lng: pt.lng,
      gradePct: 0,
      ...(pt.heartRateBpm != null
        ? {heartRateBpm: Math.round(pt.heartRateBpm)}
        : {}),
    };
  });
}

export function downsamplePath<T>(items: T[], maxItems: number): T[] {
  if (items.length <= maxItems) return items;
  const step = (items.length - 1) / (maxItems - 1);
  const out: T[] = [];
  for (let i = 0; i < maxItems; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

export function formatDuration(totalMinutes: number): string {
  const hrs = Math.floor(totalMinutes / 60);
  const mins = Math.round(totalMinutes % 60);
  return `${hrs}h ${String(mins).padStart(2, '0')}m`;
}

export function downloadEventJson(event: RideEvent) {
  const blob = new Blob([JSON.stringify(event, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${event.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildGpxXml(
  trackName: string,
  path: Array<{lat: number; lng: number}>,
  elevationProfile: ElevationSample[]
): string {
  const hasHeartRate = elevationProfile.some((s) => s.heartRateBpm != null);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    hasHeartRate
      ? '<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">'
      : '<gpx version="1.1" creator="Weekend Pulse" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${escapeXml(trackName)}</name></metadata>`,
    '  <trk>',
    `    <name>${escapeXml(trackName)}</name>`,
    '    <trkseg>',
  ];

  for (let i = 0; i < path.length; i++) {
    const pt = path[i];
    const sample =
      elevationProfile.length > 0
        ? elevationProfile[
            Math.min(
              elevationProfile.length - 1,
              Math.round(
                (i / Math.max(1, path.length - 1)) * (elevationProfile.length - 1)
              )
            )
          ]
        : undefined;
    const eleMeters =
      sample != null ? (sample.elevationFt / 3.28084).toFixed(1) : null;
    const hrBpm =
      sample?.heartRateBpm != null ? Math.round(sample.heartRateBpm) : null;

    if (eleMeters !== null || hrBpm !== null) {
      const innerParts: string[] = [];
      if (eleMeters !== null) innerParts.push(`<ele>${eleMeters}</ele>`);
      if (hrBpm !== null) {
        innerParts.push(
          `<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${hrBpm}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>`
        );
      }
      lines.push(
        `      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lng.toFixed(6)}">${innerParts.join('')}</trkpt>`
      );
    } else {
      lines.push(
        `      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lng.toFixed(6)}" />`
      );
    }
  }

  lines.push('    </trkseg>', '  </trk>', '</gpx>');
  return lines.join('\n');
}

function triggerGpxDownload(xml: string, baseSlug: string) {
  const safeName = baseSlug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  const blob = new Blob([xml], {type: 'application/gpx+xml'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName || 'bay-peloton-ride'}.gpx`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadRouteGpx(route: CyclingRoute) {
  const xml = buildGpxXml(route.name, route.path, route.elevationProfile);
  triggerGpxDownload(xml, route.id || route.name);
}

export function downloadEventGpx(event: RideEvent) {
  const xml = buildGpxXml(event.routeName || event.title, event.path, event.elevationProfile);
  triggerGpxDownload(xml, event.id || event.routeName);
}

export interface ParsedGpxRide {
  name: string;
  date: string;
  points: LatLngPoint[];
  distanceMi: number;
  elevationGainFt: number;
  durationMin: number;
  elevationProfile: ElevationSample[];
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  biometricSamples?: BiometricSample[];
}

function extractGpxPointBiometrics(node: Element): {
  heartRateBpm?: number;
  systolicMmHg?: number;
  diastolicMmHg?: number;
} {
  let heartRateBpm: number | undefined;
  let systolicMmHg: number | undefined;
  let diastolicMmHg: number | undefined;

  const descendants = node.getElementsByTagName('*');
  for (let i = 0; i < descendants.length; i++) {
    const el = descendants[i];
    const local = (el.localName || el.nodeName.split(':').pop() || '').toLowerCase();
    const raw = (el.textContent ?? '').trim();
    if (!raw) continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;

    if (
      heartRateBpm === undefined &&
      (local === 'hr' || local === 'heartrate' || local === 'bpm') &&
      num >= 30 &&
      num <= 240
    ) {
      heartRateBpm = Math.round(num);
    } else if (
      systolicMmHg === undefined &&
      (local === 'sys' || local === 'systolic' || local === 'sbp') &&
      num >= 60 &&
      num <= 260
    ) {
      systolicMmHg = Math.round(num);
    } else if (
      diastolicMmHg === undefined &&
      (local === 'dia' || local === 'diastolic' || local === 'dbp') &&
      num >= 35 &&
      num <= 160
    ) {
      diastolicMmHg = Math.round(num);
    }
  }

  return {heartRateBpm, systolicMmHg, diastolicMmHg};
}

export function parseGpxText(xmlText: string): ParsedGpxRide {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Invalid GPX XML file.');
  }

  const nameEl =
    doc.querySelector('trk > name') ??
    doc.querySelector('rte > name') ??
    doc.querySelector('metadata > name');
  const rawName = (nameEl?.textContent ?? '').trim().slice(0, 100);

  let rawNodes = Array.from(doc.querySelectorAll('trkpt'));
  if (rawNodes.length < 2) {
    rawNodes = Array.from(doc.querySelectorAll('rtept'));
  }
  if (rawNodes.length < 2) {
    throw new Error('GPX file must contain at least 2 track or route points.');
  }

  const allPoints: LatLngPoint[] = [];
  for (const node of rawNodes) {
    const lat = Number(node.getAttribute('lat'));
    const lng = Number(node.getAttribute('lon'));
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      continue;
    }

    const eleText = node.querySelector('ele')?.textContent;
    const eleNum = eleText != null ? Number(eleText) : NaN;
    const elevationM =
      Number.isFinite(eleNum) && eleNum >= -500 && eleNum <= 9000
        ? eleNum
        : undefined;

    const timeText = node.querySelector('time')?.textContent;
    const parsedTime = timeText ? Date.parse(timeText) : NaN;
    const timestamp = Number.isFinite(parsedTime) ? parsedTime : undefined;

    const bio = extractGpxPointBiometrics(node);

    allPoints.push({
      lat,
      lng,
      elevationM,
      timestamp,
      ...(bio.heartRateBpm !== undefined ? {heartRateBpm: bio.heartRateBpm} : {}),
      ...(bio.systolicMmHg !== undefined ? {systolicMmHg: bio.systolicMmHg} : {}),
      ...(bio.diastolicMmHg !== undefined ? {diastolicMmHg: bio.diastolicMmHg} : {}),
    });
  }

  if (allPoints.length < 2) {
    throw new Error('GPX file had fewer than 2 valid coordinates.');
  }

  const points = downsamplePath(allPoints, 1200);
  const distanceMi = computeTrackDistanceMi(points);
  const fullSamples = buildElevationSamplesFromPoints(points);
  const samples = downsamplePath(fullSamples, 96);
  const elevationGainFt = computeElevationGainFt(samples);

  const hrValues = allPoints
    .map((p) => p.heartRateBpm)
    .filter((v): v is number => v !== undefined);
  const avgHeartRateBpm =
    hrValues.length > 0
      ? Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length)
      : undefined;
  const maxHeartRateBpm =
    hrValues.length > 0 ? Math.max(...hrValues) : undefined;

  const explicitBioSamples: BiometricSample[] = [];
  let runningDistMi = 0;
  for (let i = 0; i < allPoints.length; i++) {
    const p = allPoints[i];
    if (i > 0) runningDistMi += haversineMiles(allPoints[i - 1], p);
    if (p.systolicMmHg !== undefined || p.diastolicMmHg !== undefined) {
      explicitBioSamples.push({
        timestamp: p.timestamp
          ? new Date(p.timestamp).toISOString()
          : new Date().toISOString(),
        lat: p.lat,
        lng: p.lng,
        elevationFt: p.elevationM != null ? Math.round(metersToFeet(p.elevationM)) : 0,
        distanceMi: Number(runningDistMi.toFixed(2)),
        ...(p.heartRateBpm !== undefined ? {heartRateBpm: p.heartRateBpm} : {}),
        ...(p.systolicMmHg !== undefined ? {systolicMmHg: p.systolicMmHg} : {}),
        ...(p.diastolicMmHg !== undefined ? {diastolicMmHg: p.diastolicMmHg} : {}),
        source: 'GPX Wearable',
      });
    }
  }

  const firstTs = allPoints.find((p) => p.timestamp != null)?.timestamp;
  const lastTs = [...allPoints].reverse().find((p) => p.timestamp != null)?.timestamp;
  const durationMin =
    firstTs && lastTs && lastTs > firstTs
      ? Math.max(5, Math.round((lastTs - firstTs) / 60000))
      : Math.max(15, Math.round((distanceMi / 14) * 60));

  const date =
    firstTs != null
      ? new Date(firstTs).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);

  return {
    name: rawName || 'Imported GPX Trip',
    date,
    points,
    distanceMi,
    elevationGainFt,
    durationMin,
    elevationProfile: samples,
    ...(avgHeartRateBpm !== undefined ? {avgHeartRateBpm} : {}),
    ...(maxHeartRateBpm !== undefined ? {maxHeartRateBpm} : {}),
    ...(explicitBioSamples.length > 0
      ? {biometricSamples: explicitBioSamples.slice(0, 120)}
      : {}),
  };
}

function escapeIcsText(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function parseStartTimeTo24h(timeStr: string): {hours: number; minutes: number} {
  const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!m) return {hours: 7, minutes: 30};
  let hours = Number(m[1]);
  const minutes = Number(m[2]);
  const ampm = m[3]?.toUpperCase();
  if (ampm === 'PM' && hours < 12) hours += 12;
  if (ampm === 'AM' && hours === 12) hours = 0;
  return {
    hours: Math.max(0, Math.min(23, hours)),
    minutes: Math.max(0, Math.min(59, minutes)),
  };
}

export interface NextRideCalendarInput {
  title: string;
  date: string;
  startTime: string;
  meetupSpot: string;
  distanceMi: number;
  elevationGainFt: number;
  durationMin?: number;
  notes?: string;
  routeUrl?: string;
}

export function downloadNextRideIcs(input: NextRideCalendarInput) {
  const [yr, mo, dy] = input.date.split('-').map((n) => Number(n));
  const startDate = new Date(
    Number.isFinite(yr) ? yr : new Date().getFullYear(),
    Number.isFinite(mo) ? mo - 1 : new Date().getMonth(),
    Number.isFinite(dy) ? dy : new Date().getDate()
  );
  const {hours, minutes} = parseStartTimeTo24h(input.startTime);
  startDate.setHours(hours, minutes, 0, 0);
  const durMs = Math.max(60, input.durationMin ?? 165) * 60 * 1000;
  const endDate = new Date(startDate.getTime() + durMs);

  const fmtLocal = (d: Date) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
      d.getDate()
    ).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(
      d.getMinutes()
    ).padStart(2, '0')}00`;

  const descriptionLines = [
    `Weekend Pulse Social Crew — ${input.distanceMi} mi · +${input.elevationGainFt.toLocaleString()} ft`,
    input.notes?.trim() || '',
    input.routeUrl ? `Live Route & Map: ${input.routeUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Weekend Pulse//Weekend Crew Meetup//EN',
    'BEGIN:VEVENT',
    `UID:weekend-pulse-${input.date}-${Date.now()}@weekendpulse.local`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`,
    `DTSTART:${fmtLocal(startDate)}`,
    `DTEND:${fmtLocal(endDate)}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
    `LOCATION:${escapeIcsText(input.meetupSpot)}`,
    `DESCRIPTION:${escapeIcsText(descriptionLines)}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Weekend Pulse meetup starts in 30 minutes',
    'TRIGGER:-PT30M',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];

  const blob = new Blob([lines.join('\r\n')], {
    type: 'text/calendar;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bay-peloton-${input.date}.ics`;
  a.click();
  URL.revokeObjectURL(url);
}

export function buildGoogleCalendarUrl(input: NextRideCalendarInput): string {
  const [yr, mo, dy] = input.date.split('-').map((n) => Number(n));
  const {hours, minutes} = parseStartTimeTo24h(input.startTime);
  const startDate = new Date(
    Number.isFinite(yr) ? yr : new Date().getFullYear(),
    Number.isFinite(mo) ? mo - 1 : new Date().getMonth(),
    Number.isFinite(dy) ? dy : new Date().getDate(),
    hours,
    minutes,
    0,
    0
  );
  const durMs = Math.max(60, input.durationMin ?? 165) * 60 * 1000;
  const endDate = new Date(startDate.getTime() + durMs);

  const fmtUtc = (d: Date) =>
    d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

  const details = [
    `Weekend Pulse Social Crew — ${input.distanceMi} mi · +${input.elevationGainFt.toLocaleString()} ft`,
    input.notes?.trim() || '',
    input.routeUrl ? `Live Route & Map: ${input.routeUrl}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: input.title,
    dates: `${fmtUtc(startDate)}/${fmtUtc(endDate)}`,
    location: input.meetupSpot,
    details,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeCsvCell(value: string | number): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadRidersCsv(riders: RiderMember[]) {
  const headers = [
    'Rank',
    'Name',
    'City',
    'Pace Group',
    'Favorite Sport',
    'Gear / Bike',
    'Distance (mi)',
    'Elevation Gain (ft)',
    'Sessions',
    'Best Avg (mph)',
    'Weekend Streak',
    'Joined Year',
  ];
  const rows = riders.map((r, idx) => [
    idx + 1,
    r.name,
    r.city,
    r.paceGroup,
    r.favoriteSport ?? 'Cycling',
    r.bike,
    r.totalDistanceMi,
    r.totalElevationFt,
    r.ridesAttended,
    r.bestAvgMph,
    r.saturdayStreak,
    r.joinedYear,
  ]);
  const csv = [headers, ...rows]
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(','))
    .join('\r\n');

  const blob = new Blob([csv], {type: 'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `weekend-pulse-crew-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface ParsedHealthCsvResult {
  samples: BiometricSample[];
  importedCount: number;
  avgHeartRateBpm?: number;
  maxHeartRateBpm?: number;
  avgSystolicMmHg?: number;
  avgDiastolicMmHg?: number;
  updatedElevationProfile: ElevationSample[];
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseFlexibleNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[^\d.-]/g, '');
  if (!cleaned) return undefined;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : undefined;
}

export function parseHealthCsvText(
  csvText: string,
  trackPath: Array<{lat: number; lng: number}>,
  elevationProfile: ElevationSample[],
  fallbackStartIso?: string
): ParsedHealthCsvResult {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    throw new Error(
      'CSV file needs a header row and at least one Heart Rate or Blood Pressure row.'
    );
  }

  // Detect delimiter (comma, semicolon, or tab)
  const firstLine = lines[0];
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const delimiter =
    tabCount > commaCount && tabCount > semiCount
      ? '\t'
      : semiCount > commaCount
        ? ';'
        : ',';

  const rawHeaders = splitCsvLine(firstLine, delimiter).map((h) =>
    h.toLowerCase().replace(/\s+/g, ' ').trim()
  );

  const findCol = (matchers: RegExp[]): number =>
    rawHeaders.findIndex((h) => matchers.some((rx) => rx.test(h)));

  const tsCol = findCol([/timestamp/, /datetime/, /recorded/, /start ?date/, /creation ?date/]);
  const dateCol = findCol([/^date$/, /measurement date/, /day/]);
  const timeCol = findCol([/^time$/, /measurement time/]);
  const hrCol = findCol([/heart ?rate/, /^hr$/, /\bbpm\b/, /\bpulse\b/, /^value$/]);
  const sysCol = findCol([/systolic/, /\bsys\b/, /\bsbp\b/]);
  const diaCol = findCol([/diastolic/, /\bdia\b/, /\bdbp\b/]);
  const bpCombinedCol = findCol([/blood ?pressure/, /^bp$/]);
  const noteCol = findCol([/^note/, /comment/, /device/, /source/, /context/]);

  if (hrCol === -1 && sysCol === -1 && diaCol === -1 && bpCombinedCol === -1) {
    throw new Error(
      'Could not find Heart Rate (bpm / HR) or Blood Pressure (Systolic / Diastolic) columns in this CSV.'
    );
  }

  interface ParsedRow {
    tsMs?: number;
    iso: string;
    hr?: number;
    sys?: number;
    dia?: number;
    note?: string;
  }

  const parsedRows: ParsedRow[] = [];
  const baseDate = fallbackStartIso ? Date.parse(fallbackStartIso) : Date.now();
  const safeBaseMs = Number.isFinite(baseDate) ? baseDate : Date.now();

  for (let i = 1; i < lines.length && parsedRows.length < 250; i++) {
    const cells = splitCsvLine(lines[i], delimiter);
    if (cells.length === 0) continue;

    let hrRaw = hrCol >= 0 ? parseFlexibleNumber(cells[hrCol]) : undefined;
    let sysRaw = sysCol >= 0 ? parseFlexibleNumber(cells[sysCol]) : undefined;
    let diaRaw = diaCol >= 0 ? parseFlexibleNumber(cells[diaCol]) : undefined;

    if (
      (sysRaw === undefined || diaRaw === undefined) &&
      bpCombinedCol >= 0 &&
      cells[bpCombinedCol]
    ) {
      const m = cells[bpCombinedCol].match(/(\d{2,3})\s*[/\\-]\s*(\d{2,3})/);
      if (m) {
        sysRaw = Number(m[1]);
        diaRaw = Number(m[2]);
      }
    }

    const hr =
      hrRaw !== undefined && hrRaw >= 30 && hrRaw <= 240 ? Math.round(hrRaw) : undefined;
    const sys =
      sysRaw !== undefined && sysRaw >= 60 && sysRaw <= 260 ? Math.round(sysRaw) : undefined;
    const dia =
      diaRaw !== undefined && diaRaw >= 35 && diaRaw <= 160 ? Math.round(diaRaw) : undefined;

    if (hr === undefined && sys === undefined && dia === undefined) {
      continue;
    }

    let rawTimeStr = '';
    if (tsCol >= 0 && cells[tsCol]) {
      rawTimeStr = cells[tsCol];
    } else if (dateCol >= 0 && cells[dateCol]) {
      rawTimeStr =
        timeCol >= 0 && cells[timeCol]
          ? `${cells[dateCol]} ${cells[timeCol]}`
          : cells[dateCol];
    } else if (timeCol >= 0 && cells[timeCol]) {
      rawTimeStr = cells[timeCol];
    }

    const parsedMs = rawTimeStr ? Date.parse(rawTimeStr) : NaN;
    const tsMs = Number.isFinite(parsedMs) ? parsedMs : undefined;
    const iso = tsMs
      ? new Date(tsMs).toISOString()
      : new Date(safeBaseMs + i * 60_000).toISOString();

    const note =
      noteCol >= 0 && cells[noteCol] ? cells[noteCol].slice(0, 120) : undefined;

    parsedRows.push({tsMs, iso, hr, sys, dia, note});
  }

  if (parsedRows.length === 0) {
    throw new Error(
      'No valid heart rate (30-240 bpm) or blood pressure readings found in CSV rows.'
    );
  }

  // Sort by timestamp if timestamps are available
  const validTsList = parsedRows
    .map((r) => r.tsMs)
    .filter((v): v is number => v !== undefined);
  const hasTimeRange =
    validTsList.length >= 2 &&
    Math.max(...validTsList) > Math.min(...validTsList);

  if (hasTimeRange) {
    parsedRows.sort((a, b) => (a.tsMs ?? 0) - (b.tsMs ?? 0));
  }

  const minTs = hasTimeRange ? Math.min(...validTsList) : 0;
  const spanTs = hasTimeRange ? Math.max(1, Math.max(...validTsList) - minTs) : 1;

  const fallbackPath =
    trackPath.length > 0 ? trackPath : [{lat: 37.8591, lng: -122.4853}];
  const totalDistMi =
    elevationProfile.length > 0
      ? elevationProfile[elevationProfile.length - 1].distanceMi
      : computeTrackDistanceMi(fallbackPath);

  const samples: BiometricSample[] = parsedRows.map((row, idx) => {
    const t =
      hasTimeRange && row.tsMs !== undefined
        ? Math.max(0, Math.min(1, (row.tsMs - minTs) / spanTs))
        : parsedRows.length === 1
          ? 0.5
          : idx / (parsedRows.length - 1);

    const pathIdx = Math.min(
      fallbackPath.length - 1,
      Math.max(0, Math.round(t * (fallbackPath.length - 1)))
    );
    const coord = fallbackPath[pathIdx];

    let elevFt = 0;
    let distMi = Number((t * totalDistMi).toFixed(2));
    if (elevationProfile.length > 0) {
      const profIdx = Math.min(
        elevationProfile.length - 1,
        Math.max(0, Math.round(t * (elevationProfile.length - 1)))
      );
      elevFt = Math.round(elevationProfile[profIdx].elevationFt);
      distMi = Number(elevationProfile[profIdx].distanceMi.toFixed(2));
    }

    return {
      timestamp: row.iso,
      lat: coord.lat,
      lng: coord.lng,
      elevationFt: elevFt,
      distanceMi: distMi,
      ...(row.hr !== undefined ? {heartRateBpm: row.hr} : {}),
      ...(row.sys !== undefined ? {systolicMmHg: row.sys} : {}),
      ...(row.dia !== undefined ? {diastolicMmHg: row.dia} : {}),
      source: 'CSV Watch / BP Import',
      ...(row.note ? {note: row.note} : {}),
    };
  });

  const hrList = samples
    .map((s) => s.heartRateBpm)
    .filter((v): v is number => v !== undefined);
  const sysList = samples
    .map((s) => s.systolicMmHg)
    .filter((v): v is number => v !== undefined);
  const diaList = samples
    .map((s) => s.diastolicMmHg)
    .filter((v): v is number => v !== undefined);

  const avgHeartRateBpm =
    hrList.length > 0
      ? Math.round(hrList.reduce((a, b) => a + b, 0) / hrList.length)
      : undefined;
  const maxHeartRateBpm = hrList.length > 0 ? Math.max(...hrList) : undefined;
  const avgSystolicMmHg =
    sysList.length > 0
      ? Math.round(sysList.reduce((a, b) => a + b, 0) / sysList.length)
      : undefined;
  const avgDiastolicMmHg =
    diaList.length > 0
      ? Math.round(diaList.reduce((a, b) => a + b, 0) / diaList.length)
      : undefined;

  // Enrich elevationProfile with nearest imported heartRateBpm points when available
  const hrSamples = samples.filter((s) => s.heartRateBpm !== undefined);
  const updatedElevationProfile: ElevationSample[] = elevationProfile.map((ep) => {
    if (hrSamples.length === 0) return ep;
    let bestHr = ep.heartRateBpm;
    let bestDistDiff = Infinity;
    for (const hs of hrSamples) {
      const diff = Math.abs((hs.distanceMi ?? 0) - ep.distanceMi);
      if (diff < bestDistDiff) {
        bestDistDiff = diff;
        bestHr = hs.heartRateBpm;
      }
    }
    return bestHr !== undefined ? {...ep, heartRateBpm: bestHr} : ep;
  });

  return {
    samples,
    importedCount: samples.length,
    avgHeartRateBpm,
    maxHeartRateBpm,
    avgSystolicMmHg,
    avgDiastolicMmHg,
    updatedElevationProfile,
  };
}

export interface RouteProgressStats {
  onRoute: boolean;
  passedMi: number;
  remainingMi: number;
  upcomingGradePct: number | null;
}

export function computeRouteProgressAndGrade(
  pos: {lat: number; lng: number},
  route: CyclingRoute
): RouteProgressStats | null {
  const prof = route.elevationProfile;
  if (prof && prof.length >= 2) {
    let bestIdx = 0;
    let bestDistMi = Infinity;
    for (let i = 0; i < prof.length; i++) {
      const d = haversineMiles(pos, {lat: prof[i].lat, lng: prof[i].lng});
      if (d < bestDistMi) {
        bestDistMi = d;
        bestIdx = i;
      }
    }

    if (bestDistMi > 0.75) {
      return {
        onRoute: false,
        passedMi: 0,
        remainingMi: Number(route.distanceMi.toFixed(1)),
        upcomingGradePct: null,
      };
    }

    const current = prof[bestIdx];
    const remainingMi = Math.max(
      0,
      Number((route.distanceMi - current.distanceMi).toFixed(1))
    );

    let aheadIdx = Math.min(prof.length - 1, bestIdx + 1);
    while (
      aheadIdx < prof.length - 1 &&
      prof[aheadIdx].distanceMi - current.distanceMi < 0.2
    ) {
      aheadIdx += 1;
    }

    let upcomingGradePct: number | null = null;
    if (aheadIdx > bestIdx) {
      const ahead = prof[aheadIdx];
      const deltaMi = ahead.distanceMi - current.distanceMi;
      if (deltaMi > 0.02) {
        const deltaFt = ahead.elevationFt - current.elevationFt;
        const rawGrade = (deltaFt / (deltaMi * 5280)) * 100;
        upcomingGradePct = Number(
          Math.max(-25, Math.min(25, rawGrade)).toFixed(1)
        );
      }
    }

    return {
      onRoute: true,
      passedMi: Number(current.distanceMi.toFixed(1)),
      remainingMi,
      upcomingGradePct,
    };
  }

  if (route.path && route.path.length >= 2) {
    let bestIdx = 0;
    let bestDistMi = Infinity;
    for (let i = 0; i < route.path.length; i++) {
      const d = haversineMiles(pos, route.path[i]);
      if (d < bestDistMi) {
        bestDistMi = d;
        bestIdx = i;
      }
    }
    if (bestDistMi > 0.75) {
      return {
        onRoute: false,
        passedMi: 0,
        remainingMi: Number(route.distanceMi.toFixed(1)),
        upcomingGradePct: null,
      };
    }
    const passedMi = computeTrackDistanceMi(route.path.slice(0, bestIdx + 1));
    return {
      onRoute: true,
      passedMi: Number(passedMi.toFixed(1)),
      remainingMi: Math.max(0, Number((route.distanceMi - passedMi).toFixed(1))),
      upcomingGradePct: null,
    };
  }

  return null;
}

export async function resizePhotoToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a JPEG, PNG, or WebP photo.');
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
      throw new Error('Photo is still too large after compression. Try a smaller photo.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}


