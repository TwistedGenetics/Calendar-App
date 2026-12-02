import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ocrWorkerProblems, type WorkerRecord } from '../tooling/shell-ocr-checks';

// The verifiers' expectation for OCR workers after reading photos (ISS-050): exact counts
// and roles, the pinned URL only, nothing terminated after successful reads.
const URL_OK = 'https://app.example.test/ocr/rota-ocr-worker.js';
const prepare = (over: Partial<WorkerRecord> = {}): WorkerRecord => ({ url: URL_OK, sent: ['prepare'], terminated: false, ...over });
const recognise = (over: Partial<WorkerRecord> = {}): WorkerRecord => ({ url: URL_OK, sent: ['init', 'recognize'], terminated: false, ...over });

test('WebAssembly engine: exactly one preparation and one recognition instance of the pinned worker', () => {
  assert.deepEqual(ocrWorkerProblems([prepare(), recognise()], URL_OK, 'wasm'), []);
  assert.deepEqual(ocrWorkerProblems([recognise(), prepare()], URL_OK, 'wasm'), [], 'order does not matter');
  // Before ISS-050 (one worker) and anything more than the design creates both fail.
  assert.match(ocrWorkerProblems([recognise()], URL_OK, 'wasm').join(';'), /1 workers started, expected 2/);
  assert.match(ocrWorkerProblems([prepare(), recognise(), prepare()], URL_OK, 'wasm').join(';'), /3 workers started, expected 2/);
  assert.match(ocrWorkerProblems([prepare(), prepare()], URL_OK, 'wasm').join(';'), /2 preparation workers, expected 1/);
});

test('native engine: one preparation worker; the WebAssembly engine never starts', () => {
  assert.deepEqual(ocrWorkerProblems([prepare()], URL_OK, 'native'), []);
  assert.match(ocrWorkerProblems([prepare(), recognise()], URL_OK, 'native').join(';'), /2 workers started, expected 1/);
  assert.match(ocrWorkerProblems([recognise()], URL_OK, 'native').join(';'), /0 preparation workers/);
  assert.match(ocrWorkerProblems([], URL_OK, 'native').join(';'), /0 workers started, expected 1/);
});

test('every worker is the pinned app-origin worker, with a known role, alive after successful reads', () => {
  assert.match(ocrWorkerProblems([prepare({ url: 'https://elsewhere.example.test/ocr/rota-ocr-worker.js' }), recognise()], URL_OK, 'wasm').join(';'), /worker from https:\/\/elsewhere/);
  assert.match(ocrWorkerProblems([prepare({ url: 'blob:https://app.example.test/1' }), recognise()], URL_OK, 'wasm').join(';'), /worker from blob:/);
  assert.match(ocrWorkerProblems([prepare({ terminated: true }), recognise()], URL_OK, 'wasm').join(';'), /terminated after a successful read/);
  assert.match(ocrWorkerProblems([prepare({ sent: ['prepare', 'recognize'] }), recognise()], URL_OK, 'wasm').join(';'), /unexpected role/);
  assert.match(ocrWorkerProblems([prepare(), recognise({ sent: [] })], URL_OK, 'wasm').join(';'), /unexpected role/);
});
