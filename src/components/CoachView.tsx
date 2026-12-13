import {
  Activity,
  ArrowRight,
  Compass,
  HeartPulse,
  MessageSquare,
  Play,
  Send,
  Sparkles,
  Timer,
} from 'lucide-react';
import {useMemo, useState} from 'react';
import type {
  ActivityType,
  AiCoachChatMessage,
  AiWeekendPlan,
  CoachPlanGoal,
  CyclingRoute,
  RideEvent,
} from '../types/cycling';

interface CoachViewProps {
  events: RideEvent[];
  routes: CyclingRoute[];
  onStartRoute: (routeId?: string, activity?: ActivityType) => void;
  onOpenEvent: (event: RideEvent) => void;
}

const GOALS: CoachPlanGoal[] = [
  'Cardio Endurance',
  'Active Recovery & Stress Reset',
  'Climbing & Strength',
  'Social Crew Fun',
];

const SPORT_OPTIONS: Array<'Any' | ActivityType> = [
  'Any',
  'Cycling',
  'Hiking',
  'Running',
  'Golf',
  'Boating',
  'Skiing',
  'Driving',
  'Other Sport',
];

const QUICK_PROMPTS = [
  'How should I pace my next ride given my recent heart rate?',
  'Which Bay Area route is best for a Sunday stress reset?',
  'What do my recent blood pressure and wellness check-ins suggest?',
];

