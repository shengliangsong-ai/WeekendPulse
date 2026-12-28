import {
  Compass,
  Download,
  ExternalLink,
  FileUp,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  Users,
} from 'lucide-react';
import {useMemo, useRef, useState} from 'react';
import {distanceUnitLabel, formatDistance, haversineMeters} from '../services/gpsFilter';
import {resolveApiUrl} from '../services/nativeBridge';
import {shareFileBlob} from '../services/shareHelper';
import {downloadTextFile, saveActiveCourse} from '../services/stravaAnalytics';
import {generateTripUuid} from '../services/tripId';
import type {
  ActiveCourse,
  CrewMemberLink,
  CrewRoutePreview,
  SpeedUnit,
  TrackingSession,
} from '../types/tracking';

const CREW_STORAGE_KEY = 'weekend_pulse_crew_v1';

function loadCrewLinks(): CrewMemberLink[] {
  try {
    const raw = window.localStorage.getItem(CREW_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is CrewMemberLink =>
            Boolean(item) &&
            typeof (item as CrewMemberLink).id === 'string' &&
            typeof (item as CrewMemberLink).url === 'string'
        )
      : [];
  } catch {
    return [];
  }
}

function saveCrewLinks(links: CrewMemberLink[]): void {
  try {
    window.localStorage.setItem(CREW_STORAGE_KEY, JSON.stringify(links));
  } catch {
    // ignore storage errors
  }
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

interface CrewHubPanelProps {
  sessions: TrackingSession[];
  speedUnit: SpeedUnit;
  onFollowCourse?: () => void;
}

export function CrewHubPanel({sessions, speedUnit, onFollowCourse}: CrewHubPanelProps) {
  const [crew, setCrew] = useState<CrewMemberLink[]>(() => loadCrewLinks());
  const [newUrl, setNewUrl] = useState('');
  const [newName, setNewName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  const ownTotals = useMemo(() => {
    const distanceM = sessions.reduce((acc, s) => acc + (s.totalDistanceM || 0), 0);
    const elevM = sessions.reduce((acc, s) => acc + (s.elevationGainM || 0), 0);
    return {distanceM, elevM, count: sessions.length};
  }, [sessions]);

  const combinedDistanceM = useMemo(() => {
    const crewM = crew.reduce((acc, m) => acc + (m.totalDistanceMi ?? 0) * 1609.344, 0);
    return ownTotals.distanceM + crewM;
  }, [crew, ownTotals.distanceM]);

  const persist = (next: CrewMemberLink[]) => {
    setCrew(next);
    saveCrewLinks(next);
  };

  const handleAdd = () => {
    setError(null);
    const trimmed = newUrl.trim();
    if (!isSafeHttpUrl(trimmed)) {
      setError('Enter a valid public https:// teammate website URL.');
      return;
    }
    const origin = new URL(trimmed).origin;
    if (crew.some((m) => m.url === origin)) {
      setError('That teammate URL is already in your crew list.');
      return;
    }
    const entry: CrewMemberLink = {
      id: `crew_${Date.now()}`,
      name: newName.trim().slice(0, 48) || new URL(origin).hostname,
      url: origin,
      addedAt: Date.now(),
    };
    const next = [...crew, entry];
    persist(next);
    setNewUrl('');
    setNewName('');
    void handleSync(entry, next);
  };

  const handleSync = async (member: CrewMemberLink, currentList = crew) => {
    setBusyId(member.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(resolveApiUrl('/api/crew/sync'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: member.url}),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        ownerName?: string;
        totalDistanceMi?: number;
        totalElevationFt?: number;
        totalCompletedEvents?: number;
        routes?: CrewRoutePreview[];
      };
      if (!res.ok) {
        throw new Error(body.error || 'Failed to sync teammate feed.');
      }
      const updated = currentList.map((m) =>
        m.id === member.id
          ? {
              ...m,
              name: body.ownerName || m.name,
              lastSyncedAt: Date.now(),
              totalDistanceMi: body.totalDistanceMi ?? 0,
              totalElevationFt: body.totalElevationFt ?? 0,
              totalCompletedEvents: body.totalCompletedEvents ?? 0,
              routes: body.routes ?? [],
            }
          : m
      );
      persist(updated);
      setNotice(`Synced ${body.ownerName || member.name} (${body.routes?.length ?? 0} shared routes).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync teammate.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCloneRoute = async (member: CrewMemberLink, route: CrewRoutePreview) => {
    setBusyId(`${member.id}:${route.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(resolveApiUrl('/api/crew/clone-route'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({url: member.url, routeId: route.id}),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        name?: string;
        estimatedDurationMin?: number;
        elevationGainFt?: number;
        points?: Array<{lat: number; lng: number; elevM: number | null}>;
      };
      if (!res.ok || !body.points || body.points.length < 2) {
        throw new Error(body.error || 'Could not clone route.');
      }
      let cumDist = 0;
      const totalDurationSec = Math.max(60, (body.estimatedDurationMin ?? 60) * 60);
      const pts = body.points.map((p, i) => {
        if (i > 0) {
          cumDist += haversineMeters(
            body.points![i - 1].lat,
            body.points![i - 1].lng,
            p.lat,
            p.lng
          );
        }
        return {
          lat: Number(p.lat.toFixed(6)),
          lng: Number(p.lng.toFixed(6)),
          distM: Math.round(cumDist),
          elapsedSec: 0,
          elevM: p.elevM,
        };
      });
      const denom = Math.max(1, cumDist);
      for (const pt of pts) {
        pt.elapsedSec = Math.round((pt.distM / denom) * totalDurationSec);
      }
      const course: ActiveCourse = {
        id: generateTripUuid(),
        sourceSessionId: 'crew',
        name: `${body.name || route.name} (${member.name})`.slice(0, 60),
        reversed: false,
        distanceM: Math.round(cumDist),
        durationSec: totalDurationSec,
        elevGainM: Math.round((body.elevationGainFt ?? 0) * 0.3048),
        points: pts,
      };
      saveActiveCourse(course);
      setNotice(`Cloned "${course.name}" as your Active Course!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Route clone failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleExportCrewJson = async (preferShare = false) => {
    const payload = JSON.stringify(
      crew.map(({id, name, url, addedAt}) => ({id, name, url, addedAt})),
      null,
      2
    );
    if (preferShare) {
      const blob = new Blob([payload], {type: 'application/json'});
      await shareFileBlob(blob, 'team-links.json', 'Weekend Pulse Crew Links');
      return;
    }
    downloadTextFile('team-links.json', payload, 'application/json');
  };

  const handleImportCrewJson = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Expected a JSON array of crew links.');
      const existing = new Set(crew.map((c) => c.url));
      const added: CrewMemberLink[] = [];
      for (const row of parsed) {
        if (!row || typeof row !== 'object') continue;
        const rawUrl = String((row as {url?: unknown}).url ?? '').trim();
        if (!isSafeHttpUrl(rawUrl)) continue;
        const origin = new URL(rawUrl).origin;
        if (existing.has(origin)) continue;
        existing.add(origin);
        added.push({
          id: `crew_${Date.now()}_${added.length}`,
          name: String((row as {name?: unknown}).name ?? new URL(origin).hostname).slice(0, 48),
          url: origin,
          addedAt: Date.now(),
        });
      }
      persist([...crew, ...added]);
      setNotice(`Imported ${added.length} new teammate link(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid team-links.json file.');
    }
  };

  const distUnit = distanceUnitLabel(speedUnit);

  return (
    <div className="space-y-3 text-xs">
      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="font-bold text-slate-900 inline-flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-amber-600" />
            Combined Crew Total ({crew.length + 1} nodes)
          </div>
          <div className="text-[11px] font-mono text-slate-600">
            {formatDistance(combinedDistanceM, speedUnit)} {distUnit} · You:{' '}
            {formatDistance(ownTotals.distanceM, speedUnit)} {distUnit} ({ownTotals.count} trips)
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={crew.length === 0}
            onClick={() => void handleExportCrewJson(false)}
            className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-45 inline-flex items-center gap-1"
          >
            <Download className="w-3 h-3" />
            Export Links
          </button>
          <button
            type="button"
            disabled={crew.length === 0}
            onClick={() => void handleExportCrewJson(true)}
            className="min-h-[30px] px-2.5 rounded-lg border border-sky-200 bg-sky-50 text-sky-900 font-semibold hover:bg-sky-100 disabled:opacity-45 inline-flex items-center gap-1"
          >
            <Share2 className="w-3 h-3" />
            Share
          </button>
          <button
            type="button"
            onClick={() => importRef.current?.click()}
            className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold hover:bg-slate-100 inline-flex items-center gap-1"
          >
            <FileUp className="w-3 h-3" />
            Import
          </button>
          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              void handleImportCrewJson(e.target.files);
              e.currentTarget.value = '';
            }}
          />
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          maxLength={48}
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Friend name (optional)"
          className="sm:w-40 min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
        />
        <input
          type="url"
          value={newUrl}
          onChange={(e) => setNewUrl(e.target.value)}
          placeholder="https://friend-baypeloton-or-weekendpulse-site.app"
          className="flex-1 min-h-[36px] px-2.5 rounded-lg border border-slate-300 bg-white text-slate-900"
        />
        <button
          type="button"
          onClick={handleAdd}
          className="min-h-[36px] px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold inline-flex items-center justify-center gap-1 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          Link &amp; Sync
        </button>
      </div>

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-950 font-medium"
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-900 font-medium"
        >
          {error}
        </div>
      )}

      {crew.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-center text-slate-500">
          Add any friend&apos;s public <strong>BayPeloton</strong> or <strong>Weekend Pulse</strong> URL (supporting{' '}
          <code>/api/team/feed</code>) to combine crew mileage and clone their shared routes into your Active Course.
        </p>
      ) : (
        <div className="space-y-2">
          {crew.map((member) => (
            <div key={member.id} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-slate-900 flex items-center gap-1.5">
                    <span className="truncate">{member.name}</span>
                    {isSafeHttpUrl(member.url) && (
                      <a
                        href={member.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-slate-700"
                        aria-label={`Open ${member.name}`}
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 truncate">
                    {member.lastSyncedAt
                      ? `${formatDistance((member.totalDistanceMi ?? 0) * 1609.344, speedUnit)} ${distUnit} · ${member.totalCompletedEvents ?? 0} trips · synced ${new Date(member.lastSyncedAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}`
                      : member.url}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={busyId === member.id}
                    onClick={() => void handleSync(member)}
                    className="min-h-[30px] px-2.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${busyId === member.id ? 'animate-spin' : ''}`} />
                    Sync
                  </button>
                  <button
                    type="button"
                    onClick={() => persist(crew.filter((c) => c.id !== member.id))}
                    aria-label={`Remove ${member.name}`}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {(member.routes ?? []).length > 0 && (
                <div className="pt-1.5 border-t border-slate-100 space-y-1">
                  {(member.routes ?? []).slice(0, 6).map((rt) => (
                    <div
                      key={rt.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-800">{rt.name}</span>
                        <span className="ml-2 text-[10px] font-mono text-slate-500">
                          {rt.distanceMi != null ? `${rt.distanceMi.toFixed(1)} mi` : ''}
                          {rt.elevationGainFt != null ? ` · +${Math.round(rt.elevationGainFt)} ft` : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === `${member.id}:${rt.id}`}
                          onClick={() => void handleCloneRoute(member, rt)}
                          className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <Compass className="w-3 h-3" />
                          Clone Course
                        </button>
                        {onFollowCourse && (
                          <button
                            type="button"
                            onClick={async () => {
                              await handleCloneRoute(member, rt);
                              onFollowCourse();
                            }}
                            className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-white font-semibold"
                          >
                            Ride
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
