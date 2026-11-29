import type { Entity } from '@backstage/catalog-model';
import type { JsonObject, JsonValue } from '@backstage/types';
import { parsePeer } from './peers';
import { parsePort } from './ports';
import { parseLabelSelector } from './selector';

/**
 * kind: Cilium. One entity per cluster policy, and one per rule the catalog's
 * relations can't express. Every rule names its policy in spec.target.
 *
 *   apiVersion: specht-labs.de/v1alpha1
 *   kind: Cilium
 *   metadata:
 *     name: specht-labs
 *   spec:
 *     type: policy
 *     owner: group:platform
 *     cluster: resource:specht-labs
 *     defaultDeny:
 *       exclude: [kube-system]
 *     publish:
 *       repo: acme/k8s-deployment
 *       path: apps/cilium-policies/cluster/specht-labs/policies.yaml
 *
 * spec.type
 *   policy   a cluster's network policy: a default deny for every pod the
 *            cluster runs, and an allow for every flow its catalog entities
 *            say they have (see graph.ts in the backend). Rendered to
 *            CiliumClusterwideNetworkPolicies.
 *   rule     one allow the relations don't give: from, to, ports.
 */
export const CILIUM_API_VERSION = 'specht-labs.de/v1alpha1';
export const CILIUM_KIND = 'Cilium';

export const CILIUM_TYPES = ['policy', 'rule'] as const;
export type CiliumType = (typeof CILIUM_TYPES)[number];

/** A rule -> its policy, and back. */
export const RELATION_PART_OF_POLICY = 'partOfPolicy';
export const RELATION_HAS_POLICY_PART = 'hasPolicyPart';
/** A policy -> its cluster, a rule -> the catalog entities it names. */
export const RELATION_APPLIES_TO = 'appliesTo';
export const RELATION_APPLIED_BY = 'ciliumAppliedBy';

type Common = {
  type: CiliumType;
  /** The policy a rule belongs to: a Cilium entity of type policy. */
  target?: string;
  owner: string;
  system?: string;
};

/** Pods, by namespace and label selector. */
export type PodSelectorSpec = {
  namespace: string;
  /** A label selector; every pod in the namespace if unset. */
  selector?: string;
};

export type PolicySpec = Common & {
  type: 'policy';
  /** The cluster's Resource (spec.type kubernetes-cluster). */
  cluster: string;
  /** Allow the flows the catalog's relations say there are. Default true. */
  catalogRules?: boolean;
  defaultDeny?: {
    /**
     * Namespaces left out of the default deny: their pods stay open, and the
     * policies that select them only add to that. Their flows are still
     * allowed on the other end.
     */
    exclude?: string[];
  };
  /** Let an endpoint's own pods reach each other. Default true. */
  allowWithin?: boolean;
  /**
   * Whether the cluster's Cilium runs its L7 proxy (Envoy and the DNS proxy).
   * Default true. Without it there are no toFQDNs rules: a DNS name is
   * allowed as `world` on the same ports, and DNS isn't proxied.
   */
  l7Proxy?: boolean;
  /** The cluster DNS, which every pod may query. Default kube-dns. */
  dns?: PodSelectorSpec;
  /**
   * How pods reach APIs across the tailnet (specht-labs.de/tailnet-dst):
   * the Tailscale operator's egress proxies. consumerNamespaceLabel narrows
   * them to the proxies of Services in the consumer's namespace.
   */
  tailnetEgress?: PodSelectorSpec & { consumerNamespaceLabel?: string };
  /**
   * The metrics scraper: a catalog entity on the cluster that reaches every
   * endpoint's specht-labs.de/cilium-metrics-ports.
   */
  metrics?: { scraper: string };
  /** Where the rendered file goes, and how. */
  publish?: PublishSpec;
};

/**
 * spec.publish: the repository and path the policy file is written to.
 * flow pullRequest keeps one pull request open from pullRequestBranch into
 * branch; push commits to branch directly. The repository must be one
 * Backstage's cilium.allowedRepos lists.
 */
export type PublishSpec = {
  repo: string;
  path: string;
  flow?: 'pullRequest' | 'push';
  branch?: string;
  pullRequestBranch?: string;
};

export type RuleSpec = Common & {
  type: 'rule';
  /** Sources: catalog refs, entity:…, cidr:…, or * (every endpoint). */
  from: string[];
  /** Destinations: catalog refs, entity:…, cidr:…, fqdn:…, or *. */
  to: string[];
  /** Every port if unset. */
  ports?: string[];
};

export type CiliumSpec = PolicySpec | RuleSpec;

export type CiliumEntity<S extends CiliumSpec = CiliumSpec> = Entity & {
  spec: S & JsonObject;
};

export function isCilium(entity: Entity): entity is CiliumEntity {
  return (
    entity.apiVersion === CILIUM_API_VERSION && entity.kind === CILIUM_KIND
  );
}

export function isCiliumOfType<T extends CiliumType>(
  entity: Entity,
  type: T,
): entity is CiliumEntity<Extract<CiliumSpec, { type: T }>> {
  return isCilium(entity) && entity.spec.type === type;
}

// --- validation -------------------------------------------------------------
// Shapes only: whether the entities a rule names exist, and are on the
// cluster, is checked when the policy is put together.

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const NAMESPACE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

