// @synclife/contracts - shared types, validators and fixtures (v0.1).
// Changes go through the lead (docs/WORKSTREAMS.md, "Changing the contract").
// v0.2.0: landed sprint 2. v0.3.0: conditionally approved by ChatGPT review 02 (2 Dec 2026),
// implemented sprint 4; additive only (tests/v03.test.ts proves v0.2 payloads still parse).
export const CONTRACT_VERSION = '0.3.0';

export * from './primitives';
export * from './model';
export * from './repository';
export * from './engine';
export * from './rota';
export * from './platform';
export * from './pairing';
export * from './schemas';
