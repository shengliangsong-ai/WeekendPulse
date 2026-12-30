import {ChevronDown, ChevronUp, Clock, Loader2, ShieldCheck} from 'lucide-react';
import {
  clearSyncHistory,
  getSyncStorageHealth,
  loadSyncHistory,
  pruneStaleSyncSnapshots,
  removePendingSyncReceipt,
  type TripSyncSnapshot,
} from '../services/syncSettingsBundle';
import type {TrackingSession} from '../types/tracking';

export interface PendingReceiptState {
  kind: 'pair' | 'relay';
  id: string;
  uploadToken: string;
  pendingSnapshots: Record<string, TripSyncSnapshot>;
  pendingExportedIds: string[];
  pendingSettingsHash: string | null;
  pendingDeletedIds: string[];
  bytes?: number;
  totalFiles?: number;
  confirmed: boolean;
  acknowledgedAt: number | null;
}

interface SyncActivityFooterProps {
  open: boolean;
  sessions: TrackingSession[];
  pendingReceipt: PendingReceiptState | null;
  pairSentDone: boolean;
  hasRelayResult: boolean;
  onCommitPendingReceipt: (
    receipt: PendingReceiptState,
    acknowledgedAt: number | null,
    manual?: boolean
  ) => void;
  onClearPendingReceipt: () => void;
  showSyncHistory: boolean;
  onToggleSyncHistory: () => void;
  historyVersion: number;
  syncedVersion: number;
  onBumpHistoryVersion: () => void;
  onBumpSyncedVersion: () => void;
  onNotice: (msg: string) => void;
  formatBytes: (bytes: number) => string;
}

export function SyncActivityFooter({
  open,
  sessions,
  pendingReceipt,
  pairSentDone,
  hasRelayResult,
  onCommitPendingReceipt,
  onClearPendingReceipt,
  showSyncHistory,
  onToggleSyncHistory,
  historyVersion,
  syncedVersion,
  onBumpHistoryVersion,
  onBumpSyncedVersion,
  onNotice,
  formatBytes,
}: SyncActivityFooterProps) {
  void historyVersion;
  void syncedVersion;
  const history = open ? loadSyncHistory() : [];
  const storage = open ? getSyncStorageHealth() : null;
  const showHistoryBox =
    storage && (history.length > 0 || storage.tight || storage.snapshotCount > 0);

  return (
    <>
      {pendingReceipt && !pairSentDone && !hasRelayResult && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
            pendingReceipt.confirmed
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-semibold'
              : 'border-amber-300 bg-amber-50 text-amber-950'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            {pendingReceipt.confirmed ? (
              <>
                <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                Previous transfer confirmed received — marked synced!
              </>
            ) : (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-amber-700 shrink-0" />
                Waiting for receiver to confirm your last transfer (
                {pendingReceipt.pendingExportedIds.length} trip(s))…
              </>
            )}
          </span>
          {!pendingReceipt.confirmed && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onCommitPendingReceipt(pendingReceipt, Date.now(), true)}
                className="min-h-[28px] px-2.5 rounded-lg border border-amber-400 bg-white text-[11px] font-bold text-amber-900 hover:bg-amber-100"
              >
                Mark Synced
              </button>
              <button
                type="button"
                onClick={() => {
                  removePendingSyncReceipt(pendingReceipt.kind, pendingReceipt.id);
                  onClearPendingReceipt();
                }}
                className="min-h-[28px] px-2 rounded-lg text-[11px] text-amber-900/80 hover:bg-amber-100"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {showHistoryBox && storage && (
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={onToggleSyncHistory}
              className="inline-flex items-center gap-1.5 font-semibold text-slate-700 hover:text-slate-900 text-left"
            >
              <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>
                Recent sync activity ({history.length}) · {formatBytes(storage.syncBytes)} metadata
              </span>
              {showSyncHistory ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-500" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
              )}
            </button>
            {storage.tight && (
              <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded">
                Storage tight
              </span>
            )}
          </div>
          {storage.warning && (
            <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
              {storage.warning}
            </div>
          )}
          {showSyncHistory && (
            <div className="space-y-2 pt-1 border-t border-slate-200">
              {history.length === 0 ? (
                <div className="text-[11px] text-slate-500">No recent sync events yet.</div>
              ) : (
                <div className="divide-y divide-slate-200/80 max-h-40 overflow-y-auto bg-white rounded-lg border border-slate-200">
                  {history.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="min-w-0 truncate text-slate-800">
                        <span
                          className={`font-semibold ${
                            entry.direction === 'sent' ? 'text-sky-700' : 'text-emerald-700'
                          }`}
                        >
                          {entry.direction === 'sent' ? 'Sent' : 'Received'}
                        </span>{' '}
                        {entry.tripCount} trip(s)
                        {entry.deltaCount ? ` (${entry.deltaCount} delta)` : ''}
                        {entry.settingsIncluded ? ' + settings' : ''}
                        {entry.status === 'manual' ? ' · manual' : ''}
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums shrink-0">
                        {entry.bytes > 0 ? `${formatBytes(entry.bytes)} · ` : ''}
                        {new Date(entry.timestamp).toLocaleTimeString([], {
                          hour: 'numeric',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="text-slate-500">
                  {storage.snapshotCount} snapshot(s) · {storage.tombstoneCount} tombstone(s)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const removed = pruneStaleSyncSnapshots(new Set(sessions.map((s) => s.id)));
                      onBumpSyncedVersion();
                      onBumpHistoryVersion();
                      onNotice(
                        removed > 0
                          ? `Cleaned up ${removed} stale sync record(s).`
                          : 'No stale sync records found.'
                      );
                    }}
                    className="px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100"
                  >
                    Clean up stale
                  </button>
                  {history.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        clearSyncHistory();
                        onBumpHistoryVersion();
                      }}
                      className="px-2 py-1 rounded text-slate-500 hover:bg-slate-200/70"
                    >
                      Clear log
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
