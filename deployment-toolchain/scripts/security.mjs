import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const expiryCap = Date.parse('2026-12-12T00:00:00.000Z');
const project = 'trennex-staging-ebbeb';
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const record = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`Invalid ${label}.`);
  return value;
};
const sameSet = (actual, expected, label) => {
  if (!Array.isArray(actual) || !Array.isArray(expected)
      || actual.length !== expected.length || new Set(actual).size !== actual.length
      || actual.some((item) => !expected.includes(item))) throw Error(`Unexpected ${label}.`);
};
const hex = (value, length) => typeof value === 'string'
  && new RegExp(`^[a-f0-9]{${length}}$`).test(value);

export function validatePolicy(policy, now = new Date()) {
  record(policy, 'deployment policy');
  if (policy.schemaVersion !== 1 || policy.project !== project
      || policy.cliVersion !== '15.35.0' || policy.reviewedOn !== '2026-12-05'
      || policy.scope !== 'One-time C4.6.2 staging deployment risk exception only; never routine staging or production.'
      || typeof policy.rationale !== 'string' || policy.rationale.length < 80
      || !hex(policy.lockSha256, 64) || !Number.isFinite(Date.parse(policy.expiresAt))
      || Date.parse(policy.expiresAt) > expiryCap || Date.parse(policy.expiresAt) <= Date.parse(policy.reviewedOn)
      || !(now instanceof Date) || !Number.isFinite(now.getTime())) throw Error('Invalid deployment policy.');
  if (now.getTime() >= Date.parse(policy.expiresAt)) throw Error('Deployment exception expired.');
  return policy;
}

export function validateAudit({ report, lockfile, lockfileBytes, policy, mode = 'strict', auditExitCode, now = new Date() }) {
  if (!['strict', 'controlled'].includes(mode)) throw Error('Invalid audit mode.');
  record(report, 'npm audit report');
  if ('error' in report || report.auditReportVersion !== 2) throw Error('Audit unavailable or unsupported.');
  record(lockfile, 'lockfile');
  record(lockfile.packages, 'lockfile packages');
  const findings = record(report.vulnerabilities, 'audit findings');
  const counts = record(record(report.metadata, 'audit metadata').vulnerabilities, 'audit counts');
  const names = Object.keys(findings);
  const actualCounts = { low: 0, moderate: 0, high: 0, critical: 0 };
  for (const name of names) {
    const severity = record(findings[name], `${name} finding`).severity;
    if (!(severity in actualCounts)) throw Error(`Invalid severity for ${name}.`);
    actualCounts[severity]++;
  }
  if (counts.total !== names.length || counts.info !== 0
      || Object.keys(actualCounts).some((severity) => counts[severity] !== actualCounts[severity])) {
    throw Error('Audit counts do not match findings.');
  }
  if (actualCounts.critical > 0) throw Error('Critical finding rejected.');
  if (auditExitCode !== (names.length ? 1 : 0)) throw Error('Audit exit status mismatch.');
  if (mode === 'strict') {
    if (names.length) throw Error('Strict deployment audit requires zero findings.');
    return { findings: 0, advisories: 0 };
  }
  validatePolicy(policy, now);
  if (sha256(lockfileBytes) !== policy.lockSha256) throw Error('Deployment lockfile SHA-256 mismatch.');
  if (lockfile.packages['']?.dependencies?.['firebase-tools'] !== policy.cliVersion
      || lockfile.packages['node_modules/firebase-tools']?.version !== policy.cliVersion) {
    throw Error('Firebase CLI version drift.');
  }
  const expected = record(policy.findings, 'reviewed findings');
  sameSet(names, Object.keys(expected), 'finding packages');
  const expectedCounts = record(policy.counts, 'reviewed counts');
  if (Object.keys(actualCounts).some((severity) => actualCounts[severity] !== expectedCounts[severity])
      || names.length !== expectedCounts.total) throw Error('Reviewed finding counts changed.');
  let advisories = 0;
  for (const name of names) {
    const finding = findings[name];
    const approved = record(expected[name], `reviewed ${name}`);
    if (finding.name !== name || finding.severity !== approved.severity || !Array.isArray(finding.via)) {
      throw Error(`Finding metadata changed for ${name}.`);
    }
    const nodes = record(approved.nodes, `reviewed nodes for ${name}`);
    sameSet(finding.nodes, Object.keys(nodes), `installed nodes for ${name}`);
    for (const node of finding.nodes) {
      if (lockfile.packages[node]?.version !== nodes[node]) throw Error(`Version drift for ${name}: ${node}.`);
    }
    const roots = record(approved.advisories, `reviewed advisories for ${name}`);
    const actualRoots = [];
    const inherited = [];
    for (const via of finding.via) {
      if (typeof via === 'string') {
        if (!findings[via]) throw Error(`Unknown inherited source for ${name}.`);
        inherited.push(via);
      } else {
        record(via, `root advisory for ${name}`);
        const match = /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9-]+)$/.exec(via.url);
        if (!match || roots[match[1]] !== via.severity || via.name !== name) {
          throw Error(`Unexpected root advisory for ${name}.`);
        }
        actualRoots.push(match[1]);
      }
    }
    sameSet(actualRoots, Object.keys(roots), `root advisories for ${name}`);
    const inheritedMatches = (reviewed) => Array.isArray(reviewed)
      && inherited.length === reviewed.length && new Set(inherited).size === inherited.length
      && inherited.every((source) => reviewed.includes(source));
    if (approved.alternateInheritedFrom !== undefined
        && (name !== '@google-cloud/pubsub'
          || !Array.isArray(approved.alternateInheritedFrom)
          || approved.alternateInheritedFrom.length !== 2
          || !approved.alternateInheritedFrom.includes('@opentelemetry/core')
          || !approved.alternateInheritedFrom.includes('google-gax')
          || !lockfile.packages['node_modules/@google-cloud/pubsub']?.dependencies?.['google-gax']
          || !lockfile.packages['node_modules/google-gax'])) {
      throw Error(`Invalid reviewed alternate inherited paths for ${name}.`);
    }
    if (!inheritedMatches(approved.inheritedFrom)
        && !inheritedMatches(approved.alternateInheritedFrom)) {
      throw Error(`Unexpected inherited paths for ${name}.`);
    }
    advisories += actualRoots.length;
  }
  return { findings: names.length, advisories };
}

