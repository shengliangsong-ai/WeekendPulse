import {APIProvider} from '@vis.gl/react-google-maps';
import {
  Activity,
  BookOpen,
  Calendar,
  Compass,
  GitFork,
  Lock,
  Sparkles,
  Trophy,
  Unlock,
  Users,
} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {ArchitectureModal} from './components/ArchitectureModal';
import {CoachView} from './components/CoachView';
import {DashboardView} from './components/DashboardView';
import {EventDetailModal} from './components/EventDetailModal';
import {EventsArchiveView} from './components/EventsArchiveView';
import {LeaderboardView} from './components/LeaderboardView';
import {LiveRideTracker} from './components/LiveRideTracker';
import {MissionView} from './components/MissionView';
import {OwnerAuthModal} from './components/OwnerAuthModal';
import {OfflineIndicator} from './components/PWAInstallButton';
import {ShareQrModal} from './components/ShareQrModal';
import {TeamHubView} from './components/TeamHubView';
import {idbCache} from './services/indexedDb';
import {
  computeOfflineSummary,
  flushOfflineOutbox,
} from './services/offlineSync';
import {
  clearOwnerToken,
  fetchOwnerAuthStatus,
  OwnerAuthRequiredError,
  ownerFetch,
} from './services/ownerSession';
import {initYouTubeAuth} from './services/youtubeAuth';
import type {
  ActivityType,
  ClubSummary,
  CyclingRoute,
  MeetupRsvp,
  NextSaturdayRide,
  OwnerAuthStatus,
  OwnerProfile,
  RideEvent,
  RiderMember,
  TeammateNode,
} from './types/cycling';

