import {
  Activity,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  FileUp,
  HardDrive,
  Heart,
  Layers,
  Mountain,
  Navigation,
  Plus,
  RefreshCw,
  Share2,
  Shield,
  Smartphone,
  Trash2,
  Zap,
} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {
  getBackupReminderState,
  loadLastBackupInfo,
} from '../services/backupStatus';
import {copyTextToClipboard} from '../services/clipboard';
import {
  runElevationDiagnostic,
  type ElevationDiagnosticReport,
} from '../services/elevationService';
import {DEFAULT_USER_PREFERENCES, idbCache} from '../services/indexedDb';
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
import {getNativeCapabilities} from '../services/nativeBridge';
import {trackingSessionController} from '../services/sessionManager';
import {shareFileBlob, triggerBlobDownload} from '../services/shareHelper';
import {
  loadPrivacyZones,
  savePrivacyZones,
} from '../services/stravaAnalytics';
import {exportSessionsToZipArchive} from '../services/syncArchiveService';
import {isWebBluetoothSupported} from '../services/wearableBluetooth';
import type {
  MapAssetRecord,
  PrivacyZoneConfig,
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
  const [tripStorage, setTripStorage] = useState<
    Array<{
      id: string;
      title: string;
      photoCount: number;
      clipCount: number;
      mediaBytes: number;
      recapBytes: number;
      totalBytes: number;
    }>
  >([]);
  const [confirmClearTripId, setConfirmClearTripId] = useState<string | null>(null);
  const [diag, setDiag] = useState<ElevationDiagnosticReport | null>(null);
  const [runningDiag, setRunningDiag] = useState(false);
  const [persistingBusy, setPersistingBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [confirmResetPrefs, setConfirmResetPrefs] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [hrDevice, setHrDevice] = useState<string | null>(
    trackingSessionController.getSnapshot().hrDeviceName
  );
  const [hrBusy, setHrBusy] = useState(false);
  const [powerDevice, setPowerDevice] = useState<string | null>(
    trackingSessionController.getSnapshot().powerDeviceName ?? null
  );
  const [powerBusy, setPowerBusy] = useState(false);
  const [cadenceDevice, setCadenceDevice] = useState<string | null>(
    trackingSessionController.getSnapshot().cadenceDeviceName ?? null
  );
  const [cadenceBusy, setCadenceBusy] = useState(false);
  const nativeCaps = getNativeCapabilities();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const [copiedClone, setCopiedClone] = useState(false);
  const [privacyZones, setPrivacyZones] = useState<PrivacyZoneConfig[]>(() =>
    loadPrivacyZones()
  );
  const [pzLabel, setPzLabel] = useState('Home');
  const [pzLat, setPzLat] = useState('');
  const [pzLng, setPzLng] = useState('');
  const [pzRadius, setPzRadius] = useState(500);
  const [pzLocating, setPzLocating] = useState(false);
  const customMapInputRef = useRef<HTMLInputElement | null>(null);
  const settingsImportRef = useRef<HTMLInputElement | null>(null);

  const refreshSystemState = useCallback(async () => {
    const [assets, q, sessions, mediaByTrip, videoSizes] = await Promise.all([
      idbCache.getAllMapAssets(),
      idbCache.getStorageQuota(),
      idbCache.getAllTrackingSessions(),
      idbCache.getMediaStatsByTrip().catch(() => new Map()),
      idbCache.getVideoSizesMap().catch(() => new Map()),
    ]);
    setMapAssets(assets);
    setQuota(q);

    const rows = sessions.map((s) => {
      const stats = mediaByTrip.get(s.id) ?? {photos: 0, clips: 0, bytes: 0};
      const recapBytes = videoSizes.get(s.id) ?? 0;
      return {
        id: s.id,
        title: s.title,
        photoCount: stats.photos,
        clipCount: stats.clips,
        mediaBytes: stats.bytes,
        recapBytes,
        totalBytes: stats.bytes + recapBytes,
      };
    });
    setTripStorage(rows.sort((a, b) => b.totalBytes - a.totalBytes));
  }, []);

  useEffect(() => {
    void refreshSystemState();
    const unsub = trackingSessionController.subscribe((snap) => {
      setHrDevice(snap.hrDeviceName);
      setPowerDevice(snap.powerDeviceName ?? null);
      setCadenceDevice(snap.cadenceDeviceName ?? null);
    });
    return unsub;
  }, [refreshSystemState]);

  const handleRequestPersistentStorage = async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.persist !== 'function'
    ) {
      setNotice('This browser manages offline storage automatically.');
      window.setTimeout(() => setNotice(null), 4000);
      return;
    }
    setPersistingBusy(true);
    try {
      const granted = await navigator.storage.persist();
      await refreshSystemState();
      setNotice(
        granted
          ? 'Persistent storage enabled — your offline trips and media are protected.'
          : 'Browser kept standard storage mode. Install as an app or keep backing up with ZIP.'
      );
      window.setTimeout(() => setNotice(null), 5000);
    } finally {
      setPersistingBusy(false);
    }
  };

  const handleExportSettingsJson = async (preferShare = false) => {
    const readJsonKey = (key: string): unknown => {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    };
    const readRawKey = (key: string): string | null => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    };
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      preferences: prefs,
      goals: readJsonKey('weekend_pulse_goals_v1'),
      gear: readJsonKey('weekend_pulse_gear_v1'),
      privacyZones: readJsonKey('weekend_pulse_privacy_zones_v1'),
      segments: readJsonKey('weekend_pulse_segments_v1'),
      crew: readJsonKey('weekend_pulse_crew_v1'),
      uiPrefs: {
        autoDimSec: readRawKey('weekend_pulse_auto_dim_sec_v1'),
        dimGpsAlert: readRawKey('weekend_pulse_dim_gps_alert_v1'),
        cameraGrid: readRawKey('weekend_pulse_camera_grid_v1'),
        autoStartCountdown: readRawKey('weekend_pulse_auto_start_countdown'),
      },
    };
    const stamp = new Date().toISOString().slice(0, 10);
    const fileName = `weekend-pulse-settings-${stamp}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    if (preferShare) {
      const outcome = await shareFileBlob(blob, fileName, 'Weekend Pulse Settings');
      if (outcome === 'cancelled') return;
      setNotice(
        outcome === 'shared'
          ? 'Shared settings & configuration backup (JSON).'
          : 'Exported settings & configuration backup (JSON).'
      );
      window.setTimeout(() => setNotice(null), 3500);
      return;
    }
    triggerBlobDownload(blob, fileName);
    setNotice('Exported settings & configuration backup (JSON).');
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleImportSettingsJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid settings backup format.');
      }
      const restored: string[] = [];

      if (
        parsed.preferences &&
        typeof parsed.preferences === 'object' &&
        !Array.isArray(parsed.preferences)
      ) {
        const nextPrefs: UserPreferences = {
          ...prefs,
          ...(parsed.preferences as Partial<UserPreferences>),
        };
        await idbCache.savePreferences(nextPrefs);
        trackingSessionController.updatePreferences({
          allowOnlineGoogleElevation: nextPrefs.enableOptionalGoogleElevation,
          allowOnlineReverseGeocode: nextPrefs.enableOptionalReverseGeocode,
          keepScreenAwake: nextPrefs.keepScreenAwake,
          autoPause: nextPrefs.autoPause,
          maxDurationHours: nextPrefs.maxDurationHours ?? 3,
        });
        onUpdatePrefs(nextPrefs);
        restored.push('preferences');
      }

      if (parsed.goals && typeof parsed.goals === 'object') {
        localStorage.setItem('weekend_pulse_goals_v1', JSON.stringify(parsed.goals));
        restored.push('goals');
      }
      if (Array.isArray(parsed.gear)) {
        localStorage.setItem('weekend_pulse_gear_v1', JSON.stringify(parsed.gear));
        restored.push('gear');
      }
      if (Array.isArray(parsed.privacyZones)) {
        localStorage.setItem(
          'weekend_pulse_privacy_zones_v1',
          JSON.stringify(parsed.privacyZones)
        );
        setPrivacyZones(loadPrivacyZones());
        restored.push('privacy zones');
      }
      if (Array.isArray(parsed.segments)) {
        localStorage.setItem(
          'weekend_pulse_segments_v1',
          JSON.stringify(parsed.segments)
        );
        restored.push('segments');
      }
      if (Array.isArray(parsed.crew)) {
        localStorage.setItem('weekend_pulse_crew_v1', JSON.stringify(parsed.crew));
        restored.push('crew links');
      }
      if (
        parsed.uiPrefs &&
        typeof parsed.uiPrefs === 'object' &&
        !Array.isArray(parsed.uiPrefs)
      ) {
        const ui = parsed.uiPrefs as Record<string, unknown>;
        let uiCount = 0;
        const setIfString = (key: string, val: unknown) => {
          if (typeof val === 'string') {
            localStorage.setItem(key, val);
            uiCount += 1;
          }
        };
        setIfString('weekend_pulse_auto_dim_sec_v1', ui.autoDimSec);
        setIfString('weekend_pulse_dim_gps_alert_v1', ui.dimGpsAlert);
        setIfString('weekend_pulse_camera_grid_v1', ui.cameraGrid);
        setIfString('weekend_pulse_auto_start_countdown', ui.autoStartCountdown);
        if (uiCount > 0) {
          restored.push('field UI toggles');
        }
      }

      if (restored.length === 0) {
        setNotice('No recognized settings found in that JSON file.');
      } else {
        setNotice(`Restored: ${restored.join(', ')}.`);
      }
    } catch {
      setNotice('Could not import settings JSON — please choose a valid backup file.');
    } finally {
      if (settingsImportRef.current) {
        settingsImportRef.current.value = '';
      }
      window.setTimeout(() => setNotice(null), 4500);
    }
  };

  const handleResetPreferences = async () => {
    const nextPrefs: UserPreferences = {...DEFAULT_USER_PREFERENCES};
    await idbCache.savePreferences(nextPrefs);
    trackingSessionController.updatePreferences({
      allowOnlineGoogleElevation: nextPrefs.enableOptionalGoogleElevation,
      allowOnlineReverseGeocode: nextPrefs.enableOptionalReverseGeocode,
      keepScreenAwake: nextPrefs.keepScreenAwake,
      autoPause: nextPrefs.autoPause,
      maxDurationHours: nextPrefs.maxDurationHours ?? 3,
    });
    onUpdatePrefs(nextPrefs);
    setConfirmResetPrefs(false);
    setNotice('Preferences restored to defaults. Your saved trips and media are untouched.');
    window.setTimeout(() => setNotice(null), 4000);
  };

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
      maxDurationHours: next.maxDurationHours ?? 3,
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

  const handleTogglePowerMeter = async () => {
    if (powerDevice) {
      trackingSessionController.disconnectPowerSensor();
      setPowerDevice(null);
      setNotice('Power meter disconnected.');
      window.setTimeout(() => setNotice(null), 2500);
      return;
    }
    setPowerBusy(true);
    try {
      const name = await trackingSessionController.connectPowerSensor();
      setPowerDevice(name);
      setNotice(`Connected power meter: ${name}`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Unable to pair cycling power meter.'
      );
    } finally {
      setPowerBusy(false);
    }
  };

  const handleToggleCadence = async () => {
    if (cadenceDevice) {
      trackingSessionController.disconnectCadenceSensor();
      setCadenceDevice(null);
      setNotice('Cadence sensor disconnected.');
      window.setTimeout(() => setNotice(null), 2500);
      return;
    }
    setCadenceBusy(true);
    try {
      const name = await trackingSessionController.connectCadenceSensor();
      setCadenceDevice(name);
      setNotice(`Connected cadence sensor: ${name}`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setNotice(
        err instanceof Error ? err.message : 'Unable to pair cycling cadence sensor.'
      );
    } finally {
      setCadenceBusy(false);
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

  const handleExportAllBackup = async (preferShare = false) => {
    const all = await idbCache.getAllTrackingSessions();
    if (all.length === 0) {
      setNotice('No trips saved yet to back up.');
      return;
    }
    const res = await exportSessionsToZipArchive(all.map((s) => s.id));
    if (preferShare) {
      const outcome = await shareFileBlob(
        res.blob,
        res.fileName,
        'Weekend Pulse Backup ZIP'
      );
      if (outcome === 'cancelled') return;
      setNotice(
        outcome === 'shared'
          ? `Shared backup ZIP (${res.totalFiles} files).`
          : `Exported backup ZIP (${res.totalFiles} files).`
      );
      window.setTimeout(() => setNotice(null), 3500);
      return;
    }
    triggerBlobDownload(res.blob, res.fileName);
    setNotice(`Exported backup ZIP (${res.totalFiles} files).`);
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleClearAllData = async () => {
    await idbCache.clearAllTrackingData();
    setConfirmClearAll(false);
    await refreshSystemState();
    setNotice('All saved trips, GPS tracks, and media have been cleared.');
  };

  const handleClearTripVideos = async (tripId: string) => {
    const media = await idbCache.getMediaForSession(tripId);
    for (const m of media) {
      if (m.mediaType === 'video') {
        await idbCache.deleteMediaRecord(m.id);
      }
    }
    await idbCache.deleteVideo(tripId).catch(() => {});
    setConfirmClearTripId(null);
    await refreshSystemState();
    setNotice('Cleared video clips and saved recap video for that trip.');
    window.setTimeout(() => setNotice(null), 3500);
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateMessage(null);
    try {
      const result = await checkForAppUpdate();
      if (result.status === 'update-found') {
        setUpdateMessage(
          result.remoteVersion && result.remoteVersion !== APP_VERSION
            ? `Version v${result.remoteVersion} is available (currently on v${APP_VERSION}) — tap Reload Latest Version to apply it.`
            : result.remoteBuildTime
              ? `A newer build of v${APP_VERSION} is available — tap Reload Latest Version to apply it.`
              : 'A newer version is ready — tap Reload Latest Version to apply it.'
        );
      } else if (result.status === 'offline') {
        setUpdateMessage('You are offline. Reconnect to check for app updates.');
      } else if (result.status === 'unsupported') {
        setUpdateMessage('Tap Reload Latest Version to pull the newest files from the server.');
      } else {
        setUpdateMessage(`You are up to date on v${APP_VERSION}.`);
      }
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleUseCurrentLocationForZone = () => {
    if (!navigator.geolocation) {
      setNotice('Geolocation is not supported in this browser.');
      return;
    }
    setPzLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPzLat(pos.coords.latitude.toFixed(5));
        setPzLng(pos.coords.longitude.toFixed(5));
        setPzLocating(false);
      },
      () => {
        setNotice('Could not read current location. Enter coordinates manually.');
        setPzLocating(false);
      },
      {enableHighAccuracy: true, timeout: 10000}
    );
  };

  const handleAddPrivacyZone = () => {
    const lat = Number(pzLat);
    const lng = Number(pzLng);
    if (
      !pzLabel.trim() ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      setNotice('Enter a label and valid latitude (-90..90) and longitude (-180..180).');
      return;
    }
    const next: PrivacyZoneConfig[] = [
      ...privacyZones,
      {
        id: `pz-${Date.now()}`,
        label: pzLabel.trim().slice(0, 40),
        latitude: lat,
        longitude: lng,
        radiusM: pzRadius,
        enabled: true,
      },
    ];
    setPrivacyZones(next);
    savePrivacyZones(next);
    setPzLabel('');
    setPzLat('');
    setPzLng('');
    setNotice('Privacy zone saved. Start/end points inside it will be trimmed from GPX & TCX exports.');
    window.setTimeout(() => setNotice(null), 4000);
  };

  const handleTogglePrivacyZone = (id: string) => {
    const next = privacyZones.map((z) => (z.id === id ? {...z, enabled: !z.enabled} : z));
    setPrivacyZones(next);
    savePrivacyZones(next);
  };

  const handleDeletePrivacyZone = (id: string) => {
    const next = privacyZones.filter((z) => z.id !== id);
    setPrivacyZones(next);
    savePrivacyZones(next);
  };

  return (
    <div className="space-y-5">
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-950"
        >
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

            <div className="space-y-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Max Trip Length
              </label>
              <div className="grid grid-cols-4 gap-1.5">
                {([3, 6, 12, 0] as const).map((hrs) => {
                  const active = (prefs.maxDurationHours ?? 3) === hrs;
                  return (
                    <button
                      key={hrs}
                      type="button"
                      onClick={() => void updatePrefField('maxDurationHours', hrs)}
                      className={`min-h-[38px] rounded-xl border text-xs font-semibold transition-colors ${
                        active
                          ? 'border-amber-500 bg-amber-50 text-amber-950'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {hrs === 0 ? 'Unlimited' : `${hrs}h`}
                    </button>
                  );
                })}
              </div>
              <p className="text-[11px] text-slate-500">
                Auto-saves trips at this limit (warns 10 min before).
              </p>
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

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 text-xs">
                <Zap className="w-4 h-4 text-amber-600 shrink-0" />
                <div>
                  <div className="font-semibold text-slate-900">Cycling Power Meter</div>
                  <div className="text-slate-500">
                    {powerDevice
                      ? `Connected: ${powerDevice}`
                      : isWebBluetoothSupported()
                        ? 'Pair Bluetooth power meter (GATT 0x1818)'
                        : 'Requires Chrome/Android Bluetooth'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={powerBusy || (!powerDevice && !isWebBluetoothSupported())}
                onClick={() => void handleTogglePowerMeter()}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 shrink-0"
              >
                {powerDevice ? 'Disconnect' : powerBusy ? 'Pairing...' : 'Pair'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5">
              <div className="flex items-center gap-2.5 text-xs">
                <Activity className="w-4 h-4 text-teal-600 shrink-0" />
                <div>
                  <div className="font-semibold text-slate-900">Cycling Cadence Sensor</div>
                  <div className="text-slate-500">
                    {cadenceDevice
                      ? `Connected: ${cadenceDevice}`
                      : isWebBluetoothSupported()
                        ? 'Pair Bluetooth crank cadence sensor (GATT 0x1816)'
                        : 'Requires Chrome/Android or native iOS Bluetooth'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={cadenceBusy || (!cadenceDevice && !isWebBluetoothSupported())}
                onClick={() => void handleToggleCadence()}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 shrink-0"
              >
                {cadenceDevice ? 'Disconnect' : cadenceBusy ? 'Pairing...' : 'Pair'}
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-[11px] text-slate-600 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                <Smartphone className="w-3.5 h-3.5 text-slate-500" />
                Runtime Environment ({nativeCaps.platform.toUpperCase()} · {nativeCaps.isNative ? 'Native Capacitor' : 'Web / PWA'})
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px]">
                <span>API: {nativeCaps.apiBaseUrl ?? 'same-origin'}</span>
                <span>BG GPS: {nativeCaps.hasBackgroundGeolocationPlugin ? 'native' : 'web'}</span>
                <span>BLE: {nativeCaps.hasBluetoothLePlugin ? 'native CoreBLE' : isWebBluetoothSupported() ? 'WebBLE' : 'unavailable'}</span>
              </div>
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
                {confirmDeleteKey === `map:${a.id}` ? (
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteKey(null);
                        void handleDeleteMapAsset(a.id);
                      }}
                      className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteKey(null)}
                      className="px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteKey(`map:${a.id}`)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    aria-label="Delete map pack"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Privacy Zones (Start/End Trim for Exports) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-sky-600" />
              Privacy Zones (Export Trim)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Hide your home or office from exported GPX/TCX files. Full tracks remain intact on this device.
            </p>
          </div>
          <button
            type="button"
            disabled={pzLocating}
            onClick={handleUseCurrentLocationForZone}
            className="min-h-[38px] px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <Navigation className="w-3.5 h-3.5 text-sky-600" />
            {pzLocating ? 'Locating...' : 'Use Current Location'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs">
          <input
            type="text"
            value={pzLabel}
            onChange={(e) => setPzLabel(e.target.value)}
            maxLength={40}
            placeholder="Label (e.g., Home)"
            className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-slate-900"
          />
          <input
            type="number"
            step="any"
            value={pzLat}
            onChange={(e) => setPzLat(e.target.value)}
            placeholder="Latitude (e.g., 37.7749)"
            className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-300 px-2.5 font-mono text-slate-900"
          />
          <input
            type="number"
            step="any"
            value={pzLng}
            onChange={(e) => setPzLng(e.target.value)}
            placeholder="Longitude (e.g., -122.4194)"
            className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-300 px-2.5 font-mono text-slate-900"
          />
          <select
            aria-label="Privacy zone radius"
            value={pzRadius}
            onChange={(e) => setPzRadius(Number(e.target.value))}
            className="sm:col-span-2 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2 text-slate-900"
          >
            <option value={200}>200 m</option>
            <option value={500}>500 m</option>
            <option value={1000}>1 km</option>
            <option value={2000}>2 km</option>
          </select>
          <button
            type="button"
            onClick={handleAddPrivacyZone}
            className="sm:col-span-1 min-h-[38px] px-2.5 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800 inline-flex items-center justify-center gap-1"
            aria-label="Add privacy zone"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="sm:hidden">Add Zone</span>
          </button>
        </div>

        {privacyZones.length === 0 ? (
          <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl p-3">
            No privacy zones configured. When you add a circle, start and end GPS points inside it are trimmed from exported GPX and Strava TCX files.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
            {privacyZones.map((z) => (
              <div
                key={z.id}
                className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                  <input
                    type="checkbox"
                    checked={z.enabled}
                    onChange={() => handleTogglePrivacyZone(z.id)}
                  />
                  <div className="min-w-0">
                    <div className={`font-semibold ${z.enabled ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                      {z.label} · {z.radiusM >= 1000 ? `${z.radiusM / 1000} km` : `${z.radiusM} m`}
                    </div>
                    <div className="text-slate-500 font-mono text-[11px]">
                      {z.latitude.toFixed(5)}, {z.longitude.toFixed(5)}
                    </div>
                  </div>
                </label>
                {confirmDeleteKey === `pz:${z.id}` ? (
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteKey(null);
                        handleDeletePrivacyZone(z.id);
                      }}
                      className="px-2 py-1 rounded-md bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteKey(null)}
                      className="px-1.5 py-1 rounded-md text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteKey(`pz:${z.id}`)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    aria-label={`Delete privacy zone ${z.label}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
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
              <span className="inline-flex items-center gap-2">
                <span>
                  {quota.persisted ? 'Persistent Storage Granted' : 'Standard Origin Quota'}
                </span>
                {!quota.persisted &&
                  typeof navigator !== 'undefined' &&
                  Boolean(navigator.storage?.persist) && (
                    <button
                      type="button"
                      disabled={persistingBusy}
                      onClick={() => void handleRequestPersistentStorage()}
                      className="font-sans px-2 py-0.5 rounded-md border border-sky-300 bg-sky-50 text-sky-900 font-semibold hover:bg-sky-100 disabled:opacity-50"
                    >
                      {persistingBusy ? 'Requesting...' : 'Protect Data'}
                    </button>
                  )}
              </span>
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

        {tripStorage.some((r) => r.totalBytes > 0) && (
          <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 text-xs overflow-hidden">
            {tripStorage
              .filter((r) => r.totalBytes > 0)
              .slice(0, 8)
              .map((row) => (
                <div
                  key={row.id}
                  className="px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">{row.title}</div>
                    <div className="text-[11px] font-mono text-slate-500">
                      {row.photoCount} photo{row.photoCount === 1 ? '' : 's'} · {row.clipCount} clip
                      {row.clipCount === 1 ? '' : 's'}
                      {row.recapBytes > 0
                        ? ` · recap ${(row.recapBytes / (1024 * 1024)).toFixed(1)} MB`
                        : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono font-semibold text-slate-700">
                      {(row.totalBytes / (1024 * 1024)).toFixed(1)} MB
                    </span>
                    {(row.clipCount > 0 || row.recapBytes > 0) &&
                      (confirmClearTripId === row.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleClearTripVideos(row.id)}
                            className="px-2 py-1 rounded bg-rose-600 text-white text-[11px] font-semibold"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearTripId(null)}
                            className="px-1.5 py-1 rounded text-[11px] text-slate-600"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmClearTripId(row.id)}
                          className="text-[11px] font-semibold text-rose-700 hover:underline"
                        >
                          Clear videos
                        </button>
                      ))}
                  </div>
                </div>
              ))}
          </div>
        )}

        {(() => {
          const backup = getBackupReminderState(loadLastBackupInfo(), tripStorage.length);
          return (
            <div
              className={`rounded-xl border px-3 py-2 text-xs font-medium flex items-center gap-2 ${
                backup.overdue
                  ? 'border-amber-200 bg-amber-50 text-amber-950'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <Shield className={`w-3.5 h-3.5 shrink-0 ${backup.overdue ? 'text-amber-600' : 'text-emerald-600'}`} />
              <span>{backup.label}</span>
            </div>
          );
        })()}

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => void handleExportAllBackup(false)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Database className="w-3.5 h-3.5" />
            Backup All Data (ZIP)
          </button>

          <button
            type="button"
            onClick={() => void handleExportAllBackup(true)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-900 hover:bg-sky-100 inline-flex items-center gap-1.5"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share Backup ZIP
          </button>

          <button
            type="button"
            onClick={() => void handleExportSettingsJson(false)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            Export Settings
          </button>

          <button
            type="button"
            onClick={() => void handleExportSettingsJson(true)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-sky-200 bg-sky-50 text-xs font-semibold text-sky-900 hover:bg-sky-100 inline-flex items-center gap-1.5"
          >
            <Share2 className="w-3.5 h-3.5" />
            Share Settings
          </button>

          <button
            type="button"
            onClick={() => settingsImportRef.current?.click()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <FileUp className="w-3.5 h-3.5" />
            Import Settings
          </button>

          <input
            ref={settingsImportRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportSettingsJson(file);
            }}
          />

          {confirmResetPrefs ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleResetPreferences()}
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700"
              >
                Confirm Reset Preferences
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetPrefs(false)}
                className="min-h-[40px] px-3 text-xs text-slate-600"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmResetPrefs(true)}
              className="min-h-[40px] px-3.5 py-2 rounded-xl border border-amber-200 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reset Preferences
            </button>
          )}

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

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
          <div className="text-xs text-slate-600 min-w-0">
            <span className="font-semibold text-slate-900">Source Code:</span>{' '}
            <a
              href="https://github.com/shengliangsong-ai/WeekendPulse"
              target="_blank"
              rel="noopener noreferrer"
              className="text-amber-700 hover:underline font-mono break-all"
            >
              github.com/shengliangsong-ai/WeekendPulse
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const ok = await copyTextToClipboard(
                  'git clone https://github.com/shengliangsong-ai/WeekendPulse.git'
                );
                if (ok) {
                  setCopiedClone(true);
                  window.setTimeout(() => setCopiedClone(false), 2000);
                }
              }}
              className="min-h-[36px] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              {copiedClone ? 'Copied clone cmd' : 'Copy git clone'}
            </button>
            <a
              href="https://github.com/shengliangsong-ai/WeekendPulse"
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[36px] px-3 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 inline-flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5 text-amber-400" />
              Open GitHub
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
