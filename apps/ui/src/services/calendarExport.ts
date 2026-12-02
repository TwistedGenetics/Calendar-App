// "Export calendar (.ics)" (SPECIFICATION: export ICS per calendar). The iCalendar
// text comes from the calendar engine's exportIcs when it provides one
// (services/engineExtras.ts); the UI only names the file and hands it to the browser
// or desktop shell as a download. Nothing is uploaded.
import { err, ok } from '@synclife/contracts';
import type { Calendar, CalendarEvent, Result } from '@synclife/contracts';
import { toInstant } from '../domain/zoned';
import { engineExtras, tryEngine, type EngineExtras } from './engineExtras';

export function icsAvailable(extras: EngineExtras = engineExtras()): boolean {
  return typeof extras.exportIcs === 'function';
}

/** File-system-safe name: "Jamie Work" -> "jamie-work.ics". */
export function icsFileName(calendarName: string): string {
  const base = calendarName
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .slice(0, 60);
  return `${base || 'calendar'}.ics`;
}

export function calendarIcs(
  calendar: Calendar,
  records: Iterable<CalendarEvent>,
  now: Date,
  extras: EngineExtras = engineExtras(),
): Result<{ fileName: string; text: string }> {
  if (!extras.exportIcs) return err('unknown', 'Calendar export isn’t available in this version yet.', { reason: 'unsupported' });
  const events = [...records].filter((e) => e.calendarId === calendar.id && !e.deletedAt);
  const text = tryEngine(() => extras.exportIcs!({ calendar, events, generatedAt: toInstant(now) }));
  if (typeof text !== 'string' || !/^BEGIN:VCALENDAR\r?\n/.test(text) || !/END:VCALENDAR\s*$/.test(text)) {
    return err('unknown', 'The calendar couldn’t be exported.');
  }
  return ok({ fileName: icsFileName(calendar.name), text });
}

/** Saves text as a file through the browser's download mechanism (works under the strict CSP). */
export function downloadText(fileName: string, text: string, mimeType = 'text/calendar;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
