import {jsPDF} from 'jspdf';
import QRCode from 'qrcode';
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

export async function downloadTripSummaryPdf(params: {
  session: TrackingSession;
  points: GpsPointRecord[];
  mediaList: MediaRecord[];
  speedUnit: SpeedUnit;
}): Promise<string> {
  const {session, points, mediaList, speedUnit} = params;
  const doc = new jsPDF({orientation: 'portrait', unit: 'mm', format: 'a4'});

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;
  let y = margin;

  // Clean Light Header Band
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 30, 3, 3, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(217, 119, 6);
  doc.text('WEEKEND PULSE  |  TRIP SUMMARY', margin + 5, y + 8);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  const titleLines = doc.splitTextToSize(
    toPdfSafeText(session.title),
    contentWidth - 10
  ) as string[];
  doc.text(titleLines.slice(0, 2), margin + 5, y + 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    toPdfSafeText(
      `${new Date(session.startTime).toLocaleString()}  |  ${points.length} GPS pts  |  ${mediaList.length} media`
    ),
    margin + 5,
    y + 25.5
  );
  y += 36;

  // 4 Key Metric Cards
  const distStr = `${formatDistance(session.totalDistanceM, speedUnit)} ${distanceUnitLabel(speedUnit)}`;
  const durStr = formatElapsedClock(session.totalDurationSec);
  const speedStr = `${formatSpeed(session.averageSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`;
  const elevStr =
    session.elevationSource === 'unavailable' && session.elevationGainM === 0
      ? 'Unavailable'
      : `+${formatElevation(session.elevationGainM, speedUnit)}`;

  const cards = [
    {label: 'DISTANCE', value: distStr},
    {label: 'DURATION', value: durStr},
    {label: 'AVG SPEED', value: speedStr},
    {label: 'ELEV GAIN', value: elevStr},
  ];
  const cardGap = 3;
  const cardW = (contentWidth - cardGap * 3) / 4;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  cards.forEach((c, idx) => {
    const x = margin + idx * (cardW + cardGap);
    doc.roundedRect(x, y, cardW, 17, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, x + 3, y + 5.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text(toPdfSafeText(c.value), x + 3, y + 12.5);
  });
  y += 23;

  // Secondary Metrics Line
  const extras: string[] = [
    `Max Speed: ${formatSpeed(session.maximumSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`,
    `Elev Loss: ${
      session.elevationSource === 'unavailable' && session.elevationLossM === 0
        ? 'Unavailable'
        : `-${formatElevation(session.elevationLossM, speedUnit)}`
    }`,
  ];
  if (session.avgHeartRateBpm) {
    extras.push(
      `Avg HR: ${session.avgHeartRateBpm} bpm${
        session.maxHeartRateBpm ? ` (Max ${session.maxHeartRateBpm})` : ''
      }`
    );
  }
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(toPdfSafeText(extras.join('   |   ')), margin, y);
  y += 8;

  // Coordinates & Addresses
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Start & End Coordinates', margin, y);
  y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  const startLine = session.startCoordinates
    ? `Start: ${session.startCoordinates.latitude.toFixed(5)}, ${session.startCoordinates.longitude.toFixed(5)}${
        session.startAddress ? ` - ${session.startAddress}` : ''
      }`
    : 'Start: Not recorded';
  const endLine = session.endCoordinates
    ? `End:   ${session.endCoordinates.latitude.toFixed(5)}, ${session.endCoordinates.longitude.toFixed(5)}${
        session.endAddress ? ` - ${session.endAddress}` : ''
      }`
    : 'End:   Not recorded';
  doc.text(toPdfSafeText(startLine), margin, y + 2);
  doc.text(toPdfSafeText(endLine), margin, y + 7);
  y += 14;

  // Vector Route Preview Box
  if (points.length >= 2) {
    const boxW = contentWidth;
    const boxH = 74;
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(margin, y, boxW, boxH, 3, 3, 'FD');

    const lats = points.map((p) => p.latitude);
    const lngs = points.map((p) => p.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const latSpan = Math.max(0.001, maxLat - minLat);
    const lngSpan = Math.max(0.001, maxLng - minLng);

    const padX = 12;
    const padY = 10;
    const toBoxXY = (lat: number, lng: number) => ({
      x: margin + padX + ((lng - minLng) / lngSpan) * (boxW - padX * 2),
      y: y + boxH - padY - ((lat - minLat) / latSpan) * (boxH - padY * 2),
    });

    doc.setDrawColor(234, 88, 12);
    doc.setLineWidth(1.1);
    for (let i = 1; i < points.length; i++) {
      const a = toBoxXY(points[i - 1].latitude, points[i - 1].longitude);
      const b = toBoxXY(points[i].latitude, points[i].longitude);
      doc.line(a.x, a.y, b.x, b.y);
    }

    const startXY = toBoxXY(points[0].latitude, points[0].longitude);
    const endXY = toBoxXY(
      points[points.length - 1].latitude,
      points[points.length - 1].longitude
    );
    doc.setFillColor(16, 185, 129);
    doc.circle(startXY.x, startXY.y, 1.8, 'F');
    doc.setFillColor(15, 23, 42);
    doc.circle(endXY.x, endXY.y, 1.8, 'F');

    y += boxH + 8;
  }

  // Optional Trip Notes
  if (session.notes?.trim()) {
    const safeNotes = toPdfSafeText(session.notes.trim());
    if (safeNotes) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      const noteLines = doc.splitTextToSize(safeNotes, contentWidth - 10) as string[];
      const maxNoteLines = Math.min(noteLines.length, 6);
      const noteBoxH = 11 + maxNoteLines * 4.2;
      if (y + noteBoxH > pageHeight - margin - 38) {
        doc.addPage();
        y = margin;
      }
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(margin, y, contentWidth, noteBoxH, 2.5, 2.5, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(15, 23, 42);
      doc.text('Trip Notes', margin + 5, y + 6);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(51, 65, 85);
      doc.text(noteLines.slice(0, maxNoteLines), margin + 5, y + 11.5);
      y += noteBoxH + 6;
    }
  }

  // Optional App Link + QR Code
  const shareUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://weekend-pulse.ai.studio';
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(shareUrl, {
      width: 180,
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  } catch {
    qrDataUrl = '';
  }

  const publishedClipLinks = mediaList
    .filter((m) => m.mediaType === 'video' && Boolean(m.youtubeUrl))
    .slice(0, 6);
  const extraClipLines = publishedClipLinks.length;
  const footerBoxHeight = 34 + (extraClipLines > 0 ? extraClipLines * 5 + 3 : 0);

  if (y + footerBoxHeight + 4 < pageHeight - margin) {
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(252, 211, 77);
    doc.roundedRect(margin, y, contentWidth, footerBoxHeight, 3, 3, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(120, 53, 15);
    doc.text('Tracked with Weekend Pulse', margin + 5, y + 8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    doc.text(
      'Open the app to import this trip ZIP/GPX and generate route recap videos.',
      margin + 5,
      y + 14.5
    );
    doc.setTextColor(37, 99, 235);
    doc.textWithLink(shareUrl, margin + 5, y + 21, {url: shareUrl});

    let linkY = y + 27;
    if (session.youtubeUrl) {
      doc.textWithLink(`Video: ${session.youtubeUrl}`, margin + 5, linkY, {
        url: session.youtubeUrl,
      });
      linkY += 5.5;
    }
    publishedClipLinks.forEach((clip, idx) => {
      if (!clip.youtubeUrl) return;
      const clipLabel = clip.youtubeTitle || clip.caption || `Original Clip #${idx + 1}`;
      const truncated = clipLabel.length > 36 ? `${clipLabel.slice(0, 35)}…` : clipLabel;
      doc.setFontSize(7.5);
      doc.textWithLink(`${truncated}: ${clip.youtubeUrl}`, margin + 5, linkY, {
        url: clip.youtubeUrl,
      });
      linkY += 5;
    });

    if (qrDataUrl) {
      const qrSize = 26;
      doc.addImage(qrDataUrl, 'PNG', margin + contentWidth - qrSize - 4, y + 4, qrSize, qrSize);
    }
  }

  const filename = `${session.id}-summary.pdf`;
  doc.save(filename);
  return filename;
}
