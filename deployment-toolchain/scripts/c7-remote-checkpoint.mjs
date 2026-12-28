import { createHash } from 'node:crypto';

const CHUNK = 200_000;
const MAX_CHUNKS = 64;
const hash = (text) => createHash('sha256').update(text).digest('hex');

function ref(db, runId) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(runId || '')) throw Error('INVALID_RUN_ID');
  return db.doc(`c7MetricOperatorRuns/${runId}`);
}

export async function loadCheckpoint(db, runId, generation) {
  const root = ref(db, runId);
  const pointer = await root.get();
  if (!pointer.exists) return { version: 0, state: null };
  if (pointer.get('generation') !== generation || pointer.get('schemaVersion') !== 1)
    throw Error('CHECKPOINT_IDENTITY_MISMATCH');
  const version = pointer.get('version');
  const digest = pointer.get('digest');
  const count = pointer.get('chunks');
  if (!Number.isSafeInteger(version) || version < 1 || !/^[a-f0-9]{64}$/.test(digest || '')
      || !Number.isInteger(count) || count < 1 || count > MAX_CHUNKS)
    throw Error('INVALID_CHECKPOINT_POINTER');
  const snapshots = await db.getAll(...Array.from({ length: count }, (_, i) =>
    root.collection('checkpoints').doc(digest).collection('chunks').doc(String(i))));
  if (snapshots.some((snap, i) => !snap.exists || snap.get('schemaVersion') !== 1
      || snap.get('index') !== i || typeof snap.get('text') !== 'string'
      || snap.get('text').length < 1 || snap.get('text').length > CHUNK
      || (i < count - 1 && snap.get('text').length !== CHUNK)))
    throw Error('CHECKPOINT_CHUNK_MISSING');
  const content = snapshots.map((snap) => snap.get('text')).join('');
  if (hash(content) !== digest) throw Error('CHECKPOINT_DIGEST_MISMATCH');
  const state = JSON.parse(content);
  if (state.generation !== generation) throw Error('CHECKPOINT_IDENTITY_MISMATCH');
  return { version, state };
}

export async function saveCheckpoint(db, runId, generation, expectedVersion, state) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0
      || state?.generation !== generation) throw Error('INVALID_CHECKPOINT_SAVE');
  const content = JSON.stringify(state);
  const chunks = content.match(new RegExp(`[\\s\\S]{1,${CHUNK}}`, 'g')) || [];
  if (chunks.length < 1 || chunks.length > MAX_CHUNKS)
    throw Error('CHECKPOINT_SIZE_LIMIT');
  const digest = hash(content);
  const root = ref(db, runId);
  const checkpoint = root.collection('checkpoints').doc(digest);
  for (let i = 0; i < chunks.length; i += 1) {
    const chunkRef = checkpoint.collection('chunks').doc(String(i));
    const prior = await chunkRef.get();
    if (prior.exists) {
      if (prior.get('index') !== i || prior.get('text') !== chunks[i])
        throw Error('CHECKPOINT_CHUNK_CONFLICT');
    } else {
      try { await chunkRef.create({ schemaVersion: 1, index: i, text: chunks[i] }); }
      catch (error) {
        const concurrent = await chunkRef.get();
        if (!concurrent.exists || concurrent.get('text') !== chunks[i]) throw error;
      }
    }
  }
  return db.runTransaction(async (tx) => {
    const current = await tx.get(root);
    if (current.exists && (current.get('generation') !== generation
        || current.get('version') !== expectedVersion))
      throw Error('CHECKPOINT_VERSION_CONFLICT');
    if (!current.exists && expectedVersion !== 0) throw Error('CHECKPOINT_VERSION_CONFLICT');
    const next = { schemaVersion: 1, generation, version: expectedVersion + 1,
      digest, chunks: chunks.length };
    if (current.exists) tx.update(root, next); else tx.create(root, next);
    return { version: next.version, digest };
  });
}
