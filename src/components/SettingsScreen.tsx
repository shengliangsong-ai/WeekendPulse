import {
  Activity,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  HardDrive,
  Heart,
  Layers,
  Mountain,
  RefreshCw,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  runElevationDiagnostic,
  type ElevationDiagnosticReport,
} from '../services/elevationService';
import {idbCache} from '../services/indexedDb';
import {
  downloadBuiltInOfflineMapPack,
  importCustomGeoJsonMapAsset,
} from '../services/offlineMapPackService';
import {
  APP_BUILD_TIME,
  APP_VERSION,
  checkForAppUpdate,
  formatBuildDate,
  reloadToLatestVersion,
} from '../services/pwaUpdate';
import {trackingSessionController} from '../services/sessionManager';
import {exportSessionsToZipArchive} from '../services/syncArchiveService';
import {isWebBluetoothSupported} from '../services/wearableBluetooth';
import type {
  MapAssetRecord,
  StorageQuotaInfo,
  UserPreferences,
} from '../types/tracking';
import {PWAInstallButton} from './PWAInstallButton';

interface SettingsScreenProps {
  prefs: UserPreferences;
  onUpdatePrefs: (next: UserPreferences) => void;
}

export function SettingsScreen({prefs, onUpdatePrefs}: SettingsScreenProps) {
  const [mapAssets, setMapAssets] = useState<MapAssetRecord[]>([]);
  const [quota, setQuota] = useState<StorageQuotaInfo | null>(null);
  const [diag, setDiag] = useState<ElevationDiagnosticReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [hrDevice, setHrDevice] = useState<string | null>(
    trackingSessionController.getSnapshot().hrDeviceName
  );
  const [hrBusy, setHrBusy] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const customMapInputRef = useRef<HTMLInputElement | null>(null);

  const refreshSystemState = useCallback(async () => {
    const [assets, q] = await Promise.all([
      idbCache.getAllMapAssets(),
      idbCache.getStorageQuota(),
    ]);
    setMapAssets(assets);
    setQuota(q);
  }, []);

  useEffect(() => {
    void refreshSystemState();
    const unsub = trackingSessionController.subscribe((snap) => {
      setHrDevice(snap.hrDeviceName);
    });
    return unsub;
  }, [refreshSystemState]);

  const updatePrefField = async <K extends keyof UserPreferences>(
    key: K,
    val: UserPreferences[K]
  ) => {
    const next = {...prefs, [key]: val};
    await idbCache.savePreferences(next);
    trackingSessionController.updatePreferences({
      allowOnlineGoogleElevation: next.enableOptionalGoogleElevation,
      allowOnlineReverseGeocode: next.enableOptionalReverseGeocode,
      keepScreenAwake: next.keepScreenAwake,
      autoPause: next.autoPause,
    });
    onUpdatePrefs(next);
  };

  const handleToggleHeartRate = async () => {
    if (hrDevice) {
      trackingSessionController.disconnectHeartRateSensor();
      setHrDevice(null);
      setNotice('Heart-rate sensor disconnected.');
      window.setTimeout(() => setNotice(null), 2500);
      return;
    }
    setHrBusy(true);
    try {
      const name = await trackingSessionController.connectHeartRateSensor();
      setHrDevice(name);
      setNotice(`Connected heart-rate monitor: ${name}`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Unable to pair heart-rate monitor.'
      );
    } finally {
      setHrBusy(false);
    }
  };

  const handleDownloadBayPack = async () => {
    await downloadBuiltInOfflineMapPack();
    await refreshSystemState();
    setNotice('Bay Area offline map pack saved to device.');
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleImportCustomMap = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      await importCustomGeoJsonMapAsset(file);
      await refreshSystemState();
      setNotice(`Imported offline map pack "${file.name}".`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed importing GeoJSON pack.');
    }
  };

  const handleDeleteMapAsset = async (id: string) => {
    await idbCache.deleteMapAsset(id);
    await refreshSystemState();
  };

  const handleRunElevDiag = async () => {
    setRunningDiag(true);
    try {
      const report = await runElevationDiagnostic(true);
      setDiag(report);
    } finally {
      setRunningDiag(false);
    }
  };

  const handleExportAllBackup = async () => {
    const all = await idbCache.getAllTrackingSessions();
    if (all.length === 0) {
      setNotice('No trips saved yet to back up.');
      return;
    }
    const res = await exportSessionsToZipArchive(all.map((s) => s.id));
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClearAllData = async () => {
    await idbCache.clearAllTrackingData();
    setConfirmClearAll(false);
    await refreshSystemState();
    setNotice('All saved trips, GPS tracks, and media have been cleared.');
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateMessage(null);
    try {
      const result = await checkForAppUpdate();
      if (result === 'update-found') {
        setUpdateMessage('A newer version is ready — tap Reload Latest Version to apply it.');
      } else if (result === 'offline') {
        setUpdateMessage('You are offline. Reconnect to check for app updates.');
      } else if (result === 'unsupported') {
        setUpdateMessage('Tap Reload Latest Version to pull the newest files from the server.');
      } else {
        setUpdateMessage(`You are up to date on v${APP_VERSION}.`);
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="space-y-5">
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-950">
          {notice}
        </div>
      )}

      {/* Units & Recording Preferences */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Settings</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Units, offline maps, and sensors.
            </p>
          </div>
          <PWAInstallButton />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Units
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void updatePrefField('unit', 'mph')}
                  className={`flex-1 min-h-[44px] rounded-xl border text-sm font-semibold ${
                    prefs.unit === 'mph'
                      ? 'border-amber-500 bg-amber-50 text-amber-950'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Imperial (mph · mi · ft)
                </button>
                <button
                  type="button"
                  onClick={() => void updatePrefField('unit', 'kmh')}
                  className={`flex-1 min-h-[44px] rounded-xl border text-sm font-semibold ${
                    prefs.unit === 'kmh'
                      ? 'border-amber-500 bg-amber-50 text-amber-950'
                      : 'border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Metric (km/h · km · m)
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 text-xs">
                <Heart className="w-4 h-4 text-rose-600 shrink-0" />
                <div>
                  <div className="font-semibold text-slate-900">Heart Rate Sensor</div>
                  <div className="text-slate-500">
                    {hrDevice
                      ? `Connected: ${hrDevice}`
                      : isWebBluetoothSupported()
                        ? 'Pair Bluetooth chest strap or watch'
                        : 'Requires Chrome/Android Bluetooth'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={hrBusy || (!hrDevice && !isWebBluetoothSupported())}
                onClick={() => void handleToggleHeartRate()}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 shrink-0"
              >
                {hrDevice ? 'Disconnect' : hrBusy ? 'Pairing...' : 'Pair'}
              </button>
            </div>
          </div>

          <div className="space-y-2.5 text-sm">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.autoPause}
                onChange={(e) => void updatePrefField('autoPause', e.target.checked)}
                className="mt-1"
              />
              <div>
                <div className="font-semibold text-slate-900">Auto-Pause When Stopped</div>
                <div className="text-xs text-slate-500">
                  Pauses timer during stops and resumes on movement.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.keepScreenAwake}
                onChange={(e) => void updatePrefField('keepScreenAwake', e.target.checked)}
                className="mt-1"
              />
              <div>
                <div className="font-semibold text-slate-900">Keep Screen Awake</div>
                <div className="text-xs text-slate-500">
                  Prevents auto-lock while recording.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.enableOptionalReverseGeocode}
                onChange={(e) =>
                  void updatePrefField('enableOptionalReverseGeocode', e.target.checked)
                }
                className="mt-1"
              />
              <div>
                <div className="font-semibold text-slate-900">
                  Address Lookup
                </div>
                <div className="text-xs text-slate-500">
                  Resolve start and end street names when online.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.enableOptionalGoogleElevation}
                onChange={(e) =>
                  void updatePrefField('enableOptionalGoogleElevation', e.target.checked)
                }
                className="mt-1"
              />
              <div>
                <div className="font-semibold text-slate-900">
                  Online Elevation Fallback
                </div>
                <div className="text-xs text-slate-500">
                  Used only when device altitude and offline DEM are missing.
                </div>
              </div>
            </label>
          </div>
        </div>
      </section>

      {/* Offline Vector Map Packs */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Layers className="w-4 h-4 text-amber-600" />
              Offline Map Packs
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Local vector trails and DEM tiles stored on device.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleDownloadBayPack()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-amber-400" />
              Download Bay Area Offline Pack
            </button>
            <button
              type="button"
              onClick={() => customMapInputRef.current?.click()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-800 text-xs font-semibold hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <FileUp className="w-3.5 h-3.5" />
              Import .geojson / DEM
            </button>
            <input
              ref={customMapInputRef}
              type="file"
              accept=".json,.geojson,application/geo+json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleImportCustomMap(e.target.files);
                e.currentTarget.value = '';
              }}
            />
          </div>
        </div>

        {mapAssets.length === 0 ? (
          <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
            No offline map packs stored yet. Click "Download Bay Area Offline Pack" or import any GeoJSON LineString file.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
            {mapAssets.map((a) => (
              <div
                key={a.id}
                className="p-3 flex items-center justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-900">{a.region}</div>
                  <div className="text-slate-500 font-mono mt-0.5">
                    {a.format} · {(a.sizeBytes / 1024).toFixed(1)} KB · {a.license}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteMapAsset(a.id)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                  aria-label="Delete map pack"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Elevation Diagnostics */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Mountain className="w-4 h-4 text-emerald-600" />
              Elevation Diagnostics
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Uses GPS altitude, barometer, offline DEM, then online fallback.
            </p>
          </div>
          <button
            type="button"
            disabled={runningDiag}
            onClick={() => void handleRunElevDiag()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Activity className="w-3.5 h-3.5 text-amber-600" />
            {runningDiag ? 'Checking...' : 'Check Elevation'}
          </button>
        </div>

        {diag && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap gap-4 font-mono text-slate-700">
              <span>GPS: {diag.gpsSensorSupported ? 'Ready' : 'No'}</span>
              <span>Barometer: {diag.barometerSupported ? 'Available' : 'Unavailable'}</span>
              <span>Offline DEMs: {diag.offlineDemCount}</span>
              <span>Online Fallback: {diag.onlineProxyStatus.toUpperCase()}</span>
            </div>
            <p className="text-slate-700 leading-relaxed">{diag.diagnosticDetail}</p>
          </div>
        )}
      </section>

      {/* Local Storage & Backups */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-sky-600" />
          Device Storage
        </h2>
        {quota ? (
          <div className="text-xs text-slate-700 space-y-1.5">
            <div className="flex items-center justify-between font-mono">
              <span>
                Used: {(quota.usageBytes / (1024 * 1024)).toFixed(2)} MB /{' '}
                {quota.quotaBytes > 0
                  ? `${(quota.quotaBytes / (1024 * 1024)).toFixed(0)} MB`
                  : 'Browser-managed'}
              </span>
              <span>{quota.persisted ? 'Persistent Storage Granted' : 'Standard Origin Quota'}</span>
            </div>
            <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden">
              <div
                className="h-full bg-sky-600"
                style={{width: `${Math.min(100, Math.max(1, quota.percentUsed))}%`}}
              />
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-500">Checking browser storage quota...</p>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => void handleExportAllBackup()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Database className="w-3.5 h-3.5" />
            Backup All Data (ZIP)
          </button>

          {confirmClearAll ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleClearAllData()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold"
              >
                Confirm Clear All Local Data
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAll(false)}
                className="min-h-[40px] px-3 text-xs text-slate-600"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 text-xs font-semibold hover:bg-rose-100"
            >
              Clear All Local Tracking Data
            </button>
          )}
        </div>
      </section>

      {/* Background Location Capabilities */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <Smartphone className="w-4 h-4 text-slate-700" />
          Background Location Support
        </h2>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Platform</th>
                <th className="py-2 pr-3">Foreground GPS</th>
                <th className="py-2">Screen Locked</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              <tr>
                <td className="py-2 pr-3 font-semibold">iOS Safari / PWA</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Paused by iOS after screen lock; saved checkpoints recover on return.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Android Chrome / PWA</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Wake lock + auto-recovery; battery saver may throttle background fixes.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Desktop Chrome / Edge</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Active while open; background tabs may be throttled.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Native iOS App</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Continuous locked-screen GPS via background location permission.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-medium pt-1">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Checkpoints save continuously on device so interrupted trips resume cleanly.
        </div>
      </section>

      {/* App Version & Home Screen Updates */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              App Version &amp; Updates
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">
              v{APP_VERSION}
              {APP_BUILD_TIME ? ` · Built ${formatBuildDate(APP_BUILD_TIME)}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              {checkingUpdate ? 'Checking...' : 'Check for Updates'}
            </button>
            <button
              type="button"
              onClick={() => void reloadToLatestVersion()}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
              Reload Latest Version
            </button>
          </div>
        </div>
        {updateMessage && (
          <p className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
            {updateMessage}
          </p>
        )}
        <p className="text-xs text-slate-500">
          Reloading refreshes only the app shell and cached files — your saved trips, GPS tracks, photos, and videos in IndexedDB stay untouched.
        </p>
      </section>
    </div>
  );
}
