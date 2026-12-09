import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, copyFile, readFile, rm } from 'node:fs/promises';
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
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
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
  const linuxDigests = process.platform === 'win32' ? null : JSON.parse(execFileSync(
    'python3', ['-c', 'import hashlib,json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist()}))', archive],
    { encoding: 'utf8' }
  ));
  for (const source of tracked) {
    const path = source.replace(/^functions[\\/]/, '').replaceAll('\\', '/');
    const packedHash = process.platform === 'win32'
      ? sha(execFileSync('tar', ['-xOf', archive, path]))
      : linuxDigests[path];
    if (packedHash !== sha(await readFile(join(repo, source)))) {
      throw Error(`Firebase CLI ZIP content differs from reviewed Functions source: ${path}`);
    }
  }
  const cliVersion = require(
    '../node_modules/firebase-tools/package.json'
  ).version;

  console.log(
    `Firebase CLI ${cliVersion} ZIP packaging matched ${actual.length} tracked Functions files and bytes.`
  );
} finally {
  if (archive) await rm(archive, { force: true });
  await rm(clean, { recursive: true, force: true });
}
