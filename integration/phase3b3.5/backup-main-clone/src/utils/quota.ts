const QUOTA_STORAGE_KEY = 'preciobench_quota_reset_iso';
const QUOTA_MESSAGE_KEY = 'preciobench_quota_reason';

export type QuotaScope = 'api' | 'firestore';

export interface QuotaCooldownState {
  resetAtIso: string;
  scope: QuotaScope;
  reason: string;
}

/**
 * Calculates the next midnight in America/Los_Angeles (Pacific Time),
 * when both Gemini API free-tier and Firestore free-tier daily quotas reset.
 */
export function getNextPacificMidnightIso(fromDate = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(fromDate);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');

  const laYear = get('year');
  const laMonth = get('month');
  const laDay = get('day');

  // Target: tomorrow 00:00:00 in America/Los_Angeles
  const nextUtcApprox = new Date(Date.UTC(laYear, laMonth - 1, laDay + 1, 8, 0, 0));

  // Adjust exact offset for DST (PDT UTC-7 vs PST UTC-8)
  const checkParts = formatter.formatToParts(nextUtcApprox);
  const checkHour = Number(checkParts.find((p) => p.type === 'hour')?.value ?? '0');
  const normalizedHour = checkHour === 24 ? 0 : checkHour;
  const offsetHours = normalizedHour === 0 ? 8 : 8 - normalizedHour;
  const exactMidnight = new Date(Date.UTC(laYear, laMonth - 1, laDay + 1, offsetHours, 0, 0));

  if (exactMidnight.getTime() <= fromDate.getTime()) {
    return new Date(exactMidnight.getTime() + 24 * 60 * 60 * 1000).toISOString();
  }
  return exactMidnight.toISOString();
}

export function formatRemainingDuration(targetIso: string, nowMs = Date.now()): string {
  const diffMs = new Date(targetIso).getTime() - nowMs;
  if (diffMs <= 0) {
    return 'disponible ahora';
  }
  const totalMinutes = Math.ceil(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours <= 0) {
    return `en ${minutes} min`;
  }
  if (minutes === 0) {
    return `en ${hours} h`;
  }
  return `en ${hours} h ${minutes} min`;
}

export function readStoredQuotaCooldown(): QuotaCooldownState | null {
  try {
    const resetAtIso = window.localStorage.getItem(QUOTA_STORAGE_KEY);
    if (!resetAtIso) return null;
    const resetTime = new Date(resetAtIso).getTime();
    if (Number.isNaN(resetTime) || resetTime <= Date.now()) {
      clearStoredQuotaCooldown();
      return null;
    }
    const rawReason = window.localStorage.getItem(QUOTA_MESSAGE_KEY) || '';
    const scope: QuotaScope = rawReason.toLowerCase().includes('firestore') ? 'firestore' : 'api';
    return {
      resetAtIso,
      scope,
      reason:
        rawReason ||
        'Se ha alcanzado el límite diario de consultas automáticas.',
    };
  } catch {
    return null;
  }
}

export function saveQuotaCooldown(state: QuotaCooldownState): void {
  try {
    window.localStorage.setItem(QUOTA_STORAGE_KEY, state.resetAtIso);
    window.localStorage.setItem(QUOTA_MESSAGE_KEY, state.reason);
  } catch {
    // localStorage may be disabled in private mode
  }
}

export function clearStoredQuotaCooldown(): void {
  try {
    window.localStorage.removeItem(QUOTA_STORAGE_KEY);
    window.localStorage.removeItem(QUOTA_MESSAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
