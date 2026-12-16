import {jsPDF} from 'jspdf';
import QRCode from 'qrcode';
import type {
  CyclingRoute,
  MeetPoint,
  MeetupRsvp,
  NextSaturdayRide,
  OwnerProfile,
  RideEvent,
} from '../types/cycling';
import {formatDuration} from './geoUtils';

const DEFAULT_GITHUB_REPO_URL = 'https://github.com/Shengliang/BayPeloton.git';

export interface BuildEventPdfOptions {
  event: RideEvent;
  ownerProfile?: OwnerProfile | null;
  route?: CyclingRoute | null;
  meetPoints?: MeetPoint[];
  rsvps?: MeetupRsvp[];
  shareUrl?: string;
}

function toPdfSafeText(input: string): string {
  return String(input ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022|\u00B7/g, '|')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E\r\n]/g, '')
    .trim();
}

function safeHttpUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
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

function resolveGithubRepoUrl(ownerProfile?: OwnerProfile | null): string {
  return safeHttpUrl(ownerProfile?.githubRepoUrl) ?? DEFAULT_GITHUB_REPO_URL;
}

function resolvePublicAppUrl(ownerProfile?: OwnerProfile | null): string {
  const fromProfile = safeHttpUrl(ownerProfile?.publicAppUrl);
  if (fromProfile) return fromProfile.replace(/\/$/, '');
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://weekend-pulse.local';
}

export function buildPinnedMeetupEventSnapshot(params: {
  pinnedNext: NextSaturdayRide;
  pinnedRoute: CyclingRoute;
  baseEvent?: RideEvent;
  meetPoints: MeetPoint[];
  rsvpCount: number;
}): RideEvent {
  const {pinnedNext, pinnedRoute, baseEvent, meetPoints, rsvpCount} = params;
  return {
    id: baseEvent?.id ?? `${pinnedNext.date}-${pinnedRoute.id}`,
    title: pinnedRoute.name,
    activityType: pinnedRoute.activityType ?? 'Cycling',
    date: pinnedNext.date,
    startTime: pinnedNext.startTime,
    region: pinnedRoute.region,
    routeId: pinnedRoute.id,
    routeName: pinnedRoute.name,
    distanceMi: pinnedRoute.distanceMi,
    elevationGainFt: pinnedRoute.elevationGainFt,
    durationMin: pinnedRoute.estimatedDurationMin,
    avgSpeedMph:
      baseEvent?.avgSpeedMph ??
      Number(
        (
          pinnedRoute.distanceMi /
          Math.max(0.25, pinnedRoute.estimatedDurationMin / 60)
        ).toFixed(1)
      ),
    riderCount: Math.max(1, rsvpCount || (baseEvent?.riderCount ?? 1)),
    attendeeIds: baseEvent?.attendeeIds ?? [],
    topClimbers: baseEvent?.topClimbers ?? [],
    notes: pinnedNext.notes || pinnedRoute.description,
    path: pinnedRoute.path,
    elevationProfile: pinnedRoute.elevationProfile,
    status: 'upcoming',
    meetPoints: meetPoints.length > 0 ? meetPoints : pinnedNext.meetPoints,
    photos: baseEvent?.photos,
    externalPhotoLinks: baseEvent?.externalPhotoLinks,
    youtubeUrl: baseEvent?.youtubeUrl,
    youtubeTitle: baseEvent?.youtubeTitle,
    aiDebrief: baseEvent?.aiDebrief,
  };
}

