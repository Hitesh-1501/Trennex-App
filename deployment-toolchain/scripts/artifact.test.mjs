import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyArtifact } from './artifact.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');

test('artifact verifier rejects file tampering, wrong digest and extra files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trennex-c4-artifact-test-'));
  try {
    const config = JSON.stringify({ functions: { source: 'functions' },
      firestore: { rules: 'firestore.rules', indexes: 'firestore.indexes.json' },
      storage: { rules: 'storage.rules' }, emulators: {} });
    await writeFile(join(root, 'firebase.json'), config);
    await mkdir(join(root, 'deployment-toolchain'));
    await writeFile(join(root, 'deployment-toolchain/package-lock.json'), 'lock');
    const commit = 'a'.repeat(40);
    const lockSha = sha('lock');
    const manifest = { schemaVersion: 1, project: 'trennex-staging-ebbeb', commit,
      lockSha256: lockSha, indexCount: 26, exports: Array.from({ length: 22 }, (_, i) => `callable${i}`),
      sourceFiles: [], files: { 'firebase.json': sha(config),
        'deployment-toolchain/package-lock.json': lockSha } };
    const bytes = `${JSON.stringify(manifest)}\n`;
    await writeFile(join(root, 'manifest.json'), bytes);
    const digest = sha(bytes);
    await verifyArtifact(root, digest, commit, lockSha);
    await assert.rejects(verifyArtifact(root, 'c'.repeat(64), commit, lockSha), /digest mismatch/);
    await writeFile(join(root, 'firebase.json'), `${config} `);
    await assert.rejects(verifyArtifact(root, digest, commit, lockSha), /Artifact file changed/);
    await writeFile(join(root, 'firebase.json'), config);
    await writeFile(join(root, 'surprise.txt'), 'unexpected');
    await assert.rejects(verifyArtifact(root, digest, commit, lockSha), /file set changed/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
