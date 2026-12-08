import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const require = createRequire(import.meta.url);
const { prepareFunctionsUpload } = require('../node_modules/firebase-tools/lib/deploy/functions/prepareFunctionsUpload.js');
const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'functions'], { cwd: repo })
  .toString('utf8').split('\0').filter(Boolean);
const expected = tracked.map((path) => path.replace(/^functions[\\/]/, '').replaceAll('\\', '/')).sort();
const clean = await mkdtemp(join(tmpdir(), 'trennex-c4-pack-clean-'));
let archive;
try {
  for (const path of tracked) {
    const destination = join(clean, path);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(join(repo, path), destination);
  }
  const result = await prepareFunctionsUpload(clean, join(clean, 'functions'), {}, [], undefined);
  archive = result.pathToSource;
  const list = process.platform === 'win32'
    ? execFileSync('tar', ['-tf', archive], { encoding: 'utf8' })
    : execFileSync('python3', ['-c', 'import sys,zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))', archive], { encoding: 'utf8' });
  const actual = list.trim().split(/\r?\n/).filter(Boolean).sort();
  if (actual.length !== expected.length || actual.some((path, index) => path !== expected[index])) {
    throw Error('Firebase CLI ZIP entries differ from tracked Functions source.');
  }
  const cliVersion = require(
    '../node_modules/firebase-tools/package.json'
  ).version;

  console.log(
    `Firebase CLI ${cliVersion} ZIP packaging matched ${actual.length} tracked Functions files.`
  );
} finally {
  if (archive) await rm(archive, { force: true });
  await rm(clean, { recursive: true, force: true });
}
