import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';
import type {
  ActivityType,
  AiCoachChatMessage,
  AiSessionDebrief,
  AiWeekendPlan,
  CoachPlanGoal,
  CyclingRoute,
  OwnerProfile,
  RideEvent,
} from '../src/types/cycling.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets to use AI Pulse Coach.'
    ) as Error & {statusCode?: number};
    err.statusCode = 503;
    throw err;
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatGeminiError(err: unknown): {status: number; message: string} {
  if (err && typeof err === 'object' && 'statusCode' in err) {
    const status = Number((err as {statusCode?: number}).statusCode) || 500;
    const message =
      err instanceof Error ? err.message : 'AI Pulse Coach request failed.';
    return {status, message};
  }

  const rawMsg = err instanceof Error ? err.message : String(err);
  const lower = rawMsg.toLowerCase();
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied')) {
    return {
      status: 400,
      message:
        'Invalid or unauthorized Gemini API key. Please check GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429')) {
    return {
      status: 429,
      message:
        'AI Coach rate limit reached. Please wait a moment and try again.',
    };
  }
  return {
    status: 500,
    message: rawMsg || 'AI Pulse Coach encountered an upstream error.',
  };
}

function summarizeElevationPeak(event: RideEvent): string {
  if (!event.elevationProfile || event.elevationProfile.length === 0) {
    return 'No elevation profile samples recorded.';
  }
  const elevations = event.elevationProfile.map((s) => s.elevationFt);
  const minFt = Math.round(Math.min(...elevations));
  const maxFt = Math.round(Math.max(...elevations));
  const grades = event.elevationProfile
    .map((s) => s.gradePct)
    .filter((g): g is number => typeof g === 'number' && Number.isFinite(g));
  const maxGrade =
    grades.length > 0 ? Math.max(...grades).toFixed(1) : undefined;
  return `Min ${minFt} ft, Peak ${maxFt} ft${
    maxGrade ? `, Max Grade ${maxGrade}%` : ''
  }`;
}

