// Shared helpers for Stream D tests.
import type { DraftBatch, OcrDocument, RotaTemplate } from '@synclife/contracts';
import { FIXTURE_NOW, IDS, fixtureId } from '@synclife/contracts/fixtures';
import { createRotaAdapter, type RotaAdapterOptions, type RotaImportAdapter } from '../../src/index';
import { doc, SAM_TEMPLATE, type RotaFixture } from '../../fixtures/rotas';

/** Deterministic batch IDs: 0xb001, 0xb002, ... */
export function sequentialIds(start = 0xb001): () => string {
  let n = start;
  return () => fixtureId(n++);
}

/** Deterministic IDs, and the fixture clock for undo's retention check (tests never read the device clock). */
export function adapter(options: RotaAdapterOptions = {}): RotaImportAdapter {
  return createRotaAdapter({ newId: sequentialIds(), now: () => FIXTURE_NOW, ...options });
}

export const SAM_CTX = { calendarId: IDS.samWork, now: FIXTURE_NOW };

export async function extractDoc(a: RotaImportAdapter, document: OcrDocument, template: RotaTemplate = SAM_TEMPLATE): Promise<DraftBatch> {
  const r = await a.extract({ kind: 'ocr', name: 'synthetic.png', document }, template, SAM_CTX);
  if (!r.ok) throw new Error(`extract failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

export const extractFixture = (a: RotaImportAdapter, f: RotaFixture, template: RotaTemplate = SAM_TEMPLATE) => extractDoc(a, doc(f), template);

export const summary = (b: DraftBatch) => b.shifts.map((s) => [s.date.value, s.kind, s.code.value, s.start.value, s.end.value].join(' '));
