import React, { useEffect, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { KeyRound, Lock, LogOut, ShieldAlert } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  AccessKeyDoc,
  formatCountdown,
  LiveStateDoc,
  RoundRecordDoc,
} from '../types';

const STORAGE_KEY = 'wingo_verified_member_key';

function getColorClass(colorText: string): string {
  if (colorText === 'Green') return 'text-emerald-400';
  if (colorText === 'Red') return 'text-red-400';
  if (colorText === 'Red+Violet') {
    return 'bg-gradient-to-r from-red-400 to-violet-400 bg-clip-text text-transparent';
  }
  if (colorText === 'Green+Violet') {
    return 'bg-gradient-to-r from-emerald-400 to-violet-400 bg-clip-text text-transparent';
  }
  return 'text-slate-200';
}

function normalizeKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '');
}

export const MemberPortal: React.FC = () => {
  const [keyInput, setKeyInput] = useState('');
  const [verifiedKey, setVerifiedKey] = useState<AccessKeyDoc | null>(null);
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [liveState, setLiveState] = useState<LiveStateDoc | null>(null);
  const [rounds, setRounds] = useState<RoundRecordDoc[]>([]);
  const [secondsLeft, setSecondsLeft] = useState<number>(60);

  // Hardened client-side inspection / copy protection for Member view
  useEffect(() => {
    const blockContext = (e: MouseEvent) => e.preventDefault();
    const blockKeys = (e: KeyboardEvent) => {
      const key = e.key.toUpperCase();
      if (
        e.key === 'F12' ||
        (e.ctrlKey && e.shiftKey && ['I', 'J', 'C', 'K'].includes(key)) ||
        (e.ctrlKey && ['U', 'S'].includes(key)) ||
        (e.metaKey && e.altKey && ['I', 'J', 'C', 'U'].includes(key))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener('contextmenu', blockContext);
    document.addEventListener('keydown', blockKeys, true);
    return () => {
      document.removeEventListener('contextmenu', blockContext);
      document.removeEventListener('keydown', blockKeys, true);
    };
  }, []);

  const validateKeyAgainstFirestore = async (
    rawKey: string
  ): Promise<{ ok: boolean; docData?: AccessKeyDoc; reason?: string }> => {
    const clean = normalizeKey(rawKey);
    if (clean.length < 8 || clean.length > 64) {
      return { ok: false, reason: 'Invalid key format.' };
    }

    try {
      const snap = await getDoc(doc(db, 'accessKeys', clean));
      if (!snap.exists()) {
        return {
          ok: false,
          reason: 'Invalid Key — Please request a valid key from Admin.',
        };
      }

      const data = snap.data() as AccessKeyDoc;
      if (!data.active) {
        return {
          ok: false,
          reason: 'This key has been revoked by the administrator.',
        };
      }
      if (data.expiresAtMs > 0 && data.expiresAtMs <= Date.now()) {
        return {
          ok: false,
          reason: 'This key has expired.',
        };
      }

      return { ok: true, docData: data };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `accessKeys/${clean}`);
    }
  };

  // Auto-check ?key=... URL parameter or saved session key on load
  useEffect(() => {
    const init = async () => {
      const params = new URLSearchParams(window.location.search);
      const urlKey = params.get('key');
      const savedKey = localStorage.getItem(STORAGE_KEY);
      const candidate = urlKey || savedKey;

      if (urlKey) {
        setKeyInput(normalizeKey(urlKey));
      }

      if (!candidate) {
        setChecking(false);
        return;
      }

      const res = await validateKeyAgainstFirestore(candidate);
      if (res.ok && res.docData) {
        localStorage.setItem(STORAGE_KEY, res.docData.keyCode);
        setVerifiedKey(res.docData);
        setErrorMsg(null);
      } else {
        localStorage.removeItem(STORAGE_KEY);
        if (urlKey) {
          setErrorMsg(res.reason || 'Invalid key.');
        }
      }
      setChecking(false);
    };

    void init();
  }, []);

  // Real-time key revocation + live feed listeners ONLY when unlocked
  useEffect(() => {
    if (!verifiedKey) return;

    const unsubKey = onSnapshot(
      doc(db, 'accessKeys', verifiedKey.keyCode),
      (snap) => {
        if (!snap.exists()) {
          localStorage.removeItem(STORAGE_KEY);
          setVerifiedKey(null);
          setErrorMsg('Access key was removed by administrator.');
          return;
        }
        const data = snap.data() as AccessKeyDoc;
        const expired = data.expiresAtMs > 0 && data.expiresAtMs <= Date.now();
        if (!data.active || expired) {
          localStorage.removeItem(STORAGE_KEY);
          setVerifiedKey(null);
          setErrorMsg(
            !data.active
              ? 'Access key was revoked by administrator.'
              : 'Access key has expired.'
          );
          return;
        }
        setVerifiedKey(data);
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.GET,
          `accessKeys/${verifiedKey.keyCode}`
        )
    );

    const unsubLive = onSnapshot(
      doc(db, 'liveState', 'current'),
      (snap) => {
        if (snap.exists()) {
          setLiveState(snap.data() as LiveStateDoc);
        } else {
          setLiveState(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'liveState/current')
    );

    const roundsQuery = query(
      collection(db, 'rounds'),
      where('period', '>=', 0),
      orderBy('period', 'desc'),
      limit(15)
    );
    const unsubRounds = onSnapshot(
      roundsQuery,
      (snap) => {
        const list: RoundRecordDoc[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as RoundRecordDoc),
        }));
        setRounds(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'rounds')
    );

    return () => {
      unsubKey();
      unsubLive();
      unsubRounds();
    };
  }, [verifiedKey?.keyCode]);

  // Synchronized countdown clock
  useEffect(() => {
    if (!liveState) {
      setSecondsLeft(60);
      return;
    }
    const tick = () => {
      if (!liveState.isRunning) {
        setSecondsLeft(liveState.roundDurationSec || 60);
        return;
      }
      const remaining = Math.max(
        0,
        Math.ceil((liveState.roundEndTimeMs - Date.now()) / 1000)
      );
      setSecondsLeft(remaining);
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [liveState]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await validateKeyAgainstFirestore(keyInput);
      if (res.ok && res.docData) {
        localStorage.setItem(STORAGE_KEY, res.docData.keyCode);
        setVerifiedKey(res.docData);
        setKeyInput('');
      } else {
        setErrorMsg(res.reason || 'Invalid key.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleLockSession = () => {
    localStorage.removeItem(STORAGE_KEY);
    setVerifiedKey(null);
    setLiveState(null);
    setRounds([]);
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6 select-none">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-xl p-8 space-y-4">
          <div className="h-6 w-40 bg-slate-800 rounded animate-pulse" />
          <div className="h-4 w-60 bg-slate-800 rounded animate-pulse" />
          <div className="h-11 w-full bg-slate-800 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (!verifiedKey) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6 select-none">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sky-400">
              <Lock className="w-5 h-5" />
              <span className="text-sm font-medium">Protected Member Access</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Enter Access Key
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              Enter the access key provided by your administrator to unlock the
              live synchronized signal feed.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-lg bg-red-950/50 border border-red-900/60 flex items-start gap-2.5 text-xs text-red-200">
              <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="member-key-input"
                className="block text-xs font-medium text-slate-300"
              >
                Access Key
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="member-key-input"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value.toUpperCase())}
                  placeholder="WN-XXXX-XXXX-XXXX"
                  className="w-full pl-10 pr-4 py-3 bg-slate-950 border border-slate-700 rounded-lg text-sm font-mono text-white placeholder:text-slate-600 focus:outline-none focus:border-sky-400"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting || !keyInput.trim()}
              className="w-full py-3 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'Verifying Key...' : 'Unlock Signal Portal'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const maskedKey = `${verifiedKey.keyCode.slice(0, 7)}••••${verifiedKey.keyCode.slice(-4)}`;
  const expiryText =
    verifiedKey.expiresAtMs > 0
      ? new Date(verifiedKey.expiresAtMs).toLocaleDateString()
      : 'Lifetime';

  return (
    <div
      className="min-h-screen bg-slate-950 text-slate-100 select-none"
      onCopy={(e) => e.preventDefault()}
    >
      {/* 3-Zone Top Bar */}
      <header className="border-b border-slate-800 bg-slate-950/90 sticky top-0 z-20 backdrop-blur-sm">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <span className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            Wingo Signal
          </span>

          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400 whitespace-nowrap">
            <span className="font-mono text-slate-300">{maskedKey}</span>
            <span aria-hidden="true">·</span>
            <span>{verifiedKey.label}</span>
            <span aria-hidden="true">·</span>
            <span>Valid: {expiryText}</span>
          </div>

          <button
            type="button"
            onClick={handleLockSession}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:text-white hover:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Lock</span>
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Live Signal Panel */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold text-white">
                Live Signal Feed
              </h1>
              <p className="text-xs text-slate-400 mt-0.5">
                {liveState
                  ? liveState.isRunning
                    ? 'Feed Status: Active'
                    : 'Feed Status: Paused by Admin'
                  : 'Feed Status: Waiting for Admin Engine'}
              </p>
            </div>
            <div className="text-xs font-mono text-slate-400 sm:hidden">
              {maskedKey} · {expiryText}
            </div>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-xl p-6 text-center space-y-4">
            <div className="text-sm text-slate-400">
              Active Period:{' '}
              <span className="font-mono font-bold text-lg text-violet-400">
                {liveState ? liveState.activePeriod : '----'}
              </span>
            </div>

            <div className="text-5xl font-mono font-bold text-amber-400 tracking-tight">
              {formatCountdown(secondsLeft)}
            </div>

            <div className="pt-2 space-y-2">
              <div className="text-xs text-slate-400">
                Current Verified Signal
              </div>
              <div className="min-h-16 rounded-lg bg-slate-900 border border-dashed border-emerald-500/60 px-4 py-3 flex flex-wrap items-center justify-center gap-8">
                {liveState ? (
                  <>
                    <div className="text-center">
                      <div className="text-xs text-slate-400">Size</div>
                      <div
                        className={`text-2xl font-bold ${
                          liveState.nextSize === 'BIG'
                            ? 'text-emerald-400'
                            : 'text-red-400'
                        }`}
                      >
                        {liveState.nextSize}
                      </div>
                    </div>
                    <div className="text-center">
                      <div className="text-xs text-slate-400">Number</div>
                      <div className="text-2xl font-mono font-bold text-amber-400">
                        {liveState.nextNum}
                      </div>
                    </div>
                    <div className="text-center">
                      <div className="text-xs text-slate-400">Color</div>
                      <div
                        className={`text-2xl font-bold ${getColorClass(
                          liveState.nextColorText
                        )}`}
                      >
                        {liveState.nextColorText}
                      </div>
                    </div>
                  </>
                ) : (
                  <span className="text-sm text-slate-500">
                    Waiting for administrator to start the next round.
                  </span>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Recent Results History */}
        <section className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-white">
              Recent Results History
            </h2>
            <span className="text-xs text-slate-400">
              {rounds.length} recorded rounds
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-xs text-slate-400">
                  <th className="py-2.5 px-3 text-left font-medium">Period</th>
                  <th className="py-2.5 px-3 text-center font-medium">Number</th>
                  <th className="py-2.5 px-3 text-center font-medium">Size</th>
                  <th className="py-2.5 px-3 text-right font-medium">Color</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rounds.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      className="py-8 text-center text-sm text-slate-500"
                    >
                      No completed rounds yet.
                    </td>
                  </tr>
                ) : (
                  rounds.map((r) => (
                    <tr key={r.id ?? r.period}>
                      <td className="py-2.5 px-3 font-mono text-slate-300">
                        {r.period}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono font-bold text-amber-400">
                        {r.number}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-center font-semibold ${
                          r.size === 'BIG'
                            ? 'text-emerald-400'
                            : 'text-red-400'
                        }`}
                      >
                        {r.size}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold ${getColorClass(
                          r.colorText
                        )}`}
                      >
                        {r.colorText}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
};
