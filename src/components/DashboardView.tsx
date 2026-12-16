import {
  Anchor,
  ArrowRight,
  Bike,
  CalendarPlus,
  Camera,
  Car,
  Check,
  CheckCircle2,
  Clock,
  Compass,
  Copy,
  ExternalLink,
  FileText,
  Flag,
  Footprints,
  HeartPulse,
  Link2,
  MapPin,
  Mountain,
  Play,
  Plus,
  RotateCw,
  Share2,
  Snowflake,
  Sparkles,
  Timer,
  Trash2,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';
import type {
  ActivityType,
  ClubSummary,
  CyclingRoute,
  EventPhoto,
  MeetPoint,
  MeetupRsvp,
  NextSaturdayRide,
  OwnerProfile,
  RideEvent,
  RiderMember,
} from '../types/cycling';
import {
  buildPinnedMeetupEventSnapshot,
  downloadEventPdf,
} from '../services/eventPdf';
import {
  buildGoogleCalendarUrl,
  downloadNextRideIcs,
  formatDuration,
  resizePhotoToDataUrl,
} from '../services/geoUtils';
import {idbCache} from '../services/indexedDb';
import {
  buildDefaultMeetPointsForRoute,
  getMeetPointWindowState,
  resolveMeetPoints,
} from '../services/meetupTime';
import {ownerFetch} from '../services/ownerSession';
import {
  getRsvpReceipt,
  removeRsvpReceipt,
  saveRsvpReceipt,
} from '../services/rsvpReceipts';
import {PWAInstallButton} from './PWAInstallButton';

interface SportCardMeta {
  id: ActivityType;
  subtitle: string;
  routingEngine: string;
  telemetryNote: string;
  icon: typeof Bike;
}

const SPORT_FLASHCARDS: SportCardMeta[] = [
  {
    id: 'Cycling',
    subtitle: 'Weekend Group Loops & Coffee Stops',
    routingEngine: 'Google Maps BICYCLING · 96-sample elevation',
    telemetryNote: 'Live BLE Heart Rate + BP check-ins + social pace',
    icon: Bike,
  },
  {
    id: 'Hiking',
    subtitle: 'Trailhead Crew, Redwoods & Peaks',
    routingEngine: 'Google Maps WALKING · Offline vector trail map',
    telemetryNote: 'Fresh-air climb ft + steady zone HR + stress reset',
    icon: Footprints,
  },
  {
    id: 'Golf',
    subtitle: 'Weekend Fairway Walk & Crew Foursome',
    routingEngine: 'Google Maps WALKING · Fairway loops & elevation',
    telemetryNote: 'Walking distance mi + hill gain + steady HR & calm BP',
    icon: Flag,
  },
  {
    id: 'Driving',
    subtitle: 'Weekend Coast & Canyon Escapes',
    routingEngine: 'Google Maps DRIVING · Scenic grade & summit profile',
    telemetryNote: 'Shared group getaway routes + YouTube trip recap',
    icon: Car,
  },
  {
    id: 'Boating',
    subtitle: 'Bay Crossings, Sailing & Paddle Crew',
    routingEngine: 'Freeform GPS breadcrumb track + offline chart',
    telemetryNote: 'Water recharge speed, crew logs & wearable HR sync',
    icon: Anchor,
  },
  {
    id: 'Skiing',
    subtitle: 'Alpine Weekend Crew & Snow Runs',
    routingEngine: 'High-altitude GPS + vertical climb/descent trace',
    telemetryNote: 'Vertical drop ft, BLE HR chest/watch & GPX import',
    icon: Snowflake,
  },
  {
    id: 'Running',
    subtitle: 'Social Pace Trails & Waterfront Loops',
    routingEngine: 'Google Maps WALKING · Mile split audio cues',
    telemetryNote: 'Live BLE 0x180D HR stream + Apple Watch GPX <hr>',
    icon: Timer,
  },
  {
    id: 'Other Sport',
    subtitle: 'Any Weekend Team Play & Movement',
    routingEngine: 'Universal GPS + Elevation API + GPX import/export',
    telemetryNote: 'Full GPS/elevation-linked HR (bpm) & BP (mmHg) log',
    icon: Compass,
  },
];

interface DashboardViewProps {
  summary: ClubSummary | null;
  routes: CyclingRoute[];
  events: RideEvent[];
  topRiders: RiderMember[];
  ownerProfile: OwnerProfile | null;
  rsvps?: MeetupRsvp[];
  isOwner?: boolean;
  linkedTeammatesCount?: number;
  onStartRide: (routeId?: string, activity?: ActivityType) => void;
  onOpenSportArchive: (activity: ActivityType) => void;
  onOpenEvent: (event: RideEvent) => void;
  onNavigateTab: (tab: 'dashboard' | 'live' | 'events' | 'coach' | 'leaderboard' | 'team' | 'mission') => void;
  onShareRoute: (route: CyclingRoute) => void;
  onUpdateNextRide?: (nextRide: NextSaturdayRide | null) => Promise<void>;
  onRsvpAdded?: (rsvp: MeetupRsvp) => void;
  onRsvpUpdated?: (rsvp: MeetupRsvp) => void;
  onRsvpDeleted?: (rsvpId: string) => void;
  onNotify?: (message: string) => void;
  onEventUpdated?: (event: RideEvent) => void;
}

function getNextSaturdayIso(): string {
  const now = new Date();
  const day = now.getDay(); // 6 = Saturday
  const diff = day === 6 ? 7 : (6 - day + 7) % 7;
  const sat = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
  return `${sat.getFullYear()}-${String(sat.getMonth() + 1).padStart(2, '0')}-${String(
    sat.getDate()
  ).padStart(2, '0')}`;
}

export function DashboardView({
  summary,
  routes,
  events,
  ownerProfile,
  rsvps = [],
  isOwner = false,
  onStartRide,
  onOpenSportArchive,
  onOpenEvent,
  onNavigateTab,
  onShareRoute,
  onUpdateNextRide,
  onRsvpAdded,
  onRsvpUpdated,
  onRsvpDeleted,
  onNotify,
  onEventUpdated,
}: DashboardViewProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [flippedCards, setFlippedCards] = useState<Record<string, boolean>>({});
  const [editingNextRide, setEditingNextRide] = useState(false);
  const [nrRouteId, setNrRouteId] = useState('');
  const [nrDate, setNrDate] = useState(getNextSaturdayIso());
  const [nrStartTime, setNrStartTime] = useState('07:30 AM');
  const [nrMeetup, setNrMeetup] = useState('');
  const [nrNotes, setNrNotes] = useState('');
  const [nrMeetPoints, setNrMeetPoints] = useState<MeetPoint[]>([]);
  const [locatingMpIdx, setLocatingMpIdx] = useState<number | null>(null);
  const [locateMsg, setLocateMsg] = useState<string | null>(null);
  const [savingNr, setSavingNr] = useState(false);

  // Live clock for updated timeout windows
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Crew Confirm / RSVP state
  const [showRsvpForm, setShowRsvpForm] = useState(false);
  const [rsvpName, setRsvpName] = useState('');
  const [rsvpSport, setRsvpSport] = useState<ActivityType>('Cycling');
  const [rsvpMeetPointId, setRsvpMeetPointId] = useState('');
  const [rsvpNote, setRsvpNote] = useState('');
  const [submittingRsvp, setSubmittingRsvp] = useState(false);
  const [rsvpError, setRsvpError] = useState<string | null>(null);

  // Quick member Meet Point / En-Route GPS photo upload
  const [showQuickPhoto, setShowQuickPhoto] = useState(false);
  const [quickPhotoTag, setQuickPhotoTag] = useState('enroute');
  const [quickPhotoBy, setQuickPhotoBy] = useState('');
  const [quickPhotoCaption, setQuickPhotoCaption] = useState('');
  const [uploadingQuickPhoto, setUploadingQuickPhoto] = useState(false);
  const [quickPhotoError, setQuickPhotoError] = useState<string | null>(null);
  const quickPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [downloadingMeetupPdf, setDownloadingMeetupPdf] = useState(false);

  const pinnedNext = ownerProfile?.nextRide;
  const pinnedRoute = pinnedNext
    ? routes.find((r) => r.id === pinnedNext.routeId)
    : undefined;

  const upcomingEvent = events.find((e) => e.status === 'upcoming') ?? events[0];
  const photoTargetEvent =
    events.find(
      (e) => e.status === 'upcoming' && (!pinnedNext || e.routeId === pinnedNext.routeId)
    ) ?? upcomingEvent;
  const recentCompleted = events.filter((e) => e.status === 'completed').slice(0, 4);
  const weekly = summary?.recentWeeklyStats ?? [];
  const maxWeeklyElev = Math.max(...weekly.map((w) => w.elevationFt), 3000);

  const activeMeetupKey = useMemo(() => {
    if (pinnedRoute && pinnedNext) {
      return `${pinnedNext.date}-${pinnedNext.routeId}`.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 96);
    }
    if (upcomingEvent?.id) {
      return upcomingEvent.id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 96);
    }
    return 'weekend-meetup';
  }, [pinnedRoute, pinnedNext, upcomingEvent?.id]);

  const activeMeetupDate = pinnedNext?.date ?? upcomingEvent?.date ?? getNextSaturdayIso();
  const activeMeetupRoute =
    pinnedRoute ??
    (upcomingEvent ? routes.find((r) => r.id === upcomingEvent.routeId) : undefined);

  const activeMeetPoints = useMemo(
    () =>
      resolveMeetPoints(
        pinnedNext,
        activeMeetupRoute,
        pinnedNext?.startTime ?? upcomingEvent?.startTime ?? '07:30 AM',
        pinnedNext?.meetupSpot ?? activeMeetupRoute?.meetupSpot ?? 'Bay Area Trailhead'
      ),
    [pinnedNext, activeMeetupRoute, upcomingEvent?.startTime]
  );

  const activeMeetupRsvps = useMemo(
    () => rsvps.filter((r) => r.meetupKey === activeMeetupKey),
    [rsvps, activeMeetupKey]
  );

  const rsvpsByMeetPoint = useMemo(() => {
    const map = new Map<string, MeetupRsvp[]>();
    for (const mp of activeMeetPoints) {
      map.set(mp.id, []);
    }
    const fallbackId = activeMeetPoints[0]?.id ?? 'mp-1';
    for (const rsvp of activeMeetupRsvps) {
      const targetId =
        rsvp.meetPointId && map.has(rsvp.meetPointId) ? rsvp.meetPointId : fallbackId;
      const bucket = map.get(targetId) ?? [];
      bucket.push(rsvp);
      map.set(targetId, bucket);
    }
    return map;
  }, [activeMeetPoints, activeMeetupRsvps]);

  const rechargeTrends = useMemo(() => {
    const completed = events.filter((e) => e.status === 'completed');
    const wellnessEvents = completed.filter((e) => e.wellnessCheckIn);
    const hrEvents = completed.filter((e) => typeof e.avgHeartRateBpm === 'number');
    const bpEvents = completed.filter(
      (e) =>
        typeof e.avgSystolicMmHg === 'number' &&
        typeof e.avgDiastolicMmHg === 'number'
    );

    const avgStressReset =
      wellnessEvents.length > 0
        ? Number(
            (
              wellnessEvents.reduce(
                (acc, e) => acc + (e.wellnessCheckIn?.stressReset ?? 0),
                0
              ) / wellnessEvents.length
            ).toFixed(1)
          )
        : null;
    const avgJoyScore =
      wellnessEvents.length > 0
        ? Number(
            (
              wellnessEvents.reduce(
                (acc, e) => acc + (e.wellnessCheckIn?.joyScore ?? 0),
                0
              ) / wellnessEvents.length
            ).toFixed(1)
          )
        : null;
    const avgMondayReadiness =
      wellnessEvents.length > 0
        ? Number(
            (
              wellnessEvents.reduce(
                (acc, e) => acc + (e.wellnessCheckIn?.mondayReadiness ?? 0),
                0
              ) / wellnessEvents.length
            ).toFixed(1)
          )
        : null;

    const avgHr =
      hrEvents.length > 0
        ? Math.round(
            hrEvents.reduce((acc, e) => acc + (e.avgHeartRateBpm ?? 0), 0) /
              hrEvents.length
          )
        : null;
    const avgSys =
      bpEvents.length > 0
        ? Math.round(
            bpEvents.reduce((acc, e) => acc + (e.avgSystolicMmHg ?? 0), 0) /
              bpEvents.length
          )
        : null;
    const avgDia =
      bpEvents.length > 0
        ? Math.round(
            bpEvents.reduce((acc, e) => acc + (e.avgDiastolicMmHg ?? 0), 0) /
              bpEvents.length
          )
        : null;

    const latestNotes = wellnessEvents
      .filter((e) => e.wellnessCheckIn?.note)
      .slice(0, 3);

    return {
      wellnessCount: wellnessEvents.length,
      avgStressReset,
      avgJoyScore,
      avgMondayReadiness,
      avgHr,
      hrCount: hrEvents.length,
      avgSys,
      avgDia,
      bpCount: bpEvents.length,
      latestNotes,
    };
  }, [events]);

  const sportStats = useMemo(() => {
    return SPORT_FLASHCARDS.map((card) => {
      const sportEvents = events.filter(
        (ev) => (ev.activityType ?? 'Cycling') === card.id
      );
      const sportRoutes = routes.filter(
        (rt) => (rt.activityType ?? 'Cycling') === card.id
      );
      const totalMi = Number(
        sportEvents.reduce((acc, ev) => acc + ev.distanceMi, 0).toFixed(1)
      );
      const totalElevFt = Math.round(
        sportEvents.reduce((acc, ev) => acc + ev.elevationGainFt, 0)
      );
      const hrEvents = sportEvents.filter(
        (ev) => typeof ev.avgHeartRateBpm === 'number' && ev.avgHeartRateBpm > 0
      );
      const avgHr =
        hrEvents.length > 0
          ? Math.round(
              hrEvents.reduce((acc, ev) => acc + (ev.avgHeartRateBpm ?? 0), 0) /
                hrEvents.length
            )
          : null;
      const latestBpEvent = sportEvents.find(
        (ev) =>
          typeof ev.avgSystolicMmHg === 'number' &&
          typeof ev.avgDiastolicMmHg === 'number'
      );

      return {
        ...card,
        tripsCount: sportEvents.length,
        routesCount: sportRoutes.length,
        defaultRouteId: sportRoutes[0]?.id,
        totalMi,
        totalElevFt,
        avgHr,
        latestBp: latestBpEvent
          ? `${latestBpEvent.avgSystolicMmHg}/${latestBpEvent.avgDiastolicMmHg}`
          : null,
      };
    });
  }, [events, routes]);

  const toggleCardFlip = (sportId: ActivityType) => {
    setFlippedCards((prev) => ({
      ...prev,
      [sportId]: !prev[sportId],
    }));
  };

  const openNextRideEditor = () => {
    const fallbackRoute = pinnedRoute ?? routes[0];
    const nextStart = pinnedNext?.startTime || '07:30 AM';
    const nextSpot = pinnedNext?.meetupSpot || fallbackRoute?.meetupSpot || '';
    setNrRouteId(pinnedNext?.routeId || fallbackRoute?.id || '');
    setNrDate(pinnedNext?.date || getNextSaturdayIso());
    setNrStartTime(nextStart);
    setNrMeetup(nextSpot);
    setNrNotes(pinnedNext?.notes || '');
    setNrMeetPoints(
      pinnedNext?.meetPoints && pinnedNext.meetPoints.length > 0
        ? pinnedNext.meetPoints
        : buildDefaultMeetPointsForRoute(fallbackRoute, nextStart, nextSpot)
    );
    setEditingNextRide(true);
  };

  const handleAddEditorMeetPoint = () => {
    if (nrMeetPoints.length >= 8) return;
    const chosenRoute = routes.find((r) => r.id === nrRouteId) ?? pinnedRoute;
    const pathLen = chosenRoute?.path?.length ?? 0;
    const snapPt =
      pathLen > 0
        ? chosenRoute!.path[Math.min(pathLen - 1, Math.floor(pathLen * 0.65))]
        : undefined;
    setNrMeetPoints((prev) => [
      ...prev,
      {
        id: `mp-${Date.now().toString(36).slice(-4)}`,
        name: `Meet Point ${prev.length + 1}`,
        arrivalTime: '08:15 AM',
        stopDurationMin: 15,
        ...(snapPt ? {lat: snapPt.lat, lng: snapPt.lng} : {}),
      },
    ]);
  };

  const handleSnapMeetPointAlongRoute = (idx: number, pct: number) => {
    const chosenRoute = routes.find((r) => r.id === nrRouteId) ?? pinnedRoute;
    const pts = chosenRoute?.path ?? [];
    if (pts.length === 0) return;
    const pIdx = Math.min(pts.length - 1, Math.max(0, Math.round((pts.length - 1) * pct)));
    const pt = pts[pIdx];
    setNrMeetPoints((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {...item, lat: Number(pt.lat.toFixed(5)), lng: Number(pt.lng.toFixed(5))}
          : item
      )
    );
    setLocateMsg(`Snapped #${idx + 1} to ${Math.round(pct * 100)}% along route.`);
  };

  const handleLocateMeetPoint = async (idx: number) => {
    const target = nrMeetPoints[idx];
    if (!target || !target.name.trim()) return;
    setLocatingMpIdx(idx);
    setLocateMsg(null);
    try {
      const g = (window as unknown as {google?: typeof google}).google;
      if (g?.maps?.Geocoder) {
        const geocoder = new g.maps.Geocoder();
        const regionHint =
          routes.find((r) => r.id === nrRouteId)?.region ?? 'San Francisco Bay Area';
        const res = await geocoder.geocode({
          address: `${target.name.trim()}, ${regionHint}, CA`,
        });
        const loc = res.results?.[0]?.geometry?.location;
        if (loc) {
          const lat = Number(loc.lat().toFixed(5));
          const lng = Number(loc.lng().toFixed(5));
          setNrMeetPoints((prev) =>
            prev.map((item, i) => (i === idx ? {...item, lat, lng} : item))
          );
          setLocateMsg(`Located #${idx + 1} via Google Maps (${lat.toFixed(4)}, ${lng.toFixed(4)}).`);
          return;
        }
      }
      // Fallback: snap proportionally along route path
      handleSnapMeetPointAlongRoute(
        idx,
        idx / Math.max(1, nrMeetPoints.length - 1)
      );
    } catch {
      handleSnapMeetPointAlongRoute(
        idx,
        idx / Math.max(1, nrMeetPoints.length - 1)
      );
    } finally {
      setLocatingMpIdx(null);
    }
  };

  const handleSaveNextRide = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdateNextRide || !nrRouteId) return;
    setSavingNr(true);
    try {
      const chosen = routes.find((r) => r.id === nrRouteId);
      const cleanMeetPoints = nrMeetPoints
        .filter((mp) => mp.name.trim() && mp.arrivalTime.trim())
        .map((mp, idx) => ({
          ...mp,
          id: mp.id || `mp-${idx + 1}`,
          name: mp.name.trim(),
          arrivalTime: mp.arrivalTime.trim(),
          stopDurationMin: Math.max(5, Math.min(120, Math.round(Number(mp.stopDurationMin) || 15))),
        }));
      await onUpdateNextRide({
        routeId: nrRouteId,
        date: nrDate,
        startTime: nrStartTime.trim() || '07:30 AM',
        meetupSpot: nrMeetup.trim() || chosen?.meetupSpot || 'Bay Area Trailhead',
        notes: nrNotes.trim() || undefined,
        ...(cleanMeetPoints.length > 0 ? {meetPoints: cleanMeetPoints} : {}),
      });
      setLocateMsg(null);
      setEditingNextRide(false);
    } finally {
      setSavingNr(false);
    }
  };

  const handleClearNextRide = async () => {
    if (!onUpdateNextRide) return;
    setSavingNr(true);
    try {
      await onUpdateNextRide(null);
      setEditingNextRide(false);
    } finally {
      setSavingNr(false);
    }
  };

  const existingRsvpForTypedName = useMemo(() => {
    const clean = rsvpName.trim().toLowerCase();
    if (clean.length < 2) return null;
    return (
      activeMeetupRsvps.find((r) => r.name.trim().toLowerCase() === clean) ?? null
    );
  }, [activeMeetupRsvps, rsvpName]);

  const handleSubmitRsvp = async (e: React.FormEvent) => {
    e.preventDefault();
    setRsvpError(null);
    if (!rsvpName.trim()) return;
    setSubmittingRsvp(true);
    try {
      const chosenMp =
        activeMeetPoints.find((m) => m.id === rsvpMeetPointId) ?? activeMeetPoints[0];
      const isSwitch = Boolean(existingRsvpForTypedName);
      const res = await fetch('/api/rsvps', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          meetupKey: activeMeetupKey,
          name: rsvpName.trim(),
          activityType: rsvpSport,
          meetPointId: chosenMp?.id,
          meetPointName: chosenMp?.name,
          note: rsvpNote.trim() || undefined,
          replaceExisting: isSwitch,
        }),
      });
      const body = (await res.json()) as MeetupRsvp & {
        cancelToken?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error ?? 'Could not save confirmation.');
      }
      const {cancelToken, ...cleanRsvp} = body;
      if (cancelToken) {
        saveRsvpReceipt(cleanRsvp.id, cancelToken);
      }
      if (isSwitch) {
        onRsvpUpdated?.(cleanRsvp);
        onNotify?.(
          `Updated Meet Point for ${cleanRsvp.name}: ${cleanRsvp.meetPointName ?? 'Confirmed'}`
        );
      } else {
        onRsvpAdded?.(cleanRsvp);
      }
      setRsvpName('');
      setRsvpNote('');
      setShowRsvpForm(false);
    } catch (err) {
      setRsvpError(err instanceof Error ? err.message : 'Unable to confirm event.');
    } finally {
      setSubmittingRsvp(false);
    }
  };

  const handleWithdrawMyRsvp = async (rsvp: MeetupRsvp) => {
    const cancelToken = getRsvpReceipt(rsvp.id);
    if (!cancelToken) return;
    setRsvpError(null);
    try {
      const res = await fetch(`/api/rsvps/${encodeURIComponent(rsvp.id)}/withdraw`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({cancelToken}),
      });
      const data = (await res.json()) as {withdrawn?: boolean; error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Could not withdraw confirmation.');
      }
      removeRsvpReceipt(rsvp.id);
      onRsvpDeleted?.(rsvp.id);
      onNotify?.(`Withdrew confirmation for ${rsvp.name}.`);
      setShowRsvpForm(false);
    } catch (err) {
      setRsvpError(err instanceof Error ? err.message : 'Unable to withdraw confirmation.');
    }
  };

  const handleToggleCheckIn = async (rsvp: MeetupRsvp) => {
    try {
      const nextCheckedIn = !rsvp.checkedInAt;
      const res = await ownerFetch(`/api/rsvps/${encodeURIComponent(rsvp.id)}/checkin`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({checkedIn: nextCheckedIn}),
      });
      if (!res.ok) return;
      const updated = (await res.json()) as MeetupRsvp;
      onRsvpUpdated?.(updated);
      onNotify?.(
        nextCheckedIn
          ? `Checked in ${updated.name} at ${updated.meetPointName ?? 'Meet Point'}.`
          : `Unchecked ${updated.name}.`
      );
    } catch {
      // Ignore unauthorized check-in error silently
    }
  };

  const handleCopyRoster = async () => {
    const routeTitle =
      pinnedRoute?.name ?? upcomingEvent?.routeName ?? 'Weekend Pulse Meetup';
    const lines: string[] = [
      `${routeTitle} (${activeMeetupDate})`,
      `Confirmed: ${activeMeetupRsvps.length} · Checked in: ${
        activeMeetupRsvps.filter((r) => r.checkedInAt).length
      }`,
      '',
    ];
    activeMeetPoints.forEach((mp, idx) => {
      const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
      const bucket = rsvpsByMeetPoint.get(mp.id) ?? [];
      lines.push(
        `#${idx + 1} ${mp.name} (${win.windowLabel}) — ${bucket.length} joining`
      );
      bucket.forEach((r) => {
        lines.push(
          `  - ${r.name} (${r.activityType})${r.checkedInAt ? ' [Checked in]' : ''}`
        );
      });
    });
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      onNotify?.('Meet Point roster copied to clipboard.');
    } catch {
      setRsvpError('Clipboard permission unavailable in this browser.');
    }
  };

  const handleQuickPhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !photoTargetEvent) return;
    if ((photoTargetEvent.photos?.length ?? 0) >= 16) {
      setQuickPhotoError('This event already has the maximum 16 photos.');
      return;
    }
    setUploadingQuickPhoto(true);
    setQuickPhotoError(null);
    try {
      const dataUrl = await resizePhotoToDataUrl(file);
      const matchedMp =
        quickPhotoTag !== 'enroute'
          ? activeMeetPoints.find((mp) => mp.id === quickPhotoTag)
          : undefined;
      let lat: number | undefined = matchedMp?.lat;
      let lng: number | undefined = matchedMp?.lng;
      if (
        (lat === undefined || lng === undefined) &&
        typeof navigator !== 'undefined' &&
        'geolocation' in navigator
      ) {
        const pos = await new Promise<{lat: number; lng: number} | null>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            (p) => resolve({lat: p.coords.latitude, lng: p.coords.longitude}),
            () => resolve(null),
            {enableHighAccuracy: true, timeout: 2500, maximumAge: 60_000}
          );
        });
        if (pos) {
          lat = pos.lat;
          lng = pos.lng;
        }
      }
      if ((lat === undefined || lng === undefined) && photoTargetEvent.path.length > 0) {
        const mid =
          photoTargetEvent.path[Math.floor(photoTargetEvent.path.length * 0.5)] ??
          photoTargetEvent.path[0];
        lat = mid.lat;
        lng = mid.lng;
      }

      const newPhoto: EventPhoto = {
        id: `photo-${Date.now()}`,
        dataUrl,
        caption:
          quickPhotoCaption.trim() ||
          (matchedMp ? `${matchedMp.name} group photo` : 'En-route meetup photo'),
        ...(quickPhotoBy.trim() ? {uploadedBy: quickPhotoBy.trim().slice(0, 50)} : {}),
        takenAt: new Date().toISOString(),
        photoType: matchedMp ? 'meetpoint' : 'enroute',
        ...(matchedMp ? {meetPointId: matchedMp.id, meetPointName: matchedMp.name} : {}),
        ...(lat !== undefined && lng !== undefined
          ? {lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5))}
          : {}),
      };

      const res = isOwner
        ? await ownerFetch(`/api/events/${encodeURIComponent(photoTargetEvent.id)}`, {
            method: 'PATCH',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              photos: [...(photoTargetEvent.photos ?? []), newPhoto],
            }),
          })
        : await fetch(`/api/events/${encodeURIComponent(photoTargetEvent.id)}/photos`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(newPhoto),
          });
      const updated = (await res.json()) as RideEvent & {error?: string};
      if (!res.ok) {
        throw new Error(updated.error ?? 'Could not upload photo.');
      }
      await idbCache.saveEvent(updated);
      onEventUpdated?.(updated);
      setQuickPhotoCaption('');
      setShowQuickPhoto(false);
      onNotify?.(
        matchedMp
          ? `Uploaded group photo for ${matchedMp.name}!`
          : 'Uploaded en-route GPS photo to weekend event!'
      );
    } catch (err) {
      setQuickPhotoError(err instanceof Error ? err.message : 'Unable to upload photo.');
    } finally {
      setUploadingQuickPhoto(false);
    }
  };

  const handleDeleteRsvp = async (rsvpId: string) => {
    try {
      const res = await ownerFetch(`/api/rsvps/${encodeURIComponent(rsvpId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        removeRsvpReceipt(rsvpId);
        onRsvpDeleted?.(rsvpId);
      }
    } catch {
      // Ignore unauthorized delete silently
    }
  };

  const handleDownloadMeetupPdf = async () => {
    const targetEvent =
      pinnedRoute && pinnedNext
        ? buildPinnedMeetupEventSnapshot({
            pinnedNext,
            pinnedRoute,
            baseEvent: photoTargetEvent,
            meetPoints: activeMeetPoints,
            rsvpCount: activeMeetupRsvps.length,
          })
        : upcomingEvent;
    if (!targetEvent) return;

    setDownloadingMeetupPdf(true);
    try {
      const shareUrl =
        pinnedRoute && pinnedNext
          ? `${window.location.origin}/?route=${encodeURIComponent(pinnedRoute.id)}`
          : `${window.location.origin}/?event=${encodeURIComponent(targetEvent.id)}`;
      const filename = await downloadEventPdf({
        event: targetEvent,
        ownerProfile,
        route: activeMeetupRoute,
        meetPoints: activeMeetPoints,
        rsvps: activeMeetupRsvps,
        shareUrl,
      });
      onNotify?.(
        `Downloaded ${filename} — share with 1st-time users (includes GitHub clone guide).`
      );
    } finally {
      setDownloadingMeetupPdf(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Focused Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-900">
        {!heroImgFailed ? (
          <img
            src="/src/assets/images/bay_area_hero_ride_1797142446172.jpg"
            alt="Bay Area Saturday cycling peloton riding coastal hills overlooking the Golden Gate"
            referrerPolicy="no-referrer"
            onError={() => setHeroImgFailed(true)}
            className="h-[300px] sm:h-[340px] w-full object-cover object-center"
          />
        ) : (
          <div className="h-[300px] sm:h-[340px] w-full bg-gradient-to-br from-slate-900 via-slate-800 to-amber-950" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/15" />

        <div className="absolute inset-0 flex flex-col justify-end p-5 sm:p-8 lg:p-10">
          <div className="max-w-2xl">
            <p className="text-xs sm:text-sm font-medium text-amber-400">
              Weekend Team Sports Social · Work-Life Health &amp; Recharge
            </p>
            <h1 className="mt-1.5 text-2xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
              Be Healthier. Be Joyful. Recharge Every Weekend.
            </h1>
            <p className="mt-2 text-sm text-slate-200 max-w-xl">
              Step away from the busy work week—meet teammates outdoors for cycling, hiking, golf, scenic drives, boating, skiing, or running with GPS routes, elevation, and wearable heart-rate &amp; blood-pressure logs.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onStartRide(pinnedRoute?.id ?? upcomingEvent?.routeId)}
                className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-5 py-3 text-sm font-semibold text-white hover:bg-amber-500 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
              >
                <Play className="w-4 h-4 fill-current" />
                Start Weekend Session
              </button>

              <PWAInstallButton />

              <button
                type="button"
                onClick={() => onNavigateTab('mission')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/30 bg-white/10 backdrop-blur-sm px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-white/20 transition-colors whitespace-nowrap shrink-0 min-h-[44px]"
              >
                Our Mission
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Sport Flashcards — One Card Per Sport */}
      <section aria-label="Weekend sport flashcards">
        <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900">
              Weekend Sport Flashcards
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pick a sport to recharge with friends and protect your work-life health balance · Tap Start GPS or flip for wearable specs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('events')}
            className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 min-h-[36px] whitespace-nowrap"
          >
            All {events.length} weekend sessions
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {sportStats.map((card) => {
            const Icon = card.icon;
            const isFlipped = Boolean(flippedCards[card.id]);
            return (
              <article
                key={card.id}
                className={`rounded-xl border transition-colors p-5 flex flex-col justify-between min-h-[228px] ${
                  isFlipped
                    ? 'border-slate-800 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-900'
                }`}
              >
                {!isFlipped ? (
                  <>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className="w-5 h-5 text-amber-600 shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <h3 className="text-base font-bold text-slate-900 truncate">
                              {card.id}
                            </h3>
                            <p className="text-xs text-slate-500 truncate">
                              {card.subtitle}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => toggleCardFlip(card.id)}
                          aria-label={`Flip ${card.id} flashcard specs`}
                          title="Flip card for routing & wearable specs"
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
                        >
                          <RotateCw className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-3 gap-2 font-mono tabular-nums">
                        <div>
                          <p className="text-[11px] font-sans text-slate-500">Trips</p>
                          <p className="text-sm font-bold text-slate-900">
                            {card.tripsCount}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-sans text-slate-500">Distance</p>
                          <p className="text-sm font-bold text-slate-900">
                            {card.totalMi > 0 ? `${card.totalMi} mi` : '0 mi'}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] font-sans text-slate-500">Climb</p>
                          <p className="text-sm font-bold text-amber-700">
                            +{card.totalElevFt.toLocaleString()} ft
                          </p>
                        </div>
                      </div>

                      <p className="mt-2.5 text-xs text-slate-500 font-mono tabular-nums flex items-center gap-1.5">
                        <HeartPulse className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                        <span className="truncate">
                          {card.avgHr !== null
                            ? `Avg ${card.avgHr} bpm${card.latestBp ? ` · ${card.latestBp} mmHg` : ''}`
                            : `${card.routesCount} saved · BLE HR / BP ready`}
                        </span>
                      </p>
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onStartRide(card.defaultRouteId, card.id)}
                        className="flex-1 min-h-[40px] rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Start GPS
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenSportArchive(card.id)}
                        className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                      >
                        Logs ({card.tripsCount})
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-amber-400">
                            {card.id} · Mode Specs
                          </p>
                          <h3 className="text-base font-bold text-white truncate">
                            GPS &amp; Biometric Pipeline
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleCardFlip(card.id)}
                          aria-label={`Flip ${card.id} flashcard back to stats`}
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
                        >
                          <RotateCw className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="mt-3 space-y-2 text-xs text-slate-300 leading-relaxed">
                        <p>
                          <span className="font-semibold text-white">Routing:</span>{' '}
                          {card.routingEngine}
                        </p>
                        <p>
                          <span className="font-semibold text-white">Wearables:</span>{' '}
                          {card.telemetryNote}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-800 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onStartRide(card.defaultRouteId, card.id)}
                        className="flex-1 min-h-[40px] rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-500 transition-colors whitespace-nowrap"
                      >
                        Launch {card.id}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleCardFlip(card.id)}
                        className="min-h-[40px] rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                      >
                        Stats
                      </button>
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {/* Unified Club Totals Strip */}
      <section
        aria-label="Club totals summary"
        className="rounded-xl border border-slate-200 bg-white grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">Total Distance</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {summary ? `${summary.totalClubDistanceMi.toLocaleString()} mi` : '—'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Avg {summary?.avgSaturdayDistanceMi ?? 27.2} mi / trip
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Total Elevation Gain</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-amber-700 font-mono tabular-nums">
            {summary ? `+${summary.totalClubElevationFt.toLocaleString()} ft` : '—'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            Avg +{summary?.avgSaturdayElevationFt.toLocaleString() ?? '2,150'} ft / trip
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Social Crew</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {summary ? `${summary.totalRiders} Members` : '100 Members'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            <button
              type="button"
              onClick={() => onNavigateTab('leaderboard')}
              className="hover:underline text-slate-600"
            >
              View crew roster →
            </button>
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs text-slate-500">Weekend Recharges</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {summary ? `${summary.totalCompletedEvents} Sessions` : '—'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Work-life health balance</p>
        </div>
      </section>

      {/* Weekly Climbing + Next Weekend Meetup */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Weekend Outdoor Climbing
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Elevation gain (ft) across last {weekly.length} weekend social sessions
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('events')}
              className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 whitespace-nowrap min-h-[36px]"
            >
              All sessions
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="mt-6 grid grid-cols-4 sm:grid-cols-8 gap-3 items-end h-40 pt-2">
            {weekly.map((w) => {
              const heightPct = Math.max(
                18,
                Math.round((w.elevationFt / maxWeeklyElev) * 100)
              );
              return (
                <div key={w.date} className="flex flex-col items-center h-full justify-end">
                  <span className="text-[11px] font-mono text-slate-600 tabular-nums mb-1">
                    +{w.elevationFt}
                  </span>
                  <div className="w-full max-w-[36px] flex-1 flex items-end">
                    <div
                      className="w-full rounded-t-md bg-amber-600/85 hover:bg-amber-600 transition-colors"
                      style={{height: `${heightPct}%`}}
                      title={`${w.date}: ${w.distanceMi} mi · +${w.elevationFt} ft`}
                    />
                  </div>
                  <span className="mt-2 text-[11px] font-mono text-slate-500 tabular-nums">
                    {w.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {(pinnedRoute || upcomingEvent) && (
          <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
            {editingNextRide && isOwner ? (
              <form onSubmit={(e) => void handleSaveNextRide(e)} className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900">
                    Pin Next Saturday Ride
                  </h2>
                  {pinnedNext && (
                    <button
                      type="button"
                      disabled={savingNr}
                      onClick={() => void handleClearNextRide()}
                      className="text-xs font-semibold text-red-600 hover:underline"
                    >
                      Clear Pin
                    </button>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Route
                  </label>
                  <select
                    value={nrRouteId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setNrRouteId(nextId);
                      const found = routes.find((r) => r.id === nextId);
                      if (found) {
                        setNrMeetup(found.meetupSpot);
                        setNrMeetPoints(
                          buildDefaultMeetPointsForRoute(found, nrStartTime, found.meetupSpot)
                        );
                      }
                    }}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                  >
                    {routes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.distanceMi} mi)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Weekend Date
                    </label>
                    <input
                      type="date"
                      required
                      value={nrDate}
                      onChange={(e) => setNrDate(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Rollout Time
                    </label>
                    <input
                      type="text"
                      required
                      value={nrStartTime}
                      onChange={(e) => setNrStartTime(e.target.value)}
                      placeholder="07:30 AM"
                      className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Primary Meetup Spot
                  </label>
                  <input
                    type="text"
                    required
                    value={nrMeetup}
                    onChange={(e) => setNrMeetup(e.target.value)}
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs"
                  />
                </div>

                {/* Multi-Meet-Point Editor */}
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-800">
                      Meet Points &amp; Stop Windows ({nrMeetPoints.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleAddEditorMeetPoint}
                      disabled={nrMeetPoints.length >= 8}
                      className="text-[11px] font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <Plus className="w-3 h-3" />
                      Add Meet Point
                    </button>
                  </div>
                  <div className="space-y-2 max-h-48 overflow-y-auto pr-0.5">
                    {nrMeetPoints.map((mp, idx) => (
                      <div
                        key={mp.id}
                        className="rounded-lg border border-slate-200 bg-white p-2 space-y-1.5"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-mono font-bold text-slate-500 w-5">
                            #{idx + 1}
                          </span>
                          <input
                            type="text"
                            required
                            value={mp.name}
                            onChange={(e) =>
                              setNrMeetPoints((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? {...item, name: e.target.value} : item
                                )
                              )
                            }
                            placeholder="Meet point name"
                            className="flex-1 min-h-[30px] rounded border border-slate-300 px-2 text-[11px]"
                          />
                          {nrMeetPoints.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setNrMeetPoints((prev) => prev.filter((_, i) => i !== idx))
                              }
                              aria-label="Remove meet point"
                              className="p-1 text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 pl-5">
                          <input
                            type="text"
                            required
                            value={mp.arrivalTime}
                            onChange={(e) =>
                              setNrMeetPoints((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? {...item, arrivalTime: e.target.value} : item
                                )
                              )
                            }
                            placeholder="07:30 AM"
                            className="min-h-[28px] rounded border border-slate-300 px-2 text-[11px] font-mono"
                          />
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min={5}
                              max={120}
                              value={mp.stopDurationMin}
                              onChange={(e) =>
                                setNrMeetPoints((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                          ...item,
                                          stopDurationMin: Number(e.target.value) || 15,
                                        }
                                      : item
                                  )
                                )
                              }
                              className="w-full min-h-[28px] rounded border border-slate-300 px-2 text-[11px] font-mono"
                            />
                              <span className="text-[10px] text-slate-500 shrink-0">min stop</span>
                            </div>
                          </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 pl-5 pt-0.5">
                          <span
                            className={`text-[10px] font-mono ${
                              typeof mp.lat === 'number' && typeof mp.lng === 'number'
                                ? 'text-emerald-700'
                                : 'text-slate-400'
                            }`}
                          >
                            {typeof mp.lat === 'number' && typeof mp.lng === 'number'
                              ? `Pin: ${mp.lat.toFixed(4)}, ${mp.lng.toFixed(4)}`
                              : 'No map pin yet'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleLocateMeetPoint(idx)}
                              disabled={locatingMpIdx === idx || !mp.name.trim()}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                            >
                              <MapPin className="w-3 h-3 text-amber-600" />
                              {locatingMpIdx === idx ? 'Locating...' : 'Locate Pin'}
                            </button>
                            <select
                              aria-label={`Snap ${mp.name} along route`}
                              value=""
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val !== '') {
                                  handleSnapMeetPointAlongRoute(idx, Number(val));
                                }
                              }}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700"
                            >
                              <option value="">Snap route...</option>
                              <option value="0">Start (0%)</option>
                              <option value="0.25">25% mark</option>
                              <option value="0.5">Midpoint (50%)</option>
                              <option value="0.75">75% mark</option>
                              <option value="1">Finish (100%)</option>
                            </select>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  {locateMsg && (
                    <p className="mt-1.5 text-[10px] font-medium text-emerald-700">
                      {locateMsg}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Group Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={nrNotes}
                    onChange={(e) => setNrNotes(e.target.value)}
                    placeholder="No-drop B pace · coffee stop at mile 18"
                    className="w-full min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setEditingNextRide(false)}
                    className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingNr}
                    className="min-h-[36px] rounded-lg bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {savingNr ? 'Saving...' : 'Save Schedule'}
                  </button>
                </div>
              </form>
            ) : pinnedRoute && pinnedNext ? (
              <>
                <div>
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-amber-700">
                      Next Weekend Meetup
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums">
                        {pinnedNext.date} · {pinnedNext.startTime}
                      </span>
                      {isOwner && (
                        <button
                          type="button"
                          onClick={openNextRideEditor}
                          className="text-slate-600 hover:text-slate-900 underline font-semibold"
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </div>
                  <h2 className="mt-2 text-lg font-semibold text-slate-900">
                    {pinnedRoute.name}
                  </h2>
                  <p className="mt-1 text-xs font-medium text-slate-700">
                    Primary Meetup: {pinnedNext.meetupSpot}
                  </p>
                  <p className="mt-1.5 text-sm text-slate-600 line-clamp-2">
                    {pinnedNext.notes || pinnedRoute.description}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-700 font-mono tabular-nums">
                    <span>{pinnedRoute.distanceMi} mi</span>
                    <span aria-hidden="true">·</span>
                    <span>+{pinnedRoute.elevationGainFt.toLocaleString()} ft</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDuration(pinnedRoute.estimatedDurationMin)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pinnedRoute.region}</span>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onStartRide(pinnedRoute.id)}
                    className="flex-1 min-h-[42px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    Open Live Route
                  </button>
                  <button
                    type="button"
                    onClick={() => onShareRoute(pinnedRoute)}
                    className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                    title="Share route link & meetup QR code"
                  >
                    <Share2 className="w-3.5 h-3.5 text-amber-600" />
                    QR
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const mpLines = activeMeetPoints
                        .map((mp, idx) => {
                          const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                          return `Meet Point ${idx + 1}: ${mp.name} (${win.windowLabel})`;
                        })
                        .join('\n');
                      downloadNextRideIcs({
                        title: `Weekend Pulse Meetup: ${pinnedRoute.name}`,
                        date: pinnedNext.date,
                        startTime: pinnedNext.startTime,
                        meetupSpot: pinnedNext.meetupSpot,
                        distanceMi: pinnedRoute.distanceMi,
                        elevationGainFt: pinnedRoute.elevationGainFt,
                        durationMin: pinnedRoute.estimatedDurationMin,
                        notes: `${pinnedNext.notes || pinnedRoute.description}\n\n${mpLines}`,
                        routeUrl: `${window.location.origin}/?route=${encodeURIComponent(pinnedRoute.id)}`,
                      });
                    }}
                    className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                    title="Download calendar invite (.ics) with 30-min reminder"
                  >
                    <CalendarPlus className="w-3.5 h-3.5 text-amber-600" />
                    .ics
                  </button>
                  <a
                    href={buildGoogleCalendarUrl({
                      title: `Weekend Pulse Meetup: ${pinnedRoute.name}`,
                      date: pinnedNext.date,
                      startTime: pinnedNext.startTime,
                      meetupSpot: pinnedNext.meetupSpot,
                      distanceMi: pinnedRoute.distanceMi,
                      elevationGainFt: pinnedRoute.elevationGainFt,
                      durationMin: pinnedRoute.estimatedDurationMin,
                      notes: `${pinnedNext.notes || pinnedRoute.description}\n\n${activeMeetPoints
                        .map((mp, idx) => {
                          const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                          return `Meet Point ${idx + 1}: ${mp.name} (${win.windowLabel})`;
                        })
                        .join('\n')}`,
                      routeUrl: `${window.location.origin}/?route=${encodeURIComponent(pinnedRoute.id)}`,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                    title="Open pre-filled event in Google Calendar"
                  >
                    Google Cal
                    <ExternalLink className="w-3 h-3 text-slate-500" />
                  </a>
                  <button
                    type="button"
                    disabled={downloadingMeetupPdf}
                    onClick={() => void handleDownloadMeetupPdf()}
                    className="min-h-[42px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                    title="Download event PDF flyer with Meet Points & GitHub clone instructions for new users"
                  >
                    <FileText className="w-3.5 h-3.5 text-amber-700" />
                    {downloadingMeetupPdf ? 'PDF...' : 'PDF Invite'}
                  </button>
                </div>
              </>
            ) : (
              upcomingEvent && (
                <>
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-amber-700">
                        {upcomingEvent.status === 'upcoming' ? 'Next Weekend Meetup' : 'Latest Weekend Session'}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono tabular-nums">
                          {upcomingEvent.date} · {upcomingEvent.startTime}
                        </span>
                        {isOwner && (
                          <button
                            type="button"
                            onClick={openNextRideEditor}
                            className="text-amber-700 hover:text-amber-900 underline font-semibold"
                          >
                            Pin Meetup
                          </button>
                        )}
                      </div>
                    </div>
                    <h2 className="mt-2 text-lg font-semibold text-slate-900">
                      {upcomingEvent.routeName}
                    </h2>
                    <p className="mt-1.5 text-sm text-slate-600 line-clamp-2">
                      {upcomingEvent.notes}
                    </p>

                    <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-700 font-mono tabular-nums">
                      <span>{upcomingEvent.distanceMi} mi</span>
                      <span aria-hidden="true">·</span>
                      <span>+{upcomingEvent.elevationGainFt.toLocaleString()} ft</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDuration(upcomingEvent.durationMin)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{upcomingEvent.riderCount} riders</span>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onStartRide(upcomingEvent.routeId)}
                      className="flex-1 min-h-[42px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      Open Live Route
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const mpLines = activeMeetPoints
                          .map((mp, idx) => {
                            const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                            return `Meet Point ${idx + 1}: ${mp.name} (${win.windowLabel})`;
                          })
                          .join('\n');
                        downloadNextRideIcs({
                          title: `Weekend Pulse Meetup: ${upcomingEvent.routeName}`,
                          date: upcomingEvent.date,
                          startTime: upcomingEvent.startTime,
                          meetupSpot: activeMeetPoints[0]?.name ?? upcomingEvent.region,
                          distanceMi: upcomingEvent.distanceMi,
                          elevationGainFt: upcomingEvent.elevationGainFt,
                          durationMin: upcomingEvent.durationMin,
                          notes: `${upcomingEvent.notes}\n\n${mpLines}`,
                          routeUrl: `${window.location.origin}/?event=${encodeURIComponent(upcomingEvent.id)}`,
                        });
                      }}
                      className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                      title="Download calendar invite (.ics) with 30-min reminder"
                    >
                      <CalendarPlus className="w-3.5 h-3.5 text-amber-600" />
                      .ics
                    </button>
                    <a
                      href={buildGoogleCalendarUrl({
                        title: `Weekend Pulse Meetup: ${upcomingEvent.routeName}`,
                        date: upcomingEvent.date,
                        startTime: upcomingEvent.startTime,
                        meetupSpot: activeMeetPoints[0]?.name ?? upcomingEvent.region,
                        distanceMi: upcomingEvent.distanceMi,
                        elevationGainFt: upcomingEvent.elevationGainFt,
                        durationMin: upcomingEvent.durationMin,
                        notes: `${upcomingEvent.notes}\n\n${activeMeetPoints
                          .map((mp, idx) => {
                            const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                            return `Meet Point ${idx + 1}: ${mp.name} (${win.windowLabel})`;
                          })
                          .join('\n')}`,
                        routeUrl: `${window.location.origin}/?event=${encodeURIComponent(upcomingEvent.id)}`,
                      })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                      title="Open pre-filled event in Google Calendar"
                    >
                      Google Cal
                      <ExternalLink className="w-3 h-3 text-slate-500" />
                    </a>
                    <button
                      type="button"
                      disabled={downloadingMeetupPdf}
                      onClick={() => void handleDownloadMeetupPdf()}
                      className="min-h-[42px] rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                      title="Download event PDF flyer with Meet Points & GitHub clone instructions for new users"
                    >
                      <FileText className="w-3.5 h-3.5 text-amber-700" />
                      {downloadingMeetupPdf ? 'PDF...' : 'PDF Invite'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(upcomingEvent)}
                      className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                    >
                      Details
                    </button>
                  </div>
                </>
              )
            )}

            {/* Total Live People Count + Meet Points & Confirm Joining */}
            {!editingNextRide && (
              <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-xs font-bold text-emerald-800 font-mono tabular-nums">
                      <Users className="w-3.5 h-3.5 text-emerald-600" />
                      {activeMeetupRsvps.length} Total Confirmed Joining
                    </span>
                    {activeMeetupRsvps.some((r) => r.checkedInAt) && (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 border border-slate-200 px-2 py-1 text-[11px] font-mono font-semibold text-slate-700 tabular-nums">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        {activeMeetupRsvps.filter((r) => r.checkedInAt).length} checked in
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500 font-mono">
                      {activeMeetPoints.length} meet {activeMeetPoints.length === 1 ? 'point' : 'points'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {photoTargetEvent && (() => {
                      const approvedAlbums = (photoTargetEvent.externalPhotoLinks ?? []).filter(
                        (l) => l.status === 'approved'
                      ).length;
                      const pendingAlbums = (photoTargetEvent.externalPhotoLinks ?? []).filter(
                        (l) => l.status === 'pending'
                      ).length;
                      return (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickPhotoError(null);
                              if (quickPhotoTag === 'enroute' && activeMeetPoints[0]) {
                                setQuickPhotoTag(activeMeetPoints[0].id);
                              }
                              setShowQuickPhoto((v) => !v);
                            }}
                            className="min-h-[34px] rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 inline-flex items-center gap-1 whitespace-nowrap"
                            title="Snap a Meet Point group photo or en-route GPS photo"
                          >
                            <Camera className="w-3.5 h-3.5 text-amber-600" />
                            {showQuickPhoto
                              ? 'Hide Camera'
                              : `Snap Photo (${photoTargetEvent.photos?.length ?? 0}/16)`}
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenEvent(photoTargetEvent)}
                            className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                            title="Browse multi-angle member photo albums or request to add your Google Photos / Drive link"
                          >
                            <Link2 className="w-3.5 h-3.5 text-amber-600" />
                            Angles / Albums ({approvedAlbums})
                            {isOwner && pendingAlbums > 0 && (
                              <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-mono font-bold text-amber-900">
                                {pendingAlbums} pending
                              </span>
                            )}
                          </button>
                        </>
                      );
                    })()}
                    {activeMeetupRsvps.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleCopyRoster()}
                        title="Copy confirmed roster grouped by Meet Point"
                        className="min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Copy className="w-3 h-3 text-slate-500" />
                        Copy Roster
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setRsvpError(null);
                        if (!rsvpMeetPointId && activeMeetPoints[0]) {
                          setRsvpMeetPointId(activeMeetPoints[0].id);
                        }
                        setShowRsvpForm((v) => !v);
                      }}
                      className="min-h-[34px] rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      {showRsvpForm ? 'Close' : 'Confirm & Join Event'}
                    </button>
                  </div>
                </div>

                {showQuickPhoto && photoTargetEvent && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[11px] font-semibold text-slate-800">
                        Quick Photo Upload → {photoTargetEvent.routeName}
                      </p>
                      <button
                        type="button"
                        onClick={() => onOpenEvent(photoTargetEvent)}
                        className="text-[11px] font-semibold text-amber-800 underline"
                      >
                        View Gallery ({photoTargetEvent.photos?.length ?? 0})
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select
                        value={quickPhotoTag}
                        onChange={(e) => setQuickPhotoTag(e.target.value)}
                        className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-800"
                      >
                        <option value="enroute">En-Route GPS Shot</option>
                        {activeMeetPoints.map((mp, idx) => (
                          <option key={mp.id} value={mp.id}>
                            Group Photo · #{idx + 1} {mp.name}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        maxLength={50}
                        value={quickPhotoBy}
                        onChange={(e) => setQuickPhotoBy(e.target.value)}
                        placeholder="Your name (optional)"
                        className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        maxLength={120}
                        value={quickPhotoCaption}
                        onChange={(e) => setQuickPhotoCaption(e.target.value)}
                        placeholder="Caption (e.g. Trailhead crew ready to roll)"
                        className="flex-1 min-w-[160px] min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                      <input
                        ref={quickPhotoInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        capture="environment"
                        onChange={(e) => void handleQuickPhotoSelected(e)}
                        className="hidden"
                      />
                      <button
                        type="button"
                        disabled={
                          uploadingQuickPhoto ||
                          (photoTargetEvent.photos?.length ?? 0) >= 16
                        }
                        onClick={() => quickPhotoInputRef.current?.click()}
                        className="min-h-[36px] rounded-lg bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Camera className="w-3.5 h-3.5 text-amber-400" />
                        {uploadingQuickPhoto ? 'Uploading...' : 'Take / Choose Photo'}
                      </button>
                    </div>
                    {quickPhotoError && (
                      <p className="text-[11px] font-medium text-red-700">
                        {quickPhotoError}
                      </p>
                    )}
                  </div>
                )}

                {/* Live Meet Points Breakdown with Time Windows & Headcount */}
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                  {activeMeetPoints.map((mp, idx) => {
                    const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                    const joinedHere = rsvpsByMeetPoint.get(mp.id) ?? [];
                    const checkedHere = joinedHere.filter((r) => r.checkedInAt).length;
                    const statusBadgeClass =
                      win.status === 'open'
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        : win.status === 'closed'
                          ? 'bg-slate-100 text-slate-500 border-slate-200'
                          : 'bg-amber-50 text-amber-800 border-amber-200';
                    return (
                      <div
                        key={mp.id}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-1"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">
                              #{idx + 1} {mp.name}
                            </p>
                            <p className="text-[11px] font-mono text-slate-600 tabular-nums flex flex-wrap items-center gap-1.5">
                              <Clock className="w-3 h-3 text-amber-600 shrink-0" />
                              <span>{win.windowLabel}</span>
                              {win.delayOffsetMin !== 0 && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                  Live {win.delayOffsetMin > 0 ? `+${win.delayOffsetMin}` : win.delayOffsetMin}m
                                </span>
                              )}
                            </p>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span className="text-[11px] font-mono font-bold text-slate-900 tabular-nums">
                              {joinedHere.length} joining
                              {checkedHere > 0 ? ` · ${checkedHere} here` : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setRsvpMeetPointId(mp.id);
                                setRsvpError(null);
                                setShowRsvpForm(true);
                              }}
                              className="text-[11px] font-semibold text-amber-700 hover:text-amber-800 underline"
                            >
                              Join here
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                          <span
                            className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold tabular-nums ${statusBadgeClass}`}
                          >
                            {win.countdownText}
                          </span>
                          {joinedHere.length > 0 && (
                            <span className="text-[11px] text-slate-600 truncate max-w-[200px]">
                              {joinedHere.map((r) => r.name).join(', ')}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {showRsvpForm && (
                  <form
                    onSubmit={(e) => void handleSubmitRsvp(e)}
                    className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-2"
                  >
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Pick Your Meet Point (watch time window)
                      </label>
                      <select
                        value={rsvpMeetPointId || activeMeetPoints[0]?.id || ''}
                        onChange={(e) => setRsvpMeetPointId(e.target.value)}
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2.5 text-xs bg-white"
                      >
                        {activeMeetPoints.map((mp, idx) => {
                          const win = getMeetPointWindowState(activeMeetupDate, mp, nowMs);
                          const count = (rsvpsByMeetPoint.get(mp.id) ?? []).length;
                          return (
                            <option key={mp.id} value={mp.id}>
                              #{idx + 1} {mp.name} · {win.startClock}–{win.endClock} ({count} in · {win.status === 'closed' ? 'Departed' : win.countdownText})
                            </option>
                          );
                        })}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        minLength={2}
                        maxLength={50}
                        value={rsvpName}
                        onChange={(e) => setRsvpName(e.target.value)}
                        placeholder="Your Name"
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                      <select
                        value={rsvpSport}
                        onChange={(e) => setRsvpSport(e.target.value as ActivityType)}
                        className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2 text-xs bg-white"
                      >
                        {SPORT_FLASHCARDS.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.id}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        maxLength={140}
                        value={rsvpNote}
                        onChange={(e) => setRsvpNote(e.target.value)}
                        placeholder="Carpool, pace, or coffee note (optional)"
                        className="flex-1 min-w-[140px] min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                      />
                      {existingRsvpForTypedName &&
                        getRsvpReceipt(existingRsvpForTypedName.id) && (
                          <button
                            type="button"
                            onClick={() => void handleWithdrawMyRsvp(existingRsvpForTypedName)}
                            className="min-h-[36px] rounded-lg border border-red-200 bg-white px-2.5 text-xs font-semibold text-red-700 hover:bg-red-50 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            <X className="w-3.5 h-3.5" />
                            Withdraw
                          </button>
                        )}
                      <button
                        type="submit"
                        disabled={submittingRsvp}
                        className="min-h-[36px] rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {submittingRsvp
                          ? 'Saving...'
                          : existingRsvpForTypedName
                            ? 'Switch Meet Point'
                            : 'Confirm Event'}
                      </button>
                    </div>
                    {existingRsvpForTypedName && (
                      <p className="text-[11px] font-medium text-amber-800">
                        {existingRsvpForTypedName.name} is already confirmed at{' '}
                        {existingRsvpForTypedName.meetPointName ?? 'Meet Point #1'}. Submitting updates your Meet Point without creating a duplicate.
                      </p>
                    )}
                    {rsvpError && (
                      <p className="text-[11px] text-red-700">{rsvpError}</p>
                    )}
                  </form>
                )}

                {activeMeetupRsvps.length > 0 && (
                  <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto pr-0.5">
                    {activeMeetupRsvps.map((rsvp) => {
                      const canSelfWithdraw = Boolean(getRsvpReceipt(rsvp.id));
                      return (
                        <div
                          key={rsvp.id}
                          className="py-1.5 flex items-start justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="text-slate-800 font-medium flex flex-wrap items-center gap-1.5">
                              <span className="truncate">{rsvp.name}</span>
                              {rsvp.checkedInAt && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                                  <CheckCircle2 className="w-2.5 h-2.5" />
                                  Here
                                </span>
                              )}
                              <span className="text-slate-500 font-normal truncate">
                                · {rsvp.activityType}
                                {rsvp.meetPointName ? ` @ ${rsvp.meetPointName}` : ''}
                              </span>
                            </p>
                            {rsvp.note && (
                              <p className="text-[11px] text-slate-500 truncate">
                                {rsvp.note}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => void handleToggleCheckIn(rsvp)}
                                className={`rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                                  rsvp.checkedInAt
                                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                                }`}
                              >
                                {rsvp.checkedInAt ? 'Checked in' : 'Check in'}
                              </button>
                            )}
                            {canSelfWithdraw && (
                              <button
                                type="button"
                                onClick={() => void handleWithdrawMyRsvp(rsvp)}
                                title="Withdraw your confirmation"
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:border-red-200 hover:text-red-700"
                              >
                                Withdraw
                              </button>
                            )}
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteRsvp(rsvp.id)}
                                aria-label={`Remove RSVP from ${rsvp.name}`}
                                className="text-slate-400 hover:text-red-600 p-1 shrink-0"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Work-Life Recharge & Cardiovascular Balance */}
      {(rechargeTrends.wellnessCount > 0 ||
        rechargeTrends.hrCount > 0 ||
        rechargeTrends.bpCount > 0) && (
        <section
          aria-label="Work-life recharge and cardiovascular balance"
          className="rounded-xl border border-slate-200 bg-white overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 inline-flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-amber-600" />
                Work-Life Recharge &amp; Cardiovascular Balance
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Weekend reset scores and wearable heart-rate / blood-pressure averages across {Math.max(rechargeTrends.wellnessCount, rechargeTrends.hrCount)} logged sessions
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateTab('coach')}
                className="min-h-[36px] rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                Ask AI Coach
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab('events')}
                className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 whitespace-nowrap"
              >
                Inspect telemetry
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
            <div className="p-4">
              <p className="text-[11px] text-slate-500">Stress Reset</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-700">
                {rechargeTrends.avgStressReset !== null
                  ? `${rechargeTrends.avgStressReset} / 5`
                  : '—'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Work-week unwind</p>
            </div>
            <div className="p-4">
              <p className="text-[11px] text-slate-500">Joy &amp; Social Mood</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-amber-700">
                {rechargeTrends.avgJoyScore !== null
                  ? `${rechargeTrends.avgJoyScore} / 5`
                  : '—'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Team outdoors boost</p>
            </div>
            <div className="p-4">
              <p className="text-[11px] text-slate-500">Monday Readiness</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                {rechargeTrends.avgMondayReadiness !== null
                  ? `${rechargeTrends.avgMondayReadiness} / 5`
                  : '—'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Recharged for week</p>
            </div>
            <div className="p-4">
              <p className="text-[11px] text-slate-500">Avg Heart Rate</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-700">
                {rechargeTrends.avgHr !== null ? `${rechargeTrends.avgHr} bpm` : '—'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Across {rechargeTrends.hrCount} wearable logs
              </p>
            </div>
            <div className="p-4 col-span-2 sm:col-span-1">
              <p className="text-[11px] text-slate-500">Avg Blood Pressure</p>
              <p className="mt-1 text-xl font-bold font-mono tabular-nums text-slate-900">
                {rechargeTrends.avgSys !== null && rechargeTrends.avgDia !== null
                  ? `${rechargeTrends.avgSys}/${rechargeTrends.avgDia}`
                  : '—'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {rechargeTrends.bpCount > 0 ? 'mmHg cuff / watch' : 'Ready for CSV or cuff'}
              </p>
            </div>
          </div>

          {rechargeTrends.latestNotes.length > 0 && (
            <div className="border-t border-slate-200 divide-y divide-slate-100 px-5">
              {rechargeTrends.latestNotes.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onOpenEvent(ev)}
                  className="w-full py-2.5 text-left flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50/70 transition-colors"
                >
                  <span className="text-slate-700 truncate max-w-2xl">
                    <strong className="text-slate-900">
                      {ev.activityType ?? 'Cycling'} · {ev.routeName}:
                    </strong>{' '}
                    &ldquo;{ev.wellnessCheckIn?.note}&rdquo;
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                    Reset {ev.wellnessCheckIn?.stressReset}/5 · Ready{' '}
                    {ev.wellnessCheckIn?.mondayReadiness}/5
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Featured Bay Area Routes (Top 3) */}
      <section>
        <div className="flex items-center justify-between gap-3 mb-4">
          <h2 className="text-lg font-semibold text-slate-900">
            Featured Bay Area Routes
          </h2>
          <button
            type="button"
            onClick={() => onNavigateTab('live')}
            className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 min-h-[36px]"
          >
            All {routes.length} routes
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {routes.slice(0, 3).map((route) => (
            <article
              key={route.id}
              className="rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col justify-between"
            >
              <div>
                <div className="h-36 w-full bg-slate-200 overflow-hidden">
                  {route.coverImage ? (
                    <img
                      src={route.coverImage}
                      alt={route.name}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="h-full w-full bg-slate-800 flex items-center justify-center">
                      <Mountain className="w-7 h-7 text-amber-400" />
                    </div>
                  )}
                </div>
                <div className="p-4">
                  <p className="text-xs text-slate-500">
                    {route.activityType ?? 'Cycling'} · {route.region} · {route.meetupSpot}
                  </p>
                  <h3 className="mt-1 text-base font-semibold text-slate-900">
                    {route.name}
                  </h3>
                  <p className="mt-2 text-xs font-mono font-semibold text-slate-700 tabular-nums">
                    {route.distanceMi} mi · +{route.elevationGainFt.toLocaleString()} ft ·{' '}
                    {formatDuration(route.estimatedDurationMin)}
                  </p>
                </div>
              </div>

              <div className="px-4 pb-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onStartRide(route.id, route.activityType)}
                  className="flex-1 min-h-[38px] rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Start Track
                </button>
                <button
                  type="button"
                  onClick={() => onShareRoute(route)}
                  className="min-h-[38px] rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-1.5"
                  aria-label={`Share ${route.name}`}
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Recent Weekend Sessions & Videos (Compact Hairline List) */}
      <section>
        <div className="flex items-center justify-between gap-2 mb-3">
          <h2 className="text-lg font-semibold text-slate-900">
            Recent Weekend Sessions &amp; YouTube Recaps
          </h2>
          <button
            type="button"
            onClick={() => onNavigateTab('events')}
            className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 min-h-[36px]"
          >
            Search history
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {recentCompleted.map((ev) => {
            const approvedAlbums = (ev.externalPhotoLinks ?? []).filter(
              (l) => l.status === 'approved'
            ).length;
            const pendingAlbums = (ev.externalPhotoLinks ?? []).filter(
              (l) => l.status === 'pending'
            ).length;
            return (
            <div
              key={ev.id}
              className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <p className="text-xs text-slate-500 font-mono tabular-nums">
                  {ev.date} · {ev.activityType ?? 'Cycling'} · {ev.region} · {ev.distanceMi} mi · +{ev.elevationGainFt.toLocaleString()} ft
                  {ev.avgHeartRateBpm !== undefined ? ` · ${ev.avgHeartRateBpm} bpm` : ''}
                  {approvedAlbums > 0
                    ? ` · ${approvedAlbums} multi-angle ${approvedAlbums === 1 ? 'album' : 'albums'}`
                    : ''}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2">
                  <h3 className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                    {ev.routeName}
                  </h3>
                  {isOwner && pendingAlbums > 0 && (
                    <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-mono font-bold text-amber-900">
                      {pendingAlbums} album {pendingAlbums === 1 ? 'request' : 'requests'}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {ev.youtubeUrl && (
                  <a
                    href={ev.youtubeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 transition-colors min-h-[36px]"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    YouTube
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => onOpenEvent(ev)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors min-h-[36px]"
                >
                  {ev.youtubeUrl ? 'Recap' : 'Photos & Recap'}
                </button>
              </div>
            </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
