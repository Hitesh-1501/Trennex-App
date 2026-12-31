import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalSha } from './c5-artifact.mjs';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const reviewed = JSON.parse(readFileSync(new URL('../c7-source-manifest.json', import.meta.url)));
const expected = new Map(Object.entries(reviewed.files)
  .filter(([name]) => name.startsWith('functions/'))
  .map(([name, hash]) => [name.slice('functions/'.length), hash]));

export function assertCleanFunctionsPackage(directory) {
  const found = new Set();
  function walk(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git'
          || /^firebase-debug(?:\..*)?\.log$/.test(entry.name)) continue;
      const full = join(path, entry.name);
      if (lstatSync(full).isSymbolicLink()) throw Error('C7_FRESH_SOURCE_SYMLINK_DENIED');
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const name = relative(directory, full).split(sep).join('/');
        if (!expected.has(name)) throw Error(`C7_FRESH_UNREVIEWED_FUNCTION_FILE:${name}`);
        if (canonicalSha(readFileSync(full), `functions/${name}`) !== expected.get(name))
          throw Error(`C7_FRESH_LOCAL_FUNCTION_DRIFT:${name}`);
        found.add(name);
      } else throw Error('C7_FRESH_SOURCE_TYPE_DENIED');
    }
  }
  walk(directory);
  if (found.size !== expected.size) throw Error('C7_FRESH_LOCAL_FUNCTION_MISSING');
  return found.size;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error('C7_FRESH_PACKAGE_ARGUMENTS_INVALID');
    console.log(`Reviewed Functions package is clean: ${assertCleanFunctionsPackage(join(root, 'functions'))} files.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
