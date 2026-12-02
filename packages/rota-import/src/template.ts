// Validation of the user's rota template (user-specific, never shared by default).
import { err, isValidZone, localTimeSchema, ok, uuidSchema } from '@synclife/contracts';
import type { Result, RotaTemplate } from '@synclife/contracts';
import { looksSuspicious, normaliseKey } from './text';

/** Matching key of a code or alias (case, spacing and punctuation ignored). */
export const codeKey = (s: string) => normaliseKey(s).replace(/ /g, '');

export const MAX_ALIASES = 10;
export const MAX_ALIAS_LENGTH = 12;

export function validateTemplate(template: RotaTemplate): Result<RotaTemplate> {
  const issues: { path: string; message: string }[] = [];
  const t = template as Partial<RotaTemplate> | null;
  if (!t || typeof t !== 'object') return err('invalid', 'Rota template is missing.');
  if (!uuidSchema.safeParse(t.id).success) issues.push({ path: 'id', message: 'Expected a UUID' });
  if (!uuidSchema.safeParse(t.ownerId).success) issues.push({ path: 'ownerId', message: 'Expected a UUID' });
  if (t.shared !== false) issues.push({ path: 'shared', message: 'Templates are private to their owner' });
  if (typeof t.zone !== 'string' || !isValidZone(t.zone)) issues.push({ path: 'zone', message: 'Unknown IANA time zone' });
  if (!Array.isArray(t.personAliases) || t.personAliases.length === 0 || t.personAliases.length > 20) {
    issues.push({ path: 'personAliases', message: 'Expected 1 to 20 names' });
  } else {
    t.personAliases.forEach((a, i) => {
      if (typeof a !== 'string' || !normaliseKey(a) || a.length > 80) issues.push({ path: `personAliases.${i}`, message: 'Expected a name of 1 to 80 characters' });
    });
  }
  if (!Array.isArray(t.codes) || t.codes.length > 100) {
    issues.push({ path: 'codes', message: 'Expected at most 100 codes' });
  } else {
    const seen = new Set<string>();
    t.codes.forEach((c, i) => {
      const key = typeof c?.code === 'string' ? codeKey(c.code) : '';
      if (!key || c.code.trim().length > 12) issues.push({ path: `codes.${i}.code`, message: 'Expected a code of 1 to 12 characters' });
      else if (seen.has(key)) issues.push({ path: `codes.${i}.code`, message: 'Duplicate code' });
      seen.add(key);
      if (typeof c.label !== 'string' || !c.label.trim() || c.label.length > 60) issues.push({ path: `codes.${i}.label`, message: 'Expected a label of 1 to 60 characters' });
      if (!['shift', 'off', 'leave'].includes(c.kind)) issues.push({ path: `codes.${i}.kind`, message: 'Expected shift, off or leave' });
      if (c.start !== undefined && !localTimeSchema.safeParse(c.start).success) issues.push({ path: `codes.${i}.start`, message: 'Expected HH:mm' });
      if (c.end !== undefined && !localTimeSchema.safeParse(c.end).success) issues.push({ path: `codes.${i}.end`, message: 'Expected HH:mm' });
      if (c.breakMinutes !== undefined && (!Number.isInteger(c.breakMinutes) || c.breakMinutes < 0 || c.breakMinutes > 1440)) {
        issues.push({ path: `codes.${i}.breakMinutes`, message: 'Expected whole minutes from 0 to 1440' });
      }
    });
    // v0.3 (rota-003): at most 10 aliases per code, each 1-12 characters, unique across the
    // template and never equal to a code, compared as the contract does (trimmed, upper-case).
    // Also refused: an alias that reads the same as another code's code or alias once case,
    // spaces and punctuation are ignored (it would make matching ambiguous). "A/L" for AL is fine.
    const upper = (x: string) => x.trim().toUpperCase();
    const codeUpper = new Set(t.codes.map((c) => (typeof c?.code === 'string' ? upper(c.code) : '')));
    const owner = new Map<string, number>();
    t.codes.forEach((c, i) => {
      if (typeof c?.code === 'string' && codeKey(c.code)) owner.set(codeKey(c.code), i);
    });
    const aliasUpper = new Set<string>();
    t.codes.forEach((c, i) => {
      if (c?.aliases === undefined) return;
      if (!Array.isArray(c.aliases) || c.aliases.length > MAX_ALIASES) {
        issues.push({ path: `codes.${i}.aliases`, message: `Expected at most ${MAX_ALIASES} aliases` });
        return;
      }
      c.aliases.forEach((a, j) => {
        const path = `codes.${i}.aliases.${j}`;
        const key = typeof a === 'string' ? codeKey(a) : '';
        if (!key || a.trim().length > MAX_ALIAS_LENGTH || looksSuspicious(a)) {
          issues.push({ path, message: `Expected an alias of 1 to ${MAX_ALIAS_LENGTH} characters` });
          return;
        }
        if (codeUpper.has(upper(a))) issues.push({ path, message: 'An alias cannot be the same as a code' });
        else if (aliasUpper.has(upper(a))) issues.push({ path, message: 'Duplicate alias' });
        else if (owner.has(key) && owner.get(key) !== i) issues.push({ path, message: 'This alias reads the same as another code' });
        aliasUpper.add(upper(a));
        if (!owner.has(key)) owner.set(key, i);
      });
    });
  }
  return issues.length ? err('invalid', 'Rota template is not valid.', { issues }) : ok(template);
}

/** True for zones where month/day order is the usual reading of numeric dates. */
export function prefersMonthFirst(zone: string): boolean {
  return /^America\/(?!Argentina|Sao_Paulo|Bogota|Lima|Santiago|Caracas|Montevideo|Asuncion|La_Paz|Mexico_City)/.test(zone) || zone === 'Pacific/Honolulu';
}
