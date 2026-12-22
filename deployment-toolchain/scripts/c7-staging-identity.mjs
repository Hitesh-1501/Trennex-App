export const PROJECT = 'trennex-staging-ebbeb';
export const REPOSITORY = 'Hitesh-1501/Trennex-App';
export const SHA = /^[0-9a-f]{40}$/;
export const ID = /^[A-Za-z0-9_-]{8,80}$/;

export function assertStagingIdentity({ project, releaseSha, runId, env = process.env }) {
  if (project !== PROJECT || !SHA.test(releaseSha || '') || !ID.test(runId || ''))
    throw Error('INVALID_STAGING_IDENTITY');
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/master'
      || env.GITHUB_SHA !== releaseSha || env.GITHUB_REPOSITORY !== REPOSITORY
      || env.GCLOUD_PROJECT !== PROJECT || env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_PROJECT !== PROJECT
      || env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== PROJECT
      || env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST
      || env.FIREBASE_STORAGE_EMULATOR_HOST || env.FUNCTIONS_EMULATOR)
    throw Error('UNTRUSTED_STAGING_EXECUTION');
}

export function parseArgs(argv) {
  if (argv.length !== 8 || argv[0] !== '--mode' || argv[2] !== '--project'
      || argv[4] !== '--release-sha' || argv[6] !== '--run-id')
    throw Error('INVALID_OPERATOR_ARGUMENTS');
  return { mode: argv[1], project: argv[3], releaseSha: argv[5], runId: argv[7] };
}
