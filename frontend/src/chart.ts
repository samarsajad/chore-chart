export const people = ['Mufasir', 'Samar'] as const;
export type Person = (typeof people)[number];
export type Category = 'cooking' | 'cleaning' | 'cat' | 'shopping';
export type Completion = { completedBy: Person; completedAt: string };
type ChoreInstance = { date: string; id: string; title: string };
export type Transfer = {
  id: string; from: Person; to: Person; chore: ChoreInstance;
  payback: ChoreInstance | null; reason: string; canCancel: boolean;
  takeBackBlocked?: string | null;
};
export type Chore = {
  id: string; title: string; time: string; category: Category;
  date: string; person: Person; completion: Completion | null;
  assignment?: { kind: 'transfer' | 'payback'; from: Person };
};
export type Day = { date: string; chores: Chore[] };
export type Week = { start: string; today: string; timezone: string; days: Day[]; transfers: Transfer[] };

const apiBase = (import.meta.env.VITE_API_URL || 'http://localhost:3001').replace(/\/$/, '');

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}/api${path}`, {
    ...options, headers: options?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? 'Could not reach the chore chart. Please try again.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function dayLabel(date: string, options: Intl.DateTimeFormatOptions) {
  return new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
}

export function shift(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}

export function timeLabel(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function localDateTime(timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}
