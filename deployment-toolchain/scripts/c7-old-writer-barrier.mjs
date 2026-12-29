import { PROJECT } from './c7-staging-identity.mjs';

const SERVICE = `projects/${PROJECT}/locations/asia-south1/services/`;
export function inspectOldWriterRoutes(evidence) {
  const writer = evidence?.functions?.find((item) => item.name
    === `projects/${PROJECT}/locations/asia-south1/functions/createOrder`);
  const serviceName = writer?.serviceConfig?.service;
  const service = evidence?.services?.find((item) => item.name === serviceName);
  const revisions = evidence?.revisions?.[serviceName];
  const policy = evidence?.policies?.[serviceName];
  if (!serviceName?.startsWith(SERVICE) || !service
      || !Array.isArray(revisions) || !revisions.length
      || !Array.isArray(service.traffic) || !policy?.bindings)
    throw Error('C7_OLD_WRITER_ROUTE_EVIDENCE_INCOMPLETE');
  const routes = [writer.url, writer.serviceConfig.uri, service.uri,
    ...(service.trafficStatuses || []).map((item) => item.uri),
    ...service.traffic.filter((item) => item.tag)
      .map((item) => item.tagUri ?? item.uri)];
  if (routes.some((url) => typeof url !== 'string' || !url.startsWith('https://')))
    throw Error('C7_OLD_WRITER_ROUTE_EVIDENCE_INCOMPLETE');
  if (new Set(routes).size < 2) throw Error('C7_OLD_WRITER_ROUTE_EVIDENCE_INCOMPLETE');
  return { serviceName, routeCount: new Set(routes).size,
    taggedRevisions: service.traffic.filter((item) => item.tag).length,
    revisionCount: revisions.length, ingress: service.ingress,
    directIamBindings: policy.bindings.length,
    // Direct service IAM does not include inherited project/folder policies.
    inheritedIamVerified: false, executionDrainVerified: false };
}

export function requireOldWriterBarrier(finding) {
  if (!finding || finding.inheritedIamVerified !== true)
    throw Error('C7_OLD_WRITER_EFFECTIVE_IAM_UNVERIFIED');
  // No supported metadata or fixed timeout proves an already admitted C6
  // execution cannot commit after a client receives HTTP 504.
  throw Error('C7_OLD_WRITER_EXECUTION_DRAIN_UNPROVEN');
}
