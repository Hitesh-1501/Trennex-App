'use strict';

// Run the five-callable test only when Firebase CLI has a local override for
// every bound order cursor secret. The CLI otherwise attempts Secret Manager.
const { spawnSync } = require('node:child_process');
const { readFileSync, existsSync, mkdirSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..', '..');
const preflightMissingMode = process.argv.length === 3
  && process.argv[2] === '--preflight-missing';
const secretPath = path.join(root, 'functions', preflightMissingMode
  ? '.secret.c7-intentionally-missing' : '.secret.local');
const cliPath = path.join(root, 'firebase-tests', 'node_modules',
  'firebase-tools', 'lib', 'bin', 'firebase.js');

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
const inventoryMode = process.argv.length === 3 && process.argv[2] === '--inventory';
const metricMode = process.argv.length === 3 && process.argv[2] === '--metric';
const scheduledMode = process.argv.length === 3 && process.argv[2] === '--scheduled';
const loadMode = process.argv.length === 3 && process.argv[2] === '--load';
const recoveryInitializationMode = process.argv.length === 3
  && process.argv[2] === '--recovery-initialization';
const recoveryProcessorMode = process.argv.length === 3
  && process.argv[2] === '--recovery-processor';
const recoveryCertificateMode = process.argv.length === 3
  && process.argv[2] === '--recovery-certificate';
const marketingMode = process.argv.length === 3 && process.argv[2] === '--marketing';
const integrationMode = process.argv.length === 3 && process.argv[2] === '--integration';
const webOrdersMode = process.argv.length === 3 && process.argv[2] === '--web-orders';
const mutationMode = process.argv.length === 3 && process.argv[2] === '--mutations';
const checkpointMode = process.argv.length === 3 && process.argv[2] === '--checkpoint';
const resolutionMode = process.argv.length === 3 && process.argv[2] === '--resolution';
const reviewMode = process.argv.length === 3 && process.argv[2] === '--reviews';
if (process.argv.length !== 2 && !inventoryMode && !metricMode && !scheduledMode
    && !loadMode && !recoveryInitializationMode && !recoveryProcessorMode
    && !recoveryCertificateMode && !marketingMode && !integrationMode
    && !preflightMissingMode && !webOrdersMode && !checkpointMode && !mutationMode
    && !resolutionMode && !reviewMode)
  fail('Unsupported runner arguments.');
if (!existsSync(secretPath)) fail('Local order cursor secret override is missing. Emulator not started.');
const ignored = spawnSync('git', ['check-ignore', '-q', '--', 'functions/.secret.local'],
  { cwd: root, stdio: 'ignore' });
if (ignored.status !== 0) fail('Local secret file is not Git ignored. Emulator not started.');
const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', 'functions/.secret.local'],
  { cwd: root, stdio: 'ignore' });
if (tracked.status === 0) fail('Local secret file is Git tracked. Emulator not started.');
let source;
try { source = readFileSync(secretPath, 'utf8'); } catch {
  fail('Local secret file cannot be read. Emulator not started.');
}
const match = /^ORDER_CURSOR_HMAC_KEY=([A-Za-z0-9+/_=-]{32,256})\r?\n?$/.exec(source);
if (!match || Buffer.byteLength(match[1], 'utf8') < 32) {
  fail('Local order cursor secret override is invalid. Emulator not started.');
}
if (!existsSync(cliPath)) fail('Local Firebase CLI is unavailable. Emulator not started.');
const command = inventoryMode
  ? 'node functions/admin/inventory/inventory-integration-test.js'
  : metricMode ? 'node functions/admin/dashboard/order-metrics/metric-emulator-test.js'
    : scheduledMode ? 'node functions/admin/dashboard/order-metrics/metric-scheduled-emulator-test.js'
      : loadMode ? 'node functions/admin/dashboard/order-metrics/metric-load-emulator-test.js'
        : recoveryInitializationMode
          ? 'node functions/admin/dashboard/order-metrics/metric-recovery-emulator-test.js initialization'
          : recoveryProcessorMode
            ? 'node functions/admin/dashboard/order-metrics/metric-recovery-emulator-test.js processor'
            : recoveryCertificateMode
              ? 'node functions/admin/dashboard/order-metrics/metric-recovery-emulator-test.js certificate'
        : marketingMode ? 'node functions/admin/marketing/marketing-integration-test.js'
          : integrationMode ? 'node functions/integration-test.js'
    : webOrdersMode ? 'node functions/admin/orders/web-order-service-emulator-test.js'
    : checkpointMode ? 'node functions/admin/dashboard/order-metrics/staging-checkpoint-emulator-test.js'
    : resolutionMode ? 'node functions/admin/orders/order-resolution-integration-test.js'
    : reviewMode ? 'node functions/customer/reviews/review-emulator-test.js'
    : mutationMode ? 'node functions/admin/orders/order-mutation-integration-test.js'
    : 'node functions/admin/orders/order-callable-integration-test.js';
const isolatedConfig = path.join(os.tmpdir(), 'trennex-demo-emulator-cloudsdk');
mkdirSync(isolatedConfig, { recursive: true });
const isolatedAppData = path.join(os.tmpdir(), 'trennex-demo-emulator-appdata');
mkdirSync(isolatedAppData, { recursive: true });
const env = { ...process.env, CI: 'true', CLOUDSDK_CONFIG: isolatedConfig,
  APPDATA: isolatedAppData, XDG_CONFIG_HOME: isolatedConfig };
delete env.GOOGLE_APPLICATION_CREDENTIALS;
delete env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE;
const child = spawnSync(process.execPath, [cliPath, 'emulators:exec', '--config',
  'firebase.json', '--project', 'demo-trennex', '--only',
  marketingMode || integrationMode ? 'auth,firestore,functions,storage' : 'auth,firestore,functions',
  command], { cwd: root, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
  env });
const output = `${child.stdout ?? ''}${child.stderr ?? ''}`;
process.stdout.write(output);
if (child.error) fail('Local emulator runner failed to start.');
if (/Trying to access secret|Unable to access secret environment variables|Secret Manager lookup/i
  .test(output)) fail('External Secret Manager lookup appeared in emulator output.');
if (child.status !== 0) process.exit(child.status || 1);
process.stdout.write('C7.2.2 isolation check: no Secret Manager lookup observed.\n');