export async function generateSessionDebrief(
  event: RideEvent
): Promise<AiSessionDebrief> {
  const ai = getGeminiClient();

  const sessionPayload = {
    title: event.title,
    activityType: event.activityType ?? 'Cycling',
    date: event.date,
    region: event.region,
    routeName: event.routeName,
    distanceMi: event.distanceMi,
    elevationGainFt: event.elevationGainFt,
    durationMin: event.durationMin,
    avgSpeedMph: event.avgSpeedMph,
    riderCount: event.riderCount,
    elevationSummary: summarizeElevationPeak(event),
    avgHeartRateBpm: event.avgHeartRateBpm ?? null,
    maxHeartRateBpm: event.maxHeartRateBpm ?? null,
    avgBloodPressureMmHg:
      event.avgSystolicMmHg && event.avgDiastolicMmHg
        ? `${event.avgSystolicMmHg}/${event.avgDiastolicMmHg}`
        : null,
    wellnessCheckIn: event.wellnessCheckIn ?? null,
    notes: event.notes,
  };

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Analyze this weekend outdoor club session and return a concise, encouraging, practical coaching debrief:\n${JSON.stringify(
      sessionPayload,
      null,
      2
    )}`,
    config: {
      systemInstruction:
        'You are Weekend Pulse AI Coach, a friendly, evidence-informed outdoor endurance and wellness coach for a Bay Area multi-sport club (cycling, hiking, golf, running, boating, skiing, scenic driving). Keep each field concise (1-3 sentences), practical, and grounded strictly in the provided telemetry. Avoid medical diagnosis; frame blood pressure and heart rate observations as wellness/recovery awareness.',
      thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          headline: {
            type: Type.STRING,
            description: 'A short 6-12 word motivating headline summarizing the session.',
          },
          targetHrZone: {
            type: Type.STRING,
            description: 'Short label like "Zone 2-3 Aerobic Base (134-152 bpm)" or "Low-Impact Active Recovery".',
          },
          effortZoneAssessment: {
            type: Type.STRING,
            description: '2-3 sentences evaluating pace, distance, elevation, and heart-rate effort.',
          },
          biometricNotes: {
            type: Type.STRING,
            description: '1-2 sentences interpreting HR, BP check-in, and stress-reset/joy scores together.',
          },
          recoveryGuidance: {
            type: Type.STRING,
            description: '2 actionable sentences on hydration, nutrition, sleep, or mobility recovery.',
          },
          nextWeekendSuggestion: {
            type: Type.STRING,
            description: '1-2 concrete sentences suggesting how to progress or balance next weekend.',
          },
        },
        required: [
          'headline',
          'targetHrZone',
          'effortZoneAssessment',
          'biometricNotes',
          'recoveryGuidance',
          'nextWeekendSuggestion',
        ],
      },
    },
  });

  const raw = (response.text ?? '{}').trim();
  const parsed = JSON.parse(raw) as Omit<AiSessionDebrief, 'generatedAt'>;

  return {
    headline: parsed.headline || `${event.routeName} Weekend Debrief`,
    targetHrZone: parsed.targetHrZone || 'Balanced Aerobic Effort',
    effortZoneAssessment:
      parsed.effortZoneAssessment || 'Solid weekend outdoor session completed.',
    biometricNotes:
      parsed.biometricNotes ||
      'Connect a Bluetooth HR strap or log a BP check-in for deeper cardiovascular insights.',
    recoveryGuidance:
      parsed.recoveryGuidance ||
      'Rehydrate with electrolytes and take 10 minutes of light mobility work.',
    nextWeekendSuggestion:
      parsed.nextWeekendSuggestion ||
      'Mix in a steady social loop next Saturday to build consistency.',
    generatedAt: new Date().toISOString(),
  };
}

export async function generateWeekendCoachPlan(params: {
  goal: CoachPlanGoal;
  preferredSport: 'Any' | ActivityType;
  availableTimeMin: number;
  currentFeeling: string;
  events: RideEvent[];
  routes: CyclingRoute[];
  ownerProfile: OwnerProfile | null;
}): Promise<AiWeekendPlan> {
  const ai = getGeminiClient();

  const recentEvents = params.events
    .filter((e) => e.status === 'completed')
    .slice(0, 8)
    .map((e) => ({
      title: e.title,
      activityType: e.activityType ?? 'Cycling',
      date: e.date,
      distanceMi: e.distanceMi,
      elevationGainFt: e.elevationGainFt,
      durationMin: e.durationMin,
      avgHeartRateBpm: e.avgHeartRateBpm ?? null,
      maxHeartRateBpm: e.maxHeartRateBpm ?? null,
      bp:
        e.avgSystolicMmHg && e.avgDiastolicMmHg
          ? `${e.avgSystolicMmHg}/${e.avgDiastolicMmHg}`
          : null,
      wellnessCheckIn: e.wellnessCheckIn ?? null,
    }));

  const routeCatalog = params.routes.slice(0, 24).map((r) => ({
    id: r.id,
    name: r.name,
    activityType: r.activityType ?? 'Cycling',
    region: r.region,
    distanceMi: r.distanceMi,
    elevationGainFt: r.elevationGainFt,
    estimatedDurationMin: r.estimatedDurationMin,
    difficulty: r.difficulty,
    meetupSpot: r.meetupSpot,
  }));

  const contextPayload = {
    riderProfile: params.ownerProfile
      ? {
          name: params.ownerProfile.ownerName,
          city: params.ownerProfile.city,
          paceGroup: params.ownerProfile.paceGroup,
          gear: params.ownerProfile.bike,
        }
      : null,
    preferences: {
      goal: params.goal,
      preferredSport: params.preferredSport,
      availableTimeMin: params.availableTimeMin,
      currentFeeling: params.currentFeeling || 'Ready for a balanced weekend recharge',
    },
    recentCompletedSessions: recentEvents,
    availableClubRoutes: routeCatalog,
  };

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Build a tailored Weekend Pulse coaching & route plan using this club history and route catalog:\n${JSON.stringify(
      contextPayload,
      null,
      2
    )}`,
    config: {
      systemInstruction:
        'You are Weekend Pulse AI Coach. Select the single best matching route from `availableClubRoutes` (prefer `preferredSport` if not "Any", and respect `availableTimeMin` and `goal`). You MUST set `recommendedRouteId` to an exact `id` from `availableClubRoutes`. Keep advice concise, supportive, and grounded in the telemetry. Never provide medical diagnoses.',
      thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          pulseSummary: {
            type: Type.STRING,
            description: '2 sentences summarizing recent biometric, workload, and stress-reset trends.',
          },
          readinessScore: {
            type: Type.INTEGER,
            description: 'Weekend readiness score from 1 to 100 based on recent sessions and current feeling.',
          },
          readinessLabel: {
            type: Type.STRING,
            description: 'Short label like "Primed for Climb", "Steady Social Zone", or "Active Recovery".',
          },
          recommendedRouteId: {
            type: Type.STRING,
            description: 'Exact route id selected from availableClubRoutes.',
          },
          whyThisRoute: {
            type: Type.STRING,
            description: '2 sentences explaining why this specific route fits the goal, time budget, and telemetry.',
          },
          targetPacing: {
            type: Type.STRING,
            description: 'Specific target heart-rate zone, effort pacing, and hydration cue.',
          },
          biometricTip: {
            type: Type.STRING,
            description: '1-2 sentences on balancing HR, BP, and work-week stress recovery.',
          },
          weekendSchedule: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                phase: {
                  type: Type.STRING,
                  description: 'e.g. "Friday Evening", "Saturday Session", "Sunday Reset"',
                },
                title: {
                  type: Type.STRING,
                  description: 'Short 3-6 word action title.',
                },
                detail: {
                  type: Type.STRING,
                  description: '1-2 concise sentences for this phase.',
                },
              },
              required: ['phase', 'title', 'detail'],
            },
          },
        },
        required: [
          'pulseSummary',
          'readinessScore',
          'readinessLabel',
          'recommendedRouteId',
          'whyThisRoute',
          'targetPacing',
          'biometricTip',
          'weekendSchedule',
        ],
      },
    },
  });

  const raw = (response.text ?? '{}').trim();
  const parsed = JSON.parse(raw) as {
    pulseSummary?: string;
    readinessScore?: number;
    readinessLabel?: string;
    recommendedRouteId?: string;
    whyThisRoute?: string;
    targetPacing?: string;
    biometricTip?: string;
    weekendSchedule?: Array<{phase: string; title: string; detail: string}>;
  };

  const matchedRoute =
    params.routes.find((r) => r.id === parsed.recommendedRouteId) ??
    params.routes.find(
      (r) =>
        params.preferredSport !== 'Any' &&
        (r.activityType ?? 'Cycling') === params.preferredSport
    ) ??
    params.routes[0];

  const clampedScore = Math.max(
    1,
    Math.min(100, Math.round(Number(parsed.readinessScore ?? 82)))
  );

  return {
    pulseSummary:
      parsed.pulseSummary ||
      'Your recent weekend sessions show consistent outdoor engagement and healthy recovery momentum.',
    readinessScore: clampedScore,
    readinessLabel: parsed.readinessLabel || 'Ready to Recharge',
    recommendedRouteId: matchedRoute?.id ?? '',
    recommendedRouteName: matchedRoute?.name ?? 'Bay Area Weekend Loop',
    recommendedActivity: matchedRoute?.activityType ?? 'Cycling',
    whyThisRoute:
      parsed.whyThisRoute ||
      'Matches your available weekend window while keeping effort rewarding and social.',
    targetPacing:
      parsed.targetPacing ||
      'Hold steady conversational Zone 2–3 effort on flats and control breathing on climbs.',
    biometricTip:
      parsed.biometricTip ||
      'Log pre- and post-session blood pressure alongside Bluetooth HR to track your Sunday stress reset.',
    weekendSchedule:
      Array.isArray(parsed.weekendSchedule) && parsed.weekendSchedule.length > 0
        ? parsed.weekendSchedule.slice(0, 4)
        : [
            {
              phase: 'Saturday Morning',
              title: 'Steady Social Start',
              detail: 'Warm up gently for the first 15 minutes and stay hydrated.',
            },
            {
              phase: 'Sunday Reset',
              title: 'Mobility & Easy Walk',
              detail: 'Keep legs loose with 20 minutes of light walking and stretching.',
            },
          ],
    generatedAt: new Date().toISOString(),
  };
}

