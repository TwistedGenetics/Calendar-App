// Validation of the user's rota template (user-specific, never shared by default).
import { err, isValidZone, localTimeSchema, ok, uuidSchema } from '@synclife/contracts';
import type { Result, RotaTemplate } from '@synclife/contracts';
import { normaliseKey } from './text';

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
      const key = typeof c?.code === 'string' ? normaliseKey(c.code).replace(/ /g, '') : '';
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
  }
  return issues.length ? err('invalid', 'Rota template is not valid.', { issues }) : ok(template);
}

/** True for zones where month/day order is the usual reading of numeric dates. */
export function prefersMonthFirst(zone: string): boolean {
  return /^America\/(?!Argentina|Sao_Paulo|Bogota|Lima|Santiago|Caracas|Montevideo|Asuncion|La_Paz|Mexico_City)/.test(zone) || zone === 'Pacific/Honolulu';
}