type ActiveTab =
  | 'dashboard'
  | 'live'
  | 'events'
  | 'coach'
  | 'leaderboard'
  | 'team'
  | 'mission';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [summary, setSummary] = useState<ClubSummary | null>(null);
  const [routes, setRoutes] = useState<CyclingRoute[]>([]);
  const [events, setEvents] = useState<RideEvent[]>([]);
  const [riders, setRiders] = useState<RiderMember[]>([]);
  const [ownerProfile, setOwnerProfile] = useState<OwnerProfile | null>(null);
  const [teammates, setTeammates] = useState<TeammateNode[]>([]);
  const [rsvps, setRsvps] = useState<MeetupRsvp[]>([]);
  const [ownerAuth, setOwnerAuth] = useState<OwnerAuthStatus>({
    mode: 'unclaimed',
    authenticated: false,
  });
  const [showOwnerModal, setShowOwnerModal] = useState(false);
  const [showArchitectureModal, setShowArchitectureModal] = useState(false);

  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [isSyncingOutbox, setIsSyncingOutbox] = useState(false);

  const [loading, setLoading] = useState(true);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<ActivityType | null>(null);
  const [archiveActivityFilter, setArchiveActivityFilter] = useState<'all' | ActivityType>('all');
  const [selectedEvent, setSelectedEvent] = useState<RideEvent | null>(null);
  const [qrModalData, setQrModalData] = useState<{
    title: string;
    subtitle?: string;
    url: string;
  } | null>(null);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const refreshOutboxCount = useCallback(async () => {
    try {
      const items = await idbCache.getOutbox();
      setPendingSyncCount(items.length);
    } catch {
      setPendingSyncCount(0);
    }
  }, []);

  // Listen for Google Maps Demo Key quota errors
  useEffect(() => {
    const onQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  // Initialize Firebase Auth state listener for YouTube uploads
  useEffect(() => {
    const unsub = initYouTubeAuth();
    return unsub;
  }, []);

  const loadAllData = useCallback(async () => {
    await refreshOutboxCount();
    try {
      const [
        sumRes,
        routesRes,
        eventsRes,
        ridersRes,
        profileRes,
        matesRes,
        rsvpsRes,
        authStatus,
      ] = await Promise.all([
        fetch('/api/summary'),
        fetch('/api/routes'),
        fetch('/api/events'),
        fetch('/api/riders'),
        fetch('/api/owner/profile'),
        fetch('/api/teammates'),
        fetch('/api/rsvps'),
        fetchOwnerAuthStatus(),
      ]);

      setOwnerAuth(authStatus);

      if (sumRes.ok && routesRes.ok && eventsRes.ok && ridersRes.ok) {
        const [sumData, routesData, eventsData, ridersData] = (await Promise.all([
          sumRes.json(),
          routesRes.json(),
          eventsRes.json(),
          ridersRes.json(),
        ])) as [ClubSummary, CyclingRoute[], RideEvent[], RiderMember[]];

        setSummary(sumData);
        setRoutes(routesData);
        setEvents(eventsData);
        setRiders(ridersData);

        void idbCache.saveSummary(sumData);
        void idbCache.saveRoutes(routesData);
        void idbCache.saveEvents(eventsData);
        void idbCache.saveRiders(ridersData);

        if (profileRes.ok) {
          const prof = (await profileRes.json()) as OwnerProfile;
          setOwnerProfile(prof);
          void idbCache.saveOwnerProfile(prof);
        }
        if (matesRes.ok) {
          const mates = (await matesRes.json()) as TeammateNode[];
          setTeammates(mates);
          void idbCache.saveTeammates(mates);
        }
        if (rsvpsRes.ok) {
          const rsvpData = (await rsvpsRes.json()) as MeetupRsvp[];
          setRsvps(rsvpData);
          void idbCache.saveRsvps(rsvpData);
        }
      } else {
        throw new Error('Server fetch returned non-OK status');
      }
    } catch {
      // 100% Offline fallback from IndexedDB for all views including trailhead RSVPs
      const [
        cachedRoutes,
        cachedEvents,
        cachedRiders,
        cachedSummary,
        cachedProfile,
        cachedMates,
        cachedRsvps,
      ] = await Promise.all([
        idbCache.getRoutes(),
        idbCache.getEvents(),
        idbCache.getRiders(),
        idbCache.getSummary(),
        idbCache.getOwnerProfile(),
        idbCache.getTeammates(),
        idbCache.getRsvps(),
      ]);

      const sortedEvents = [...cachedEvents].sort((a, b) =>
        b.date.localeCompare(a.date)
      );
      const sortedRiders = [...cachedRiders].sort(
        (a, b) => b.totalDistanceMi - a.totalDistanceMi
      );

      if (cachedRoutes.length > 0) setRoutes(cachedRoutes);
      if (sortedEvents.length > 0) setEvents(sortedEvents);
      if (sortedRiders.length > 0) setRiders(sortedRiders);
      if (cachedProfile) setOwnerProfile(cachedProfile);
      if (cachedMates.length > 0) setTeammates(cachedMates);
      if (cachedRsvps.length > 0) setRsvps(cachedRsvps);

      if (cachedSummary) {
        setSummary(cachedSummary);
      } else if (sortedRiders.length > 0 || sortedEvents.length > 0) {
        setSummary(computeOfflineSummary(sortedRiders, sortedEvents));
      }
    } finally {
      setLoading(false);
    }
  }, [refreshOutboxCount]);

  useEffect(() => {
    void loadAllData();
  }, [loadAllData]);

  const handleSyncOutbox = useCallback(async () => {
    setIsSyncingOutbox(true);
    try {
      const result = await flushOfflineOutbox();
      setPendingSyncCount(result.remainingCount);
      if (result.needsOwnerAuth) {
        setShowOwnerModal(true);
        setShareToast('Unlock Owner mode to sync your offline rides to the server.');
        window.setTimeout(() => setShareToast(null), 3500);
      } else if (result.syncedCount > 0) {
        setShareToast(`Synced ${result.syncedCount} offline ride update(s) to server.`);
        window.setTimeout(() => setShareToast(null), 3200);
        await loadAllData();
      }
    } finally {
      setIsSyncingOutbox(false);
    }
  }, [loadAllData]);

  // Auto-sync offline outbox when browser regains connectivity
  useEffect(() => {
    const onOnline = () => {
      if (pendingSyncCount > 0) {
        void handleSyncOutbox();
      } else {
        void loadAllData();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [pendingSyncCount, handleSyncOutbox, loadAllData]);

  // Poll live meetup headcount & live timeout window updates every 15s
  useEffect(() => {
    const id = window.setInterval(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void Promise.all([
        fetch('/api/owner/profile').then((r) => (r.ok ? r.json() : null)),
        fetch('/api/rsvps').then((r) => (r.ok ? r.json() : null)),
      ])
        .then(([prof, rsvpData]) => {
          if (prof) {
            setOwnerProfile(prof as OwnerProfile);
            void idbCache.saveOwnerProfile(prof as OwnerProfile);
          }
          if (Array.isArray(rsvpData)) {
            setRsvps(rsvpData as MeetupRsvp[]);
            void idbCache.saveRsvps(rsvpData as MeetupRsvp[]);
          }
        })
        .catch(() => {
          // Ignore transient network failures during background poll
        });
    }, 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Support shared route links (?route=id), event links (?event=id), and ?tab=mission
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'mission') {
      setActiveTab('mission');
    }
  }, []);

  useEffect(() => {
    if (routes.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const routeParam = params.get('route');
    if (routeParam && routes.some((r) => r.id === routeParam)) {
      setSelectedRouteId(routeParam);
      setActiveTab('live');
    }
  }, [routes]);

  useEffect(() => {
    if (events.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const eventParam = params.get('event');
    if (eventParam) {
      const matched = events.find((e) => e.id === eventParam);
      if (matched) {
        setSelectedEvent(matched);
        setActiveTab('events');
      }
    }
  }, [events]);

  const handleStartRide = (routeId?: string, activity?: ActivityType) => {
    if (routeId) {
      setSelectedRouteId(routeId);
    } else if (activity) {
      const matched = routes.find((r) => (r.activityType ?? 'Cycling') === activity);
      if (matched) setSelectedRouteId(matched.id);
    }
    setSelectedActivity(activity ?? null);
    setActiveTab('live');
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleOpenSportArchive = (activity: ActivityType) => {
    setArchiveActivityFilter(activity);
    setActiveTab('events');
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleShareRoute = (route: CyclingRoute) => {
    const shareUrl = `${window.location.origin}/?route=${encodeURIComponent(route.id)}`;
    setQrModalData({
      title: route.name,
      subtitle: `${route.distanceMi} mi · +${route.elevationGainFt.toLocaleString()} ft · ${route.meetupSpot}`,
      url: shareUrl,
    });
  };

  const handleShareEvent = (ev: RideEvent) => {
    const shareUrl = `${window.location.origin}/?event=${encodeURIComponent(ev.id)}`;
    setQrModalData({
      title: ev.routeName,
      subtitle: `${ev.date} · ${ev.distanceMi} mi · +${ev.elevationGainFt.toLocaleString()} ft`,
      url: shareUrl,
    });
  };

  const handleRouteCreated = (created: CyclingRoute) => {
    setRoutes((prev) => [created, ...prev]);
    setShareToast(`Saved route: ${created.name}`);
    window.setTimeout(() => setShareToast(null), 3200);
  };

  const handleEventSaved = (saved: RideEvent) => {
    setEvents((prev) => {
      const next = [saved, ...prev];
      setSummary((cur) => cur ?? computeOfflineSummary(riders, next));
      return next;
    });
    if (navigator.onLine) {
      void loadAllData();
    }
    setSelectedEvent(saved);
  };

  const handleEventUpdated = (updated: RideEvent) => {
    setEvents((prev) =>
      prev.map((ev) => (ev.id === updated.id ? updated : ev))
    );
    setSelectedEvent(updated);
    if (navigator.onLine) {
      void loadAllData();
    }
  };

  const handleEventDeleted = (eventId: string) => {
    setEvents((prev) => prev.filter((ev) => ev.id !== eventId));
    if (selectedEvent?.id === eventId) {
      setSelectedEvent(null);
    }
    setShareToast('Removed ride event.');
    window.setTimeout(() => setShareToast(null), 2600);
    if (navigator.onLine) {
      void loadAllData();
    }
  };

  const handleRouteUpdated = (updated: CyclingRoute) => {
    setRoutes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setShareToast(`Updated route: ${updated.name}`);
    window.setTimeout(() => setShareToast(null), 2600);
  };

  const handleRouteDeleted = (routeId: string) => {
    setRoutes((prev) => prev.filter((r) => r.id !== routeId));
    if (selectedRouteId === routeId) {
      setSelectedRouteId(null);
    }
    setShareToast('Deleted route.');
    window.setTimeout(() => setShareToast(null), 2600);
  };

  const handleUpdateNextRide = async (nextRide: NextSaturdayRide | null) => {
    try {
      const res = await ownerFetch('/api/owner/profile', {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({nextRide}),
      });
      if (!res.ok) {
        const body = (await res.json()) as {error?: string};
        throw new Error(body.error ?? 'Failed to update schedule.');
      }
      const updated = (await res.json()) as OwnerProfile;
      setOwnerProfile(updated);
      void idbCache.saveOwnerProfile(updated);
      setShareToast(
        nextRide ? `Pinned Next Saturday Ride (${nextRide.date})` : 'Cleared pinned Saturday ride.'
      );
      window.setTimeout(() => setShareToast(null), 2800);
    } catch (err) {
      if (err instanceof OwnerAuthRequiredError) {
        setShowOwnerModal(true);
      } else {
        setShareToast(err instanceof Error ? err.message : 'Unable to save schedule.');
        window.setTimeout(() => setShareToast(null), 3200);
      }
    }
  };

  const handleRiderAdded = (created: RiderMember) => {
    setRiders((prev) => [created, ...prev]);
    if (navigator.onLine) {
      void loadAllData();
    }
  };

  const handleRiderUpdated = (updated: RiderMember) => {
    setRiders((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setShareToast(`Updated rider: ${updated.name}`);
    window.setTimeout(() => setShareToast(null), 2600);
  };

  const handleRiderDeleted = (riderId: string) => {
    setRiders((prev) => prev.filter((r) => r.id !== riderId));
    setShareToast('Removed rider from roster.');
    window.setTimeout(() => setShareToast(null), 2600);
    if (navigator.onLine) {
      void loadAllData();
    }
  };

  const handleOwnerButtonClick = () => {
    if (ownerAuth.authenticated) {
      clearOwnerToken();
      setOwnerAuth((prev) => ({...prev, authenticated: false}));
      setShareToast('Locked site to Read-Only Visitor Mode.');
      window.setTimeout(() => setShareToast(null), 2600);
    } else {
      setShowOwnerModal(true);
    }
  };

  const mapsApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';

  return (
    <APIProvider
      apiKey={mapsApiKey}
      language="en"
      region="US"
    >
      <div className="min-h-screen bg-slate-50 text-slate-900 pb-20 md:pb-12 px-safe">
        {quotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {/* Top Bar Contract: Wordmark — single-line nav links — Owner lock + primary CTA */}
        <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur-md pt-safe">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-14 md:h-16 flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('dashboard')}
              className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              Weekend Pulse
            </button>

            <nav
              aria-label="Primary navigation"
              className="hidden md:flex items-center gap-4 lg:gap-5 text-sm font-medium text-slate-600"
            >
              {(
                [
                  {id: 'dashboard', label: 'Dashboard'},
                  {id: 'live', label: 'Live Track'},
                  {id: 'events', label: 'Trip Archive'},
                  {id: 'coach', label: 'AI Coach'},
                  {id: 'leaderboard', label: 'Leaderboard'},
                  {id: 'team', label: 'Team Hub'},
                  {id: 'mission', label: 'Mission'},
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    activeTab === item.id
                      ? 'border-amber-600 text-slate-900 font-semibold'
                      : 'border-transparent hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowArchitectureModal(true)}
                title="Architecture Document & GitHub Fork Guide"
                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-3.5 h-3.5 text-amber-600" />
                <span className="hidden lg:inline">Architecture</span>
              </button>

              {ownerProfile?.githubRepoUrl && (
                <a
                  href={ownerProfile.githubRepoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open GitHub Repository"
                  className="hidden sm:inline-flex min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <GitFork className="w-3.5 h-3.5" />
                  <span className="hidden lg:inline">GitHub</span>
                </a>
              )}

              <button
                type="button"
                onClick={handleOwnerButtonClick}
                title={
                  ownerAuth.authenticated
                    ? 'Owner unlocked — click to lock editing'
                    : 'Only site owner can edit — click to unlock'
                }
                className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  ownerAuth.authenticated
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {ownerAuth.authenticated ? (
                  <>
                    <Unlock className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Owner</span>
                  </>
                ) : (
                  <>
                    <Lock className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">
                      {ownerAuth.mode === 'unclaimed' ? 'Claim Owner' : 'Owner Lock'}
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => handleStartRide()}
                className="min-h-[38px] rounded-lg bg-slate-900 px-3.5 sm:px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                Start Track
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {loading ? (
            <div className="space-y-6">
              <div className="h-[340px] rounded-2xl bg-slate-200 animate-pulse" />
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[0, 1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="h-28 rounded-xl bg-slate-200 animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && (
                <DashboardView
                  summary={summary}
                  routes={routes}
                  events={events}
                  topRiders={riders}
                  ownerProfile={ownerProfile}
                  rsvps={rsvps}
                  isOwner={ownerAuth.authenticated}
                  linkedTeammatesCount={teammates.length}
                  onStartRide={handleStartRide}
                  onOpenSportArchive={handleOpenSportArchive}
                  onOpenEvent={(ev) => setSelectedEvent(ev)}
                  onNavigateTab={(tab) => {
                    if (tab === 'events') setArchiveActivityFilter('all');
                    setActiveTab(tab);
                  }}
                  onShareRoute={(r) => void handleShareRoute(r)}
                  onUpdateNextRide={handleUpdateNextRide}
                  onRsvpAdded={(created) => {
                    setRsvps((prev) => {
                      const next = [created, ...prev];
                      void idbCache.saveRsvps(next);
                      return next;
                    });
                    setShareToast(`Confirmed: ${created.name} is in for ${created.activityType}!`);
                    window.setTimeout(() => setShareToast(null), 2800);
                  }}
                  onRsvpUpdated={(updated) => {
                    setRsvps((prev) => {
                      const next = prev.map((r) => (r.id === updated.id ? updated : r));
                      void idbCache.saveRsvps(next);
                      return next;
                    });
                  }}
                  onRsvpDeleted={(id) => {
                    setRsvps((prev) => {
                      const next = prev.filter((r) => r.id !== id);
                      void idbCache.saveRsvps(next);
                      return next;
                    });
                  }}
                  onNotify={(msg) => {
                    setShareToast(msg);
                    window.setTimeout(() => setShareToast(null), 2800);
                  }}
                  onEventUpdated={handleEventUpdated}
                />
              )}

              {activeTab === 'live' && (
                <LiveRideTracker
                  routes={routes}
                  events={events}
                  riders={riders}
                  ownerProfile={ownerProfile}
                  rsvps={rsvps}
                  initialRouteId={selectedRouteId}
                  initialActivity={selectedActivity}
                  isOwner={ownerAuth.authenticated}
                  onRouteCreated={handleRouteCreated}
                  onRouteUpdated={handleRouteUpdated}
                  onRouteDeleted={handleRouteDeleted}
                  onEventSaved={handleEventSaved}
                  onEventUpdated={handleEventUpdated}
                  onOwnerProfileUpdated={(updated) => {
                    setOwnerProfile(updated);
                    void idbCache.saveOwnerProfile(updated);
                  }}
                  onShareRoute={(r) => void handleShareRoute(r)}
                  onRequireOwnerAuth={() => setShowOwnerModal(true)}
                  onOutboxChanged={() => void refreshOutboxCount()}
                />
              )}

              {activeTab === 'events' && (
                <EventsArchiveView
                  events={events}
                  ownerProfile={ownerProfile}
                  initialActivityFilter={archiveActivityFilter}
                  isOwner={ownerAuth.authenticated}
                  onOpenEvent={(ev) => setSelectedEvent(ev)}
                  onEventImported={(ev) => {
                    setEvents((prev) => [ev, ...prev.filter((p) => p.id !== ev.id)]);
                    void loadAllData();
                  }}
                  onEventDeleted={handleEventDeleted}
                  onRequireOwnerAuth={() => setShowOwnerModal(true)}
                />
              )}

              {activeTab === 'coach' && (
                <CoachView
                  events={events}
                  routes={routes}
                  onStartRoute={handleStartRide}
                  onOpenEvent={(ev) => setSelectedEvent(ev)}
                />
              )}

              {activeTab === 'leaderboard' && (
                <LeaderboardView
                  riders={riders}
                  events={events}
                  isOwner={ownerAuth.authenticated}
                  onRiderAdded={handleRiderAdded}
                  onRiderUpdated={handleRiderUpdated}
                  onRiderDeleted={handleRiderDeleted}
                  onOpenEvent={(ev) => setSelectedEvent(ev)}
                  onRequireOwnerAuth={() => setShowOwnerModal(true)}
                />
              )}

              {activeTab === 'team' && (
                <TeamHubView
                  ownerProfile={ownerProfile}
                  summary={summary}
                  teammates={teammates}
                  ownerAuth={ownerAuth}
                  onRequireOwnerAuth={() => setShowOwnerModal(true)}
                  onProfileUpdated={(updated) => setOwnerProfile(updated)}
                  onTeammatesChanged={(next) => setTeammates(next)}
                  onRouteCloned={(cloned) => {
                    setRoutes((prev) => [cloned, ...prev.filter((r) => r.id !== cloned.id)]);
                    setShareToast(`Cloned route: ${cloned.name}`);
                    window.setTimeout(() => setShareToast(null), 3200);
                  }}
                  onBackupRestored={() => void loadAllData()}
                  onOpenArchitecture={() => setShowArchitectureModal(true)}
                  onShowQr={(title, subtitle, url) =>
                    setQrModalData({title, subtitle, url})
                  }
                />
              )}

              {activeTab === 'mission' && (
                <MissionView
                  summary={summary}
                  routesCount={routes.length}
                  teammatesCount={teammates.length}
                  ownerProfile={ownerProfile}
                  onStartRide={() => handleStartRide()}
                  onOpenTeamHub={() => setActiveTab('team')}
                  onOpenArchitecture={() => setShowArchitectureModal(true)}
                />
              )}
            </>
          )}
        </main>

        {/* Quiet Footer */}
        <footer className="hidden md:block border-t border-slate-200 bg-white mt-12">
          <div className="mx-auto max-w-7xl px-6 lg:px-8 py-5 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
            <span>
              {ownerProfile?.ownerName ?? 'Weekend Pulse'} · {ownerProfile?.groupName ?? 'Weekend Team Sports & Health Social'}
            </span>
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('mission');
                  window.scrollTo({top: 0, behavior: 'smooth'});
                }}
                className="hover:text-slate-900 underline"
              >
                Our Mission
              </button>
              <button
                type="button"
                onClick={() => setShowArchitectureModal(true)}
                className="hover:text-slate-900 underline"
              >
                Architecture &amp; Fork Guide
              </button>
              {ownerProfile?.githubRepoUrl ? (
                <a
                  href={ownerProfile.githubRepoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-slate-900 underline inline-flex items-center gap-1"
                >
                  GitHub Repo
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowArchitectureModal(true)}
                  className="hover:text-slate-900 underline"
                >
                  Link GitHub Repo
                </button>
              )}
              <span>
                Offline PWA · {teammates.length + 1} Team {teammates.length === 0 ? 'App' : 'Apps'}
              </span>
            </div>
          </div>
        </footer>

        {/* Mobile Thumb-Zone Bottom Tab Bar */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe"
        >
          <div className="grid grid-cols-6 h-16 items-center">
            {(
              [
                {id: 'dashboard', label: 'Club', icon: Activity},
                {id: 'live', label: 'Track', icon: Compass},
                {id: 'events', label: 'Trips', icon: Calendar},
                {id: 'coach', label: 'Coach', icon: Sparkles},
                {id: 'leaderboard', label: 'Leaders', icon: Trophy},
                {id: 'team', label: 'Team', icon: Users},
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex flex-col items-center justify-center h-full min-h-[44px] ${
                    isActive ? 'text-amber-700' : 'text-slate-500'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="mt-1 text-[11px] font-medium tracking-tight">
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Event Detail & Video Studio Modal */}
        {selectedEvent && (
          <EventDetailModal
            event={selectedEvent}
            ownerProfile={ownerProfile}
            isOwner={ownerAuth.authenticated}
            onClose={() => setSelectedEvent(null)}
            onEventUpdated={handleEventUpdated}
            onEventDeleted={handleEventDeleted}
            onShareEvent={handleShareEvent}
            onRequireOwnerAuth={() => setShowOwnerModal(true)}
            onOutboxChanged={() => void refreshOutboxCount()}
          />
        )}

        {/* Owner Passcode Claim / Unlock Modal */}
        {showOwnerModal && (
          <OwnerAuthModal
            status={ownerAuth}
            onClose={() => setShowOwnerModal(false)}
            onAuthenticated={(next) => {
              setOwnerAuth(next);
              if (pendingSyncCount > 0 && navigator.onLine) {
                void handleSyncOutbox();
              } else {
                setShareToast('Owner editing unlocked for this browser session.');
                window.setTimeout(() => setShareToast(null), 2800);
              }
            }}
          />
        )}

        {/* Architecture & GitHub Fork Guide Modal */}
        {showArchitectureModal && (
          <ArchitectureModal
            ownerProfile={ownerProfile}
            onClose={() => setShowArchitectureModal(false)}
            onOpenTeamSettings={() => setActiveTab('team')}
          />
        )}

        {/* Meetup QR Share Modal */}
        {qrModalData && (
          <ShareQrModal
            title={qrModalData.title}
            subtitle={qrModalData.subtitle}
            url={qrModalData.url}
            onClose={() => setQrModalData(null)}
          />
        )}

        {/* Toast */}
        {shareToast && (
          <div className="fixed top-20 right-4 z-50 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-lg">
            {shareToast}
          </div>
        )}

        <OfflineIndicator
          pendingSyncCount={pendingSyncCount}
          isSyncing={isSyncingOutbox}
          onSyncNow={() => void handleSyncOutbox()}
        />
      </div>
    </APIProvider>
  );
}
