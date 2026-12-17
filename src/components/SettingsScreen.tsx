import {
  Activity,
  CheckCircle2,
  Database,
  Download,
  FileUp,
  HardDrive,
  Layers,
  Mountain,
  ShieldAlert,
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
import {trackingSessionController} from '../services/sessionManager';
import {exportSessionsToZipArchive} from '../services/syncArchiveService';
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
    });
    onUpdatePrefs(next);
  };

  const handleDownloadBayPack = async () => {
    await downloadBuiltInOfflineMapPack();
    await refreshSystemState();
    setNotice('Bay Area Offline Vector + DEM Map Pack cached in IndexedDB.');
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
    setNotice('All tracking sessions, GPS points, and media have been cleared from IndexedDB.');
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
            <h1 className="text-xl font-bold text-slate-900">Settings &amp; Offline Storage</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero required cloud configuration · All tracking works offline at $0 API cost.
            </p>
          </div>
          <PWAInstallButton />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Speed &amp; Distance Units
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

          <div className="space-y-2.5 text-sm">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={prefs.keepScreenAwake}
                onChange={(e) => void updatePrefField('keepScreenAwake', e.target.checked)}
                className="mt-1"
              />
              <div>
                <div className="font-semibold text-slate-900">Keep Screen Awake (Wake Lock)</div>
                <div className="text-xs text-slate-500">
                  Prevents auto-lock while recording in foreground when supported.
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
                  Optional Reverse Geocoding
                </div>
                <div className="text-xs text-slate-500">
                  Look up start/end street names when online (GPS coordinates remain authoritative).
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
                  Optional Online Elevation Proxy Fallback
                </div>
                <div className="text-xs text-slate-500">
                  Only calls cached /api/elevation if GPS altitude, barometer, and offline DEM are all unavailable.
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
              Offline Vector Map Packs (IndexedDB)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Uses open vector road/trail geometry &amp; local DEM tiles (never caches proprietary Google tiles offline).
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

      {/* Elevation Resolution & REQUEST_DENIED Diagnostic */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Mountain className="w-4 h-4 text-emerald-600" />
              Elevation Strategy &amp; API Diagnostics
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Priority: 1) GPS Altitude → 2) Device Barometer → 3) Offline Local DEM → 4) Optional Cached Server Proxy.
            </p>
          </div>
          <button
            type="button"
            disabled={runningDiag}
            onClick={() => void handleRunElevDiag()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Activity className="w-3.5 h-3.5 text-amber-600" />
            {runningDiag ? 'Checking...' : 'Run Elevation Diagnostic'}
          </button>
        </div>

        {diag && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
            <div className="flex flex-wrap gap-4 font-mono text-slate-700">
              <span>GPS: {diag.gpsSensorSupported ? 'Supported' : 'No'}</span>
              <span>Barometer: {diag.barometerSupported ? 'Available' : 'Not exposed'}</span>
              <span>Offline DEMs: {diag.offlineDemCount}</span>
              <span>Server Proxy: {diag.onlineProxyStatus.toUpperCase()}</span>
            </div>
            <p className="text-slate-700 leading-relaxed">{diag.diagnosticDetail}</p>
          </div>
        )}
      </section>

      {/* IndexedDB Quota & Data Management */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <HardDrive className="w-4 h-4 text-sky-600" />
          IndexedDB Local Storage Quota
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

      {/* Honest Background GPS Compatibility Matrix + Capacitor iOS CoreLocation Guide */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <Smartphone className="w-4 h-4 text-slate-700" />
          Background Location Capabilities &amp; Native iOS Architecture
        </h2>
        <p className="text-xs text-slate-600">
          Weekend Pulse distinguishes foreground browser tracking from operating-system background execution:
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">Platform</th>
                <th className="py-2 pr-3">Foreground GPS + Media</th>
                <th className="py-2">Screen-Locked / Background Behavior</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-800">
              <tr>
                <td className="py-2 pr-3 font-semibold">iOS Safari &amp; iOS PWA</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Suspended by iOS shortly after lock; IndexedDB checkpoints preserve all data &amp; recover seamlessly on return.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Android Chrome / PWA</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Wake Lock + IndexedDB recovery; OS battery saver may throttle GPS updates when screen is off.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Desktop Chrome / Edge</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Continuous while browser remains open; background tabs may be timer-throttled.
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-3 font-semibold">Optional Capacitor iOS Wrapper</td>
                <td className="py-2 pr-3 text-emerald-700 font-medium">Supported</td>
                <td className="py-2">
                  Full continuous locked-screen CoreLocation GPS via native background mode.
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700 space-y-1.5">
          <div className="font-semibold text-slate-900 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600" />
            Optional Capacitor Native iOS Build Recipe (For True Locked-Screen GPS)
          </div>
          <p>
            If you need guaranteed background GPS while your iPhone stays locked in a pocket, wrap this Vite build with Capacitor (<code>@capacitor/ios</code> + <code>@capacitor-community/background-geolocation</code>), enable <code>UIBackgroundModes: ["location"]</code> and <code>NSLocationAlwaysAndWhenInUseUsageDescription</code> in <code>Info.plist</code>, and feed native CoreLocation fixes directly into <code>trackingController</code>.
          </p>
          <div className="flex items-center gap-1.5 text-emerald-700 font-medium pt-0.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Wall-clock startTime, pause offsets, and IndexedDB checkpoints guarantee zero data loss across restarts either way.
          </div>
        </div>
      </section>
    </div>
  );
}
