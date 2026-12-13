import {ArrowRight, BookOpen, Compass, GitFork, ShieldCheck} from 'lucide-react';
import type {ClubSummary, OwnerProfile} from '../types/cycling';

interface MissionViewProps {
  summary: ClubSummary | null;
  routesCount: number;
  teammatesCount: number;
  ownerProfile: OwnerProfile | null;
  onStartRide: () => void;
  onOpenTeamHub: () => void;
  onOpenArchitecture: () => void;
}

const MISSION_PILLARS = [
  {
    index: '01',
    title: 'Balance Busy Work Life With Personal Health',
    body: 'Modern work weeks push our bodies into desks and screens. Setting aside Saturday and Sunday mornings for outdoor team sports gives you an active reset so you walk into Monday healthier, clearer, and genuinely recharged.',
  },
  {
    index: '02',
    title: 'Be Healthier & Joyful Through Social Play',
    body: 'Movement sticks when it is joyful and shared. Whether spinning coastal hills, walking 18 holes of golf, hiking redwood ridges, kayaking the Bay, cruising canyon roads, or skiing together, friendly company turns workouts into memories you look forward to all week.',
  },
  {
    index: '03',
    title: 'Heart Rate & Blood Pressure Grounded in Nature',
    body: 'Track your Apple Watch, Garmin, or Bluetooth heart rate and systolic/diastolic blood pressure right alongside GPS trails and elevation climbs—seeing concrete cardiovascular recovery and endurance gains from every weekend out.',
  },
  {
    index: '04',
    title: 'Your Community, Your Data, $0/Month Forever',
    body: 'Every friend owns their personal site with open JSON and GPX logs, offline trail maps, wearable telemetry, and personal YouTube recaps—linked together in Team Hub with zero subscription lock-in.',
  },
] as const;

const MOVEMENT_MODES = [
  {
    sport: 'Cycling & Running',
    routing: 'Google Maps BICYCLING / WALKING + mile & climb audio cues',
    biometrics: 'Cardio endurance zones, hill-climb heart rate, and post-coffee blood pressure check-ins.',
  },
  {
    sport: 'Hiking, Golf & Skiing',
    routing: 'Trailhead, course & alpine GPS + Google WALKING / elevation profiles',
    biometrics: 'Fresh-air 4–6 mile walking rounds, elevation reset, steady HR, and group recovery check-ins.',
  },
  {
    sport: 'Driving & Boating',
    routing: 'Google Maps DRIVING scenic routes or freeform GPS wake tracking',
    biometrics: 'Low-impact weekend escapes, sunlight & nature decompression, and shared YouTube trip recaps.',
  },
] as const;

const PACE_TIERS = [
  {
    group: 'A-Peloton',
    speed: '18+ mph · Brisk challenge',
    focus: 'For crew members seeking a high-energy weekend push up Hawk Hill, Kings Mountain, or Diablo with summit regroups.',
  },
  {
    group: 'B-Tempo',
    speed: '15–17 mph · Steady recharge',
    focus: 'Our signature balanced pace across 25–30 mile loops or 6-mile hikes—great aerobic work paired with mid-morning coffee and conversation.',
  },
  {
    group: 'C-Social',
    speed: '12–14 mph · Joyful & conversational',
    focus: 'Strictly no-drop, welcoming pace focused on fresh air, laughs, scenic overlooks, and stress relief before Monday arrives.',
  },
] as const;

