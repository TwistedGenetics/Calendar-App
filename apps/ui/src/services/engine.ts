// Calendar engine seam for the UI.
//
// Everything in apps/ui that needs calendar maths (wall-clock resolution with DST
// policies, recurrence expansion, Together Time availability, work hours) imports
// `engine` from this file and nothing else. The prototype implementation keeps the
// Phase 1 behaviour; to integrate Stream B, change the single line below to:
//
//   import { engine as calendarEngine } from '@synclife/calendar-engine';
//   export const engine: UiEngine = calendarEngine;
//
// The real engine satisfies the full contract CalendarEngine, which is a superset
// of UiEngine, so no other UI file changes. See docs/ui/REPORT.md ("Engine seam").
//
// Integrated 1 Dec 2026: the UI now runs on the Stream B engine. The prototype
// engine stays in prototypeEngine.ts as a reference for behaviour comparisons.
import { engine as calendarEngine } from '@synclife/calendar-engine';
import type { UiEngine } from './prototypeEngine';

export type { UiEngine } from './prototypeEngine';

export const engine: UiEngine = calendarEngine;