const isObject = (value: unknown): value is JsonObject =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(v => typeof v === 'string' && v !== '');

function check(spec: Record<string, JsonValue | undefined>) {
  const errors: string[] = [];
  const list = (field: string, required = false) => {
    const value = spec[field];
    if (value === undefined) {
      if (required) errors.push(`spec.${field} is required`);
      return [];
    }
    if (!isStringList(value)) {
      errors.push(`spec.${field} must be a list of strings`);
      return [];
    }
    if (required && !value.length) {
      errors.push(`spec.${field} needs at least one entry`);
    }
    return value;
  };
  const string = (field: string, required = false) => {
    const value = spec[field];
    if (value === undefined) {
      if (required) errors.push(`spec.${field} is required`);
      return;
    }
    if (typeof value !== 'string' || !value) {
      errors.push(`spec.${field} must be a string`);
    }
  };
  const bool = (field: string) => {
    if (spec[field] !== undefined && typeof spec[field] !== 'boolean') {
      errors.push(`spec.${field} must be true or false`);
    }
  };
  const pods = (field: string) => {
    const value = spec[field];
    if (value === undefined) return undefined;
    if (!isObject(value)) {
      errors.push(`spec.${field} must be an object`);
      return undefined;
    }
    if (typeof value.namespace !== 'string' || !NAMESPACE.test(value.namespace))
      errors.push(`spec.${field}.namespace must be a namespace`);
    if (value.selector !== undefined) {
      const parsed =
        typeof value.selector === 'string'
          ? parseLabelSelector(value.selector)
          : { error: 'must be a label selector' };
      if ('error' in parsed)
        errors.push(`spec.${field}.selector: ${parsed.error}`);
    }
    return value;
  };
  return { errors, list, string, bool, pods };
}

const VALIDATORS: {
  [T in CiliumType]: (
    spec: Record<string, JsonValue | undefined>,
    c: ReturnType<typeof check>,
  ) => void;
} = {
  policy: (spec, c) => {
    c.string('cluster', true);
    c.bool('catalogRules');
    c.bool('allowWithin');
    c.bool('l7Proxy');
    const deny = spec.defaultDeny;
    if (deny !== undefined) {
      if (!isObject(deny)) c.errors.push('spec.defaultDeny must be an object');
      else if (
        deny.exclude !== undefined &&
        (!isStringList(deny.exclude) ||
          !deny.exclude.every(n => NAMESPACE.test(n)))
      )
        c.errors.push('spec.defaultDeny.exclude must be a list of namespaces');
    }
    c.pods('dns');
    const metrics = spec.metrics;
    if (metrics !== undefined) {
      if (
        !isObject(metrics) ||
        typeof metrics.scraper !== 'string' ||
        !metrics.scraper
      )
        c.errors.push('spec.metrics.scraper must be an entity ref');
      else if ('error' in parsePeer(metrics.scraper))
        c.errors.push(
          `spec.metrics.scraper: ${metrics.scraper} is not an entity ref`,
        );
    }
    const egress = c.pods('tailnetEgress');
    if (
      egress?.consumerNamespaceLabel !== undefined &&
      typeof egress.consumerNamespaceLabel !== 'string'
    )
      c.errors.push(
        'spec.tailnetEgress.consumerNamespaceLabel must be a label',
      );
    const publish = spec.publish;
    if (publish !== undefined) {
      if (!isObject(publish)) {
        c.errors.push('spec.publish must be an object');
        return;
      }
      const text = (key: string) =>
        publish[key] === undefined || typeof publish[key] === 'string';
      if (typeof publish.repo !== 'string' || !REPO.test(publish.repo))
        c.errors.push('spec.publish.repo must be owner/name');
      if (typeof publish.path !== 'string' || !publish.path)
        c.errors.push('spec.publish.path is required');
      if (!['pullRequest', 'push', undefined].includes(publish.flow as any))
        c.errors.push(
          `spec.publish.flow must be pullRequest or push, not ${String(
            publish.flow,
          )}`,
        );
      if (!text('branch') || !text('pullRequestBranch'))
        c.errors.push('spec.publish branches must be strings');
    }
  },
  rule: (_spec, c) => {
    for (const field of ['from', 'to']) {
      for (const entry of c.list(field, true)) {
        const parsed = parsePeer(entry);
        if ('error' in parsed) c.errors.push(`spec.${field}: ${parsed.error}`);
        else if (field === 'from' && parsed.peer.kind === 'fqdn')
          c.errors.push(
            `spec.from: ${entry}: a DNS name can only be a destination`,
          );
      }
    }
    const bad = c.list('ports').filter(p => !parsePort(p));
    if (bad.length) c.errors.push(`spec.ports: not ports: ${bad.join(', ')}`);
  },
};

/** What is wrong with a Cilium entity's spec, as messages. */
export function validateCiliumSpec(spec: unknown): string[] {
  if (!isObject(spec)) return ['spec is required'];
  const type = spec.type as CiliumType;
  if (!CILIUM_TYPES.includes(type)) {
    return [
      `spec.type must be one of ${CILIUM_TYPES.join(', ')}, not ${String(
        spec.type,
      )}`,
    ];
  }
  const c = check(spec);
  if (type !== 'policy') c.string('target', true);
  c.string('owner', true);
  c.string('system');
  VALIDATORS[type](spec, c);
  return c.errors;
}
