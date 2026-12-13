import {
  ArrowDown,
  Check,
  Compass,
  Copy,
  Database,
  ExternalLink,
  GitFork,
  HeartPulse,
  ShieldCheck,
  Smartphone,
  Video,
  X,
} from 'lucide-react';
import {useState} from 'react';
import type {OwnerProfile} from '../types/cycling';

interface ArchitectureModalProps {
  ownerProfile: OwnerProfile | null;
  onClose: () => void;
  onOpenTeamSettings: () => void;
}

const WEEKLY_ROUTE_PROMPT = `Add a new multi-sport Bay Area route to my Weekend Pulse app:
- Sport / Activity: [Cycling / Hiking / Golf / Driving / Boating / Skiing / Running / Other Sport]
- Route Name: [e.g., Woodside Bakery to Skyline & Kings Mountain Loop]
- Region: [Marin / Peninsula / East Bay / San Francisco / South Bay]
- Meetup Spot: [e.g., Robert's Market, Woodside, CA]
- Route Stops: [Start location -> Climb / Scenic waypoint -> Finish]
- Target Trip: [~25-30 miles or trail distance]

Compute real path geometry and elevation samples using Google Maps Routes (BICYCLING / WALKING / DRIVING) & Elevation (never guess coordinates), save the route in server/seedData.ts and data/routes/, and make it available in the Dashboard flashcards and Live Track selector.`;

const CLONE_ROUTE_PROMPT = `Clone a route from my teammate's Weekend Pulse website onto my personal site:
- Teammate Website URL (or shared ?route= link): [PASTE TEAMMATE URL HERE]
- Route Name to Clone: [ROUTE NAME]

Fetch their public /api/routes JSON, copy that route's sport activityType, path, waypoints, distance, and elevation profile into my data/routes/ folder (and server/seedData.ts), and keep all my existing trips, biometrics, owner passcode, and teammate links intact.`;

