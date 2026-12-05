import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const requiredConfig = ['functions', 'firestore', 'storage', 'emulators'];
const roots = ['firebase.json', 'firestore.rules', 'firestore.indexes.json', 'storage.rules'];
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const slash = (path) => path.split(sep).join('/');
const within = (base, path) => path === base || path.startsWith(`${base}${sep}`);

function trackedFunctions() {
  const output = execFileSync('git', ['ls-files', '-z', '--', 'functions'], { cwd: repo });
  return output.toString('utf8').split('\0').filter(Boolean).map(slash).sort();
}

async function walk(root, directory = root, prefix = '', files = [], skipNodeModules = false) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (skipNodeModules && rel === 'node_modules') continue;
    const absolute = join(directory, entry.name);
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) {
      if (rel === '.bin' || rel.startsWith('.bin/') || rel.endsWith('/.bin') || rel.includes('/.bin/')) continue;
      throw Error(`Symlink rejected: ${rel}.`);
    }
    if (stat.isDirectory()) {
      if (rel === '.bin' || rel.endsWith('/.bin')) continue;
      await walk(root, absolute, rel, files, skipNodeModules);
    } else if (stat.isFile()) files.push(rel);
    else throw Error(`Non-regular file rejected: ${rel}.`);
  }
  return files;
}

function forbidden(path) {
  return /(^|\/)(?:\.env(?:\.|$)|gha-creds-|firebase-debug|firestore-debug|storage-debug|.*\.pem$|.*\.key$|.*\.jks$|.*\.keystore$)/i.test(path)
    || path.includes('..') || path.startsWith('/') || path.includes('\\');
}

export async function validateSource(source = repo) {
  const config = JSON.parse(await readFile(join(source, 'firebase.json'), 'utf8'));
  if (requiredConfig.some((key) => !(key in config)) || Object.keys(config).some((key) => !requiredConfig.includes(key))
      || JSON.stringify(config.functions) !== JSON.stringify({ source: 'functions' })
      || JSON.stringify(config.firestore) !== JSON.stringify({ rules: 'firestore.rules', indexes: 'firestore.indexes.json' })
      || JSON.stringify(config.storage) !== JSON.stringify({ rules: 'storage.rules' })) {
    throw Error('Firebase deployment config changed or contains hooks.');
  }
  const indexes = JSON.parse(await readFile(join(source, 'firestore.indexes.json'), 'utf8'));
  if (!Array.isArray(indexes.indexes) || indexes.indexes.length !== 26) throw Error('Composite index inventory changed.');
  const functions = await walk(join(source, 'functions'), join(source, 'functions'), '', [], true);
  const sourceFiles = functions.filter((name) => !name.startsWith('node_modules/'))
    .map((name) => `functions/${name}`).sort();
  const tracked = trackedFunctions();
  if (sourceFiles.length !== tracked.length || sourceFiles.some((name, index) => name !== tracked[index])
      || sourceFiles.some(forbidden)) throw Error('Unexpected, missing or sensitive Functions source.');
  const exports = Object.keys(require(join(source, 'functions', 'index.js'))).sort();
  if (exports.length !== 22 || exports.some((name) => !/^[A-Za-z][A-Za-z0-9]*$/.test(name))) {
    throw Error('Callable export inventory changed.');
  }
  return { sourceFiles, exports, indexes: indexes.indexes.length };
}

async function copyRegularTree(source, target, prefix, copied) {
  for (const rel of await walk(source)) {
    const output = `${prefix}/${rel}`;
    if (forbidden(output)) throw Error(`Sensitive artifact path rejected: ${output}.`);
    const destination = join(target, output);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(source, rel), destination);
    copied.push(output);
  }
}

async function listPayloadFiles(root) {
  const files = await walk(root);
  return files.filter((file) => file !== 'manifest.json').sort();
}

export async function buildArtifact(target, commit, source = repo) {
  if (!/^[a-f0-9]{40}$/.test(commit) || within(repo, resolve(target))) {
    // The payload must live outside the checkout so it cannot enter Git by accident.
    throw Error('Invalid commit or artifact destination.');
  }
  const inventory = await validateSource(source);
  const sourceFiles = [...roots, ...inventory.sourceFiles,
    'deployment-toolchain/package.json', 'deployment-toolchain/package-lock.json',
    'deployment-toolchain/deployment-audit-policy.json',
    'deployment-toolchain/scripts/security.mjs', 'deployment-toolchain/scripts/artifact.mjs',
    'functions/package.json', 'functions/package-lock.json'];
  await mkdir(target, { recursive: true });
  for (const rel of [...new Set(sourceFiles)]) {
    if (forbidden(rel)) throw Error(`Sensitive source path rejected: ${rel}.`);
    const destination = join(target, rel);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(source, rel), destination);
  }
  const copied = [];
  await copyRegularTree(join(source, 'deployment-toolchain', 'node_modules'), target,
    'deployment-toolchain/node_modules', copied);
  await copyRegularTree(join(source, 'functions', 'node_modules'), target,
    'functions/node_modules', copied);
  const files = await listPayloadFiles(target);
  const hashes = {};
  for (const rel of files) hashes[rel] = sha(await readFile(join(target, rel)));
  const manifest = { schemaVersion: 1, commit, project: 'trennex-staging-ebbeb',
    lockSha256: hashes['deployment-toolchain/package-lock.json'],
    sourceFiles: inventory.sourceFiles, exports: inventory.exports, indexCount: inventory.indexes,
    files: hashes };
  const bytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  await writeFile(join(target, 'manifest.json'), bytes);
  return { digest: sha(bytes), fileCount: files.length, manifest };
}

