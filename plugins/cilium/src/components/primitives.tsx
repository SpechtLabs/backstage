import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { useApi, useRouteRef } from '@backstage/frontend-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { Chip, Tooltip, makeStyles } from '@material-ui/core';
import PodsIcon from '@material-ui/icons/Widgets';
import WorldIcon from '@material-ui/icons/Public';
import NameIcon from '@material-ui/icons/Language';
import CidrIcon from '@material-ui/icons/SettingsEthernet';
import TailnetIcon from '@material-ui/icons/VpnLock';
import EntityIcon from '@material-ui/icons/Memory';
import { ciliumApiRef, type Flow, type Overview, type Peer } from '../api';
import { rootRouteRef } from '../routes';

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

/** component:default/loki -> component:loki */
export function shortRef(ref: string): string {
  const { kind, namespace, name } = parseEntityRef(ref);
  const k = kind.toLocaleLowerCase('en-US');
  return namespace === 'default' ? `${k}:${name}` : `${k}:${namespace}/${name}`;
}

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

/** A place on the Cilium page. */
export function useConsolePath() {
  const root = useRouteRef(rootRouteRef);
  return (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams(
      Object.entries(params).filter((e): e is [string, string] => !!e[1]),
    ).toString();
    return `${root?.() ?? '/cilium'}${search ? `?${search}` : ''}`;
  };
}

export function EntityLink(props: { entityRef: string; children?: ReactNode }) {
  const path = useEntityPath();
  return (
    <RouterLink to={path(props.entityRef)}>
      {props.children ?? shortRef(props.entityRef)}
    </RouterLink>
  );
}

const useStyles = makeStyles(theme => ({
  chip: { maxWidth: 360, fontFamily: 'ui-monospace, Menlo, monospace' },
  muted: { color: theme.palette.text.secondary },
  mono: { fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 13 },
}));

const PEER_ICON: Record<Peer['kind'], ReactNode> = {
  endpoint: <PodsIcon fontSize="small" />,
  entity: <EntityIcon fontSize="small" />,
  cidr: <CidrIcon fontSize="small" />,
  fqdn: <NameIcon fontSize="small" />,
  tailnet: <TailnetIcon fontSize="small" />,
};

const PEER_HINT: Record<Peer['kind'], string> = {
  endpoint: "the entity's pods",
  entity: 'a Cilium entity',
  cidr: 'addresses',
  fqdn: 'a DNS name, through the DNS proxy',
  tailnet: 'the Tailscale egress proxies, toward the tailnet',
};

/** One end of a flow: a catalog entity's pods links to its page. */
export function PeerChip(props: { peer: Peer }) {
  const classes = useStyles();
  const path = useEntityPath();
  const { peer } = props;
  const label =
    peer.kind === 'endpoint'
      ? shortRef(peer.value)
      : `${peer.kind === 'tailnet' ? 'tailnet ' : `${peer.kind}:`}${
          peer.value
        }`;
  const icon =
    peer.kind === 'entity' && peer.value.startsWith('world') ? (
      <WorldIcon fontSize="small" />
    ) : (
      PEER_ICON[peer.kind]
    );
  return (
    <Tooltip title={PEER_HINT[peer.kind]}>
      <Chip
        size="small"
        variant="outlined"
        icon={icon as any}
        label={label}
        className={classes.chip}
        clickable={peer.kind === 'endpoint'}
        component={peer.kind === 'endpoint' ? (RouterLink as any) : 'div'}
        {...(peer.kind === 'endpoint' ? { to: path(peer.value) } : {})}
      />
    </Tooltip>
  );
}

export function Ports(props: { ports: string[] }) {
  const classes = useStyles();
  return props.ports.length ? (
    <span className={classes.mono}>{props.ports.join(', ')}</span>
  ) : (
    <Tooltip title="No specht-labs.de/cilium-ports on the destination">
      <span className={classes.muted}>every port</span>
    </Tooltip>
  );
}

/** Why a flow is allowed, with links to the entities behind it. */
export function Reason(props: { flow: Flow }) {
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
          <EntityLink entityRef={r.entity} />
          {"'s "}
          <code>cilium-allow</code>
        </>
      );
    case 'within':
      return <>between its own pods</>;
    case 'rule':
      return (
        <>
          rule <EntityLink entityRef={r.rule} />
        </>
      );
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

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function matches(query: string, ...values: unknown[]): boolean {
  if (!query) return true;
  const text = JSON.stringify(values).toLocaleLowerCase('en-US');
  return query
    .toLocaleLowerCase('en-US')
    .split(/\s+/)
    .filter(Boolean)
    .every(word => text.includes(word));
}
