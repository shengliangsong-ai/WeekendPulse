import {KeyRound, Lock, ShieldCheck, X} from 'lucide-react';
import {useState} from 'react';
import {
  claimOwnerPasscode,
  loginOwnerPasscode,
} from '../services/ownerSession';
import type {OwnerAuthStatus} from '../types/cycling';

interface OwnerAuthModalProps {
  status: OwnerAuthStatus;
  onClose: () => void;
  onAuthenticated: (nextStatus: OwnerAuthStatus) => void;
}

export function OwnerAuthModal({
  status,
  onClose,
  onAuthenticated,
}: OwnerAuthModalProps) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isClaim = status.mode === 'unclaimed';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isClaim) {
      if (passcode.trim().length < 6) {
        setError('Please choose an owner passcode of at least 6 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const next = isClaim
        ? await claimOwnerPasscode(passcode)
        : await loginOwnerPasscode(passcode);
      onAuthenticated(next);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="owner-auth-title"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center shrink-0">
              {isClaim ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
            </div>
            <div>
              <h2
                id="owner-auth-title"
                className="text-lg font-bold text-slate-900"
              >
                {isClaim ? 'Claim Website Owner Passcode' : 'Unlock Owner Editing'}
              </h2>
              <p className="text-xs text-slate-500">
                {isClaim
                  ? 'First-run setup: lock this personal site so only you can update rides, routes, and team links.'
                  : 'Visitors can view rides & YouTube videos. Enter your owner passcode to save edits.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            {isClaim ? 'Create Owner Passcode (min 6 chars)' : 'Owner Passcode'}
          </label>
          <div className="relative">
            <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="password"
              required
              autoFocus
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              placeholder={isClaim ? 'Choose a private passcode' : 'Enter your owner passcode'}
              className="w-full min-h-[42px] rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>
        </div>

        {isClaim && (
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Confirm Owner Passcode
            </label>
            <input
              type="password"
              required
              value={confirmPasscode}
              onChange={(e) => setConfirmPasscode(e.target.value)}
              placeholder="Re-enter passcode"
              className="w-full min-h-[42px] rounded-lg border border-slate-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
            <p className="mt-1.5 text-[11px] text-slate-500">
              Tip: You can also set <code className="font-mono">OWNER_PASSCODE</code> in Secrets / environment variables at any time.
            </p>
          </div>
        )}

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Stay Read-Only
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="min-h-[42px] rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting
              ? 'Verifying...'
              : isClaim
                ? 'Set Owner Passcode & Unlock'
                : 'Unlock Owner Mode'}
          </button>
        </div>
      </form>
    </div>
  );
}