export async function verifyArtifact(target, expectedDigest, expectedCommit, expectedLockSha) {
  const bytes = await readFile(join(target, 'manifest.json'));
  if (sha(bytes) !== expectedDigest) throw Error('Artifact manifest digest mismatch.');
  const manifest = JSON.parse(bytes);
  if (manifest.schemaVersion !== 1 || manifest.project !== 'trennex-staging-ebbeb'
      || manifest.commit !== expectedCommit || manifest.lockSha256 !== expectedLockSha
      || manifest.indexCount !== 26 || !Array.isArray(manifest.exports) || manifest.exports.length !== 22
      || !Array.isArray(manifest.sourceFiles)
      || manifest.lockSha256 !== manifest.files?.['deployment-toolchain/package-lock.json']) {
    throw Error('Artifact identity or inventory mismatch.');
  }
  const files = await listPayloadFiles(target);
  const expectedFiles = Object.keys(manifest.files).sort();
  const allowedToolFiles = new Set(['deployment-toolchain/package.json',
    'deployment-toolchain/package-lock.json', 'deployment-toolchain/deployment-audit-policy.json',
    'deployment-toolchain/scripts/security.mjs', 'deployment-toolchain/scripts/artifact.mjs']);
  const allowedSource = new Set(manifest.sourceFiles);
  if (expectedFiles.some((file) => !(roots.includes(file) || allowedToolFiles.has(file)
      || allowedSource.has(file) || file.startsWith('functions/node_modules/')
      || file.startsWith('deployment-toolchain/node_modules/')))) {
    throw Error('Artifact contains unapproved path.');
  }
  if (files.length !== expectedFiles.length || files.some((file, i) => file !== expectedFiles[i])) {
    throw Error('Artifact file set changed.');
  }
  for (const rel of files) {
    if (forbidden(rel) || sha(await readFile(join(target, rel))) !== manifest.files[rel]) {
      throw Error(`Artifact file changed: ${rel}.`);
    }
  }
  const config = JSON.parse(await readFile(join(target, 'firebase.json'), 'utf8'));
  if (requiredConfig.some((key) => !(key in config))
      || Object.keys(config).some((key) => !requiredConfig.includes(key))
      || JSON.stringify(config.functions) !== JSON.stringify({ source: 'functions' })
      || JSON.stringify(config.firestore) !== JSON.stringify({ rules: 'firestore.rules', indexes: 'firestore.indexes.json' })
      || JSON.stringify(config.storage) !== JSON.stringify({ rules: 'storage.rules' })) {
    throw Error('Artifact Firebase config changed.');
  }
  return manifest;
}

async function main() {
  const [command, target, arg1, arg2, arg3] = process.argv.slice(2);
  if (command === 'build') {
    const result = await buildArtifact(resolve(target), arg1, arg2 ? resolve(arg2) : repo);
    console.log(JSON.stringify({ digest: result.digest, fileCount: result.fileCount }));
  } else if (command === 'verify') {
    await verifyArtifact(resolve(target), arg1, arg2, arg3);
    console.log('Deployment artifact verified.');
  } else if (command === 'pack-check') {
    const source = resolve(target);
    const { prepareFunctionsUpload } = require(join(source, 'deployment-toolchain/node_modules/firebase-tools/lib/deploy/functions/prepareFunctionsUpload.js'));
    const result = await prepareFunctionsUpload(source, join(source, 'functions'), {}, [], undefined);
    try {
      const inspect = execFileSync(process.platform === 'win32' ? 'tar' : 'python3',
        process.platform === 'win32' ? ['-tf', result.pathToSource]
          : ['-c', 'import sys,zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', result.pathToSource],
        { encoding: 'utf8' });
      const packaged = inspect.trim().split(/\r?\n/).filter(Boolean).sort();
      const sourceFiles = (await walk(join(source, 'functions'), join(source, 'functions'), '', [], true))
        .filter((file) => !file.startsWith('node_modules/')).sort();
      if (packaged.length !== sourceFiles.length || packaged.some((name, i) => name !== sourceFiles[i])) {
        throw Error('Actual Firebase Functions ZIP differs from reviewed source manifest.');
      }
      console.log(`Firebase CLI packaged ${packaged.length} reviewed Functions source files.`);
    } finally { await rm(result.pathToSource, { force: true }); }
  } else throw Error('Use build TARGET COMMIT, verify TARGET DIGEST COMMIT LOCK_SHA, or pack-check TARGET.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(`Artifact validation failed: ${error.message}`); process.exitCode = 1; });
}
