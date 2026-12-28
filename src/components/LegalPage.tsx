import {ArrowLeft, FileText, ShieldCheck} from 'lucide-react';

interface LegalPageProps {
  kind: 'privacy' | 'terms';
  onBack: () => void;
}

export function LegalPage({kind, onBack}: LegalPageProps) {
  const isPrivacy = kind === 'privacy';
  const lastUpdated = 'December 28, 2026';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 hover:text-slate-950"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Weekend Pulse
          </button>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500">
            {isPrivacy ? (
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
            ) : (
              <FileText className="w-4 h-4 text-amber-600" />
            )}
            {isPrivacy ? 'Privacy Policy' : 'Terms of Service'}
          </span>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-8">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 shadow-sm space-y-6 text-sm text-slate-700 leading-relaxed">
          <div className="space-y-1 border-b border-slate-100 pb-4">
            <h1 className="text-2xl font-extrabold text-slate-950">
              {isPrivacy ? 'Weekend Pulse Privacy Policy' : 'Weekend Pulse Terms of Service'}
            </h1>
            <p className="text-xs text-slate-500">Last updated: {lastUpdated}</p>
          </div>

          {isPrivacy ? (
            <>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">1. Local-First Data Storage</h2>
                <p>
                  Weekend Pulse is designed to run offline-first. Your recorded GPS tracks, trip
                  notes, photos, video clips, generated recap videos, gear records, and settings are
                  stored locally on your device in IndexedDB and browser storage. Weekend Pulse does
                  not operate a background user account database or sell your activity data.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">
                  2. Optional Device-to-Device Sync &amp; Live Rooms
                </h2>
                <p>
                  When you choose to transfer backups via QR code or pairing code, data is
                  end-to-end encrypted in your browser before passing temporarily through the relay
                  server and automatically expires after transfer or timeout. When you join a Live
                  Group Room, only the location and status updates you choose to share are relayed
                  to participants in that room.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">
                  3. Google Sign-In &amp; YouTube API Data
                </h2>
                <p>
                  Connecting Google / YouTube is strictly optional and only used when you choose to
                  upload a generated trip recap video directly to your own YouTube channel.
                  Weekend Pulse requests the following scopes:
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    <code className="text-xs bg-slate-100 px-1 rounded">youtube.upload</code> — to
                    upload your selected trip video, title, description, tags, and optional
                    thumbnail directly from your browser to your YouTube channel.
                  </li>
                  <li>
                    <code className="text-xs bg-slate-100 px-1 rounded">youtube.readonly</code> — to
                    confirm upload status and channel access when needed.
                  </li>
                </ul>
                <p>
                  Your Google OAuth access token is kept strictly in browser memory for the current
                  session (never written to localStorage, cookies, or our server). Signing out or
                  closing the tab clears it immediately. Weekend Pulse&apos;s use and transfer of
                  information received from Google APIs adheres to the Google API Services User Data
                  Policy, including the Limited Use requirements.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">
                  4. Optional Maps, Elevation &amp; Geocoding
                </h2>
                <p>
                  When online and enabled, map tiles, elevation lookups, and optional start/end
                  address lookups send only the coordinates needed to retrieve the requested map or
                  elevation data. You can turn off optional online elevation and address lookups in
                  Settings.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">5. Your Controls &amp; Deletion</h2>
                <p>
                  You can export your trips (GPX, FIT, TCX, CSV, ZIP), delete individual trips or
                  videos, clear all local browser data at any time, and revoke Weekend Pulse&apos;s
                  Google / YouTube access anytime from your Google Account permissions page.
                </p>
              </section>
            </>
          ) : (
            <>
              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">1. Use of the Service</h2>
                <p>
                  Weekend Pulse provides offline-first GPS activity tracking, route visualization,
                  media recap video generation, encrypted device-to-device backups, and optional
                  direct publishing to your YouTube channel.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">2. Safety Disclaimer</h2>
                <p>
                  GPS accuracy, offline maps, battery life, and live location sharing depend on
                  your device hardware and wireless coverage. Never rely solely on this app for
                  emergency navigation, avalanche/weather decisions, or safety-critical guidance.
                  Always follow local trail conditions and laws.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">
                  3. User Content &amp; YouTube Publishing
                </h2>
                <p>
                  You retain ownership of all GPS tracks, notes, photos, audio files, and generated
                  videos. When you upload a video to YouTube using your connected Google account,
                  you are responsible for ensuring you have rights to any custom music or media
                  included and for complying with YouTube&apos;s Terms of Service and Community
                  Guidelines.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">4. Local Backups</h2>
                <p>
                  Because activity data is stored locally on your device, clearing browser data or
                  losing a device can remove unsynced records. Export backups regularly using the
                  in-app Sync &amp; Backup tools.
                </p>
              </section>

              <section className="space-y-2">
                <h2 className="text-base font-bold text-slate-900">5. Warranty</h2>
                <p>
                  Weekend Pulse is provided &ldquo;as is&rdquo; without warranties of any kind.
                  Features and third-party integrations (such as Google Maps or YouTube APIs) may
                  change or become unavailable independently of this app.
                </p>
              </section>
            </>
          )}
        </article>
      </main>
    </div>
  );
}
