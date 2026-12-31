import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertDemoFixtureTarget } from './c7-fresh-synthetic-fixture.mjs';

test('synthetic fixture is restricted to loopback demo emulators without credentials', () => {
  const demo = { GCLOUD_PROJECT: 'demo-trennex', FIREBASE_PROJECT_ID: 'demo-trennex',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' };
  assert.doesNotThrow(() => assertDemoFixtureTarget(demo));
  for (const drift of [
    { GCLOUD_PROJECT: 'trennex-c7-staging' },
    { FIREBASE_PROJECT_ID: 'trennex-c7-staging' },
    { FIRESTORE_EMULATOR_HOST: '0.0.0.0:8080' },
    { FIREBASE_AUTH_EMULATOR_HOST: 'example.com:9099' },
    { GOOGLE_APPLICATION_CREDENTIALS: 'credential.json' },
  ]) assert.throws(() => assertDemoFixtureTarget({ ...demo, ...drift }),
    /C7_SYNTHETIC_FIXTURE_DEMO_ONLY/);
});