export function ArchitectureModal({
  ownerProfile,
  onClose,
  onOpenTeamSettings,
}: ArchitectureModalProps) {
  const [copiedKey, setCopiedKey] = useState<'weekly' | 'clone' | null>(null);

  const githubUrl = ownerProfile?.githubRepoUrl?.trim() || '';

  const copyPrompt = async (key: 'weekly' | 'clone', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2200);
    } catch {
      // Ignore clipboard error
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-3 sm:p-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="arch-doc-title"
    >
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-slate-200 bg-white/95 backdrop-blur-sm px-6 py-4">
          <div>
            <h2
              id="arch-doc-title"
              className="text-xl font-bold text-slate-900"
            >
              Architecture &amp; Fork Guide
            </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Weekend social sports + health balance node · GitHub to AI Studio · $0/weekend budget
              </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
            aria-label="Close architecture document"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-8 text-sm text-slate-700 leading-relaxed">
          {/* 01. GitHub Repository Link */}
          <section className="space-y-3">
            <h3 className="text-base font-bold text-slate-900">
              01. GitHub Repository &amp; First-Time Fork
            </h3>
            <p className="text-xs sm:text-sm text-slate-600">
              Every crew member runs their own weekend social sports website and iPhone Home Screen app, linked together in Team Hub to stay healthy, joyful, and ready for the week ahead.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {githubUrl ? (
                <a
                  href={githubUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[42px] rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 inline-flex items-center gap-2"
                >
                  <GitFork className="w-4 h-4 text-amber-400" />
                  Open GitHub Repository
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenTeamSettings();
                  }}
                  className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-2"
                >
                  <GitFork className="w-4 h-4 text-amber-600" />
                  Set GitHub Repo URL in Team Hub
                </button>
              )}

              <a
                href="https://aistudio.google.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
              >
                Google AI Studio
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>

            <ol className="space-y-1.5 text-xs sm:text-sm text-slate-700 pt-2 pl-4 list-decimal">
              <li>
                <strong>Fork on GitHub:</strong> Click <strong>Fork</strong> on the repository to make your own copy.
              </li>
              <li>
                <strong>Load in Google AI Studio (1st Time Only):</strong> Open Google AI Studio → <strong>Build</strong> → <strong>Import from GitHub</strong> and pick your fork.
              </li>
              <li>
                <strong>Claim Owner Lock:</strong> Tap <strong>Claim Owner</strong> on your live URL so visitors stay read-only and only you can edit.
              </li>
              <li>
                <strong>Install on iPhone:</strong> Open your URL in Safari → <strong>Share → Add to Home Screen</strong>.
              </li>
            </ol>
          </section>

          <hr className="border-slate-200" />

          {/* 02. System Architecture Visual Flow */}
          <section className="space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                02. How Weekend Pulse Works (On-Device + Personal JSON Node)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All GPS, maps, wearable sensors, and video rendering run on your phone—keeping your personal server lightweight and free.
              </p>
            </div>

            <div className="space-y-3">
              {/* Layer 1: Browser / iPhone PWA */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-amber-600 shrink-0" />
                    <span className="text-xs sm:text-sm font-bold text-slate-900">
                      1. Your Phone or Browser (iPhone PWA + Offline IndexedDB)
                    </span>
                  </div>
                  <span className="text-[11px] font-medium text-slate-500">
                    React · Workbox · Local Cache
                  </span>
                </div>

                <div className="divide-y divide-slate-200 text-xs">
                  <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <div className="sm:col-span-4 font-semibold text-slate-900 flex items-center gap-1.5">
                      <Compass className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>8 Weekend Sport Modes</span>
                    </div>
                    <p className="sm:col-span-8 text-slate-600">
                      Cycling, Hiking, Golf, Driving, Boating, Skiing, Running, and Other Sport with tailored Google Maps routing (<span className="font-mono">BICYCLING</span> / <span className="font-mono">WALKING</span> / <span className="font-mono">DRIVING</span>) and Elevation profiles.
                    </p>
                  </div>

                  <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <div className="sm:col-span-4 font-semibold text-slate-900 flex items-center gap-1.5">
                      <HeartPulse className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      <span>Wearable Heart &amp; BP</span>
                    </div>
                    <p className="sm:col-span-8 text-slate-600">
                      Streams live Bluetooth Heart Rate (<span className="font-mono">0x180D</span>), imports Apple Watch &amp; Garmin GPX <span className="font-mono">&lt;hr&gt;</span> traces, and logs GPS-stamped Blood Pressure check-ins.
                    </p>
                  </div>

                  <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <div className="sm:col-span-4 font-semibold text-slate-900 flex items-center gap-1.5">
                      <Smartphone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span>Offline GPS &amp; Outbox</span>
                    </div>
                    <p className="sm:col-span-8 text-slate-600">
                      Tracks native phone GPS with an offline trail map and automatically saves drafts in IndexedDB so zero data is lost in dead zones.
                    </p>
                  </div>

                  <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <div className="sm:col-span-4 font-semibold text-slate-900 flex items-center gap-1.5">
                      <Video className="w-3.5 h-3.5 text-red-600 shrink-0" />
                      <span>Video Recap &amp; YouTube</span>
                    </div>
                    <p className="sm:col-span-8 text-slate-600">
                      Renders <span className="font-mono">1280×720</span> animated flyover + elevation/heart-rate videos directly in the browser and uploads to your personal YouTube channel via OAuth.
                    </p>
                  </div>
                </div>
              </div>

              {/* Security & Sync Connector */}
              <div className="flex flex-wrap items-center justify-center gap-2 py-1 text-xs text-slate-600">
                <ArrowDown className="w-4 h-4 text-amber-600 shrink-0" />
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <span className="font-medium">
                  Visitors: Read-Only · Owner: Passcode Unlocked (scrypt + HMAC Bearer Token)
                </span>
              </div>

              {/* Layer 2: Personal Express + JSON Server */}
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-slate-700 shrink-0" />
                    <span className="text-xs sm:text-sm font-bold text-slate-900">
                      2. Your Personal Node Server (Express + Local JSON Files)
                    </span>
                  </div>
                  <span className="text-[11px] font-medium text-slate-500">
                    Zero Paid Database Required
                  </span>
                </div>

                <div className="divide-y divide-slate-200 text-xs">
                  <div className="px-4 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <span className="sm:col-span-4 font-mono font-semibold text-slate-800">
                      data/routes/*.json
                    </span>
                    <span className="sm:col-span-8 text-slate-600">
                      Saved multi-sport routes, waypoints, and 96-sample elevation profiles.
                    </span>
                  </div>
                  <div className="px-4 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <span className="sm:col-span-4 font-mono font-semibold text-slate-800">
                      data/events/*.json
                    </span>
                    <span className="sm:col-span-8 text-slate-600">
                      Completed weekend sessions with GPS trace, biometric samples, and YouTube links.
                    </span>
                  </div>
                  <div className="px-4 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <span className="sm:col-span-4 font-mono font-semibold text-slate-800">
                      data/riders.json
                    </span>
                    <span className="sm:col-span-8 text-slate-600">
                      100-member weekend crew directory and seasonal distance/climbing totals.
                    </span>
                  </div>
                  <div className="px-4 py-2.5 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-baseline">
                    <span className="sm:col-span-4 font-mono font-semibold text-slate-800">
                      GET /api/team/feed
                    </span>
                    <span className="sm:col-span-8 text-slate-600">
                      Public read-only feed synced across friends&apos; Weekend Pulse apps in Team Hub.
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <hr className="border-slate-200" />

          {/* 03. Weekly Google AI Studio Prompts */}
          <section className="space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                03. Weekend Prompts for Google AI Studio
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                After the first GitHub import, just reopen your project in Google AI Studio and paste either prompt below (or use the app&apos;s built-in Build Route tab).
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  Prompt A — Add a New Weekend Sport Route
                </span>
                <button
                  type="button"
                  onClick={() => void copyPrompt('weekly', WEEKLY_ROUTE_PROMPT)}
                  className="min-h-[32px] rounded-md border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  {copiedKey === 'weekly' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Prompt
                    </>
                  )}
                </button>
              </div>
              <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] font-mono text-slate-700 whitespace-pre-wrap">
                {WEEKLY_ROUTE_PROMPT}
              </pre>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  Prompt B — Clone Another Rider&apos;s Route to Your Site
                </span>
                <button
                  type="button"
                  onClick={() => void copyPrompt('clone', CLONE_ROUTE_PROMPT)}
                  className="min-h-[32px] rounded-md border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  {copiedKey === 'clone' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Prompt
                    </>
                  )}
                </button>
              </div>
              <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] font-mono text-slate-700 whitespace-pre-wrap">
                {CLONE_ROUTE_PROMPT}
              </pre>
            </div>
          </section>

          <hr className="border-slate-200" />

          {/* 04. API Cost & Free Caps */}
          <section className="space-y-3">
            <h3 className="text-base font-bold text-slate-900">
              04. API Cost Summary ($0 / Saturday Ride)
            </h3>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                    <th className="py-2.5 px-3">Service</th>
                    <th className="py-2.5 px-3">Free Cap</th>
                    <th className="py-2.5 px-3">Overage Rate</th>
                    <th className="py-2.5 px-3">Typical Usage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      Maps JS (Dynamic Maps)
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">10,000 / mo</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">$7.00 / 1k</td>
                    <td className="py-2.5 px-3 text-slate-600">~1–3 per ride ($0)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      Routes API (Essentials)
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">10,000 / mo</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">$5.00 / 1k</td>
                    <td className="py-2.5 px-3 text-slate-600">Owner new route only ($0)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      Elevation API (Pro)
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">5,000 / mo</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">$5.00 / 1k</td>
                    <td className="py-2.5 px-3 text-slate-600">Owner / fallback only ($0)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      YouTube Data API v3
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">10,000 units/day</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">$0</td>
                    <td className="py-2.5 px-3 text-slate-600">~1,600 units/upload ($0)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-medium text-slate-900">
                      GPS, Web Bluetooth HR, IndexedDB &amp; JSON
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">Unlimited</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">$0</td>
                    <td className="py-2.5 px-3 text-slate-600">All sensors &amp; storage on-device</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-slate-500">
              See{' '}
              <a
                href="https://mapsplatform.google.com/pricing/?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-slate-800"
              >
                Google Maps Platform Pricing
              </a>{' '}
              and{' '}
              <a
                href="https://developers.google.com/maps/billing-and-pricing/faq?utm_campaign=gmp_mcp_codeassist_v1_aistudio"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-slate-800"
              >
                Billing FAQ
              </a>
              .
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
