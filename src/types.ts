import { Timestamp } from 'firebase/firestore';

export type SizeOverride = 'AUTO' | 'BIG' | 'SMALL';
export type NumberOverride = 'ANY' | '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
export type NextSize = 'BIG' | 'SMALL';
export type ColorText = 'Red' | 'Green' | 'Red+Violet' | 'Green+Violet';

export interface AccessKeyDoc {
  keyCode: string;
  label: string;
  active: boolean;
  durationLabel: string;
  expiresAtMs: number; // 0 means lifetime
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
  createdByUid: string;
}

export interface LiveStateDoc {
  activePeriod: number;
  roundEndTimeMs: number;
  roundDurationSec: number;
  isRunning: boolean;
  nextNum: number;
  nextSize: NextSize;
  nextColorText: ColorText;
  updatedAt: Timestamp | null;
  updatedByUid: string;
}

export interface AdminOverrideDoc {
  forcedSize: SizeOverride;
  forcedNumber: NumberOverride;
  activeModeLabel: string;
  updatedAt: Timestamp | null;
  updatedByUid: string;
}

export interface RoundRecordDoc {
  id?: string;
  period: number;
  number: number;
  size: NextSize;
  colorText: ColorText;
  modeLabel: string;
  isPublished: boolean;
  createdAt: Timestamp | null;
  createdByUid: string;
}

export function getNumberAttributes(num: number): {
  size: NextSize;
  colorText: ColorText;
} {
  const size: NextSize = num >= 5 ? 'BIG' : 'SMALL';
  let colorText: ColorText = 'Red';

  if (num === 0) {
    colorText = 'Red+Violet';
  } else if (num === 5) {
    colorText = 'Green+Violet';
  } else if ([1, 3, 7, 9].includes(num)) {
    colorText = 'Green';
  }

  return { size, colorText };
}

export function computeNextOutcome(
  forcedSize: SizeOverride,
  forcedNumber: NumberOverride
): {
  nextNum: number;
  nextSize: NextSize;
  nextColorText: ColorText;
  activeModeLabel: string;
} {
  let pool: number[] = [];

  if (forcedNumber !== 'ANY') {
    pool = [parseInt(forcedNumber, 10)];
  } else if (forcedSize === 'BIG') {
    pool = [5, 6, 7, 8, 9];
  } else if (forcedSize === 'SMALL') {
    pool = [0, 1, 2, 3, 4];
  } else {
    pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  }

  const randomIndex = Math.floor(Math.random() * pool.length);
  const nextNum = pool[randomIndex] ?? 0;
  const { size, colorText } = getNumberAttributes(nextNum);

  let activeModeLabel = 'AUTO (RNG)';
  if (forcedNumber !== 'ANY') {
    activeModeLabel = 'FORCE NUM';
  } else if (forcedSize !== 'AUTO') {
    activeModeLabel = 'FORCE SIZE';
  }

  return {
    nextNum,
    nextSize: size,
    nextColorText: colorText,
    activeModeLabel,
  };
}

export function generateSecureKeyCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);

  const chars: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    chars.push(alphabet[bytes[i] % alphabet.length]);
  }

  return `WN-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

export function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
