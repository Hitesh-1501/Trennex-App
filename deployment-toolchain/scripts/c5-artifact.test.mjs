import test from 'node:test';
import assert from 'node:assert/strict';
import { compare } from './c5-artifact.mjs';

test('reviewed C5 manifest rejects export, index and source drift', () => {
  const base = { schemaVersion: 1, target: 'trennex-staging-ebbeb',
    exports: ['a'], indexes: [{ collectionGroup: 'x' }], fieldOverrides: [],
    sharpVersion: '0.35.6', files: { 'functions/index.js': 'a'.repeat(64) } };
  compare(base, structuredClone(base));
  for (const changed of [
    { ...base, exports: ['b'] },
    { ...base, indexes: [{ collectionGroup: 'y' }] },
    { ...base, files: { 'functions/index.js': 'b'.repeat(64) } },
    { ...base, target: 'trennex-production' },
  ]) assert.throws(() => compare(changed, base));
});
