import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateAudit } from './verify-emulator-audit.mjs';

const policy = JSON.parse(readFileSync(new URL('../emulator-audit-exception.json', import.meta.url)));
const reviewTime = new Date('2026-12-06T00:00:00.000Z');

function fixture() {
  const lockfile = { packages: {} };
  const vulnerabilities = {};
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 };
  for (const [name, approved] of Object.entries(policy.findings)) {
    for (const [node, version] of Object.entries(approved.nodes)) {
      lockfile.packages[node] = { version };
    }
    vulnerabilities[name] = {
      severity: approved.severity,
      nodes: Object.keys(approved.nodes),
      via: [
        ...Object.entries(approved.advisories).map(([id, severity]) => ({
          url: `https://github.com/advisories/${id}`,
          severity,
        })),
        ...approved.inheritedFrom,
      ],
    };
    counts[approved.severity]++;
    counts.total++;
  }
  return {
    report: { auditReportVersion: 2, vulnerabilities,
      metadata: { vulnerabilities: counts } },
    lockfile,
    policy,
    mode: 'pr',
    auditExitCode: 1,
    now: reviewTime,
  };
}

test('accepts only the exact reviewed package versions and advisory chains', () => {
  assert.deepEqual(validateAudit(fixture()), {
    accepted: 20,
    inherited: 14,
    advisories: 28,
    expiresAt: '2027-01-05T00:00:00.000Z',
  });
});

test('accepts the reviewed Pub/Sub chain reported by CI and rejects other inherited chains', () => {
  const ci = fixture();
  ci.report.vulnerabilities['@google-cloud/pubsub'].via = [
    '@opentelemetry/core', 'google-gax',
  ];
  assert.equal(validateAudit(ci).accepted, 20);

  const local = fixture();
  local.report.vulnerabilities['@google-cloud/pubsub'].via = ['@opentelemetry/core'];
  assert.equal(validateAudit(local).accepted, 20);

  const unexpected = fixture();
  unexpected.report.vulnerabilities['@google-cloud/pubsub'].via.push('firebase-tools');
  assert.throws(() => validateAudit(unexpected),
    /Unexpected inherited vulnerability for @google-cloud\/pubsub: firebase-tools/);
});

test('rejects an unreviewed advisory or package', () => {
  const changed = fixture();
  changed.report.vulnerabilities.uuid.via[0].url =
    'https://github.com/advisories/GHSA-new0-0000-0000';
  assert.throws(() => validateAudit(changed), /Unexpected advisory/);

  const extra = fixture();
  extra.report.vulnerabilities['unexpected-package'] = {
    severity: 'moderate', nodes: ['node_modules/unexpected-package'],
    via: [{ url: 'https://github.com/advisories/GHSA-new0-0000-0000',
      severity: 'moderate' }],
  };
  extra.report.metadata.vulnerabilities.moderate++;
  extra.report.metadata.vulnerabilities.total++;
  assert.throws(() => validateAudit(extra), /reviewed finding unexpected-package/);
});

test('rejects a package version or path mismatch', () => {
  const changed = fixture();
  changed.lockfile.packages['node_modules/uuid'].version = '9.0.2';
  assert.throws(() => validateAudit(changed), /Unreviewed package path or version/);
  const moved = fixture();
  moved.report.vulnerabilities.uuid.nodes = ['node_modules/another/uuid'];
  assert.throws(() => validateAudit(moved), /Unreviewed package path or version/);
});

test('rejects an expired exception', () => {
  assert.throws(() => validateAudit({
    ...fixture(), now: new Date('2027-01-05T00:00:00.000Z'),
  }), /expired/);
  const extended = fixture();
  extended.policy = { ...policy, expiresAt: '2028-01-05T00:00:00.000Z' };
  assert.throws(() => validateAudit(extended), /Invalid reviewed PR exception policy/);
});

test('rejects critical findings even on a reviewed package', () => {
  const changed = fixture();
  changed.report.vulnerabilities.uuid.severity = 'critical';
  changed.report.metadata.vulnerabilities.moderate--;
  changed.report.metadata.vulnerabilities.critical++;
  assert.throws(() => validateAudit(changed), /Critical/);
});

test('fails closed on malformed, missing or inconsistent audit reports', () => {
  assert.throws(() => validateAudit({ ...fixture(), report: { error: 'offline' } }),
    /retrieval or processing error/);
  assert.throws(() => validateAudit({ ...fixture(), report: { auditReportVersion: 2 } }),
    /Invalid npm audit vulnerabilities/);
  const changed = fixture();
  changed.report.metadata.vulnerabilities.total--;
  assert.throws(() => validateAudit(changed), /counts do not match/);
  assert.throws(() => validateAudit({ ...fixture(), auditExitCode: 2 }),
    /did not complete normally/);
});

test('requires a zero-finding report for privileged workflow mode', () => {
  assert.throws(() => validateAudit({ ...fixture(), mode: 'strict' }),
    /requires zero audit findings/);
  const clean = {
    ...fixture(),
    mode: 'strict',
    auditExitCode: 0,
    report: {
      auditReportVersion: 2,
      vulnerabilities: {},
      metadata: { vulnerabilities: {
        info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0,
      } },
    },
  };
  assert.deepEqual(validateAudit(clean), {
    accepted: 0, inherited: 0, advisories: 0,
  });
});
