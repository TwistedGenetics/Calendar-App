// Run every unit test in the product's default zone so date maths is deterministic.
process.env.TZ = 'Europe/London';

/** Tue 1 Dec 2026 10:30 - the same frozen "now" used by the screenshot run. */
export const NOW = new Date(2026, 11, 1, 10, 30);