export async function askPulseCoach(params: {
  question: string;
  history: AiCoachChatMessage[];
  events: RideEvent[];
  routes: CyclingRoute[];
  ownerProfile: OwnerProfile | null;
}): Promise<string> {
  const ai = getGeminiClient();

  const recentEvents = params.events
    .filter((e) => e.status === 'completed')
    .slice(0, 6)
    .map((e) => ({
      title: e.title,
      sport: e.activityType ?? 'Cycling',
      date: e.date,
      distanceMi: e.distanceMi,
      elevationGainFt: e.elevationGainFt,
      durationMin: e.durationMin,
      avgHr: e.avgHeartRateBpm ?? null,
      maxHr: e.maxHeartRateBpm ?? null,
      bp:
        e.avgSystolicMmHg && e.avgDiastolicMmHg
          ? `${e.avgSystolicMmHg}/${e.avgDiastolicMmHg}`
          : null,
      wellness: e.wellnessCheckIn ?? null,
    }));

  const routeSummaries = params.routes.slice(0, 15).map((r) => ({
    name: r.name,
    sport: r.activityType ?? 'Cycling',
    region: r.region,
    distanceMi: r.distanceMi,
    elevationGainFt: r.elevationGainFt,
    estimatedDurationMin: r.estimatedDurationMin,
    difficulty: r.difficulty,
  }));

  const conversationSnippet = params.history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Member' : 'Coach'}: ${m.text}`)
    .join('\n');

  const prompt = [
    'Club & Telemetry Context:',
    JSON.stringify(
      {
        owner: params.ownerProfile
          ? {
              name: params.ownerProfile.ownerName,
              city: params.ownerProfile.city,
              paceGroup: params.ownerProfile.paceGroup,
            }
          : null,
        recentSessions: recentEvents,
        savedRoutes: routeSummaries,
      },
      null,
      2
    ),
    conversationSnippet ? `\nRecent Conversation:\n${conversationSnippet}` : '',
    `\nMember Question: ${params.question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction:
        'You are Weekend Pulse AI Coach for a Bay Area multi-sport club. Answer concisely (under 140 words) with concrete, actionable guidance referencing the member’s real routes, distances, elevation, heart rate, blood pressure, and stress-reset scores when relevant. Use plain paragraphs or short bullet points. Never diagnose medical conditions; suggest consulting a clinician for persistent elevated BP or concerning symptoms.',
      thinkingConfig: {thinkingLevel: ThinkingLevel.LOW},
    },
  });

  return (
    response.text?.trim() ||
    'Keep your weekend pace conversational, hydrate early, and choose a route that leaves you energized for Monday.'
  );
}

export {formatGeminiError};
