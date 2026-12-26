/**
 * Authoritative withdrawal window: Sundays, Wednesdays & Fridays,
 * 8:00 AM to 6:00 PM in the configured timezone (default UTC).
 * Configure WITHDRAWAL_WINDOW_TIMEZONE on the server (e.g. Africa/Lagos).
 */
const ALLOWED_WEEKDAYS = new Set(['Sun', 'Wed', 'Fri']);
export const WITHDRAWAL_START_HOUR = 8;
export const WITHDRAWAL_END_HOUR = 18; // exclusive (until 6:00 PM)

export function withdrawalWindowTimeZone(): string {
  return process.env.WITHDRAWAL_WINDOW_TIMEZONE?.trim() || 'UTC';
}

export function isWithdrawalWindowOpen(now = new Date(), timeZone = withdrawalWindowTimeZone()): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '-1');
    return (
      ALLOWED_WEEKDAYS.has(weekday) &&
      hour >= WITHDRAWAL_START_HOUR &&
      hour < WITHDRAWAL_END_HOUR
    );
  } catch {
    // Invalid timezone config must fail closed
    return false;
  }
}