export function CoachView({
  events,
  routes,
  onStartRoute,
  onOpenEvent,
}: CoachViewProps) {
  const [goal, setGoal] = useState<CoachPlanGoal>('Cardio Endurance');
  const [preferredSport, setPreferredSport] = useState<'Any' | ActivityType>('Any');
  const [availableTimeMin, setAvailableTimeMin] = useState<number>(120);
  const [currentFeeling, setCurrentFeeling] = useState('');

  const [plan, setPlan] = useState<AiWeekendPlan | null>(null);
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  const [chatHistory, setChatHistory] = useState<AiCoachChatMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [askingCoach, setAskingCoach] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const baseline = useMemo(() => {
    const completed = events.filter((e) => e.status === 'completed');
    const hrEvents = completed.filter(
      (e) => typeof e.avgHeartRateBpm === 'number' && e.avgHeartRateBpm > 0
    );
    const bpEvents = completed.filter(
      (e) =>
        typeof e.avgSystolicMmHg === 'number' &&
        typeof e.avgDiastolicMmHg === 'number'
    );
    const wellnessEvents = completed.filter((e) => e.wellnessCheckIn);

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
    const avgReset =
      wellnessEvents.length > 0
        ? (
            wellnessEvents.reduce(
              (acc, e) => acc + (e.wellnessCheckIn?.stressReset ?? 0),
              0
            ) / wellnessEvents.length
          ).toFixed(1)
        : null;
    const avgReadiness =
      wellnessEvents.length > 0
        ? (
            wellnessEvents.reduce(
              (acc, e) => acc + (e.wellnessCheckIn?.mondayReadiness ?? 0),
              0
            ) / wellnessEvents.length
          ).toFixed(1)
        : null;

    return {
      completedCount: completed.length,
      recentSessions: completed.slice(0, 4),
      avgHr,
      avgSys,
      avgDia,
      avgReset,
      avgReadiness,
    };
  }, [events]);

  const recommendedRoute = useMemo(() => {
    if (!plan?.recommendedRouteId) return undefined;
    return routes.find((r) => r.id === plan.recommendedRouteId);
  }, [plan, routes]);

  const handleGeneratePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoadingPlan(true);
    setPlanError(null);
    try {
      const res = await fetch('/api/coach/plan', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          goal,
          preferredSport,
          availableTimeMin,
          currentFeeling,
        }),
      });
      const data = (await res.json()) as AiWeekendPlan & {error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to generate AI Weekend Plan.');
      }
      setPlan(data);
    } catch (err) {
      setPlanError(
        err instanceof Error ? err.message : 'Unable to reach AI Pulse Coach.'
      );
    } finally {
      setLoadingPlan(false);
    }
  };

  const submitQuestion = async (rawQuestion: string) => {
    const trimmed = rawQuestion.trim();
    if (!trimmed || askingCoach) return;
    setChatError(null);
    const nextHistory: AiCoachChatMessage[] = [
      ...chatHistory,
      {role: 'user', text: trimmed},
    ];
    setChatHistory(nextHistory);
    setQuestion('');
    setAskingCoach(true);
    try {
      const res = await fetch('/api/coach/ask', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          question: trimmed,
          history: chatHistory,
        }),
      });
      const data = (await res.json()) as {answer?: string; error?: string};
      if (!res.ok) {
        throw new Error(data.error ?? 'Failed to get coach response.');
      }
      setChatHistory([
        ...nextHistory,
        {role: 'assistant', text: data.answer ?? ''},
      ]);
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : 'AI Pulse Coach could not answer right now.'
      );
    } finally {
      setAskingCoach(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="rounded-2xl border border-slate-200 bg-slate-900 p-6 sm:p-8 text-white">
        <div className="max-w-3xl">
          <p className="text-xs font-medium text-amber-400 inline-flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5" />
            AI Pulse Coach · Personalized Telemetry &amp; Route Intelligence
          </p>
          <h1 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight [text-wrap:balance]">
            Plan Your Weekend Recharge Around Real Telemetry
          </h1>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Grounds route recommendations, target heart-rate pacing, and recovery steps in your recent club sessions, elevation climbs, blood-pressure check-ins, and Monday readiness logs.
          </p>
        </div>

        {/* Baseline Strip */}
        <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <p className="text-[11px] text-slate-400">Logged Sessions</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-white">
              {baseline.completedCount}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <p className="text-[11px] text-slate-400">Avg Session HR</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-rose-400">
              {baseline.avgHr ? `${baseline.avgHr} bpm` : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <p className="text-[11px] text-slate-400">Avg Blood Pressure</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-white">
              {baseline.avgSys && baseline.avgDia
                ? `${baseline.avgSys}/${baseline.avgDia}`
                : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <p className="text-[11px] text-slate-400">Stress Reset / Ready</p>
            <p className="mt-1 text-xl font-bold font-mono tabular-nums text-emerald-400">
              {baseline.avgReset && baseline.avgReadiness
                ? `${baseline.avgReset} · ${baseline.avgReadiness}/5`
                : '—'}
            </p>
          </div>
        </div>
      </section>

      {/* Main Two-Column Coach Studio */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Weekend Plan Generator */}
        <div className="lg:col-span-7 space-y-6">
          <form
            onSubmit={(e) => void handleGeneratePlan(e)}
            className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Weekend Session Planner
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Matches your time window and recovery state to one of {routes.length} Bay Area routes.
                </p>
              </div>
              <Compass className="w-5 h-5 text-amber-600 shrink-0" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Weekend Goal
                </label>
                <select
                  value={goal}
                  onChange={(e) => setGoal(e.target.value as CoachPlanGoal)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                >
                  {GOALS.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Preferred Sport
                </label>
                <select
                  value={preferredSport}
                  onChange={(e) =>
                    setPreferredSport(e.target.value as 'Any' | ActivityType)
                  }
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900"
                >
                  {SPORT_OPTIONS.map((sp) => (
                    <option key={sp} value={sp}>
                      {sp === 'Any' ? 'Any Outdoor Sport' : sp}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Available Time Window
                </label>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    {label: '45m', min: 45},
                    {label: '90m', min: 90},
                    {label: '2h', min: 120},
                    {label: '3.5h', min: 210},
                  ].map((opt) => (
                    <button
                      key={opt.min}
                      type="button"
                      onClick={() => setAvailableTimeMin(opt.min)}
                      className={`min-h-[40px] rounded-lg border text-xs font-semibold transition-colors ${
                        availableTimeMin === opt.min
                          ? 'border-amber-600 bg-amber-50 text-amber-900'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  How are your legs &amp; energy today?
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={currentFeeling}
                  onChange={(e) => setCurrentFeeling(e.target.value)}
                  placeholder="e.g. Busy week, tight shoulders, want fresh coastal air"
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs text-slate-900"
                />
              </div>
            </div>

            {planError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
                {planError}
              </div>
            )}

            <button
              type="submit"
              disabled={loadingPlan}
              className="w-full sm:w-auto min-h-[44px] rounded-xl bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-500 disabled:opacity-60 inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              {loadingPlan ? 'Analyzing Telemetry & Routes...' : 'Generate Weekend Plan'}
            </button>
          </form>

          {/* Generated Plan Output */}
          {plan && (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <p className="text-xs font-semibold text-amber-700">
                    Weekend Pulse Readiness
                  </p>
                  <h3 className="mt-0.5 text-xl font-bold text-slate-900">
                    {plan.readinessLabel}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed max-w-xl">
                    {plan.pulseSummary}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-center shrink-0">
                  <p className="text-[11px] font-medium text-emerald-700">Score</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-emerald-800">
                    {plan.readinessScore}
                  </p>
                </div>
              </div>

              {/* Recommended Route Card */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold text-slate-500">
                      Recommended Route · {plan.recommendedActivity}
                    </p>
                    <h4 className="mt-0.5 text-base font-bold text-slate-900">
                      {recommendedRoute?.name ?? plan.recommendedRouteName}
                    </h4>
                    {recommendedRoute && (
                      <p className="mt-1 text-xs font-mono text-slate-600 tabular-nums">
                        {recommendedRoute.distanceMi} mi · +
                        {recommendedRoute.elevationGainFt.toLocaleString()} ft ·{' '}
                        {recommendedRoute.estimatedDurationMin} min ·{' '}
                        {recommendedRoute.region}
                      </p>
                    )}
                  </div>
                  {recommendedRoute && (
                    <button
                      type="button"
                      onClick={() =>
                        onStartRoute(
                          recommendedRoute.id,
                          recommendedRoute.activityType ?? 'Cycling'
                        )
                      }
                      className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      Start This Session
                    </button>
                  )}
                </div>
                <p className="text-xs text-slate-700 leading-relaxed">
                  {plan.whyThisRoute}
                </p>
              </div>

              {/* Pacing & Biometrics */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5">
                    <Timer className="w-4 h-4 text-amber-600" />
                    Target Pacing &amp; Fueling
                  </p>
                  <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                    {plan.targetPacing}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 p-4">
                  <p className="text-xs font-semibold text-slate-900 inline-flex items-center gap-1.5">
                    <HeartPulse className="w-4 h-4 text-rose-600" />
                    Cardiovascular &amp; Stress Tip
                  </p>
                  <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                    {plan.biometricTip}
                  </p>
                </div>
              </div>

              {/* 3-Step Weekend Schedule */}
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2.5">
                  Weekend Action Plan
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {plan.weekendSchedule.map((step, idx) => (
                    <div
                      key={`${step.phase}-${idx}`}
                      className="rounded-xl border border-slate-200 bg-white p-3.5"
                    >
                      <p className="text-[11px] font-mono font-semibold text-amber-700">
                        {step.phase}
                      </p>
                      <p className="mt-1 text-xs font-bold text-slate-900">
                        {step.title}
                      </p>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        {step.detail}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Recent Sessions Quick Debrief Launcher */}
          {baseline.recentSessions.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-2">
                <Activity className="w-4 h-4 text-amber-600" />
                Open a Recent Session for AI Debrief
              </h3>
              <div className="mt-3 divide-y divide-slate-100">
                {baseline.recentSessions.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onOpenEvent(ev)}
                    className="w-full py-2.5 text-left flex items-center justify-between gap-3 hover:bg-slate-50 rounded-lg px-2 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {ev.routeName}
                      </p>
                      <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {ev.date} · {ev.activityType ?? 'Cycling'} · {ev.distanceMi} mi
                        {ev.avgHeartRateBpm ? ` · ${ev.avgHeartRateBpm} bpm` : ''}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-amber-700 inline-flex items-center gap-1 shrink-0">
                      {ev.aiDebrief ? 'View Debrief' : 'Analyze'}
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right: Conversational Ask Coach */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden">
          <div className="p-5 border-b border-slate-200">
            <h2 className="text-base font-bold text-slate-900 inline-flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-amber-600" />
              Ask Pulse Coach
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Ask about pacing zones, elevation prep, recovery, or choosing between Bay Area routes.
            </p>
          </div>

          <div className="p-5 space-y-4 flex-1 min-h-[320px] max-h-[520px] overflow-y-auto bg-slate-50/60">
            {chatHistory.length === 0 ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Try a question grounded in your club routes and wearable history:
                </p>
                <div className="space-y-2">
                  {QUICK_PROMPTS.map((qp) => (
                    <button
                      key={qp}
                      type="button"
                      onClick={() => void submitQuestion(qp)}
                      className="w-full text-left rounded-xl border border-slate-200 bg-white p-3 text-xs font-medium text-slate-700 hover:border-amber-400 hover:text-slate-900 transition-colors"
                    >
                      {qp}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chatHistory.map((msg, idx) => (
                <div
                  key={idx}
                  className={`flex ${
                    msg.role === 'user' ? 'justify-end' : 'justify-start'
                  }`}
                >
                  <div
                    className={`max-w-[88%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap ${
                      msg.role === 'user'
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-800'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              ))
            )}

            {askingCoach && (
              <div className="flex justify-start">
                <div className="rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
                  Coach is reviewing your telemetry...
                </div>
              </div>
            )}

            {chatError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {chatError}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submitQuestion(question);
            }}
            className="p-4 border-t border-slate-200 bg-white flex items-center gap-2"
          >
            <input
              type="text"
              maxLength={600}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about HR zones, recovery, or routes..."
              className="flex-1 min-h-[42px] rounded-xl border border-slate-300 px-3 text-xs text-slate-900"
            />
            <button
              type="submit"
              disabled={askingCoach || !question.trim()}
              aria-label="Send coaching question"
              className="min-h-[42px] min-w-[42px] rounded-xl bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50 inline-flex items-center justify-center transition-colors"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
