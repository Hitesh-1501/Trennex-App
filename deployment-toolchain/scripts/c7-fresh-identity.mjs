import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const config = JSON.parse(readFileSync(new URL('../c7-fresh-environment.json', import.meta.url)));
export const FRESH_PROJECT = config.projectId;
export const REGION = config.region;
export const RELEASE_SHA = /^[0-9a-f]{40}$/;
export const OPERATION_ID = /^[A-Za-z0-9_-]{8,80}$/;
const REPOSITORY = 'Hitesh-1501/Trennex-App';

export function assertFreshConfig() {
  if (config.schemaVersion !== 1 || config.kind !== 'FRESH_C7_STAGING'
      || config.projectId !== 'trennex-c7-staging'
      || config.region !== 'asia-south1'
      || config.androidApplicationId !== 'com.example.trennex.c7staging'
      || config.webMode !== 'c7-staging')
    throw Error('C7_FRESH_REVIEWED_CONFIG_DRIFT');
  return config;
}

export function assertFreshExecution({ project, releaseSha, runId },
  env = process.env) {
  assertFreshConfig();
  if (project !== FRESH_PROJECT || !RELEASE_SHA.test(releaseSha || '')
      || !OPERATION_ID.test(runId || '') || env.GITHUB_ACTIONS !== 'true'
      || env.GITHUB_REF !== 'refs/heads/master'
      || env.GITHUB_SHA !== releaseSha || env.GITHUB_REPOSITORY !== REPOSITORY
      || env.GCLOUD_PROJECT !== FRESH_PROJECT
      || env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_PROJECT !== FRESH_PROJECT
      || env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== FRESH_PROJECT
      || env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST
      || env.FIREBASE_STORAGE_EMULATOR_HOST || env.FUNCTIONS_EMULATOR)
    throw Error('C7_FRESH_EXECUTION_DENIED');
}

export function parseFreshArgs(argv) {
  if (argv.length !== 8 || argv[0] !== '--mode' || argv[2] !== '--project'
      || argv[4] !== '--release-sha' || argv[6] !== '--run-id')
    throw Error('C7_FRESH_ARGUMENTS_INVALID');
  return { mode: argv[1], project: argv[3], releaseSha: argv[5], runId: argv[7] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const args = parseFreshArgs(process.argv.slice(2));
    assertFreshExecution(args);
    process.stdout.write('Reviewed fresh C7 execution identity accepted.\n');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
