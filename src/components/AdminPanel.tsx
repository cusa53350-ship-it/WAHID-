import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  LogOut,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SkipForward,
  Trash2,
} from 'lucide-react';
import {
  ADMIN_EMAIL,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import {
  AccessKeyDoc,
  AdminOverrideDoc,
  computeNextOutcome,
  formatCountdown,
  generateSecureKeyCode,
  LiveStateDoc,
  NumberOverride,
  RoundRecordDoc,
  SizeOverride,
} from '../types';

type AdminSection = 'engine' | 'keys';

const DURATION_OPTIONS = [
  { label: '1 Hour', ms: 60 * 60 * 1000 },
  { label: '24 Hours', ms: 24 * 60 * 60 * 1000 },
  { label: '7 Days', ms: 7 * 24 * 60 * 60 * 1000 },
  { label: '30 Days', ms: 30 * 24 * 60 * 60 * 1000 },
  { label: 'Lifetime', ms: 0 },
];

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

export const AdminPanel: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [activeSection, setActiveSection] = useState<AdminSection>('engine');

  // Engine & Live State
  const [periodInput, setPeriodInput] = useState('202609200101');
  const [liveState, setLiveState] = useState<LiveStateDoc | null>(null);
  const [overrideState, setOverrideState] = useState<AdminOverrideDoc | null>(null);
  const [rounds, setRounds] = useState<RoundRecordDoc[]>([]);
  const [secondsLeft, setSecondsLeft] = useState<number>(60);
  const [engineFeedback, setEngineFeedback] = useState<string | null>(null);
  const advancingRef = useRef(false);

  // Access Keys State
  const [keys, setKeys] = useState<AccessKeyDoc[]>([]);
  const [keyLabel, setKeyLabel] = useState('');
  const [keyDuration, setKeyDuration] = useState(DURATION_OPTIONS[1].label);
  const [keyFilter, setKeyFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [keySearch, setKeySearch] = useState('');
  const [generatingKey, setGeneratingKey] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const isAuthorizedAdmin =
    Boolean(user) &&
    Boolean(user?.emailVerified) &&
    user?.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase();

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Attach Firestore listeners only when verified admin is authenticated
  useEffect(() => {
    if (!authReady || !isAuthorizedAdmin) return;

    const unsubLive = onSnapshot(
      doc(db, 'liveState', 'current'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as LiveStateDoc;
          setLiveState(data);
          setPeriodInput(String(data.activePeriod));
        } else {
          setLiveState(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'liveState/current')
    );

    const unsubOverride = onSnapshot(
      doc(db, 'adminConfig', 'override'),
      (snap) => {
        if (snap.exists()) {
          setOverrideState(snap.data() as AdminOverrideDoc);
        } else {
          setOverrideState(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'adminConfig/override')
    );

    const roundsQuery = query(
      collection(db, 'rounds'),
      where('period', '>=', 0),
      orderBy('period', 'desc'),
      limit(20)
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

    const keysQuery = query(
      collection(db, 'accessKeys'),
      where('keyCode', '>=', '')
    );
    const unsubKeys = onSnapshot(
      keysQuery,
      (snap) => {
        const list: AccessKeyDoc[] = snap.docs
          .map((d) => d.data() as AccessKeyDoc)
          .sort((a, b) => {
            const aTime = a.createdAt?.toMillis?.() ?? 0;
            const bTime = b.createdAt?.toMillis?.() ?? 0;
            return bTime - aTime;
          });
        setKeys(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'accessKeys')
    );

    return () => {
      unsubLive();
      unsubOverride();
      unsubRounds();
      unsubKeys();
    };
  }, [authReady, isAuthorizedAdmin]);

  // Synchronized countdown + automatic round advancement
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

      if (remaining <= 0 && !advancingRef.current && user) {
        advancingRef.current = true;
        void commitAndAdvanceRound().finally(() => {
          advancingRef.current = false;
        });
      }
    };

    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveState, overrideState, user]);

  const handleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to sign in with Google.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  const showToast = (msg: string) => {
    setEngineFeedback(msg);
    window.setTimeout(() => {
      setEngineFeedback((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1800);
    } catch {
      // Fallback ignored
    }
  };

  const commitAndAdvanceRound = async () => {
    if (!liveState || !user) return;
    const forcedSize: SizeOverride = overrideState?.forcedSize ?? 'AUTO';
    const forcedNumber: NumberOverride = overrideState?.forcedNumber ?? 'ANY';
    const modeLabel = overrideState?.activeModeLabel ?? 'AUTO (RNG)';

    const nextOutcome = computeNextOutcome(forcedSize, forcedNumber);
    const nextPeriod = liveState.activePeriod + 1;
    const durationSec = liveState.roundDurationSec || 60;

    try {
      const batch = writeBatch(db);
      const roundRef = doc(db, 'rounds', String(liveState.activePeriod));
      batch.set(roundRef, {
        period: liveState.activePeriod,
        number: liveState.nextNum,
        size: liveState.nextSize,
        colorText: liveState.nextColorText,
        modeLabel,
        isPublished: true,
        createdAt: serverTimestamp(),
        createdByUid: user.uid,
      });

      const liveRef = doc(db, 'liveState', 'current');
      batch.set(liveRef, {
        activePeriod: nextPeriod,
        roundEndTimeMs: Date.now() + durationSec * 1000,
        roundDurationSec: durationSec,
        isRunning: liveState.isRunning,
        nextNum: nextOutcome.nextNum,
        nextSize: nextOutcome.nextSize,
        nextColorText: nextOutcome.nextColorText,
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'rounds/liveState');
    }
  };

  const handleInitializeEngine = async () => {
    if (!user) return;
    const trimmed = periodInput.trim();
    if (!trimmed || trimmed.length < 5 || !/^\d+$/.test(trimmed)) {
      showToast('Enter a valid numeric period number (min 5 digits).');
      return;
    }

    const parsedPeriod = parseInt(trimmed, 10);
    const outcome = computeNextOutcome('AUTO', 'ANY');

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'adminConfig', 'override'), {
        forcedSize: 'AUTO',
        forcedNumber: 'ANY',
        activeModeLabel: 'AUTO (RNG)',
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });

      batch.set(doc(db, 'liveState', 'current'), {
        activePeriod: parsedPeriod,
        roundEndTimeMs: Date.now() + 60 * 1000,
        roundDurationSec: 60,
        isRunning: true,
        nextNum: outcome.nextNum,
        nextSize: outcome.nextSize,
        nextColorText: outcome.nextColorText,
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });

      await batch.commit();
      showToast(`Engine initialized at period ${parsedPeriod}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'liveState/current');
    }
  };

  const applyOverrides = async (
    nextSizeOverride: SizeOverride,
    nextNumberOverride: NumberOverride
  ) => {
    if (!user) return;
    const outcome = computeNextOutcome(nextSizeOverride, nextNumberOverride);

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'adminConfig', 'override'), {
        forcedSize: nextSizeOverride,
        forcedNumber: nextNumberOverride,
        activeModeLabel: outcome.activeModeLabel,
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });

      if (liveState) {
        batch.set(doc(db, 'liveState', 'current'), {
          activePeriod: liveState.activePeriod,
          roundEndTimeMs: liveState.roundEndTimeMs,
          roundDurationSec: liveState.roundDurationSec,
          isRunning: liveState.isRunning,
          nextNum: outcome.nextNum,
          nextSize: outcome.nextSize,
          nextColorText: outcome.nextColorText,
          updatedAt: serverTimestamp(),
          updatedByUid: user.uid,
        });
      }

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'adminConfig/override');
    }
  };

  const handleToggleRunning = async () => {
    if (!liveState || !user) return;
    const nextRunning = !liveState.isRunning;
    try {
      await setDoc(doc(db, 'liveState', 'current'), {
        activePeriod: liveState.activePeriod,
        roundEndTimeMs: nextRunning
          ? Date.now() + (secondsLeft > 0 ? secondsLeft : 60) * 1000
          : liveState.roundEndTimeMs,
        roundDurationSec: liveState.roundDurationSec,
        isRunning: nextRunning,
        nextNum: liveState.nextNum,
        nextSize: liveState.nextSize,
        nextColorText: liveState.nextColorText,
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'liveState/current');
    }
  };

  const handleResetTimer = async () => {
    if (!liveState || !user) return;
    try {
      await setDoc(doc(db, 'liveState', 'current'), {
        activePeriod: liveState.activePeriod,
        roundEndTimeMs: Date.now() + 60 * 1000,
        roundDurationSec: 60,
        isRunning: true,
        nextNum: liveState.nextNum,
        nextSize: liveState.nextSize,
        nextColorText: liveState.nextColorText,
        updatedAt: serverTimestamp(),
        updatedByUid: user.uid,
      });
      showToast('Timer reset to 01:00.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'liveState/current');
    }
  };

  const handleGenerateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    setGeneratingKey(true);
    const keyCode = generateSecureKeyCode();
    const cleanLabel = (keyLabel.trim() || 'Member Access').slice(0, 80);
    const durationOpt =
      DURATION_OPTIONS.find((d) => d.label === keyDuration) ?? DURATION_OPTIONS[1];
    const expiresAtMs = durationOpt.ms > 0 ? Date.now() + durationOpt.ms : 0;

    try {
      await setDoc(doc(db, 'accessKeys', keyCode), {
        keyCode,
        label: cleanLabel,
        active: true,
        durationLabel: durationOpt.label,
        expiresAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdByUid: user.uid,
      });
      setKeyLabel('');
      showToast(`Key ${keyCode} created and synced to cloud.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `accessKeys/${keyCode}`);
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleToggleKeyActive = async (item: AccessKeyDoc) => {
    try {
      await updateDoc(doc(db, 'accessKeys', item.keyCode), {
        active: !item.active,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `accessKeys/${item.keyCode}`
      );
    }
  };

  const handleDeleteKey = async (keyCode: string) => {
    try {
      await deleteDoc(doc(db, 'accessKeys', keyCode));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `accessKeys/${keyCode}`);
    }
  };

  const handleDeleteRound = async (roundId: string) => {
    try {
      await deleteDoc(doc(db, 'rounds', roundId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `rounds/${roundId}`);
    }
  };

  const filteredKeys = useMemo(() => {
    const now = Date.now();
    const q = keySearch.trim().toLowerCase();
    return keys.filter((k) => {
      const isExpired = k.expiresAtMs > 0 && k.expiresAtMs <= now;
      const isCurrentlyActive = k.active && !isExpired;
      if (keyFilter === 'active' && !isCurrentlyActive) return false;
      if (keyFilter === 'inactive' && isCurrentlyActive) return false;
      if (q) {
        return (
          k.keyCode.toLowerCase().includes(q) ||
          k.label.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [keys, keyFilter, keySearch]);

  const memberBaseUrl = `${window.location.origin}/`;

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-xl p-8 space-y-4">
          <div className="h-6 w-44 bg-slate-800 rounded animate-pulse" />
          <div className="h-4 w-64 bg-slate-800 rounded animate-pulse" />
          <div className="h-11 w-full bg-slate-800 rounded-lg animate-pulse" />
        </div>
      </div>
    );
  }

  if (!user || !isAuthorizedAdmin) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-xl p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-sky-400">
              <ShieldCheck className="w-5 h-5" />
              <span className="text-sm font-medium">Administrator Access</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Wingo Master Admin Panel
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              Sign in with the authorized Google account ({ADMIN_EMAIL}) to
              generate cloud-synced member access keys and control live rounds.
            </p>
          </div>

          {user && !isAuthorizedAdmin && (
            <div className="p-4 rounded-lg bg-red-950/50 border border-red-900/60 text-sm text-red-200 space-y-2">
              <p className="font-medium">Unauthorized Account</p>
              <p className="text-xs text-red-300">
                Signed in as {user.email || 'unknown'}. Switch to {ADMIN_EMAIL}.
              </p>
            </div>
          )}

          {authError && (
            <div className="p-3 rounded-lg bg-red-950/50 border border-red-900/60 text-xs text-red-300">
              {authError}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              onClick={handleSignIn}
              disabled={signingIn}
              className="w-full py-3 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-60 cursor-pointer"
            >
              {signingIn
                ? 'Signing in...'
                : user
                  ? 'Switch Google Account'
                  : 'Sign in with Google'}
            </button>

            <a
              href="/"
              className="block w-full text-center py-2.5 px-4 rounded-lg border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 text-sm transition-colors"
            >
              Go to Member Portal
            </a>
          </div>
        </div>
      </div>
    );
  }

  const forcedSize = overrideState?.forcedSize ?? 'AUTO';
  const forcedNumber = overrideState?.forcedNumber ?? 'ANY';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* 3-Zone Top Bar */}
      <header className="border-b border-slate-800 bg-slate-950/90 sticky top-0 z-20 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="/?view=admin"
            className="text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Wingo Control
          </a>

          <nav className="flex items-center gap-6 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveSection('engine')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
                activeSection === 'engine'
                  ? 'text-sky-400 border-b-2 border-sky-400'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Control Engine
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('keys')}
              className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
                activeSection === 'keys'
                  ? 'text-sky-400 border-b-2 border-sky-400'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Access Keys ({keys.length})
            </button>
            <a
              href="/"
              target="_blank"
              rel="noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 text-slate-400 hover:text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Member Link</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-800 bg-slate-900 text-slate-300 hover:text-white hover:border-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Shared Member URL Banner & Feedback */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-900 border border-slate-800 rounded-xl px-5 py-4">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-medium text-slate-400">
              Published Member Portal Link · Cloud-Synced via Firestore
            </div>
            <div className="font-mono text-sm text-sky-400 truncate">
              {memberBaseUrl}
            </div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {engineFeedback && (
              <span className="text-xs font-medium text-emerald-400">
                {engineFeedback}
              </span>
            )}
            <button
              type="button"
              onClick={() => handleCopy(memberBaseUrl, 'member-url')}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedId === 'member-url' ? (
                <Check className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>
                {copiedId === 'member-url' ? 'Copied Link' : 'Copy Member Link'}
              </span>
            </button>
          </div>
        </div>

        {activeSection === 'engine' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Sidebar: Teacher Panel Controls */}
            <section className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-sky-400">
                  Teacher Panel
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Wingo Manual Override System · Syncs live to all unlocked members
                </p>
              </div>

              <div className="space-y-3">
                <label
                  htmlFor="init-period"
                  className="block text-xs font-medium text-slate-300"
                >
                  1. Setup Initial Period Number
                </label>
                <input
                  id="init-period"
                  type="text"
                  inputMode="numeric"
                  value={periodInput}
                  onChange={(e) => setPeriodInput(e.target.value)}
                  placeholder="e.g. 202609200101"
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-sm font-mono text-white focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  onClick={handleInitializeEngine}
                  className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
                >
                  Initialize Engine
                </button>
              </div>

              {liveState && (
                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={handleToggleRunning}
                    className="inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    {liveState.isRunning ? (
                      <>
                        <Pause className="w-3.5 h-3.5 text-amber-400" />
                        <span>Pause</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Resume</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleResetTimer}
                    className="inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-sky-400" />
                    <span>Reset 60s</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void commitAndAdvanceRound()}
                    className="inline-flex items-center justify-center gap-1.5 py-2 px-2 rounded-lg bg-slate-950 border border-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    <SkipForward className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Next</span>
                  </button>
                </div>
              )}

              <div className="pt-4 border-t border-slate-800 space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Manual Override
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Select exact outcomes for the active block.
                  </p>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-medium text-slate-400">
                    Force Size Mode
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {(['AUTO', 'BIG', 'SMALL'] as SizeOverride[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => applyOverrides(mode, forcedNumber)}
                        className={`py-2.5 px-2 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                          forcedSize === mode
                            ? 'border-sky-400 bg-sky-500/15 text-sky-300'
                            : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        {mode === 'AUTO'
                          ? 'Auto (RNG)'
                          : mode === 'BIG'
                            ? 'Force Big'
                            : 'Force Small'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <span className="block text-xs font-medium text-slate-400">
                    Force Specific Number
                  </span>
                  <button
                    type="button"
                    onClick={() => applyOverrides(forcedSize, 'ANY')}
                    className={`w-full py-2.5 px-3 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                      forcedNumber === 'ANY'
                        ? 'border-amber-400 bg-amber-500 text-slate-950'
                        : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    Any Random Number
                  </button>
                  <div className="grid grid-cols-5 gap-2">
                    {(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as NumberOverride[]).map(
                      (n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => applyOverrides(forcedSize, n)}
                          className={`py-2.5 rounded-lg text-sm font-mono font-bold border transition-colors cursor-pointer ${
                            forcedNumber === n
                              ? 'border-amber-400 bg-amber-500 text-slate-950'
                              : 'border-slate-800 bg-slate-950 text-slate-200 hover:border-slate-700'
                          }`}
                        >
                          {n}
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Right Panel: Live Simulator Dashboard & History */}
            <section className="lg:col-span-8 space-y-6">
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-semibold text-white">
                      Live Simulator Dashboard
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {liveState
                        ? liveState.isRunning
                          ? 'Engine Status: Active · Synced with Member Portal'
                          : 'Engine Status: Paused'
                        : 'Engine Status: Awaiting Initialization'}
                    </p>
                  </div>
                  {overrideState && (
                    <div className="text-xs font-mono text-slate-300">
                      Mode: {overrideState.activeModeLabel}
                    </div>
                  )}
                </div>

                <div className="bg-slate-950 border border-slate-800 rounded-xl p-6 text-center space-y-4">
                  <div className="text-sm text-slate-400">
                    Active Tracked Period:{' '}
                    <span className="font-mono font-bold text-lg text-violet-400">
                      {liveState ? liveState.activePeriod : '----'}
                    </span>
                  </div>

                  <div className="text-5xl font-mono font-bold text-amber-400 tracking-tight">
                    {formatCountdown(secondsLeft)}
                  </div>

                  <div className="pt-2 space-y-2">
                    <div className="text-xs text-slate-400">
                      Pre-Calculated Future Telemetry for Client
                    </div>
                    <div className="min-h-14 rounded-lg bg-slate-900 border border-dashed border-emerald-500/60 px-4 py-3 flex flex-wrap items-center justify-center gap-6">
                      {liveState ? (
                        <>
                          <span
                            className={`text-lg font-bold ${
                              liveState.nextSize === 'BIG'
                                ? 'text-emerald-400'
                                : 'text-red-400'
                            }`}
                          >
                            {liveState.nextSize}
                          </span>
                          <span className="text-lg font-mono font-bold text-amber-400">
                            No. {liveState.nextNum}
                          </span>
                          <span
                            className={`text-lg font-bold ${getColorClass(
                              liveState.nextColorText
                            )}`}
                          >
                            {liveState.nextColorText}
                          </span>
                        </>
                      ) : (
                        <span className="text-sm text-slate-500">
                          Awaiting Panel Activation
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white">
                    Telemetry Feed Records (History Log)
                  </h3>
                  <span className="text-xs text-slate-400">
                    Latest {rounds.length} rounds
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-sm border-collapse">
                    <thead>
                      <tr className="border-b border-slate-800 text-xs text-slate-400">
                        <th className="py-2.5 px-3 text-left font-medium">
                          Period Block
                        </th>
                        <th className="py-2.5 px-3 text-center font-medium">
                          Intercepted No.
                        </th>
                        <th className="py-2.5 px-3 text-center font-medium">
                          Dimension
                        </th>
                        <th className="py-2.5 px-3 text-center font-medium">
                          Color Palette
                        </th>
                        <th className="py-2.5 px-3 text-center font-medium">
                          Mode Type
                        </th>
                        <th className="py-2.5 px-3 text-right font-medium">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {rounds.length === 0 ? (
                        <tr>
                          <td
                            colSpan={6}
                            className="py-8 text-center text-sm text-slate-500"
                          >
                            No session history captured yet.
                          </td>
                        </tr>
                      ) : (
                        rounds.map((r) => (
                          <tr
                            key={r.id ?? r.period}
                            className="hover:bg-slate-800/40 transition-colors"
                          >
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
                              className={`py-2.5 px-3 text-center font-semibold ${getColorClass(
                                r.colorText
                              )}`}
                            >
                              {r.colorText}
                            </td>
                            <td className="py-2.5 px-3 text-center text-xs text-slate-300 font-mono">
                              {r.modeLabel}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <button
                                type="button"
                                onClick={() =>
                                  handleDeleteRound(r.id ?? String(r.period))
                                }
                                title="Delete round record"
                                className="p-1.5 text-slate-400 hover:text-red-400 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          </div>
        ) : (
          /* Access Keys Section */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-sky-400" />
                  <span>Generate Member Key</span>
                </h2>
                <p className="text-xs text-slate-400">
                  Keys created here are instantly valid on the published Member
                  link across all devices.
                </p>
              </div>

              <form onSubmit={handleGenerateKey} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="key-label"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Member Name / Note
                  </label>
                  <input
                    id="key-label"
                    type="text"
                    maxLength={80}
                    value={keyLabel}
                    onChange={(e) => setKeyLabel(e.target.value)}
                    placeholder="e.g. Rahul VIP Batch"
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-sky-400"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="key-duration"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Validity Duration
                  </label>
                  <select
                    id="key-duration"
                    value={keyDuration}
                    onChange={(e) => setKeyDuration(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-sm text-white focus:outline-none focus:border-sky-400"
                  >
                    {DURATION_OPTIONS.map((opt) => (
                      <option key={opt.label} value={opt.label}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={generatingKey}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-60 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {generatingKey ? 'Generating...' : 'Generate Access Key'}
                  </span>
                </button>
              </form>
            </section>

            <section className="lg:col-span-8 bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Issued Access Keys
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Pause, revoke, or copy direct member unlock links anytime.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={keySearch}
                      onChange={(e) => setKeySearch(e.target.value)}
                      placeholder="Search key or label"
                      className="pl-9 pr-3 py-1.5 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-sky-400"
                    />
                  </div>
                  <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg">
                    {(['all', 'active', 'inactive'] as const).map((tab) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => setKeyFilter(tab)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          keyFilter === tab
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {tab === 'all'
                          ? 'All'
                          : tab === 'active'
                            ? 'Active'
                            : 'Revoked / Expired'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800 text-xs text-slate-400">
                      <th className="py-2.5 px-3 text-left font-medium">
                        Access Key
                      </th>
                      <th className="py-2.5 px-3 text-left font-medium">
                        Member
                      </th>
                      <th className="py-2.5 px-3 text-left font-medium">
                        Validity
                      </th>
                      <th className="py-2.5 px-3 text-left font-medium">
                        Status
                      </th>
                      <th className="py-2.5 px-3 text-right font-medium">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {filteredKeys.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-8 text-center text-sm text-slate-500"
                        >
                          No access keys match this filter.
                        </td>
                      </tr>
                    ) : (
                      filteredKeys.map((item) => {
                        const isExpired =
                          item.expiresAtMs > 0 && item.expiresAtMs <= Date.now();
                        const statusText = !item.active
                          ? 'Revoked'
                          : isExpired
                            ? 'Expired'
                            : 'Active';
                        const statusClass =
                          statusText === 'Active'
                            ? 'text-emerald-400'
                            : statusText === 'Expired'
                              ? 'text-amber-400'
                              : 'text-red-400';
                        const directLink = `${memberBaseUrl}?key=${encodeURIComponent(
                          item.keyCode
                        )}`;

                        return (
                          <tr
                            key={item.keyCode}
                            className="hover:bg-slate-800/40 transition-colors"
                          >
                            <td className="py-3 px-3 font-mono text-xs text-sky-300 whitespace-nowrap">
                              {item.keyCode}
                            </td>
                            <td className="py-3 px-3 text-slate-200 max-w-[160px] truncate">
                              {item.label}
                            </td>
                            <td className="py-3 px-3 text-xs text-slate-400 whitespace-nowrap">
                              {item.durationLabel}
                            </td>
                            <td
                              className={`py-3 px-3 text-xs font-medium whitespace-nowrap ${statusClass}`}
                            >
                              {statusText}
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopy(item.keyCode, `k-${item.keyCode}`)
                                  }
                                  className="px-2.5 py-1 rounded border border-slate-700 hover:border-slate-600 text-xs text-slate-200 cursor-pointer"
                                >
                                  {copiedId === `k-${item.keyCode}`
                                    ? 'Copied'
                                    : 'Copy Key'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopy(directLink, `l-${item.keyCode}`)
                                  }
                                  className="px-2.5 py-1 rounded border border-slate-700 hover:border-slate-600 text-xs text-sky-300 cursor-pointer"
                                >
                                  {copiedId === `l-${item.keyCode}`
                                    ? 'Copied'
                                    : 'Copy Link'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleKeyActive(item)}
                                  className="px-2.5 py-1 rounded border border-slate-700 hover:border-slate-600 text-xs text-slate-200 cursor-pointer"
                                >
                                  {item.active ? 'Revoke' : 'Activate'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteKey(item.keyCode)}
                                  title="Delete key"
                                  className="p-1 text-slate-400 hover:text-red-400 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
