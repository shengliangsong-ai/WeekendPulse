const LAST_BACKUP_KEY = 'weekend_pulse_last_backup_v1';

export interface LastBackupInfo {
  timestamp: number;
  kind: 'zip' | 'relay';
  sessionCount?: number;
}

export function recordBackupTimestamp(kind: 'zip' | 'relay', sessionCount?: number): void {
  try {
    const payload: LastBackupInfo = {
      timestamp: Date.now(),
      kind,
      ...(sessionCount != null ? {sessionCount} : {}),
    };
    window.localStorage.setItem(LAST_BACKUP_KEY, JSON.stringify(payload));
    window.dispatchEvent(new CustomEvent('wp-backup-updated', {detail: payload}));
  } catch {
    // Ignore storage quota/private mode errors
  }
}

export function loadLastBackupInfo(): LastBackupInfo | null {
  try {
    const raw = window.localStorage.getItem(LAST_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastBackupInfo>;
    if (typeof parsed.timestamp !== 'number' || !Number.isFinite(parsed.timestamp)) {
      return null;
    }
    return {
      timestamp: parsed.timestamp,
      kind: parsed.kind === 'relay' ? 'relay' : 'zip',
      ...(typeof parsed.sessionCount === 'number' ? {sessionCount: parsed.sessionCount} : {}),
    };
  } catch {
    return null;
  }
}

export function getBackupReminderState(info: LastBackupInfo | null, sessionCount: number): {
  overdue: boolean;
  label: string;
  daysAgo: number | null;
} {
  if (sessionCount === 0) {
    return {overdue: false, label: 'No trips to back up yet', daysAgo: null};
  }
  if (!info) {
    return {
      overdue: true,
      label: 'Not backed up yet — export a ZIP to protect your local trips',
      daysAgo: null,
    };
  }
  const ageMs = Math.max(0, Date.now() - info.timestamp);
  const daysAgo = Math.floor(ageMs / 86_400_000);
  const kindLabel = info.kind === 'relay' ? 'Transfer Relay' : 'ZIP';
  if (daysAgo === 0) {
    const mins = Math.max(1, Math.floor(ageMs / 60_000));
    const agoText = mins < 60 ? `${mins}m ago` : `${Math.floor(mins / 60)}h ago`;
    return {overdue: false, label: `Last backup: ${agoText} (${kindLabel})`, daysAgo: 0};
  }
  if (daysAgo >= 14) {
    return {
      overdue: true,
      label: `Last backup was ${daysAgo}d ago (${kindLabel}) — consider a fresh ZIP export`,
      daysAgo,
    };
  }
  return {
    overdue: false,
    label: `Last backup: ${daysAgo}d ago (${kindLabel})`,
    daysAgo,
  };
}
