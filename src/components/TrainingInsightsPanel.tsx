import {
  Activity,
  Award,
  Bike,
  ChevronDown,
  ChevronUp,
  Compass,
  Flame,
  Layers,
  Plus,
  RotateCcw,
  Target,
  Trash2,
  Trophy,
  Users,
  Wrench,
} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
import {
  distanceUnitLabel,
  formatDistance,
  formatElevation,
  formatSpeed,
  speedUnitLabel,
} from '../services/gpsFilter';
import {idbCache} from '../services/indexedDb';
import {generateTripUuid} from '../services/tripId';
import {
  compute12WeekEffortTrend,
  compute12WeekGrid,
  compute12WeekSportBreakdown,
  computeAllTimeRecords,
  computeBestEffortForDistance,
  computeExtendedTrainingStats,
  computeFitnessFreshness,
  computePeriodRollups,
  computeWellnessSummary,
  formatCompactDuration,
  formatSpeedAsPace,
  getActivityMeta,
  inferActivityType,
  loadGearList,
  loadLocalSegments,
  loadTrainingGoals,
  matchSegmentInPoints,
  rankSegmentEfforts,
  saveGearList,
  saveLocalSegments,
  saveTrainingGoals,
  type AllTimeBestEffortEntry,
  type SegmentEffort,
} from '../services/stravaAnalytics';
import type {
  GearComponent,
  GearItem,
  LocalSegment,
  SpeedUnit,
  TrackingSession,
  TrainingGoals,
} from '../types/tracking';
import {CrewHubPanel} from './CrewHubPanel';
import {RouteSketcher} from './RouteSketcher';

interface TrainingInsightsPanelProps {
  sessions: TrackingSession[];
  speedUnit: SpeedUnit;
  onSelectSession: (id: string) => void;
  onFollowCourse?: () => void;
}

type InsightsTab = 'goals' | 'prs' | 'segments' | 'gear' | 'heatmap' | 'route' | 'crew';

