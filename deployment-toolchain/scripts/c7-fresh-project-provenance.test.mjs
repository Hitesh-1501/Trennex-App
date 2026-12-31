import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFreshCreationProof, authenticatedFreshAudit }
  from './c7-fresh-project-provenance.mjs';

const now = Date.parse('2027-01-01T02:00:00Z');
const project = { name: 'projects/123456789', projectId: 'trennex-c7-staging',
  state: 'ACTIVE', parent: 'organizations/55555',
  createTime: '2027-01-01T00:05:00Z' };
const operation = { name: 'operations/create-project-123456789', done: true,
  metadata: { createTime: '2027-01-01T00:00:00Z', gettable: true, ready: true },
  response: { name: project.name, projectId: project.projectId,
    parent: project.parent, state: 'ACTIVE' } };
const audit = [{ insertId: 'created_123', timestamp: '2027-01-01T00:01:00Z',
  protoPayload: { resourceName: project.name,
    methodName: 'google.cloud.resourcemanager.v3.Projects.CreateProject',
    serviceName: 'cloudresourcemanager.googleapis.com',
    authenticationInfo: { principalEmail: 'provisioner@example.test' } } }];
const identity = { operationName: operation.name,
  provisioningPrincipal: 'provisioner@example.test', releaseSha: 'a'.repeat(40),
  workflowRef: 'Hitesh-1501/Trennex-App/.github/workflows/deploy-c7-fresh-staging.yml@refs/heads/master' };

test('creation operation, audit actor, organization, release and workflow bind one project', () => {
  assert.match(validateFreshCreationProof(project, operation, audit, identity, now), /^[0-9a-f]{64}$/);
  assert.throws(() => validateFreshCreationProof(project, operation, audit,
    { ...identity, provisioningPrincipal: 'other@example.test' }, now), /AUDIT_UNVERIFIED/);
  assert.throws(() => validateFreshCreationProof(project, operation, audit,
    { ...identity, workflowRef: 'other' }, now), /PROVENANCE_UNVERIFIED/);
  assert.throws(() => validateFreshCreationProof(project, operation, audit, identity,
    now + 2 * 60 * 60 * 1000), /PROVENANCE_UNVERIFIED/);
});

test('conflicting IAM actor and incomplete creation operation fail closed', () => {
  assert.throws(() => validateFreshCreationProof(project, { ...operation, done: false },
    audit, identity, now), /PROVENANCE_UNVERIFIED/);
  const changed = [...audit, { protoPayload: { resourceName: project.name,
    methodName: 'SetIamPolicy', authenticationInfo: {
      principalEmail: 'untrusted@example.test' } } }];
  assert.throws(() => validateFreshCreationProof(project, operation,
    changed, identity, now), /AUDIT_UNVERIFIED/);
});

test('personal project without parent preserves creation and audit proof', () => {
  const personal = { ...project };
  delete personal.parent;
  const personalOperation = { ...operation, response: { ...operation.response } };
  delete personalOperation.response.parent;
  const proof = validateFreshCreationProof(personal, personalOperation, audit, identity, now);
  assert.match(proof, /^[0-9a-f]{64}$/);
  assert.notEqual(proof, validateFreshCreationProof(project, operation, audit, identity, now));
  assert.throws(() => validateFreshCreationProof(personal, operation,
    audit, identity, now), /PROVENANCE_UNVERIFIED/);
  assert.throws(() => validateFreshCreationProof({ ...personal, parent: 'folders/123' },
    personalOperation, audit, identity, now), /PROVENANCE_UNVERIFIED/);
});

test('audit collector rejects arbitrary scope before requesting token', async () => {
  const collect = authenticatedFreshAudit({ auth: {
    getClient: () => { throw Error('TOKEN_REQUESTED'); },
  } });
  await assert.rejects(collect('../other', project.createTime), /SCOPE_INVALID/);
  await assert.rejects(collect(null, project.createTime), /TOKEN_REQUESTED/);
});
