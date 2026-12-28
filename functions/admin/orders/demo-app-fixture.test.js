'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('demo app fixture fails before SDK access without both loopback emulators', () => {
  const script = path.join(__dirname, 'demo-app-fixture.js');
  for (const env of [
    { GCLOUD_PROJECT: 'trennex-staging-ebbeb', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
    { GCLOUD_PROJECT: 'demo-trennex', FIRESTORE_EMULATOR_HOST: 'staging.example:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
    { GCLOUD_PROJECT: 'demo-trennex', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' },
  ]) {
    const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DEMO_EMULATORS_REQUIRED/);
  }
});