export function validateAuthorization({ policy, event, ref, runAttempt, commit, approvedCommit,
  artifactDigest, approvedDigest, approvalId, dispatchApprovalId, ownerApproval, bucket,
  stagingProjectNumber, target, now = new Date() }) {
  validatePolicy(policy, now);
  if (event !== 'workflow_dispatch' || ref !== 'refs/heads/master' || runAttempt !== 1) {
    throw Error('Controlled deployment requires first-attempt manual master dispatch.');
  }
  if (!hex(commit, 40) || approvedCommit !== commit) throw Error('Reviewed commit mismatch.');
  if (!hex(artifactDigest, 64) || approvedDigest !== artifactDigest) throw Error('Artifact digest mismatch.');
  if (target !== project || ownerApproval !== 'yes') throw Error('Staging target or owner approval missing.');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(approvalId ?? '')) {
    throw Error('Invalid one-time authorization ID.');
  }
  if (dispatchApprovalId !== approvalId) throw Error('Dispatch authorization ID mismatch.');
  if (!/^trennex-staging-ebbeb-[a-z0-9-]{3,50}$/.test(bucket ?? '')) {
    throw Error('Staging-only claim bucket not approved.');
  }
  if (!/^[0-9]{6,20}$/.test(stagingProjectNumber ?? '')) throw Error('Staging project number missing.');
  return { bucket, stagingProjectNumber,
    objectName: `c4-controlled-staging/one-use/${approvalId}`, commit, artifactDigest };
}

export async function claimOnce({ authorization, token, fetchImpl = fetch }) {
  if (!authorization?.bucket || !authorization?.objectName || !authorization?.stagingProjectNumber || !token) {
    throw Error('Claim credentials missing.');
  }
  const metadata = await fetchImpl(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(authorization.bucket)}`,
    { headers: { Authorization: `Bearer ${token}` } });
  if (!metadata.ok || String((await metadata.json()).projectNumber) !== authorization.stagingProjectNumber) {
    throw Error('Claim bucket is not verified in the staging project.');
  }
  const url = new URL(`https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(authorization.bucket)}/o`);
  url.searchParams.set('uploadType', 'media');
  url.searchParams.set('name', authorization.objectName);
  url.searchParams.set('ifGenerationMatch', '0');
  const response = await fetchImpl(url, { method: 'POST', headers: {
    Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ claimedAt: new Date().toISOString(), oneUse: true,
    commit: authorization.commit, artifactDigest: authorization.artifactDigest }) });
  if (response.status === 412) throw Error('One-time authorization already claimed.');
  if (!response.ok) throw Error(`One-time claim failed: HTTP ${response.status}.`);
  return true;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const policy = JSON.parse(await readFile(new URL('../deployment-audit-policy.json', import.meta.url), 'utf8'));
  if (command === 'audit') {
    const [mode, reportPath, auditExitText] = args;
    if (!['strict', 'controlled'].includes(mode) || !reportPath || !/^[01]$/.test(auditExitText ?? '')) {
      throw Error('Use: security.mjs audit strict|controlled REPORT_JSON AUDIT_EXIT_CODE');
    }
    const [reportBytes, lockfileBytes] = await Promise.all([
      readFile(reportPath), readFile(new URL('../package-lock.json', import.meta.url)),
    ]);
    const result = validateAudit({ report: JSON.parse(reportBytes), lockfile: JSON.parse(lockfileBytes),
      lockfileBytes, policy, mode, auditExitCode: Number(auditExitText) });
    console.log(`Deployment ${mode} audit: ${result.findings} findings, ${result.advisories} root advisories.`);
    return;
  }
  if (command === 'authorize' || command === 'claim') {
    const env = process.env;
    const authorization = validateAuthorization({ policy, event: env.GITHUB_EVENT_NAME,
      ref: env.GITHUB_REF, runAttempt: Number(env.GITHUB_RUN_ATTEMPT), commit: env.GITHUB_SHA,
      approvedCommit: env.C4_APPROVED_COMMIT, artifactDigest: env.C4_ARTIFACT_DIGEST,
      approvedDigest: env.C4_APPROVED_ARTIFACT_DIGEST, approvalId: env.C4_APPROVAL_ID,
      dispatchApprovalId: env.C4_DISPATCH_APPROVAL_ID,
      ownerApproval: env.C4_OWNER_APPROVED, bucket: env.C4_CLAIM_BUCKET,
      stagingProjectNumber: env.C4_STAGING_PROJECT_NUMBER, target: env.C4_PROJECT });
    if (command === 'claim') {
      const { GoogleAuth } = createRequire(new URL('../package.json', import.meta.url))('google-auth-library');
      const client = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/devstorage.read_write'] }).getClient();
      const accessToken = await client.getAccessToken();
      await claimOnce({ authorization, token: accessToken.token });
      console.log('One-time staging authorization atomically claimed.');
    } else console.log('Reviewed staging authorization inputs validated; claim still required.');
    return;
  }
  throw Error('Use audit, authorize or claim.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => { console.error(`Controlled deployment validation failed: ${error.message}`); process.exitCode = 1; });
}
