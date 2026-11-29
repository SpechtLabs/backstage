import type { PublishSpec } from './model';
import type { LabelSelector } from './selector';

/*
 * What the cilium backend serves (GET /api/cilium/overview) and the
 * frontend shows.
 */

/** Lines in the rendered file, 1-based and inclusive. */
export type Lines = [number, number];

/**
 * One end of a flow.
 *
 *   endpoint  a catalog entity's pods on the cluster
 *   entity    a Cilium entity (world, kube-apiserver, ...)
 *   cidr      addresses
 *   fqdn      a DNS name
 *   tailnet   the Tailscale egress proxies, toward an API on the tailnet
 */
export type PeerKind = 'endpoint' | 'entity' | 'cidr' | 'fqdn' | 'tailnet';

export interface Peer {
  kind: PeerKind;
  /** endpoint: the entity ref; tailnet: the tailnet destination. */
  value: string;
  title?: string;
}

/** Why a flow is allowed: the catalog fact it comes from. */
export type FlowReason =
  /** `consumer` consumes `api`, provided by the destination. */
  | { via: 'consumesApi'; consumer: string; api: string }
  /**
   * `dependent` depends on `dependency`. Through a gateway the flow runs
   * the other way: the gateway reaches what it exposes.
   */
  | {
      via: 'dependsOn';
      dependent: string;
      dependency: string;
      gateway: boolean;
    }
  /** `entity`'s specht-labs.de/cilium-allow names the source. */
  | { via: 'allow'; entity: string }
  /** An endpoint's own pods. */
  | { via: 'within'; entity: string }
  /** A rule entity. */
  | { via: 'rule'; rule: string }
  /** The policy's metrics scraper reaches `entity`'s metrics ports. */
  | { via: 'metrics'; scraper: string; entity: string };

export interface Flow {
  id: string;
  from: Peer;
  to: Peer;
  /** Port entries (tcp:443); empty for every port. */
  ports: string[];
  reason: FlowReason;
  /** Where the ports come from, or why there are none. */
  portsFrom?: string;
}

/** A catalog entity's pods, and the policy that selects them. */
export interface EndpointView {
  entityRef: string;
  title?: string;
  kind: string;
  /** Its only namespace; unset with several, or none. */
  namespace?: string;
  /** Every namespace of its pods; empty for every namespace. */
  namespaces: string[];
  selector: LabelSelector;
  /** The selector as a string, namespace first. */
  selectorText: string;
  /** In a namespace left out of the default deny. */
  excluded: boolean;
  /** Where the metrics scraper reaches it. */
  metricsPorts: string[];
  /** Its CiliumClusterwideNetworkPolicy, if it has flows. */
  policyName?: string;
  lines?: Lines;
  /** Flow ids. */
  ingress: string[];
  egress: string[];
}

export interface RuleView {
  entityRef: string;
  title?: string;
  description?: string;
  from: string[];
  to: string[];
  ports: string[];
  /** The flows it adds. */
  flows: string[];
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  entityRef?: string;
  message: string;
}

/** One document of the rendered file. */
export interface DocumentView {
  name: string;
  entityRef?: string;
  lines: Lines;
}

export interface PolicyView {
  entityRef: string;
  name: string;
  title?: string;
  description?: string;
  owner: string;
  cluster: string;
  defaultDeny: { exclude: string[] };
  /** The metrics scraper, if the policy names one. */
  metricsScraper?: string;
  /** Whether the cluster runs Cilium's L7 proxy (toFQDNs, DNS proxy). */
  l7Proxy: boolean;
  endpoints: EndpointView[];
  flows: Flow[];
  rules: RuleView[];
  diagnostics: Diagnostic[];
  documents: DocumentView[];
  /** The rendered manifests: YAML, one document per policy. */
  text: string;
  publish?: PublishSpec;
}

export interface CompiledOverview {
  policies: PolicyView[];
  /** Rules without a policy, and other problems outside one. */
  orphans: Diagnostic[];
}

export interface PublishStatus {
  repo: string;
  path: string;
  flow: 'pullRequest' | 'push';
  branch?: string;
  pullRequestBranch: string;
  /** Why it isn't published, if it isn't. */
  problem?: string;
  last?: {
    at: string;
    outcome: 'up-to-date' | 'opened' | 'updated' | 'pushed' | 'failed';
    url?: string;
    error?: string;
  };
}

export interface Overview extends CompiledOverview {
  /** By policy entity ref. */
  publish: Record<string, PublishStatus>;
}
