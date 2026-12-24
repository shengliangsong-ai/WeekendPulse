import type {MediaRecord} from '../types/tracking';
import {downloadMediaRecord, getMediaFileExtension} from './mediaCaptureService';

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled';

export function canUseWebShare(files?: File[]): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return false;
  }
  if (files && files.length > 0) {
    if (typeof navigator.canShare !== 'function') return false;
    try {
      return navigator.canShare({files});
    } catch {
      return false;
    }
  }
  return true;
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function shareFileBlob(
  blob: Blob,
  fileName: string,
  title?: string,
  text?: string
): Promise<ShareOutcome> {
  const file = new File([blob], fileName, {
    type: blob.type || 'application/octet-stream',
  });

  if (canUseWebShare([file])) {
    try {
      await navigator.share({
        files: [file],
        ...(title ? {title} : {}),
        ...(text ? {text} : {}),
      });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to standard download if OS share sheet fails unexpectedly.
    }
  }

  triggerBlobDownload(blob, fileName);
  return 'downloaded';
}

export async function shareMediaRecords(
  records: MediaRecord[],
  title?: string
): Promise<ShareOutcome> {
  if (records.length === 0) return 'cancelled';

  const files = records.map((record) => {
    const ext = getMediaFileExtension(record.mimeType, record.mediaType);
    const ts = new Date(record.timestamp).toISOString().replace(/[:.]/g, '-');
    const name = `weekend-pulse-${record.mediaType}-${ts}.${ext}`;
    return new File([record.blob], name, {
      type: record.mimeType || record.blob.type || (record.mediaType === 'video' ? 'video/mp4' : 'image/jpeg'),
    });
  });

  if (canUseWebShare(files)) {
    try {
      await navigator.share({
        files,
        ...(title ? {title} : {}),
      });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }

  for (const record of records) {
    downloadMediaRecord(record);
  }
  return 'downloaded';
}