function PersonalRouteHeatmap({
  sessions,
}: {
  sessions: TrackingSession[];
}) {
  const [routes, setRoutes] = useState<Array<Array<[number, number]>>>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void (async () => {
      try {
        const subset = sessions.slice(0, 60);
        const loaded: Array<Array<[number, number]>> = [];
        for (const s of subset) {
          const pts = await idbCache.getGpsPointsForSession(s.id);
          if (pts.length < 2) continue;
          const step = Math.max(1, Math.floor(pts.length / 180));
          const sampled: Array<[number, number]> = [];
          for (let i = 0; i < pts.length; i += step) {
            sampled.push([pts[i].latitude, pts[i].longitude]);
          }
          const last = pts[pts.length - 1];
          sampled.push([last.latitude, last.longitude]);
          loaded.push(sampled);
        }
        if (active) setRoutes(loaded);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [sessions]);

  if (loading) {
    return (
      <div className="h-52 rounded-xl bg-slate-900 text-slate-400 text-xs flex items-center justify-center">
        Building personal route heatmap…
      </div>
    );
  }

  if (routes.length === 0) {
    return (
      <div className="h-44 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-slate-500 text-xs flex items-center justify-center px-4 text-center">
        Record or import trips with GPS tracks to see your personal route heatmap here.
      </div>
    );
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const r of routes) {
    for (const [lat, lng] of r) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
  }
  const latSpan = Math.max(0.002, maxLat - minLat);
  const lngSpan = Math.max(0.002, maxLng - minLng);
  const W = 520;
  const H = 260;
  const pad = 20;
  const toX = (lng: number) => pad + ((lng - minLng) / lngSpan) * (W - pad * 2);
  const toY = (lat: number) => H - pad - ((lat - minLat) / latSpan) * (H - pad * 2);

  return (
    <div className="space-y-2">
      <div className="rounded-xl overflow-hidden bg-slate-950 border border-slate-800 relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-60 block"
          role="img"
          aria-label="Personal multi-trip GPS route heatmap"
        >
          <defs>
            <pattern id="hm-grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path
                d="M 32 0 L 0 0 0 32"
                fill="none"
                stroke="rgba(148,163,184,0.09)"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect width={W} height={H} fill="url(#hm-grid)" />
          {routes.map((route, idx) => (
            <polyline
              key={idx}
              fill="none"
              stroke="#fb923c"
              strokeWidth="2.8"
              strokeOpacity="0.45"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={route
                .map(([lat, lng]) => `${toX(lng).toFixed(1)},${toY(lat).toFixed(1)}`)
                .join(' ')}
            />
          ))}
        </svg>
        <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-[11px] font-mono text-slate-300 pointer-events-none">
          <span className="bg-slate-900/80 px-2 py-0.5 rounded">
            {routes.length} {routes.length === 1 ? 'route' : 'routes'} overlaid
          </span>
          <span className="bg-slate-900/80 px-2 py-0.5 rounded">
            Brighter = traveled more often
          </span>
        </div>
      </div>
      <p className="text-[11px] text-slate-500">
        Rendered locally on your device from saved IndexedDB GPS tracks — zero cloud uploads or Maps API quota.
      </p>
    </div>
  );
}

export function TrainingInsightsPanel({
  sessions,
  speedUnit,
  onSelectSession,
  onFollowCourse,
}: TrainingInsightsPanelProps) {
  const [expanded, setExpanded] = useState(true);
  const [tab, setTab] = useState<InsightsTab>('goals');
  const [goals, setGoals] = useState<TrainingGoals>(() => loadTrainingGoals());
  const [editingGoals, setEditingGoals] = useState(false);
  const [gearList, setGearList] = useState<GearItem[]>(() => loadGearList());
  const [newGearName, setNewGearName] = useState('');
  const [newGearKind, setNewGearKind] = useState<GearItem['kind']>('bike');
  const [newGearMaxKm, setNewGearMaxKm] = useState('');
  const [addingCompGearId, setAddingCompGearId] = useState<string | null>(null);
  const [newCompName, setNewCompName] = useState('');
  const [newCompMax, setNewCompMax] = useState('');
  const [segments, setSegments] = useState<LocalSegment[]>(() => loadLocalSegments());
  const [segmentEfforts, setSegmentEfforts] = useState<Record<string, SegmentEffort[]>>({});
  const [matchingSegments, setMatchingSegments] = useState(false);
  const [allTimeEfforts, setAllTimeEfforts] = useState<AllTimeBestEffortEntry[]>([]);
  const [loadingBestEfforts, setLoadingBestEfforts] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  const rollups = useMemo(() => computePeriodRollups(sessions), [sessions]);
  const extStats = useMemo(() => computeExtendedTrainingStats(sessions), [sessions]);
  const grid = useMemo(() => compute12WeekGrid(sessions), [sessions]);
  const effortTrend = useMemo(
    () => compute12WeekEffortTrend(sessions, goals.maxHeartRateBpm),
    [sessions, goals.maxHeartRateBpm]
  );
  const fitnessData = useMemo(
    () => computeFitnessFreshness(sessions, goals.maxHeartRateBpm),
    [sessions, goals.maxHeartRateBpm]
  );
  const sportBreakdown = useMemo(() => compute12WeekSportBreakdown(sessions), [sessions]);
  const records = useMemo(() => computeAllTimeRecords(sessions), [sessions]);
  const wellnessSummary = useMemo(() => computeWellnessSummary(sessions), [sessions]);

  useEffect(() => {
    if (tab !== 'prs') return;
    let active = true;
    setLoadingBestEfforts(true);
    void (async () => {
      try {
        const paceTargets = [
          {label: '1 km', distanceM: 1000},
          {label: '1 mi', distanceM: 1609.344},
          {label: '5 km', distanceM: 5000},
          {label: '10 km', distanceM: 10000},
          {label: 'Half (21.1 km)', distanceM: 21097.5},
        ];
        const rideTargets = [
          {label: '10 km', distanceM: 10000},
          {label: '20 km', distanceM: 20000},
          {label: '40 km', distanceM: 40000},
          {label: '50 km', distanceM: 50000},
          {label: '100 km', distanceM: 100000},
        ];
        const bestMap = new Map<string, AllTimeBestEffortEntry>();
        const subset = sessions.slice(0, 80);

        for (const s of subset) {
          if (s.totalDistanceM < 1000) continue;
          const pts = await idbCache.getGpsPointsForSession(s.id);
          if (pts.length < 3) continue;
          const meta = getActivityMeta(inferActivityType(s));
          const category: 'pace' | 'ride' = meta.isPaceSport ? 'pace' : 'ride';
          const targets = category === 'pace' ? paceTargets : rideTargets;
          for (const t of targets) {
            if (s.totalDistanceM < t.distanceM * 0.98) continue;
            const sec = computeBestEffortForDistance(pts, t.distanceM);
            if (!sec) continue;
            const key = `${category}:${t.label}`;
            const prev = bestMap.get(key);
            if (!prev || sec < prev.durationSec) {
              bestMap.set(key, {
                category,
                label: t.label,
                distanceM: t.distanceM,
                durationSec: sec,
                speedMps: t.distanceM / sec,
                sessionId: s.id,
                sessionTitle: s.title,
                startTime: s.startTime,
              });
            }
          }
        }
        if (active) {
          setAllTimeEfforts(Array.from(bestMap.values()));
        }
      } finally {
        if (active) setLoadingBestEfforts(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [tab, sessions]);

  useEffect(() => {
    if (tab !== 'segments' || segments.length === 0) return;
    let active = true;
    setMatchingSegments(true);
    void (async () => {
      try {
        const subset = sessions.slice(0, 80);
        const bySeg: Record<string, Array<Omit<SegmentEffort, 'rank' | 'deltaFromPrSec' | 'isPr'>>> = {};
        for (const seg of segments) bySeg[seg.id] = [];

        for (const s of subset) {
          const pts = await idbCache.getGpsPointsForSession(s.id);
          if (pts.length < 2) continue;
          for (const seg of segments) {
            const matched = matchSegmentInPoints(seg, s, pts);
            if (matched) bySeg[seg.id].push(matched);
          }
        }
        const ranked: Record<string, SegmentEffort[]> = {};
        for (const seg of segments) {
          ranked[seg.id] = rankSegmentEfforts(bySeg[seg.id] ?? []);
        }
        if (active) setSegmentEfforts(ranked);
      } finally {
        if (active) setMatchingSegments(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [tab, segments, sessions]);

  const handleDeleteSegment = (id: string) => {
    const next = segments.filter((s) => s.id !== id);
    setSegments(next);
    saveLocalSegments(next);
  };

  const gearDistanceMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sessions) {
      if (s.gearId) {
        map.set(s.gearId, (map.get(s.gearId) ?? 0) + s.totalDistanceM);
      }
    }
    return map;
  }, [sessions]);

  const updateGoals = (patch: Partial<TrainingGoals>) => {
    setGoals((prev) => {
      const next = {...prev, ...patch};
      saveTrainingGoals(next);
      return next;
    });
  };

  const handleAddGear = () => {
    const name = newGearName.trim();
    if (!name) return;
    const maxVal = Number(newGearMaxKm);
    const maxDistanceM =
      Number.isFinite(maxVal) && maxVal > 0
        ? speedUnit === 'mph'
          ? maxVal * 1609.344
          : maxVal * 1000
        : undefined;
    const item: GearItem = {
      id: generateTripUuid(),
      name: name.slice(0, 40),
      kind: newGearKind,
      maxDistanceM,
      initialDistanceM: 0,
      createdAt: Date.now(),
    };
    const next = [...gearList, item];
    setGearList(next);
    saveGearList(next);
    setNewGearName('');
    setNewGearMaxKm('');
  };

  const handleDeleteGear = (id: string) => {
    const next = gearList.filter((g) => g.id !== id);
    setGearList(next);
    saveGearList(next);
  };

  const handleAddGearComponent = (gearId: string, currentTotalM: number) => {
    const name = newCompName.trim();
    if (!name) return;
    const maxVal = Number(newCompMax);
    const maxDistanceM =
      Number.isFinite(maxVal) && maxVal > 0
        ? speedUnit === 'mph'
          ? maxVal * 1609.344
          : maxVal * 1000
        : undefined;
    const comp: GearComponent = {
      id: generateTripUuid(),
      name: name.slice(0, 32),
      installedAtDistanceM: Math.round(currentTotalM),
      ...(maxDistanceM ? {maxDistanceM: Math.round(maxDistanceM)} : {}),
      installedAt: Date.now(),
    };
    const next = gearList.map((g) =>
      g.id === gearId ? {...g, components: [...(g.components ?? []), comp]} : g
    );
    setGearList(next);
    saveGearList(next);
    setNewCompName('');
    setNewCompMax('');
    setAddingCompGearId(null);
  };

  const handleResetGearComponent = (gearId: string, compId: string, currentTotalM: number) => {
    const next = gearList.map((g) =>
      g.id === gearId
        ? {
            ...g,
            components: (g.components ?? []).map((c) =>
              c.id === compId
                ? {...c, installedAtDistanceM: Math.round(currentTotalM), installedAt: Date.now()}
                : c
            ),
          }
        : g
    );
    setGearList(next);
    saveGearList(next);
  };

  const handleDeleteGearComponent = (gearId: string, compId: string) => {
    const next = gearList.map((g) =>
      g.id === gearId
        ? {...g, components: (g.components ?? []).filter((c) => c.id !== compId)}
        : g
    );
    setGearList(next);
    saveGearList(next);
  };

  const goalDistM = goals.weeklyDistanceKm * 1000;
  const distPct = Math.min(100, Math.round((rollups.thisWeek.distanceM / Math.max(1, goalDistM)) * 100));
  const actPct = Math.min(100, Math.round((rollups.thisWeek.count / Math.max(1, goals.weeklyActivities)) * 100));
  const hrsPct = Math.min(
    100,
    Math.round(((rollups.thisWeek.durationSec / 3600) / Math.max(0.1, goals.weeklyHours)) * 100)
  );

  const distUnit = distanceUnitLabel(speedUnit);
  const targetDisplayDist =
    speedUnit === 'mph'
      ? (goals.weeklyDistanceKm / 1.609344).toFixed(1)
      : String(goals.weeklyDistanceKm);

  if (sessions.length === 0) return null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition-colors"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-700 flex items-center justify-center shrink-0">
            <Activity className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 leading-tight">
              Training Log, Goals &amp; Personal Records
            </h2>
            <p className="text-[11px] text-slate-500 truncate">
              This week: {formatDistance(rollups.thisWeek.distanceM, speedUnit)} {distUnit} ·{' '}
              {rollups.thisWeek.count} {rollups.thisWeek.count === 1 ? 'activity' : 'activities'} ·{' '}
              {rollups.weeklyStreak}-week streak
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {rollups.weeklyStreak > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-orange-100 text-orange-800 text-[11px] font-bold inline-flex items-center gap-1">
              <Flame className="w-3 h-3" />
              {rollups.weeklyStreak}w
            </span>
          )}
          {expanded ? (
            <ChevronUp className="w-4 h-4 text-slate-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="px-4 pb-4 space-y-3 border-t border-slate-100 pt-3">
          {/* Tab Switcher */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                {id: 'goals', label: 'Goals & Calendar', icon: Target},
                {id: 'prs', label: 'PRs & Records', icon: Trophy},
                {id: 'segments', label: `Segments (${segments.length})`, icon: Award},
                {id: 'gear', label: `Gear (${gearList.length})`, icon: Bike},
                {id: 'heatmap', label: 'Heatmap', icon: Layers},
                {id: 'route', label: 'Route Sketcher', icon: Compass},
                {id: 'crew', label: 'Crew Hub', icon: Users},
              ] as Array<{id: InsightsTab; label: string; icon: typeof Target}>
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* === GOALS & 12-WEEK CALENDAR === */}
          {tab === 'goals' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Weekly Distance</span>
                    <span className="font-mono font-bold text-slate-900">
                      {formatDistance(rollups.thisWeek.distanceM, speedUnit)} / {targetDisplayDist} {distUnit}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-amber-500 rounded-full transition-all"
                      style={{width: `${distPct}%`}}
                    />
                  </div>
                  <div className="text-[11px] text-slate-500">{distPct}% of goal</div>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Activities</span>
                    <span className="font-mono font-bold text-slate-900">
                      {rollups.thisWeek.count} / {goals.weeklyActivities}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded-full transition-all"
                      style={{width: `${actPct}%`}}
                    />
                  </div>
                  <div className="text-[11px] text-slate-500">{actPct}% of goal</div>
                </div>

                <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Time</span>
                    <span className="font-mono font-bold text-slate-900">
                      {(rollups.thisWeek.durationSec / 3600).toFixed(1)} / {goals.weeklyHours} h
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                    <div
                      className="h-full bg-sky-500 rounded-full transition-all"
                      style={{width: `${hrsPct}%`}}
                    />
                  </div>
                  <div className="text-[11px] text-slate-500">{hrsPct}% of goal</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <div className="flex flex-wrap gap-3">
                  <span>
                    Month:{' '}
                    <strong className="font-mono text-slate-900">
                      {formatDistance(rollups.thisMonth.distanceM, speedUnit)} {distUnit}
                    </strong>{' '}
                    ({rollups.thisMonth.count})
                  </span>
                  <span>
                    Year:{' '}
                    <strong className="font-mono text-slate-900">
                      {formatDistance(rollups.thisYear.distanceM, speedUnit)} {distUnit}
                    </strong>{' '}
                    ({rollups.thisYear.count})
                  </span>
                  <span>
                    All-Time:{' '}
                    <strong className="font-mono text-slate-900">
                      {formatDistance(extStats.allTimeDistanceM, speedUnit)} {distUnit}
                    </strong>{' '}
                    · +{formatElevation(extStats.allTimeElevM, speedUnit)} ·{' '}
                    {Math.round(extStats.allTimeDurationSec / 3600)}h
                  </span>
                  {extStats.longestWeeklyStreak > 0 && (
                    <span>
                      Best Streak:{' '}
                      <strong className="font-mono text-slate-900">
                        {extStats.longestWeeklyStreak}w
                      </strong>
                    </span>
                  )}
                  {extStats.biggestWeekDistanceM > 0 && (
                    <span>
                      Biggest Wk:{' '}
                      <strong className="font-mono text-slate-900">
                        {formatDistance(extStats.biggestWeekDistanceM, speedUnit)} {distUnit}
                      </strong>
                      {extStats.biggestWeekLabel ? ` (${extStats.biggestWeekLabel})` : ''}
                    </span>
                  )}
                  {(wellnessSummary.count > 0 || wellnessSummary.latestBp) && (
                    <span>
                      Wellness:{' '}
                      {wellnessSummary.count > 0 && (
                        <strong className="font-mono text-emerald-700">
                          Reset {wellnessSummary.avgStressReset} · Joy {wellnessSummary.avgJoyScore} · Ready {wellnessSummary.avgMondayReadiness}/5
                        </strong>
                      )}
                      {wellnessSummary.latestBp && (
                        <strong className="font-mono text-sky-700 ml-2">
                          BP {wellnessSummary.latestBp.systolic}/{wellnessSummary.latestBp.diastolic}
                        </strong>
                      )}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setEditingGoals((v) => !v)}
                  className="text-xs font-semibold text-amber-700 hover:underline"
                >
                  {editingGoals ? 'Done editing goals' : 'Edit goals & max HR'}
                </button>
              </div>

              {editingGoals && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs">
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Weekly ({distUnit})</span>
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={
                        speedUnit === 'mph'
                          ? Math.round(goals.weeklyDistanceKm / 1.609344)
                          : Math.round(goals.weeklyDistanceKm)
                      }
                      onChange={(e) => {
                        const val = Math.max(1, Number(e.target.value) || 1);
                        updateGoals({
                          weeklyDistanceKm: speedUnit === 'mph' ? val * 1.609344 : val,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Weekly Count</span>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={goals.weeklyActivities}
                      onChange={(e) =>
                        updateGoals({weeklyActivities: Math.max(1, Number(e.target.value) || 1)})
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Weekly Hours</span>
                    <input
                      type="number"
                      min={0.5}
                      max={60}
                      step={0.5}
                      value={goals.weeklyHours}
                      onChange={(e) =>
                        updateGoals({weeklyHours: Math.max(0.5, Number(e.target.value) || 0.5)})
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Max HR (bpm)</span>
                    <input
                      type="number"
                      min={120}
                      max={220}
                      value={goals.maxHeartRateBpm}
                      onChange={(e) =>
                        updateGoals({
                          maxHeartRateBpm: Math.max(120, Math.min(220, Number(e.target.value) || 190)),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Rider Wt (kg)</span>
                    <input
                      type="number"
                      min={30}
                      max={220}
                      value={goals.riderWeightKg ?? 72}
                      onChange={(e) =>
                        updateGoals({
                          riderWeightKg: Math.max(30, Math.min(220, Number(e.target.value) || 72)),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                  <label className="space-y-1 font-semibold text-slate-600">
                    <span>Bike Wt (kg)</span>
                    <input
                      type="number"
                      min={3}
                      max={45}
                      step={0.5}
                      value={goals.bikeWeightKg ?? 10}
                      onChange={(e) =>
                        updateGoals({
                          bikeWeightKg: Math.max(3, Math.min(45, Number(e.target.value) || 10)),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-mono"
                    />
                  </label>
                </div>
              )}

              {/* 12-Week Activity Consistency Grid */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700">12-Week Consistency</span>
                  <span className="inline-flex items-center gap-1">
                    Less
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-100 border border-slate-200" />
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-200" />
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" />
                    <span className="w-2.5 h-2.5 rounded-sm bg-orange-600" />
                    More
                  </span>
                </div>
                <div className="grid grid-cols-12 gap-1">
                  {grid.map((week, wIdx) => (
                    <div key={wIdx} className="grid grid-rows-7 gap-1">
                      {week.map((cell) => (
                        <div
                          key={cell.dateKey}
                          title={
                            cell.count > 0
                              ? `${cell.label}: ${cell.count} act · ${formatDistance(
                                  cell.distanceM,
                                  speedUnit
                                )} ${distUnit}`
                              : `${cell.label}: Rest day`
                          }
                          className={`aspect-square rounded-sm ${
                            cell.level === 3
                              ? 'bg-orange-600'
                              : cell.level === 2
                                ? 'bg-amber-400'
                                : cell.level === 1
                                  ? 'bg-amber-200'
                                  : 'bg-slate-100'
                          }`}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              {/* 12-Week Relative Effort (Training Load) Bar Chart */}
              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700">12-Week Training Load (Rel. Effort)</span>
                  <span className="font-mono">
                    This wk: {effortTrend[effortTrend.length - 1]?.effort ?? 0}
                  </span>
                </div>
                {(() => {
                  const maxEff = Math.max(...effortTrend.map((b) => b.effort), 10);
                  return (
                    <div className="grid grid-cols-12 gap-1.5 items-end h-16">
                      {effortTrend.map((b) => {
                        const pct = b.effort > 0 ? Math.max(10, Math.round((b.effort / maxEff) * 100)) : 4;
                        return (
                          <div key={b.weekStartMs} className="flex flex-col items-center justify-end h-full">
                            <div
                              title={`Week of ${b.label}: Effort ${b.effort} · ${formatDistance(
                                b.distanceM,
                                speedUnit
                              )} ${distUnit} (${b.count})`}
                              className={`w-full rounded-t-sm transition-all ${
                                b.effort > 0 ? 'bg-orange-500' : 'bg-slate-100'
                              }`}
                              style={{height: `${pct}%`}}
                            />
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>

              {/* 12-Week Volume by Sport Stacked Bar */}
              {sportBreakdown.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">12-Week Volume by Sport</span>
                    <span className="font-mono">
                      {sportBreakdown.reduce((sum, s) => sum + s.count, 0)} activities
                    </span>
                  </div>
                  <div className="h-3 w-full rounded-full overflow-hidden flex bg-slate-100">
                    {sportBreakdown.map((s) => (
                      <div
                        key={s.activityType}
                        className={`${s.colorClass} h-full transition-all`}
                        style={{width: `${s.pct}%`}}
                        title={`${s.label}: ${formatDistance(s.distanceM, speedUnit)} ${distUnit} (${s.pct}%)`}
                      />
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                    {sportBreakdown.map((s) => (
                      <span key={s.activityType} className="inline-flex items-center gap-1.5 text-slate-700">
                        <span className={`w-2 h-2 rounded-full ${s.colorClass}`} />
                        <span className="font-semibold">{s.label}</span>
                        <span className="font-mono text-slate-500">
                          {formatDistance(s.distanceM, speedUnit)} {distUnit} ({s.pct}%)
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Fitness / Fatigue / Form (CTL / ATL / TSB) */}
              <div className="space-y-1.5 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-slate-700">Fitness, Fatigue &amp; Form (CTL/ATL/TSB)</span>
                  <div className="flex flex-wrap items-center gap-2 font-mono">
                    <span className="text-sky-700">Fit {fitnessData.current.ctl}</span>
                    <span className="text-rose-600">Fat {fitnessData.current.atl}</span>
                    <span className="text-emerald-700">
                      Form {fitnessData.current.tsb >= 0 ? '+' : ''}
                      {fitnessData.current.tsb}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-sans font-semibold text-[10px]">
                      {fitnessData.statusLabel}
                    </span>
                  </div>
                </div>
                {(() => {
                  const series = fitnessData.series;
                  const maxVal = Math.max(
                    10,
                    ...series.map((d) => Math.max(d.ctl, d.atl))
                  );
                  const W = 480;
                  const H = 64;
                  const stepX = W / Math.max(1, series.length - 1);
                  const toY = (v: number) => H - 6 - (Math.max(0, v) / maxVal) * (H - 12);
                  const ctlPts = series
                    .map((d, i) => `${(i * stepX).toFixed(1)},${toY(d.ctl).toFixed(1)}`)
                    .join(' ');
                  const atlPts = series
                    .map((d, i) => `${(i * stepX).toFixed(1)},${toY(d.atl).toFixed(1)}`)
                    .join(' ');
                  return (
                    <svg
                      viewBox={`0 0 ${W} ${H}`}
                      className="w-full h-16 rounded-lg bg-slate-50 border border-slate-200 block"
                      role="img"
                      aria-label="12-week Fitness and Fatigue trend chart"
                    >
                      <polyline
                        fill="none"
                        stroke="#fb7185"
                        strokeWidth="1.6"
                        strokeOpacity="0.85"
                        points={atlPts}
                      />
                      <polyline
                        fill="none"
                        stroke="#0284c7"
                        strokeWidth="2.2"
                        points={ctlPts}
                      />
                    </svg>
                  );
                })()}
              </div>
            </div>
          )}

          {/* === PERSONAL RECORDS === */}
          {tab === 'prs' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {[
                  {
                    title: 'Longest Trip',
                    value: records.longestDistanceSession
                      ? `${formatDistance(records.longestDistanceSession.totalDistanceM, speedUnit)} ${distUnit}`
                      : '—',
                    session: records.longestDistanceSession,
                  },
                  {
                    title: 'Biggest Climb',
                    value: records.biggestClimbSession
                      ? formatElevation(records.biggestClimbSession.elevationGainM, speedUnit)
                      : '—',
                    session: records.biggestClimbSession,
                  },
                  {
                    title: 'Longest Time',
                    value: records.longestDurationSession
                      ? formatCompactDuration(records.longestDurationSession.totalDurationSec)
                      : '—',
                    session: records.longestDurationSession,
                  },
                  {
                    title: 'Fastest Avg',
                    value: records.fastestSpeedSession
                      ? `${formatSpeed(
                          records.fastestSpeedSession.averageSpeedMps,
                          speedUnit
                        )} ${speedUnitLabel(speedUnit)}`
                      : '—',
                    session: records.fastestSpeedSession,
                  },
                ].map((card) => (
                  <button
                    key={card.title}
                    type="button"
                    disabled={!card.session}
                    onClick={() => card.session && onSelectSession(card.session.id)}
                    className="rounded-xl border border-slate-200 bg-slate-50 hover:bg-amber-50 hover:border-amber-300 p-3 text-left transition-colors disabled:opacity-60"
                  >
                    <div className="text-[11px] font-semibold text-slate-500 inline-flex items-center gap-1">
                      <Award className="w-3.5 h-3.5 text-amber-600" />
                      {card.title}
                    </div>
                    <div className="text-base font-bold font-mono text-slate-900 mt-1">
                      {card.value}
                    </div>
                    {card.session && (
                      <div className="text-[11px] text-slate-500 truncate mt-0.5">
                        {card.session.title}
                      </div>
                    )}
                  </button>
                ))}
              </div>

              {/* All-Time Distance Best Efforts Matrix */}
              <div className="space-y-2 pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-800">All-Time Distance Best Efforts</span>
                  {loadingBestEfforts && (
                    <span className="text-[11px] text-slate-500">Scanning GPS tracks…</span>
                  )}
                </div>
                {allTimeEfforts.length === 0 && !loadingBestEfforts ? (
                  <p className="text-xs text-slate-500">
                    Record or import trips ≥ 1 km (runs/walks) or ≥ 10 km (rides) to populate your all-time best-efforts matrix.
                  </p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {(['pace', 'ride'] as const).map((cat) => {
                      const items = allTimeEfforts.filter((e) => e.category === cat);
                      if (items.length === 0) return null;
                      return (
                        <div key={cat} className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
                          <div className="px-3 py-1.5 bg-slate-100 font-bold text-[11px] uppercase text-slate-600">
                            {cat === 'pace' ? 'Run / Walk / Hike PRs' : 'Cycling PRs'}
                          </div>
                          <div className="divide-y divide-slate-200/70">
                            {items.map((eff) => (
                              <button
                                key={`${eff.category}-${eff.label}`}
                                type="button"
                                onClick={() => onSelectSession(eff.sessionId)}
                                className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-amber-50/70 transition-colors"
                              >
                                <div className="min-w-0">
                                  <div className="font-bold text-slate-900">{eff.label}</div>
                                  <div className="text-[10px] text-slate-500 truncate">{eff.sessionTitle}</div>
                                </div>
                                <div className="text-right font-mono tabular-nums shrink-0">
                                  <div className="font-bold text-slate-900">{formatCompactDuration(eff.durationSec)}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {cat === 'pace'
                                      ? formatSpeedAsPace(eff.speedMps, speedUnit)
                                      : `${formatSpeed(eff.speedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* === GEAR / EQUIPMENT TRACKER === */}
          {tab === 'gear' && (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  maxLength={40}
                  value={newGearName}
                  onChange={(e) => setNewGearName(e.target.value)}
                  placeholder="Add bike or shoes (e.g. Gravel Bike, Pegasus 41)"
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-amber-400"
                />
                <select
                  value={newGearKind}
                  onChange={(e) => setNewGearKind(e.target.value as GearItem['kind'])}
                  className="px-2.5 py-2 rounded-lg border border-slate-300 text-xs bg-white"
                >
                  <option value="bike">Bike</option>
                  <option value="shoes">Shoes</option>
                  <option value="other">Other</option>
                </select>
                <input
                  type="number"
                  min={0}
                  value={newGearMaxKm}
                  onChange={(e) => setNewGearMaxKm(e.target.value)}
                  placeholder={`Alert (${distUnit})`}
                  className="w-28 px-2.5 py-2 rounded-lg border border-slate-300 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={handleAddGear}
                  className="min-h-[36px] px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </div>

              {gearList.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center">
                  No gear added yet. Add bikes or running shoes, then assign them inside any trip to track wear and service intervals.
                </p>
              ) : (
                <div className="space-y-2">
                  {gearList.map((g) => {
                    const totalM = (g.initialDistanceM ?? 0) + (gearDistanceMap.get(g.id) ?? 0);
                    const pct = g.maxDistanceM
                      ? Math.min(100, Math.round((totalM / g.maxDistanceM) * 100))
                      : null;
                    const overdue = pct != null && pct >= 90;
                    return (
                      <div
                        key={g.id}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900">{g.name}</span>
                            <span className="capitalize text-slate-500">{g.kind}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-slate-900">
                              {formatDistance(totalM, speedUnit)} {distUnit}
                              {g.maxDistanceM
                                ? ` / ${formatDistance(g.maxDistanceM, speedUnit)} ${distUnit}`
                                : ''}
                            </span>
                            {confirmDeleteKey === `gear:${g.id}` ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setConfirmDeleteKey(null);
                                    handleDeleteGear(g.id);
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-rose-600 text-[10px] font-semibold text-white hover:bg-rose-700"
                                >
                                  Delete
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(null)}
                                  className="px-1 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:bg-slate-200"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKey(`gear:${g.id}`)}
                                aria-label={`Delete ${g.name}`}
                                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        {pct != null && (
                          <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                overdue ? 'bg-rose-500' : 'bg-emerald-500'
                              }`}
                              style={{width: `${pct}%`}}
                            />
                          </div>
                        )}

                        {/* Replaceable Components & Service Log */}
                        <div className="pt-1.5 border-t border-slate-200/70 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold text-slate-600 inline-flex items-center gap-1">
                              <Wrench className="w-3 h-3 text-slate-400" />
                              Components ({g.components?.length ?? 0})
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setAddingCompGearId((cur) => (cur === g.id ? null : g.id));
                                setNewCompName('');
                                setNewCompMax('');
                              }}
                              className="text-amber-700 font-semibold hover:underline"
                            >
                              {addingCompGearId === g.id ? 'Cancel' : '+ Add part'}
                            </button>
                          </div>

                          {addingCompGearId === g.id && (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <input
                                type="text"
                                maxLength={32}
                                value={newCompName}
                                onChange={(e) => setNewCompName(e.target.value)}
                                placeholder="Part (Chain, Rear Tire, Insoles)"
                                className="flex-1 min-w-[140px] px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px]"
                              />
                              <input
                                type="number"
                                min={0}
                                value={newCompMax}
                                onChange={(e) => setNewCompMax(e.target.value)}
                                placeholder={`Limit (${distUnit})`}
                                className="w-24 px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px] font-mono"
                              />
                              <button
                                type="button"
                                onClick={() => handleAddGearComponent(g.id, totalM)}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-semibold"
                              >
                                Save
                              </button>
                            </div>
                          )}

                          {(g.components ?? []).length > 0 && (
                            <div className="space-y-1.5">
                              {(g.components ?? []).map((comp) => {
                                const usedM = Math.max(0, totalM - comp.installedAtDistanceM);
                                const cPct = comp.maxDistanceM
                                  ? Math.min(100, Math.round((usedM / comp.maxDistanceM) * 100))
                                  : null;
                                const cOver = cPct != null && cPct >= 90;
                                return (
                                  <div
                                    key={comp.id}
                                    className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5 space-y-1 text-[11px]"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold text-slate-800 truncate">
                                        {comp.name}
                                      </span>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <span
                                          className={`font-mono font-bold ${
                                            cOver ? 'text-rose-600' : 'text-slate-700'
                                          }`}
                                        >
                                          {formatDistance(usedM, speedUnit)} {distUnit}
                                          {comp.maxDistanceM
                                            ? ` / ${formatDistance(comp.maxDistanceM, speedUnit)}`
                                            : ''}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleResetGearComponent(g.id, comp.id, totalM)
                                          }
                                          title="Mark replaced and reset mileage"
                                          className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold hover:bg-emerald-100 inline-flex items-center gap-0.5"
                                        >
                                          <RotateCcw className="w-2.5 h-2.5" />
                                          Reset
                                        </button>
                                        {confirmDeleteKey === `comp:${g.id}:${comp.id}` ? (
                                          <div className="inline-flex items-center gap-1">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setConfirmDeleteKey(null);
                                                handleDeleteGearComponent(g.id, comp.id);
                                              }}
                                              className="px-1.5 py-0.5 rounded bg-rose-600 text-[10px] font-semibold text-white hover:bg-rose-700"
                                            >
                                              Delete
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setConfirmDeleteKey(null)}
                                              className="px-1 py-0.5 rounded text-[10px] font-semibold text-slate-600 hover:bg-slate-200"
                                            >
                                              Cancel
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setConfirmDeleteKey(`comp:${g.id}:${comp.id}`)
                                            }
                                            aria-label={`Remove ${comp.name}`}
                                            className="p-0.5 rounded text-slate-400 hover:text-rose-600"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    {cPct != null && (
                                      <div className="h-1 rounded-full bg-slate-100 overflow-hidden">
                                        <div
                                          className={`h-full rounded-full ${
                                            cOver
                                              ? 'bg-rose-500'
                                              : cPct >= 70
                                                ? 'bg-amber-500'
                                                : 'bg-sky-500'
                                          }`}
                                          style={{width: `${cPct}%`}}
                                        />
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* === PERSONAL SEGMENTS === */}
          {tab === 'segments' && (
            <div className="space-y-2.5">
              {segments.length === 0 ? (
                <p className="text-xs text-slate-500 rounded-xl bg-slate-50 border border-dashed border-slate-300 p-4 text-center">
                  No personal segments saved yet. Open any trip → <strong>Performance Analysis → Segments</strong> (or click <strong>Save as Segment</strong> on a detected climb) to track private PR leaderboards across all your trips.
                </p>
              ) : (
                <>
                  {matchingSegments && (
                    <div className="text-[11px] text-slate-500">
                      Matching saved GPS tracks across your trips…
                    </div>
                  )}
                  {segments.map((seg) => {
                    const efforts = segmentEfforts[seg.id] ?? [];
                    const segMeta = getActivityMeta(seg.activityType);
                    return (
                      <div
                        key={seg.id}
                        className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <span>{seg.name}</span>
                              <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                                {segMeta.shortLabel}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {formatDistance(seg.distanceM, speedUnit)} {distUnit} · +
                              {formatElevation(seg.elevationGainM, speedUnit)} · {efforts.length}{' '}
                              {efforts.length === 1 ? 'effort' : 'efforts'}
                            </div>
                          </div>
                          {confirmDeleteKey === `seg:${seg.id}` ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteKey(null);
                                  handleDeleteSegment(seg.id);
                                }}
                                className="px-2 py-1 rounded bg-rose-600 text-[11px] font-semibold text-white hover:bg-rose-700"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKey(null)}
                                className="px-1.5 py-1 rounded text-[11px] font-semibold text-slate-600 hover:bg-slate-200"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteKey(`seg:${seg.id}`)}
                              aria-label={`Delete segment ${seg.name}`}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        {efforts.length > 0 && (
                          <div className="divide-y divide-slate-200/70 rounded-lg bg-white border border-slate-200 overflow-hidden">
                            {efforts.slice(0, 6).map((eff) => (
                              <button
                                key={`${eff.segmentId}-${eff.sessionId}`}
                                type="button"
                                onClick={() => onSelectSession(eff.sessionId)}
                                className="w-full px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-amber-50/60 transition-colors"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={`font-mono font-bold w-6 shrink-0 ${
                                      eff.isPr ? 'text-amber-600' : 'text-slate-500'
                                    }`}
                                  >
                                    {eff.isPr ? 'PR' : `#${eff.rank}`}
                                  </span>
                                  <span className="font-semibold text-slate-800 truncate">
                                    {eff.sessionTitle}
                                  </span>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                    {new Date(eff.startTime).toLocaleDateString()}
                                  </span>
                                </div>
                                <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
                                  <span className="text-slate-500 text-[11px]">
                                    {segMeta.isPaceSport
                                      ? formatSpeedAsPace(eff.avgSpeedMps, speedUnit)
                                      : `${formatSpeed(eff.avgSpeedMps, speedUnit)} ${speedUnitLabel(speedUnit)}`}
                                  </span>
                                  <span className="font-bold text-slate-900">
                                    {formatCompactDuration(eff.durationSec)}
                                  </span>
                                  {!eff.isPr && (
                                    <span className="text-[10px] text-rose-600">
                                      +{formatCompactDuration(eff.deltaFromPrSec)}
                                    </span>
                                  )}
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {/* === PERSONAL ROUTE HEATMAP === */}
          {tab === 'heatmap' && <PersonalRouteHeatmap sessions={sessions} />}

          {/* === OFFLINE ROUTE SKETCHER === */}
          {tab === 'route' && (
            <RouteSketcher
              sessions={sessions}
              speedUnit={speedUnit}
              onFollowCourse={onFollowCourse}
            />
          )}

          {/* === CREW HUB / BAYPELOTON FEDERATION === */}
          {tab === 'crew' && (
            <CrewHubPanel
              sessions={sessions}
              speedUnit={speedUnit}
              onFollowCourse={onFollowCourse}
            />
          )}
        </div>
      )}
    </section>
  );
}