export function MissionView({
  summary,
  routesCount,
  teammatesCount,
  ownerProfile,
  onStartRide,
  onOpenTeamHub,
  onOpenArchitecture,
}: MissionViewProps) {
  return (
    <div className="space-y-10">
      {/* Editorial Mission Hero */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-10 space-y-5">
        <p className="text-xs font-semibold text-amber-700">
          Our Mission · {ownerProfile?.groupName ?? 'Weekend Team Sport Social'}
        </p>

        <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-slate-900 max-w-3xl [text-wrap:balance]">
          Be Healthier. Be Joyful. Recharge Via Weekend Team Sports.
        </h1>

        <p className="text-sm sm:text-base text-slate-600 max-w-2xl leading-relaxed">
          We exist to help busy working people restore balance between career demands and personal health. Every weekend, friends meet outdoors for cycling, hiking, golf, scenic drives, boating, skiing, or running—logging shared routes, elevation climbs, and wearable heart-rate &amp; blood-pressure health so we start each Monday energized.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={onStartRide}
            className="min-h-[44px] rounded-xl bg-slate-900 px-5 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-slate-800 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Compass className="w-4 h-4 text-amber-400" />
            Pick a Weekend Sport
          </button>

          <button
            type="button"
            onClick={onOpenTeamHub}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
          >
            <GitFork className="w-4 h-4 text-amber-600" />
            Team Hub &amp; Crew Links
          </button>

          <button
            type="button"
            onClick={onOpenArchitecture}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-slate-800 hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
          >
            <BookOpen className="w-4 h-4 text-slate-600" />
            Fork Guide &amp; Architecture
          </button>
        </div>
      </section>

      {/* Proof Strip Adjacent to Mission Claims */}
      <section
        aria-label="Community proof metrics"
        className="rounded-xl border border-slate-200 bg-white grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="p-5">
          <p className="text-xs text-slate-500">Weekend Recharge Modes</p>
          <p className="mt-1 text-2xl font-bold font-mono text-slate-900 tabular-nums">
            8 Sports
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Bike, hike, golf, drive, boat, ski, run</p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">Shared Escape Routes</p>
          <p className="mt-1 text-2xl font-bold font-mono text-slate-900 tabular-nums">
            {routesCount} Routes
          </p>
          <p className="mt-0.5 text-xs text-slate-500">JSON &amp; GPX with &lt;hr&gt; telemetry</p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">Weekend Social Crew</p>
          <p className="mt-1 text-2xl font-bold font-mono text-amber-700 tabular-nums">
            {summary?.totalRiders ?? 100} Members · {teammatesCount + 1} {teammatesCount === 0 ? 'Node' : 'Nodes'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">No-drop peer community</p>
        </div>
        <div className="p-5">
          <p className="text-xs text-slate-500">Membership Fee</p>
          <p className="mt-1 text-2xl font-bold font-mono text-emerald-700 tabular-nums">
            $0 / weekend
          </p>
          <p className="mt-0.5 text-xs text-slate-500">Open health &amp; offline GPS</p>
        </div>
      </section>

      {/* Four Mission Pillars */}
      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">
            Four Pillars of Work-Life Health &amp; Weekend Joy
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Designed so busy people trade weekend screen fatigue for fresh air, friendship, and measurable cardiovascular wellness.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {MISSION_PILLARS.map((pillar) => (
            <article
              key={pillar.index}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-2.5"
            >
              <h3 className="text-base font-bold text-slate-900">
                {pillar.index}. {pillar.title}
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                {pillar.body}
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* Multi-Sport & Wearable Biometric Integration */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-5">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Weekend Sports &amp; Personal Health Telemetry
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Every weekend outing links GPS, outdoor elevation, and your wearable heart rate &amp; blood pressure check-ins.
          </p>
        </div>

        <div className="divide-y divide-slate-200 border-t border-slate-200">
          {MOVEMENT_MODES.map((item) => (
            <div
              key={item.sport}
              className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-6 items-baseline"
            >
              <div className="md:col-span-4">
                <p className="text-sm font-bold text-slate-900">{item.sport}</p>
                <p className="text-xs font-mono text-amber-700">{item.routing}</p>
              </div>
              <p className="md:col-span-8 text-sm text-slate-600 leading-relaxed">
                {item.biometrics}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Weekend Social Culture & Pace Tiers */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              Weekend Social Culture &amp; Inclusive Pace Tiers
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zero ego, joyful movement, scenic coffee stops, and safe regroups so everyone finishes refreshed for the week ahead.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Health First · No Member Left Behind
          </span>
        </div>

        <div className="divide-y divide-slate-200 border-t border-slate-200">
          {PACE_TIERS.map((tier) => (
            <div
              key={tier.group}
              className="py-4 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-6 items-baseline"
            >
              <div className="md:col-span-4">
                <p className="text-sm font-bold text-slate-900">{tier.group}</p>
                <p className="text-xs font-mono text-amber-700 tabular-nums">
                  {tier.speed}
                </p>
              </div>
              <p className="md:col-span-8 text-sm text-slate-600 leading-relaxed">
                {tier.focus}
              </p>
            </div>
          ))}
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200">
          <p className="text-xs text-slate-500">
            Want to host a weekend sports social node for your coworkers, friends, or neighborhood?
          </p>
          <button
            type="button"
            onClick={onOpenArchitecture}
            className="text-xs font-semibold text-amber-700 hover:text-amber-800 inline-flex items-center gap-1 min-h-[36px]"
          >
            Read GitHub to AI Studio Guide
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>
    </div>
  );
}
