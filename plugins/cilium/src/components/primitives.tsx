import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { useApi, useRouteRef } from '@backstage/frontend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { parsePeer } from '@spechtlabs/backstage-plugin-cilium-common';
import PodsIcon from '@material-ui/icons/Widgets';
import WorldIcon from '@material-ui/icons/Public';
import NameIcon from '@material-ui/icons/Language';
import CidrIcon from '@material-ui/icons/SettingsEthernet';
import TailnetIcon from '@material-ui/icons/VpnLock';
import EntityIcon from '@material-ui/icons/Memory';
import EveryIcon from '@material-ui/icons/AllInclusive';
import ErrorIcon from '@material-ui/icons/Error';
import WarningIcon from '@material-ui/icons/Warning';
import InfoIcon from '@material-ui/icons/Info';
import {
  ciliumApiRef,
  type Diagnostic,
  type EndpointView,
  type Flow,
  type FlowReason,
  type Overview,
  type Peer,
  type PolicyView,
} from '../api';
import { rootRouteRef } from '../routes';

// --- data -------------------------------------------------------------------

export function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{
    value?: T;
    error?: Error;
    loading: boolean;
  }>({ loading: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  useEffect(() => {
    let live = true;
    setState(s => ({ ...s, loading: true }));
    run().then(
      value => live && setState({ value, loading: false }),
      error => live && setState({ error, loading: false }),
    );
    return () => {
      live = false;
    };
  }, [run]);
  return state;
}

export function useOverview() {
  const api = useApi(ciliumApiRef);
  return useAsync<Overview>(() => api.getOverview(), [api]);
}

/** Flows by id, in the order the ids come. */
export function pick(policy: PolicyView, ids: string[]): Flow[] {
  const byId = new Map(policy.flows.map(f => [f.id, f]));
  return ids.map(id => byId.get(id)).filter((f): f is Flow => !!f);
}

// --- the policy in view -----------------------------------------------------

/**
 * The policy the components render, and whether they are on the Cilium page
 * (or the policy's tab), where links stay on the page, or on an entity card,
 * where they go to the catalog.
 */
const PolicyContext = createContext<{
  policy?: PolicyView;
  inConsole: boolean;
}>({ inConsole: false });

export function PolicyProvider(props: {
  policy: PolicyView;
  inConsole?: boolean;
  children: ReactNode;
}) {
  return (
    <PolicyContext.Provider
      value={{ policy: props.policy, inConsole: !!props.inConsole }}
    >
      {props.children}
    </PolicyContext.Provider>
  );
}

export const usePolicy = () => useContext(PolicyContext);

// --- links ------------------------------------------------------------------

/** component:default/loki -> component:loki */
export function shortRef(ref: string): string {
  const { kind, namespace, name } = parseEntityRef(ref);
  const k = kind.toLocaleLowerCase('en-US');
  return namespace === 'default' ? `${k}:${name}` : `${k}:${namespace}/${name}`;
}

export const entityName = (ref: string) => parseEntityRef(ref).name;

export function useEntityPath() {
  const entityRoute = useRouteRef(entityRouteRef);
  return (ref: string) => {
    const { kind, namespace, name } = parseEntityRef(ref);
    const params = { kind: kind.toLocaleLowerCase('en-US'), namespace, name };
    return entityRoute
      ? entityRoute(params)
      : `/catalog/${namespace}/${params.kind}/${name}`;
  };
}

/** A place on the Cilium page: /cilium?policy=…&tab=… */
export function useConsolePath() {
  const root = useRouteRef(rootRouteRef);
  return (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams(
      Object.entries(params).filter((e): e is [string, string] => !!e[1]),
    ).toString();
    return `${root?.() ?? '/cilium'}${search ? `?${search}` : ''}`;
  };
}

/**
 * A place in the policy in view. On the Cilium page or the policy's tab, a
 * search on the current path (so the tab stays the tab); elsewhere, the
 * Cilium page.
 */
export function useHere() {
  const { policy, inConsole } = usePolicy();
  const [current] = useSearchParams();
  const consolePath = useConsolePath();
  return (params: Record<string, string | undefined>) => {
    if (!inConsole) return consolePath({ policy: policy?.name, ...params });
    const next = new URLSearchParams();
    const keep = current.get('policy');
    if (keep) next.set('policy', keep);
    for (const [k, v] of Object.entries(params)) if (v) next.set(k, v);
    const search = next.toString();
    return search ? `?${search}` : '?';
  };
}

export function EntityLink(props: {
  entityRef: string;
  children?: ReactNode;
  className?: string;
  title?: string;
}) {
  const path = useEntityPath();
  return (
    <RouterLink
      to={path(props.entityRef)}
      className={props.className}
      title={props.title}
    >
      {props.children ?? entityName(props.entityRef)}
    </RouterLink>
  );
}

/** "L41–199": the rendered file, an endpoint's policy highlighted. */
export function LineLink(props: {
  lines?: [number, number];
  endpoint?: string;
}) {
  const here = useHere();
  if (!props.lines) return null;
  const [from, to] = props.lines;
  return (
    <RouterLink
      className="cl-line-link"
      title="Show in the rendered file"
      aria-label={`Lines ${from} to ${to} of the rendered file`}
      to={here({ tab: 'file', endpoint: props.endpoint })}
    >
      L{from}
      {to !== from ? `–${to}` : ''}
    </RouterLink>
  );
}

// --- reasons ----------------------------------------------------------------

export type Via = FlowReason['via'];

/** Why flows are allowed, in the order the page lists them. */
export const REASONS: Array<{ via: Via; label: string; hint: string }> = [
  {
    via: 'consumesApi',
    label: 'consumesApi',
    hint: 'A Component consumes an API: it reaches the API’s providers, or where the API is outside the cluster.',
  },
  {
    via: 'dependsOn',
    label: 'dependsOn',
    hint: 'An endpoint depends on a Resource or an external service. A Gateway reaches the endpoints it exposes.',
  },
  {
    via: 'allow',
    label: 'cilium-allow',
    hint: 'The destination’s specht-labs.de/cilium-allow names the source.',
  },
  {
    via: 'metrics',
    label: 'metrics',
    hint: 'The policy’s metrics scraper reaches an endpoint’s cilium-metrics-ports.',
  },
  {
    via: 'rule',
    label: 'rule',
    hint: 'A rule entity: an allow the relations can’t express.',
  },
  {
    via: 'within',
    label: 'within',
    hint: 'An endpoint’s own pods reach each other.',
  },
];

export const reasonLabel = (via: Via) =>
  REASONS.find(r => r.via === via)?.label ?? via;

export function ReasonBadge(props: { via: Via }) {
  const r = REASONS.find(x => x.via === props.via);
  return (
    <span className={`cl-reason cl-via-${props.via}`} title={r?.hint}>
      {r?.label ?? props.via}
    </span>
  );
}

/** Why a flow is allowed, in words, with links to the entities behind it. */
export function Because(props: { flow: Flow }) {
  const { policy } = usePolicy();
  const r = props.flow.reason;
  switch (r.via) {
    case 'consumesApi':
      return (
        <>
          <EntityLink entityRef={r.consumer} /> consumes{' '}
          <EntityLink entityRef={r.api} />
        </>
      );
    case 'dependsOn':
      return r.gateway ? (
        <>
          <EntityLink entityRef={r.dependent} /> is exposed through{' '}
          <EntityLink entityRef={r.dependency} />
        </>
      ) : (
        <>
          <EntityLink entityRef={r.dependent} /> depends on{' '}
          <EntityLink entityRef={r.dependency} />
        </>
      );
    case 'allow':
      return (
        <>
          on <EntityLink entityRef={r.entity} />
        </>
      );
    case 'within':
      return <>between its own pods</>;
    case 'rule': {
      const rule = policy?.rules.find(x => x.entityRef === r.rule);
      return (
        <EntityLink entityRef={r.rule}>
          {rule?.title ?? entityName(r.rule)}
        </EntityLink>
      );
    }
    case 'metrics':
      return (
        <>
          <EntityLink entityRef={r.scraper} /> scrapes its metrics
        </>
      );
    default:
      return null;
  }
}

/** The catalog entities a flow's reason names. */
export function named(flow: Flow): string[] {
  const r = flow.reason;
  switch (r.via) {
    case 'consumesApi':
      return [r.consumer, r.api];
    case 'dependsOn':
      return [r.dependent, r.dependency];
    case 'allow':
    case 'within':
      return [r.entity];
    case 'rule':
      return [r.rule];
    case 'metrics':
      return [r.scraper, r.entity];
    default:
      return [];
  }
}

// --- peers ------------------------------------------------------------------

export const peerKey = (p: Peer) => `${p.kind}:${p.value}`;

export function peerLabel(p: Peer): string {
  if (p.kind === 'endpoint') return p.title ?? entityName(p.value);
  return p.value;
}

type IconType = ComponentType<{ fontSize?: 'inherit' }>;

export const PEER_KINDS: Record<
  Peer['kind'],
  { label: string; plural: string; hint: string; icon: IconType }
> = {
  endpoint: {
    label: 'Endpoint',
    plural: 'Endpoints',
    hint: 'A catalog entity’s pods',
    icon: PodsIcon,
  },
  entity: {
    label: 'Cilium entity',
    plural: 'Cilium entities',
    hint: 'What Cilium calls the nodes, the API server and everything outside the cluster',
    icon: EntityIcon,
  },
  cidr: {
    label: 'Addresses',
    plural: 'Addresses',
    hint: 'An address range',
    icon: CidrIcon,
  },
  fqdn: {
    label: 'DNS name',
    plural: 'DNS names',
    hint: 'A DNS name, matched through Cilium’s DNS proxy',
    icon: NameIcon,
  },
  tailnet: {
    label: 'Tailnet',
    plural: 'Tailnet',
    hint: 'The Tailscale egress proxies, toward a destination on the tailnet',
    icon: TailnetIcon,
  },
};

export function PeerIcon(props: { peer: Peer }) {
  const { peer } = props;
  const Icon =
    peer.kind === 'entity' && peer.value.startsWith('world')
      ? WorldIcon
      : PEER_KINDS[peer.kind].icon;
  return <Icon fontSize="inherit" />;
}

/**
 * One end of a flow. An endpoint opens its page on the Cilium page, or its
 * catalog page from an entity card; anything else shows the flows to it.
 */
export function PeerChip(props: { peer: Peer; titled?: boolean }) {
  const { policy, inConsole } = usePolicy();
  const entityPath = useEntityPath();
  const here = useHere();
  const { peer } = props;
  if (peer.kind === 'endpoint') {
    const endpoint = policy?.endpoints.find(e => e.entityRef === peer.value);
    const title = endpoint?.title ?? peer.title;
    const open = endpoint?.excluded;
    const to = inConsole
      ? here({ tab: 'endpoints', endpoint: peer.value })
      : entityPath(peer.value);
    return (
      <RouterLink
        className={`cl-chip cl-chip-endpoint${open ? ' cl-chip-open' : ''}`}
        title={`${shortRef(peer.value)}${open ? ': in an open namespace' : ''}`}
        to={to}
      >
        <PeerIcon peer={peer} />
        <span>
          {props.titled !== false && title ? title : shortRef(peer.value)}
        </span>
      </RouterLink>
    );
  }
  const label = peer.kind === 'tailnet' ? `tailnet ${peer.value}` : peer.value;
  const hint = `${PEER_KINDS[peer.kind].label}: ${PEER_KINDS[peer.kind].hint}`;
  if (inConsole) {
    return (
      <RouterLink
        className={`cl-chip cl-chip-${peer.kind}`}
        title={hint}
        to={here({ tab: 'flows', q: peer.value })}
      >
        <PeerIcon peer={peer} />
        <span>{label}</span>
      </RouterLink>
    );
  }
  return (
    <span className={`cl-chip cl-chip-${peer.kind}`} title={hint}>
      <PeerIcon peer={peer} />
      <span>{label}</span>
    </span>
  );
}

/** A rule's from or to entry, as written: a catalog ref, entity:…, *. */
export function SpecChip(props: { value: string }) {
  const entityPath = useEntityPath();
  const parsed = parsePeer(props.value);
  if ('error' in parsed) {
    return (
      <span className="cl-chip" title={parsed.error}>
        <span>{props.value}</span>
      </span>
    );
  }
  const p = parsed.peer;
  if (p.kind === 'every') {
    return (
      <span
        className="cl-chip cl-chip-any"
        title="Every endpoint of the policy"
      >
        <EveryIcon fontSize="inherit" />
        <span>every endpoint</span>
      </span>
    );
  }
  if (p.kind === 'catalog') {
    return (
      <RouterLink
        className="cl-chip cl-chip-endpoint"
        to={entityPath(p.value)}
        title={p.value}
      >
        <PodsIcon fontSize="inherit" />
        <span>{shortRef(p.value)}</span>
      </RouterLink>
    );
  }
  return <PeerChip peer={{ kind: p.kind, value: p.value }} />;
}

export function Ports(props: { ports: string[]; from?: string }) {
  if (!props.ports.length) {
    return (
      <span
        className="cl-chip cl-chip-port cl-chip-any"
        title={
          props.from
            ? `Every port: ${props.from}`
            : 'Every port: the destination has no specht-labs.de/cilium-ports'
        }
      >
        every port
      </span>
    );
  }
  return (
    <span
      className="cl-chips"
      title={props.from ? `Ports from ${props.from}` : undefined}
    >
      {props.ports.map(port => (
        <span key={port} className="cl-chip cl-chip-port">
          {port}
        </span>
      ))}
    </span>
  );
}

export function OpenBadge(props: { endpoint: EndpointView }) {
  return props.endpoint.excluded ? (
    <span
      className="cl-badge cl-badge-open"
      title="Its namespace is left out of the default deny: its pods accept and reach anything"
    >
      Open namespace
    </span>
  ) : (
    <span
      className="cl-badge cl-badge-enforced"
      title="Under the default deny: only the flows below are allowed"
    >
      Enforced
    </span>
  );
}

// --- odds and ends ----------------------------------------------------------

export function SeverityIcon(props: { severity: Diagnostic['severity'] }) {
  if (props.severity === 'error') return <ErrorIcon fontSize="inherit" />;
  if (props.severity === 'warning') return <WarningIcon fontSize="inherit" />;
  return <InfoIcon fontSize="inherit" />;
}

export function since(iso: string) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 90) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function Empty(props: { icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="cl-empty">
      {props.icon}
      {props.children}
    </div>
  );
}

/** Whether every word of the search is somewhere in the values. */
export function matches(query: string, ...values: unknown[]): boolean {
  const q = query.trim().toLocaleLowerCase('en-US');
  if (!q) return true;
  const text = JSON.stringify(values).toLocaleLowerCase('en-US');
  return q.split(/\s+/).every(word => text.includes(word));
}

/** Flows other than an endpoint's own pods reaching each other. */
export const real = (flows: Flow[]) =>
  flows.filter(f => f.reason.via !== 'within');
