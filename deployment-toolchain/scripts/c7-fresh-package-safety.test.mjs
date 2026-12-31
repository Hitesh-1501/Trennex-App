import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCleanFunctionsPackage } from './c7-fresh-package-safety.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'deployment-toolchain/c7-source-manifest.json')));

test('predeploy guard refuses ignored local secret and unknown or changed source', () => {
  const directory = mkdtempSync(join(tmpdir(), 'c7-fresh-package-'));
  try {
    for (const name of Object.keys(manifest.files).filter((path) => path.startsWith('functions/'))) {
      const destination = join(directory, name.slice('functions/'.length));
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(root, name), destination);
    }
    assert.equal(assertCleanFunctionsPackage(directory),
      Object.keys(manifest.files).filter((path) => path.startsWith('functions/')).length);
    writeFileSync(join(directory, '.secret.local'), 'local-test-only');
    assert.throws(() => assertCleanFunctionsPackage(directory), /UNREVIEWED_FUNCTION_FILE/);
    rmSync(join(directory, '.secret.local'));
    writeFileSync(join(directory, 'index.js'), 'changed');
    assert.throws(() => assertCleanFunctionsPackage(directory), /LOCAL_FUNCTION_DRIFT/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