export async function generateEventPdfBlob(
  options: BuildEventPdfOptions
): Promise<{blob: Blob; filename: string}> {
  const {event, ownerProfile, route, meetPoints, rsvps, shareUrl} = options;
  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
  };

  const addSectionHeader = (title: string) => {
    ensureSpace(12);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42); // slate-900
    doc.text(toPdfSafeText(title), margin, y);
    y += 2;
    doc.setDrawColor(226, 232, 240); // slate-200
    doc.setLineWidth(0.35);
    doc.line(margin, y, pageWidth - margin, y);
    y += 5;
  };

  const groupName = toPdfSafeText(
    ownerProfile?.groupName || 'Weekend Pulse Social Crew'
  );
  const organizerName = toPdfSafeText(
    ownerProfile?.ownerName || event.recordedBy || 'Weekend Organizer'
  );
  const eventTitle = toPdfSafeText(event.routeName || event.title);
  const sportLabel = toPdfSafeText(event.activityType ?? 'Cycling');
  const githubRepoUrl = resolveGithubRepoUrl(ownerProfile);
  const baseAppUrl = resolvePublicAppUrl(ownerProfile);
  const targetShareUrl =
    safeHttpUrl(shareUrl) ??
    (event.status === 'upcoming' && route
      ? `${baseAppUrl}/?route=${encodeURIComponent(route.id)}`
      : `${baseAppUrl}/?event=${encodeURIComponent(event.id)}`);

  // Top Header Banner
  doc.setFillColor(15, 23, 42); // slate-900
  doc.roundedRect(margin, y, contentWidth, 34, 3, 3, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(251, 191, 36); // amber-400
  doc.text(
    `${groupName.toUpperCase()}  |  ${sportLabel.toUpperCase()}  |  ${
      event.status === 'upcoming' ? 'UPCOMING MEETUP' : 'WEEKEND EVENT SUMMARY'
    }`,
    margin + 5,
    y + 8
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(255, 255, 255);
  const titleLines = doc.splitTextToSize(eventTitle, contentWidth - 10) as string[];
  doc.text(titleLines.slice(0, 2), margin + 5, y + 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text(
    toPdfSafeText(
      `${event.date} at ${event.startTime}  |  ${event.region}  |  Host: ${organizerName}`
    ),
    margin + 5,
    y + 29
  );
  y += 40;

  // Key Metrics Box Grid
  const stats = [
    {label: 'DISTANCE', value: `${event.distanceMi} mi`},
    {
      label: 'ELEVATION GAIN',
      value: `+${event.elevationGainFt.toLocaleString()} ft`,
    },
    {label: 'DURATION', value: formatDuration(event.durationMin)},
    {
      label: 'PARTICIPANTS',
      value: `${Math.max(event.riderCount, rsvps?.length ?? 0)} crew`,
    },
  ];

  const cardGap = 3;
  const cardWidth = (contentWidth - cardGap * 3) / 4;
  doc.setFillColor(248, 250, 252); // slate-50
  doc.setDrawColor(226, 232, 240);
  stats.forEach((stat, idx) => {
    const x = margin + idx * (cardWidth + cardGap);
    doc.roundedRect(x, y, cardWidth, 16, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(stat.label, x + 3, y + 5.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(toPdfSafeText(stat.value), x + 3, y + 12.5);
  });
  y += 22;

  // Optional Biometrics Row
  if (
    event.avgHeartRateBpm !== undefined ||
    (event.avgSystolicMmHg !== undefined && event.avgDiastolicMmHg !== undefined) ||
    event.avgSpeedMph > 0
  ) {
    const bioParts: string[] = [];
    if (event.avgSpeedMph > 0) bioParts.push(`Avg Speed: ${event.avgSpeedMph} mph`);
    if (event.avgHeartRateBpm !== undefined) {
      bioParts.push(
        `Heart Rate: ${event.avgHeartRateBpm} bpm avg${
          event.maxHeartRateBpm ? ` / ${event.maxHeartRateBpm} bpm max` : ''
        }`
      );
    }
    if (
      event.avgSystolicMmHg !== undefined &&
      event.avgDiastolicMmHg !== undefined
    ) {
      bioParts.push(
        `Blood Pressure: ${event.avgSystolicMmHg}/${event.avgDiastolicMmHg} mmHg`
      );
    }
    if (bioParts.length > 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(71, 85, 105);
      doc.text(toPdfSafeText(bioParts.join('   |   ')), margin, y);
      y += 7;
    }
  }

  // Event Notes & Route Overview
  const notesText = toPdfSafeText(
    event.notes ||
      route?.description ||
      'Weekend social outdoor session focused on work-life health, scenic miles, and community connection.'
  );
  addSectionHeader('Weekend Event Details');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(51, 65, 85);
  const noteLines = doc.splitTextToSize(notesText, contentWidth) as string[];
  ensureSpace(noteLines.length * 4.6 + 4);
  doc.text(noteLines, margin, y);
  y += noteLines.length * 4.6 + 5;

  // Meet Points & Schedule
  const activeMeetPoints =
    meetPoints && meetPoints.length > 0 ? meetPoints : event.meetPoints ?? [];
  if (activeMeetPoints.length > 0) {
    addSectionHeader(
      `Meet Points & Check-In Schedule (${activeMeetPoints.length})`
    );
    activeMeetPoints.forEach((mp, idx) => {
      const mpHeadline = `${idx + 1}. ${mp.name}  |  ${mp.arrivalTime} (${mp.stopDurationMin} min stop)`;
      const mpDetails = [
        mp.notes ? toPdfSafeText(mp.notes) : '',
        mp.lat !== undefined && mp.lng !== undefined
          ? `GPS: ${mp.lat.toFixed(5)}, ${mp.lng.toFixed(5)}`
          : '',
      ]
        .filter(Boolean)
        .join('  |  ');

      const detailLines = mpDetails
        ? (doc.splitTextToSize(mpDetails, contentWidth - 6) as string[])
        : [];
      ensureSpace(9 + detailLines.length * 4.2);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(toPdfSafeText(mpHeadline), margin + 2, y);
      y += 4.5;

      if (detailLines.length > 0) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.5);
        doc.setTextColor(71, 85, 105);
        doc.text(detailLines, margin + 5, y);
        y += detailLines.length * 4.2;
      }
      y += 2;
    });
    y += 2;
  }

  // Confirmed Crew / Top Climbers
  if (rsvps && rsvps.length > 0) {
    addSectionHeader(`Confirmed Crew (${rsvps.length})`);
    const rosterLines = rsvps
      .slice(0, 18)
      .map(
        (r) =>
          `- ${toPdfSafeText(r.name)} (${toPdfSafeText(r.activityType)})${
            r.meetPointName ? ` @ ${toPdfSafeText(r.meetPointName)}` : ''
          }`
      );
    if (rsvps.length > 18) {
      rosterLines.push(`...and ${rsvps.length - 18} more confirmed crew members.`);
    }
    ensureSpace(rosterLines.length * 4.4 + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text(rosterLines, margin + 2, y);
    y += rosterLines.length * 4.4 + 4;
  } else if (event.topClimbers && event.topClimbers.length > 0) {
    addSectionHeader('Session Highlights & Top Climbers');
    const climberLines = event.topClimbers.slice(0, 6).map(
      (c, i) =>
        `${i + 1}. ${toPdfSafeText(c.name)}  |  +${c.elevationFt.toLocaleString()} ft  |  ${c.avgMph} mph`
    );
    ensureSpace(climberLines.length * 4.5 + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text(climberLines, margin + 2, y);
    y += climberLines.length * 4.5 + 4;
  }

  // Approved Multi-Angle Photo Albums & Recap Video
  const approvedAlbums = (event.externalPhotoLinks ?? []).filter(
    (l) => l.status === 'approved'
  );
  const safeYoutube = safeHttpUrl(event.youtubeUrl);
  if (approvedAlbums.length > 0 || safeYoutube) {
    addSectionHeader('Multi-Angle Photo Albums & Video Recap');
    if (safeYoutube) {
      ensureSpace(9);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(185, 28, 28);
      doc.text('YouTube Video Recap:', margin + 2, y);
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(37, 99, 235);
      doc.textWithLink(safeYoutube, margin + 40, y, {url: safeYoutube});
      y += 6;
    }
    approvedAlbums.slice(0, 8).forEach((album) => {
      const albumHref = safeHttpUrl(album.url);
      const label = toPdfSafeText(
        `[${album.provider}] ${album.title}${
          album.angleTag ? ` (${album.angleTag})` : ''
        } - by ${album.submittedBy}`
      );
      ensureSpace(10);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.setTextColor(15, 23, 42);
      doc.text(label, margin + 2, y);
      y += 4;
      if (albumHref) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(37, 99, 235);
        const displayHref =
          albumHref.length > 82 ? `${albumHref.slice(0, 79)}...` : albumHref;
        doc.textWithLink(displayHref, margin + 4, y, {url: albumHref});
        y += 5;
      }
    });
    y += 2;
  }

  // New User Onboarding + GitHub Clone Section (with QR Code)
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(targetShareUrl, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {dark: '#0f172a', light: '#ffffff'},
    });
  } catch {
    qrDataUrl = '';
  }

  const onboardingBoxHeight = 68;
  ensureSpace(onboardingBoxHeight + 8);

  doc.setFillColor(255, 251, 235); // amber-50
  doc.setDrawColor(252, 211, 77); // amber-300
  doc.setLineWidth(0.45);
  doc.roundedRect(margin, y, contentWidth, onboardingBoxHeight, 3, 3, 'FD');

  const boxInnerX = margin + 5;
  const textColWidth = qrDataUrl ? contentWidth - 46 : contentWidth - 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(120, 53, 15); // amber-900
  doc.text(
    'First-Time User? Access This App or Clone It From GitHub',
    boxInnerX,
    y + 7.5
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    'New to Weekend Pulse? Open our live meetup page or clone our open-source web app:',
    boxInnerX,
    y + 13
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Live Event Link:', boxInnerX, y + 19);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(37, 99, 235);
  const shortShareUrl =
    targetShareUrl.length > 64
      ? `${targetShareUrl.slice(0, 61)}...`
      : targetShareUrl;
  doc.textWithLink(shortShareUrl, boxInnerX + 27, y + 19, {url: targetShareUrl});

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('GitHub Repo:', boxInnerX, y + 24.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(37, 99, 235);
  doc.textWithLink(githubRepoUrl, boxInnerX + 27, y + 24.5, {
    url: githubRepoUrl,
  });

  doc.setFont('courier', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  const cloneCmd = `git clone ${githubRepoUrl}`;
  const cloneLines = doc.splitTextToSize(cloneCmd, textColWidth) as string[];
  doc.text(cloneLines, boxInnerX, y + 31);

  const stepsY = y + 37 + (cloneLines.length - 1) * 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  const setupSteps = [
    '1. Clone from GitHub (git clone + npm install) or Fork & import in Google AI Studio.',
    '2. Copy .env.example to .env and add your VITE_GOOGLE_MAPS_API_KEY.',
    '3. Run npm run dev (port 3000), then click "Claim Owner" to lock your site.',
    '4. On iPhone Safari, tap Share -> Add to Home Screen for the mobile app.',
  ];
  doc.text(setupSteps, boxInnerX, stepsY);

  if (qrDataUrl) {
    const qrSize = 32;
    const qrX = margin + contentWidth - qrSize - 5;
    const qrY = y + 8;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(qrX - 1.5, qrY - 1.5, qrSize + 3, qrSize + 3, 2, 2, 'FD');
    doc.addImage(qrDataUrl, 'PNG', qrX, qrY, qrSize, qrSize);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text('Scan to open event', qrX + qrSize / 2, qrY + qrSize + 5.5, {
      align: 'center',
    });
  }

  y += onboardingBoxHeight + 6;

  // Footer
  ensureSpace(8);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    toPdfSafeText(
      `Generated by Weekend Pulse (${groupName}) | ${new Date().toISOString().slice(0, 10)}`
    ),
    margin,
    pageHeight - 8
  );

  const safeSlug = (event.id || event.routeName || 'weekend-event')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  const filename = `${safeSlug || 'weekend-pulse-event'}.pdf`;
  const blob = doc.output('blob');
  return {blob, filename};
}

export async function downloadEventPdf(
  options: BuildEventPdfOptions
): Promise<string> {
  const {blob, filename} = await generateEventPdfBlob(options);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
}
