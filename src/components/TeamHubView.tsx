import {
  BookOpen,
  Check,
  Copy,
  Download,
  ExternalLink,
  GitFork,
  Globe,
  Plus,
  QrCode,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {useMemo, useRef, useState} from 'react';
import type {
  ClubSummary,
  CyclingRoute,
  OwnerAuthStatus,
  OwnerProfile,
  PaceGroup,
  TeammateNode,
} from '../types/cycling';
import {idbCache} from '../services/indexedDb';
import {OwnerAuthRequiredError, ownerFetch} from '../services/ownerSession';
import {OfflinePrepButton, PWAInstallButton} from './PWAInstallButton';

interface TeamHubViewProps {
  ownerProfile: OwnerProfile | null;
  summary: ClubSummary | null;
  teammates: TeammateNode[];
  ownerAuth: OwnerAuthStatus;
  onRequireOwnerAuth: () => void;
  onProfileUpdated: (profile: OwnerProfile) => void;
  onTeammatesChanged: (next: TeammateNode[]) => void;
  onRouteCloned?: (route: CyclingRoute) => void;
  onBackupRestored?: () => void;
  onOpenArchitecture: () => void;
  onShowQr?: (title: string, subtitle: string, url: string) => void;
}

export function TeamHubView({
  ownerProfile,
  summary,
  teammates,
  ownerAuth,
  onRequireOwnerAuth,
  onProfileUpdated,
  onTeammatesChanged,
  onRouteCloned,
  onBackupRestored,
  onOpenArchitecture,
  onShowQr,
}: TeamHubViewProps) {
  const [editingProfile, setEditingProfile] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  const [siteTitle, setSiteTitle] = useState(ownerProfile?.siteTitle ?? '');
  const [ownerName, setOwnerName] = useState(ownerProfile?.ownerName ?? '');
  const [city, setCity] = useState(ownerProfile?.city ?? 'San Francisco');
  const [paceGroup, setPaceGroup] = useState<PaceGroup>(
    ownerProfile?.paceGroup ?? 'B-Tempo (15-17 mph)'
  );
  const [bike, setBike] = useState(ownerProfile?.bike ?? '');
  const [groupName, setGroupName] = useState(
    ownerProfile?.groupName ?? 'Bay Area Saturday Peloton'
  );
  const [publicAppUrl, setPublicAppUrl] = useState(
    ownerProfile?.publicAppUrl ?? ''
  );
  const [githubRepoUrl, setGithubRepoUrl] = useState(
    ownerProfile?.githubRepoUrl ?? ''
  );
  const [bio, setBio] = useState(ownerProfile?.bio ?? '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Add teammate form
  const [mateName, setMateName] = useState('');
  const [mateUrl, setMateUrl] = useState('');
  const [mateCity, setMateCity] = useState('San Francisco');
  const [matePace, setMatePace] = useState<PaceGroup>('B-Tempo (15-17 mph)');
  const [mateBike, setMateBike] = useState('Road Bike');
  const [mateNotes, setMateNotes] = useState('');
  const [addingMate, setAddingMate] = useState(false);

  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{
    rawText: string;
    summaryText: string;
  } | null>(null);
  const [cloningKey, setCloningKey] = useState<string | null>(null);
  const [copiedSite, setCopiedSite] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const mySiteUrl =
    ownerProfile?.publicAppUrl ||
    (typeof window !== 'undefined' ? window.location.origin : '');

  const startEditProfile = () => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setSiteTitle(ownerProfile?.siteTitle ?? 'Weekend Pulse — Personal Crew Node');
    setOwnerName(ownerProfile?.ownerName ?? 'Bay Area Saturday Rider');
    setCity(ownerProfile?.city ?? 'San Francisco');
    setPaceGroup(ownerProfile?.paceGroup ?? 'B-Tempo (15-17 mph)');
    setBike(ownerProfile?.bike ?? 'Road / Endurance Bike');
    setGroupName(ownerProfile?.groupName ?? 'Bay Area Saturday Peloton');
    setPublicAppUrl(ownerProfile?.publicAppUrl || window.location.origin);
    setGithubRepoUrl(ownerProfile?.githubRepoUrl ?? '');
    setBio(ownerProfile?.bio ?? '');
    setEditingProfile(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setSavingProfile(true);
    try {
      const res = await ownerFetch('/api/owner/profile', {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          siteTitle,
          ownerName,
          city,
          paceGroup,
          bike,
          groupName,
          publicAppUrl,
          githubRepoUrl,
          bio,
        }),
      });
      const data = (await res.json()) as OwnerProfile & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to update profile.');
      }
      onProfileUpdated(data);
      setEditingProfile(false);
      setStatusMsg('Personal site profile saved.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to save profile.');
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddTeammate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    setAddingMate(true);
    try {
      const res = await ownerFetch('/api/teammates', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          riderName: mateName.trim(),
          appUrl: mateUrl.trim(),
          city: mateCity.trim(),
          paceGroup: matePace,
          bike: mateBike.trim(),
          notes: mateNotes.trim() || undefined,
        }),
      });
      const data = (await res.json()) as TeammateNode & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Unable to add teammate website.');
      }
      onTeammatesChanged([data, ...teammates]);
      setMateName('');
      setMateUrl('');
      setMateNotes('');
      setShowAddForm(false);
      setStatusMsg(`Linked ${data.riderName}'s website.`);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Could not link teammate.');
      }
    } finally {
      setAddingMate(false);
    }
  };

  const handleSyncTeammate = async (id: string) => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setSyncingId(id);
    setErrorMsg(null);
    try {
      const res = await ownerFetch(`/api/teammates/${encodeURIComponent(id)}/sync`, {
        method: 'POST',
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Sync failed.');
      }
      const updated = (await res.json()) as TeammateNode;
      onTeammatesChanged(teammates.map((t) => (t.id === id ? updated : t)));
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to sync teammate.');
      }
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAll = async () => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    if (teammates.length === 0) return;
    setSyncingAll(true);
    setErrorMsg(null);
    let current = [...teammates];
    for (const mate of teammates) {
      try {
        const res = await ownerFetch(`/api/teammates/${encodeURIComponent(mate.id)}/sync`, {
          method: 'POST',
        });
        if (res.ok) {
          const updated = (await res.json()) as TeammateNode;
          current = current.map((t) => (t.id === updated.id ? updated : t));
          onTeammatesChanged(current);
        }
      } catch (err) {
        if (err instanceof OwnerAuthRequiredError) {
          onRequireOwnerAuth();
          break;
        }
      }
    }
    setSyncingAll(false);
    setStatusMsg('Synced linked teammate feeds.');
  };

  const handleRemoveTeammate = async (id: string) => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setErrorMsg(null);
    try {
      const res = await ownerFetch(`/api/teammates/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        throw new Error('Could not remove teammate link.');
      }
      onTeammatesChanged(teammates.filter((t) => t.id !== id));
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Remove failed.');
      }
    }
  };

  const handleExportTeamLinks = () => {
    const payload = {
      schema: 'bay-peloton-team-links-v1',
      groupName: ownerProfile?.groupName ?? 'Bay Area Saturday Peloton',
      exportedAt: new Date().toISOString(),
      teammates: [
        ...(mySiteUrl && ownerProfile
          ? [
              {
                riderName: ownerProfile.ownerName,
                siteTitle: ownerProfile.siteTitle,
                appUrl: mySiteUrl,
                city: ownerProfile.city,
                paceGroup: ownerProfile.paceGroup,
                bike: ownerProfile.bike,
              },
            ]
          : []),
        ...teammates.map((t) => ({
          riderName: t.riderName,
          siteTitle: t.siteTitle,
          appUrl: t.appUrl,
          city: t.city,
          paceGroup: t.paceGroup,
          bike: t.bike,
          notes: t.notes,
        })),
      ],
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bay-peloton-team-links.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportTeamLinks = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const parsed = JSON.parse(await file.text()) as {teammates?: unknown};
      const res = await ownerFetch('/api/teammates/import', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({teammates: parsed.teammates ?? parsed}),
      });
      const data = (await res.json()) as {
        addedCount?: number;
        teammates?: TeammateNode[];
        error?: string;
      };
      if (!res.ok || !data.teammates) {
        throw new Error(data.error ?? 'Failed to import team links.');
      }
      onTeammatesChanged(data.teammates);
      setStatusMsg(`Imported ${data.addedCount ?? 0} teammate links.`);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Invalid team links JSON.');
      }
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleDownloadBackup = async () => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setBackingUp(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await ownerFetch('/api/backup');
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to download backup.');
      }
      const text = await res.text();
      const blob = new Blob([text], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `bay-peloton-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatusMsg('Full club JSON backup downloaded.');
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Backup download failed.');
      }
    } finally {
      setBackingUp(false);
    }
  };

  const handleSelectRestoreFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as {
        schema?: string;
        routes?: unknown[];
        events?: unknown[];
        riders?: unknown[];
        teammates?: unknown[];
      };
      if (parsed.schema !== 'bay-peloton-backup-v1') {
        throw new Error('Please choose a valid bay-peloton-backup JSON file.');
      }
      const rCount = Array.isArray(parsed.routes) ? parsed.routes.length : 0;
      const eCount = Array.isArray(parsed.events) ? parsed.events.length : 0;
      const rdCount = Array.isArray(parsed.riders) ? parsed.riders.length : 0;
      const tmCount = Array.isArray(parsed.teammates) ? parsed.teammates.length : 0;
      setPendingRestore({
        rawText,
        summaryText: `Restore ${rCount} routes, ${eCount} events, ${rdCount} riders, and ${tmCount} teammate links from "${file.name}"?`,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid backup JSON file.');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingRestore) return;
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    setRestoringBackup(true);
    setErrorMsg(null);
    try {
      const res = await ownerFetch('/api/backup/restore', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: pendingRestore.rawText,
      });
      const body = (await res.json()) as {
        restoredRoutes?: number;
        restoredEvents?: number;
        restoredRiders?: number;
        restoredTeammates?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error ?? 'Backup restore failed.');
      }
      setPendingRestore(null);
      setStatusMsg(
        `Restored ${body.restoredRoutes ?? 0} routes, ${body.restoredEvents ?? 0} events, ${body.restoredRiders ?? 0} riders, and ${body.restoredTeammates ?? 0} teammates.`
      );
      onBackupRestored?.();
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Restore failed.');
      }
    } finally {
      setRestoringBackup(false);
    }
  };

  const handleCloneRoute = async (mateId: string, routeId: string) => {
    if (!ownerAuth.authenticated) {
      onRequireOwnerAuth();
      return;
    }
    const key = `${mateId}:${routeId}`;
    setCloningKey(key);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await ownerFetch(
        `/api/teammates/${encodeURIComponent(mateId)}/clone-route`,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({routeId}),
        }
      );
      const body = (await res.json()) as CyclingRoute & {error?: string};
      if (!res.ok) {
        throw new Error(body.error ?? 'Could not clone teammate route.');
      }
      await idbCache.saveRoute(body);
      onRouteCloned?.(body);
      setStatusMsg(`Cloned route "${body.name}" to your Saturday routes.`);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        onRequireOwnerAuth();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Clone route failed.');
      }
    } finally {
      setCloningKey(null);
    }
  };

  const copySiteUrl = async () => {
    try {
      await navigator.clipboard.writeText(mySiteUrl);
      setCopiedSite(true);
      window.setTimeout(() => setCopiedSite(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const combinedStats = useMemo(() => {
    const syncedMates = teammates.filter((t) => t.stats);
    const teamDist =
      (summary?.totalClubDistanceMi ?? 0) +
      syncedMates.reduce((acc, m) => acc + (m.stats?.totalDistanceMi ?? 0), 0);
    const teamElev =
      (summary?.totalClubElevationFt ?? 0) +
      syncedMates.reduce((acc, m) => acc + (m.stats?.totalElevationFt ?? 0), 0);
    const teammateVideos = teammates.reduce(
      (acc, m) =>
        acc + (m.recentEvents?.filter((e) => Boolean(e.youtubeUrl)).length ?? 0),
      0
    );
    return {
      teamDist: Number(teamDist.toFixed(1)),
      teamElev: Math.round(teamElev),
      linkedApps: teammates.length + 1,
      teammateVideos,
    };
  }, [summary, teammates]);

  return (
    <div className="space-y-6">
      {/* Header + Phone App / Offline Setup */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Weekend Crew Hub &amp; Phone App
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Personal site settings, iPhone Home Screen install, and linked friends for joyful weekend recharge
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <PWAInstallButton />
          <OfflinePrepButton />
          <button
            type="button"
            onClick={onOpenArchitecture}
            className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <BookOpen className="w-3.5 h-3.5 text-amber-600" />
            Architecture Doc
          </button>
        </div>
      </div>

      {/* Unified Team Network Strip */}
      <div className="rounded-xl border border-slate-200 bg-white grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-4">
          <p className="text-xs text-slate-500">Connected Crew</p>
          <p className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
            {combinedStats.linkedApps} Sites
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Crew Distance</p>
          <p className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
            {combinedStats.teamDist.toLocaleString()} mi
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Crew Climbing</p>
          <p className="mt-1 text-xl font-bold font-mono text-amber-700 tabular-nums">
            +{combinedStats.teamElev.toLocaleString()} ft
          </p>
        </div>
        <div className="p-4">
          <p className="text-xs text-slate-500">Weekend Recaps</p>
          <p className="mt-1 text-xl font-bold font-mono text-slate-900 tabular-nums">
            {combinedStats.teammateVideos} Videos
          </p>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800">
          {errorMsg}
        </div>
      )}

      {/* Personal Website Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {ownerProfile?.siteTitle ?? 'Weekend Pulse — Personal Crew Site'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {ownerProfile?.ownerName} · {ownerProfile?.city} · {ownerProfile?.paceGroup} ·{' '}
              {ownerAuth.authenticated ? 'Owner unlocked' : 'Read-only visitor view'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void copySiteUrl()}
              className="min-h-[38px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              {copiedSite ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  Link Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Website Link
                </>
              )}
            </button>

            {onShowQr && mySiteUrl && (
              <button
                type="button"
                onClick={() =>
                  onShowQr(
                    ownerProfile?.siteTitle ?? 'Weekend Pulse',
                    `${ownerProfile?.ownerName ?? 'Club Node'} · ${ownerProfile?.city ?? 'Bay Area'}`,
                    mySiteUrl
                  )
                }
                className="min-h-[38px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                <QrCode className="w-3.5 h-3.5 text-amber-600" />
                QR Code
              </button>
            )}

            {ownerAuth.authenticated ? (
              <button
                type="button"
                onClick={startEditProfile}
                className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Edit Profile
              </button>
            ) : (
              <button
                type="button"
                onClick={onRequireOwnerAuth}
                className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
              >
                {ownerAuth.mode === 'unclaimed' ? 'Claim Owner' : 'Owner Unlock'}
              </button>
            )}
          </div>
        </div>

        {ownerProfile?.bio && (
          <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
            {ownerProfile.bio}
          </p>
        )}

        {ownerProfile?.githubRepoUrl && (
          <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
            <a
              href={ownerProfile.githubRepoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-semibold text-slate-800 hover:text-amber-700 underline"
            >
              <GitFork className="w-3.5 h-3.5" />
              GitHub Repository ({ownerProfile.githubRepoUrl})
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        )}

        {editingProfile && (
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="pt-4 border-t border-slate-200 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Site Title
                </label>
                <input
                  type="text"
                  required
                  value={siteTitle}
                  onChange={(e) => setSiteTitle(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Rider Name
                </label>
                <input
                  type="text"
                  required
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Bay Area City
                </label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Pace Group
                </label>
                <select
                  value={paceGroup}
                  onChange={(e) => setPaceGroup(e.target.value as PaceGroup)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                >
                  <option value="A-Peloton (18+ mph)">A-Peloton (18+ mph)</option>
                  <option value="B-Tempo (15-17 mph)">B-Tempo (15-17 mph)</option>
                  <option value="C-Social (12-14 mph)">C-Social (12-14 mph)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Bike
                </label>
                <input
                  type="text"
                  value={bike}
                  onChange={(e) => setBike(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Public App URL
                </label>
                <input
                  type="url"
                  value={publicAppUrl}
                  onChange={(e) => setPublicAppUrl(e.target.value)}
                  placeholder="https://your-personal-peloton.run.app"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                  GitHub Repository URL (Optional — lets teammates fork your repo)
                </label>
                <input
                  type="url"
                  value={githubRepoUrl}
                  onChange={(e) => setGithubRepoUrl(e.target.value)}
                  placeholder="https://github.com/your-username/bay-peloton"
                  className="w-full min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                Rider Bio
              </label>
              <textarea
                rows={2}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingProfile(false)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-3.5 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[38px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Linked Teammates Section */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Linked Teammate Websites ({teammates.length})
            </h2>
            <p className="text-xs text-slate-500">
              Open a teammate&apos;s app or sync their latest rides and YouTube videos.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {teammates.length > 0 && ownerAuth.authenticated && (
              <button
                type="button"
                disabled={syncingAll}
                onClick={() => void handleSyncAll()}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
                {syncingAll ? 'Syncing...' : 'Sync All'}
              </button>
            )}

            {ownerAuth.authenticated && (
              <>
                <button
                  type="button"
                  disabled={backingUp}
                  onClick={() => void handleDownloadBackup()}
                  title="Download complete JSON backup of routes, events, riders, and team links"
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-amber-600" />
                  {backingUp ? 'Backing up...' : 'Backup'}
                </button>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleSelectRestoreFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={restoringBackup}
                  onClick={() => restoreInputRef.current?.click()}
                  title="Restore routes, events, riders, and teammates from a Bay Peloton backup JSON"
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-600" />
                  Restore
                </button>
                <button
                  type="button"
                  onClick={handleExportTeamLinks}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportTeamLinks(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Import
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm((v) => !v)}
                  className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Link Teammate
                </button>
              </>
            )}
          </div>
        </div>

        {pendingRestore && ownerAuth.authenticated && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
            <span className="font-medium">{pendingRestore.summaryText}</span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setPendingRestore(null)}
                className="min-h-[34px] rounded-lg border border-amber-300 bg-white px-3 font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoringBackup}
                onClick={() => void handleConfirmRestore()}
                className="min-h-[34px] rounded-lg bg-amber-700 px-3.5 font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {restoringBackup ? 'Restoring...' : 'Confirm Restore'}
              </button>
            </div>
          </div>
        )}

        {showAddForm && ownerAuth.authenticated && (
          <form
            onSubmit={(e) => void handleAddTeammate(e)}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Teammate Name
                </label>
                <input
                  type="text"
                  required
                  value={mateName}
                  onChange={(e) => setMateName(e.target.value)}
                  placeholder="Elena Morales"
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Teammate Website URL
                </label>
                <input
                  type="url"
                  required
                  value={mateUrl}
                  onChange={(e) => setMateUrl(e.target.value)}
                  placeholder="https://elena-peloton.run.app"
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  City
                </label>
                <input
                  type="text"
                  value={mateCity}
                  onChange={(e) => setMateCity(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Pace Group
                </label>
                <select
                  value={matePace}
                  onChange={(e) => setMatePace(e.target.value as PaceGroup)}
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                >
                  <option value="A-Peloton (18+ mph)">A-Peloton (18+ mph)</option>
                  <option value="B-Tempo (15-17 mph)">B-Tempo (15-17 mph)</option>
                  <option value="C-Social (12-14 mph)">C-Social (12-14 mph)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  value={mateNotes}
                  onChange={(e) => setMateNotes(e.target.value)}
                  placeholder="Sweep captain"
                  className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="min-h-[38px] rounded-lg border border-slate-300 px-4 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={addingMate}
                className="min-h-[38px] rounded-lg bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {addingMate ? 'Linking...' : 'Save Teammate Link'}
              </button>
            </div>
          </form>
        )}

        {teammates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
            <Globe className="w-7 h-7 text-slate-400 mx-auto" />
            <h3 className="text-sm font-semibold text-slate-900">
              No weekend crew websites linked yet
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Each friend runs their own Weekend Pulse app and YouTube channel so the whole group can recharge together. Unlock Owner mode to link teammates&apos; URLs here.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {teammates.map((mate) => (
              <article
                key={mate.id}
                className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-slate-900 truncate">
                        {mate.riderName}
                      </h3>
                      <p className="text-xs text-slate-500 truncate">
                        {mate.city} · {mate.paceGroup.split(' ')[0]} ·{' '}
                        {mate.syncStatus === 'synced' ? 'Synced' : 'Link Saved'}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs font-mono text-slate-500 truncate">
                    {mate.appUrl}
                  </p>

                  {mate.stats && (
                    <p className="text-xs font-mono font-semibold text-slate-800 tabular-nums pt-1">
                      {mate.stats.totalDistanceMi.toLocaleString()} mi · +
                      {mate.stats.totalElevationFt.toLocaleString()} ft ·{' '}
                      {mate.stats.totalCompletedEvents} rides
                    </p>
                  )}

                  {mate.recentEvents && mate.recentEvents.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 space-y-1">
                      {mate.recentEvents.slice(0, 2).map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="truncate text-slate-600">
                            {ev.date} · {ev.title}
                          </span>
                          {ev.youtubeUrl && (
                            <a
                              href={ev.youtubeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-red-600 hover:text-red-700 font-semibold shrink-0"
                            >
                              YouTube →
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {mate.routes && mate.routes.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 space-y-1.5">
                      <p className="text-[11px] font-semibold text-slate-500">
                        Shared Routes
                      </p>
                      {mate.routes.slice(0, 3).map((rt) => {
                        const isCloning = cloningKey === `${mate.id}:${rt.id}`;
                        return (
                          <div
                            key={rt.id}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="truncate text-slate-700 font-mono tabular-nums">
                              <span className="font-sans font-medium text-slate-800">
                                {rt.name}
                              </span>{' '}
                              · {rt.distanceMi} mi · +{rt.elevationGainFt.toLocaleString()} ft
                            </span>
                            {ownerAuth.authenticated && (
                              <button
                                type="button"
                                disabled={Boolean(cloningKey)}
                                onClick={() => void handleCloneRoute(mate.id, rt.id)}
                                className="min-h-[30px] rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 shrink-0 inline-flex items-center gap-1"
                              >
                                <GitFork className="w-3 h-3 text-amber-600" />
                                {isCloning ? 'Cloning...' : 'Clone'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
                  <a
                    href={mate.appUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[36px] rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5"
                  >
                    Open App
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>

                  {ownerAuth.authenticated && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={syncingId === mate.id}
                        onClick={() => void handleSyncTeammate(mate.id)}
                        className="min-h-[36px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            syncingId === mate.id ? 'animate-spin' : ''
                          }`}
                        />
                        Sync
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveTeammate(mate.id)}
                        className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-500 hover:text-red-700 hover:border-red-200 inline-flex items-center justify-center"
                        aria-label={`Remove ${mate.riderName}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
