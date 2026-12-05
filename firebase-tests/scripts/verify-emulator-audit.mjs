import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const policyPath = fileURLToPath(new URL('../emulator-audit-exception.json', import.meta.url));
const lockfilePath = fileURLToPath(new URL('../package-lock.json', import.meta.url));
const severities = new Set(['low', 'moderate', 'high', 'critical']);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function exactMembers(actual, expected, label) {
  if (actual.length !== new Set(actual).size
      || actual.length !== expected.length
      || actual.some((item) => !expected.includes(item))) {
    throw new Error(`Unexpected ${label}.`);
  }
}

export function validateAudit({ report, lockfile, policy, mode, auditExitCode, now = new Date() }) {
  if (!['pr', 'strict'].includes(mode)) throw new Error('Invalid audit validation mode.');
  if (!Number.isInteger(auditExitCode) || ![0, 1].includes(auditExitCode)) {
    throw new Error('Audit command did not complete normally.');
  }
  object(report, 'npm audit report');
  if ('error' in report) throw new Error('npm audit reported a retrieval or processing error.');
  object(lockfile, 'package lockfile');
  object(lockfile.packages, 'package lockfile entries');
  object(policy, 'reviewed exception policy');
  if (report.auditReportVersion !== 2) throw new Error('Unsupported npm audit report version.');
  const findings = object(report.vulnerabilities, 'npm audit vulnerabilities');
  const counts = object(object(report.metadata, 'npm audit metadata').vulnerabilities,
    'npm audit vulnerability counts');
  const entries = Object.entries(findings);
  const calculated = { low: 0, moderate: 0, high: 0, critical: 0 };
  for (const [name, finding] of entries) {
    object(finding, `${name} finding`);
    if (!severities.has(finding.severity)) throw new Error(`Invalid severity for ${name}.`);
    calculated[finding.severity]++;
  }
  if (Object.keys(calculated).some((severity) => counts[severity] !== calculated[severity])
      || counts.total !== entries.length) {
    throw new Error('npm audit counts do not match the reported findings.');
  }
  if (calculated.critical > 0) throw new Error('Critical emulator-toolchain finding rejected.');
  if (auditExitCode !== (entries.length > 0 ? 1 : 0)) {
    throw new Error('npm audit exit status does not match its report.');
  }
  if (mode === 'strict') {
    if (entries.length > 0) throw new Error('Privileged workflow requires zero audit findings.');
    return { accepted: 0, inherited: 0, advisories: 0 };
  }
  if (entries.length === 0) return { accepted: 0, inherited: 0, advisories: 0 };

  if (policy.schemaVersion !== 1
      || policy.reviewedOn !== '2026-12-05'
      || policy.expiresAt !== '2027-01-05T00:00:00.000Z'
      || policy.scope !== 'Pull-request validation against demo-trennex emulators only; never staging deployment.'
      || typeof policy.rationale !== 'string' || policy.rationale.length < 40
      || !Number.isFinite(Date.parse(policy.expiresAt))
      || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new Error('Invalid reviewed PR exception policy.');
  }
  if (now.getTime() >= Date.parse(policy.expiresAt)) {
    throw new Error('PR emulator audit exception has expired.');
  }
  const reviewed = object(policy.findings, 'reviewed findings');
  let inherited = 0;
  let advisories = 0;
  for (const [name, finding] of entries) {
    const approved = object(reviewed[name], `reviewed finding ${name}`);
    if (finding.severity !== approved.severity) {
      throw new Error(`Severity changed for ${name}.`);
    }
    const expectedNodes = object(approved.nodes, `reviewed nodes for ${name}`);
    if (!Array.isArray(finding.nodes) || finding.nodes.length === 0
        || finding.nodes.length !== new Set(finding.nodes).size) {
      throw new Error(`Invalid installed nodes for ${name}.`);
    }
    for (const node of finding.nodes) {
      if (typeof node !== 'string' || typeof expectedNodes[node] !== 'string'
          || lockfile.packages[node]?.version !== expectedNodes[node]) {
        throw new Error(`Unreviewed package path or version for ${name}: ${node}.`);
      }
    }
    const expectedAdvisories = object(approved.advisories, `reviewed advisories for ${name}`);
    if (!Array.isArray(approved.inheritedFrom) || !Array.isArray(finding.via)
        || finding.via.length === 0) {
      throw new Error(`Invalid advisory chain for ${name}.`);
    }
    const actualAdvisories = [];
    const actualInherited = [];
    for (const via of finding.via) {
      if (typeof via === 'string') {
        if (!findings[via] || !approved.inheritedFrom.includes(via)) {
          throw new Error(`Unexpected inherited vulnerability for ${name}: ${via}.`);
        }
        actualInherited.push(via);
        continue;
      }
      object(via, `advisory for ${name}`);
      const match = /^https:\/\/github\.com\/advisories\/(GHSA-[a-z0-9-]+)$/.exec(via.url);
      const id = match?.[1];
      if (!id || expectedAdvisories[id] !== via.severity) {
        throw new Error(`Unexpected advisory for ${name}: ${id ?? 'invalid ID'}.`);
      }
      actualAdvisories.push(id);
    }
    if (new Set(actualAdvisories).size !== actualAdvisories.length) {
      throw new Error(`Duplicate advisory for ${name}.`);
    }
    exactMembers(actualInherited, approved.inheritedFrom.filter((item) => actualInherited.includes(item)),
      `inherited chain for ${name}`);
    advisories += actualAdvisories.length;
    if (actualInherited.length > 0 && actualAdvisories.length === 0) inherited++;
  }
  return { accepted: entries.length, inherited, advisories, expiresAt: policy.expiresAt };
}

async function main() {
  const [mode, reportPath, exitText] = process.argv.slice(2);
  if (!['pr', 'strict'].includes(mode) || !reportPath || !/^[01]$/.test(exitText ?? '')) {
    throw new Error('Use: verify-emulator-audit.mjs pr|strict REPORT_JSON AUDIT_EXIT_CODE');
  }
  const [reportText, lockfileText, policyText] = await Promise.all([
    readFile(reportPath, 'utf8'),
    readFile(lockfilePath, 'utf8'),
    readFile(policyPath, 'utf8'),
  ]);
  let report;
  let lockfile;
  let policy;
  try {
    report = JSON.parse(reportText);
    lockfile = JSON.parse(lockfileText);
    policy = JSON.parse(policyText);
  } catch {
    throw new Error('Audit report, lockfile or exception policy is malformed JSON.');
  }
  const result = validateAudit({ report, lockfile, policy, mode,
    auditExitCode: Number(exitText) });
  console.log(`Audit validation ${mode}: ${result.accepted} reviewed package findings, ${result.advisories} root advisory IDs, ${result.inherited} inherited-only entries.`);
  if (mode === 'pr' && result.accepted > 0) {
    console.log(`PR-only exception reviewed ${policy.reviewedOn}; expires ${result.expiresAt}. Full npm audit JSON is retained as a CI artifact.`);
    for (const [name, finding] of Object.entries(report.vulnerabilities)) {
      const ids = finding.via.filter((via) => typeof via === 'object')
        .map((via) => via.url.split('/').at(-1));
      console.log(`  ${name}: ${ids.length ? ids.join(', ') : 'inherited finding'}`);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(`Emulator audit validation failed: ${error.message}`);
    process.exitCode = 1;
  });
}
