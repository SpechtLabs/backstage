import { Link as RouterLink } from 'react-router-dom';
import BackIcon from '@material-ui/icons/ChevronLeft';
import ChevronIcon from '@material-ui/icons/ChevronRight';
import PodsIcon from '@material-ui/icons/Widgets';
import InIcon from '@material-ui/icons/CallReceived';
import OutIcon from '@material-ui/icons/CallMade';
import OpenIcon from '@material-ui/icons/LockOpen';
import LoopIcon from '@material-ui/icons/Loop';
import FileIcon from '@material-ui/icons/Description';
import type { EndpointView, PolicyView } from '../api';
import { CodeView, excerpt } from './CodeView';
import { FlowList } from './flows';
import {
  Empty,
  EntityLink,
  LineLink,
  OpenBadge,
  Ports,
  entityName,
  matches,
  pick,
  plural,
  real,
  shortRef,
  useHere,
} from './primitives';

/** An endpoint's namespace, for grouping: its own, several, or every one. */
export function namespaceOf(e: EndpointView) {
  if (e.namespace) return e.namespace;
  if (e.namespaces.length > 1) return 'Several namespaces';
  return 'Every namespace';
}

/** The selector without its namespace, when the group row says it. */
export function podsText(e: EndpointView) {
  const prefix = e.namespace ? `${e.namespace}/` : undefined;
  if (!prefix || !e.selectorText.startsWith(prefix)) return e.selectorText;
  const rest = e.selectorText.slice(prefix.length);
  return rest === '*' ? 'every pod' : rest;
}

export type DenyFilter = 'enforced' | 'open' | undefined;

export function EndpointTable(props: {
  policy: PolicyView;
  query: string;
  deny: DenyFilter;
  onOpen: (ref: string) => void;
}) {
  const { policy } = props;
  const endpoints = policy.endpoints.filter(
    e =>
      (!props.deny || (props.deny === 'open') === e.excluded) &&
      matches(props.query, e.entityRef, e.title, e.selectorText, e.namespaces),
  );
  if (!endpoints.length) {
    return (
      <div className="cl-card">
        <Empty icon={<PodsIcon />}>No endpoint matches.</Empty>
      </div>
    );
  }
  const groups = new Map<string, EndpointView[]>();
  for (const e of [...endpoints].sort((a, b) =>
    namespaceOf(a).localeCompare(namespaceOf(b)),
  )) {
    const key = namespaceOf(e);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const open = new Set(policy.defaultDeny.exclude);
  return (
    <div className="cl-card cl-table-wrap">
      <table className="cl-table">
        <thead>
          <tr>
            <th>Endpoint</th>
            <th>Pods</th>
            <th>Default deny</th>
            <th className="cl-num" title="Flows that reach it">
              In
            </th>
            <th className="cl-num" title="Flows from it">
              Out
            </th>
            <th aria-label="Lines in the rendered file" />
          </tr>
        </thead>
        <tbody>
          {[...groups.entries()].map(([namespace, list]) => [
            <tr key={`ns:${namespace}`} className="cl-group">
              <td colSpan={6}>
                <span className="cl-row" style={{ gap: 6 }}>
                  <span className="cl-mono">{namespace}</span>
                  {open.has(namespace) ? (
                    <span className="cl-badge cl-badge-open">
                      <OpenIcon fontSize="inherit" />
                      Left out of the default deny
                    </span>
                  ) : null}
                  <span className="cl-muted">
                    {plural(list.length, 'endpoint')}
                  </span>
                </span>
              </td>
            </tr>,
            ...list.map(e => (
              <tr key={e.entityRef} onClick={() => props.onOpen(e.entityRef)}>
                <td>
                  <button
                    type="button"
                    className="cl-endpoint-name"
                    onClick={event => {
                      event.stopPropagation();
                      props.onOpen(e.entityRef);
                    }}
                  >
                    {e.title ?? entityName(e.entityRef)}
                  </button>
                  <div className="cl-small cl-muted cl-mono">
                    {shortRef(e.entityRef)}
                  </div>
                </td>
                <td className="cl-pods">
                  <span className="cl-selector">{podsText(e)}</span>
                  {e.metricsPorts.length ? (
                    <div className="cl-small cl-muted">
                      metrics on {e.metricsPorts.join(', ')}
                    </div>
                  ) : null}
                </td>
                <td>
                  <OpenBadge endpoint={e} />
                </td>
                <td className="cl-num">
                  {real(pick(policy, e.ingress)).length}
                </td>
                <td className="cl-num">
                  {real(pick(policy, e.egress)).length}
                </td>
                <td onClick={event => event.stopPropagation()}>
                  <LineLink lines={e.lines} endpoint={e.entityRef} />
                </td>
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
  );
}

/** One endpoint: its pods, what reaches it, what it reaches, its policy. */
export function EndpointDetail(props: {
  policy: PolicyView;
  endpoint: EndpointView;
  onBack: () => void;
}) {
  const { policy, endpoint: e } = props;
  const here = useHere();
  const ingress = pick(policy, e.ingress);
  const egress = pick(policy, e.egress);
  const within = ingress.some(f => f.reason.via === 'within');
  const doc = policy.documents.find(d => d.entityRef === e.entityRef);
  const lines = e.lines ?? doc?.lines;
  const snippet = lines ? excerpt(policy.text, lines) : undefined;
  return (
    <>
      <button type="button" className="cl-back" onClick={props.onBack}>
        <BackIcon fontSize="inherit" />
        All endpoints
      </button>
      <div className="cl-endpoint-head">
        <span className="cl-endpoint-mark" aria-hidden>
          <PodsIcon fontSize="inherit" />
        </span>
        <div style={{ flex: 1, minWidth: 240 }}>
          <h2>{e.title ?? entityName(e.entityRef)}</h2>
          <div className="cl-row cl-small cl-muted" style={{ marginTop: 2 }}>
            <span>{e.kind}</span>
            <EntityLink entityRef={e.entityRef} className="cl-link">
              {shortRef(e.entityRef)}
            </EntityLink>
          </div>
        </div>
        <OpenBadge endpoint={e} />
      </div>

      {e.excluded ? (
        <div className="cl-callout">
          <OpenIcon fontSize="inherit" />
          <div>
            Its namespace is left out of the default deny, so its pods accept
            anything and reach anything. The flows below are still allowed on
            the other end, for the pods that are under the default deny.
          </div>
        </div>
      ) : null}

      <div className="cl-card">
        <div className="cl-card-body">
          <dl className="cl-kv">
            <dt>Pods</dt>
            <dd>
              <span className="cl-selector">{e.selectorText}</span>
            </dd>
            <dt>Namespaces</dt>
            <dd>
              {e.namespaces.length ? (
                <span className="cl-chips">
                  {e.namespaces.map(n => (
                    <span key={n} className="cl-chip">
                      <span>{n}</span>
                    </span>
                  ))}
                </span>
              ) : (
                <span className="cl-muted">Every namespace</span>
              )}
            </dd>
            <dt>Metrics ports</dt>
            <dd>
              {e.metricsPorts.length ? (
                <span className="cl-row" style={{ gap: 6 }}>
                  <Ports ports={e.metricsPorts} />
                  {policy.metricsScraper ? (
                    <span className="cl-small cl-muted">
                      scraped by{' '}
                      <EntityLink entityRef={policy.metricsScraper} />
                    </span>
                  ) : null}
                </span>
              ) : (
                <span className="cl-muted">None</span>
              )}
            </dd>
            <dt>Policy</dt>
            <dd>
              {e.policyName ? (
                <span className="cl-row" style={{ gap: 8 }}>
                  <span className="cl-mono">{e.policyName}</span>
                  <LineLink lines={lines} endpoint={e.entityRef} />
                </span>
              ) : (
                <span className="cl-muted">
                  None: it has no flows of its own.
                </span>
              )}
            </dd>
          </dl>
        </div>
      </div>

      <div className="cl-card">
        <div className="cl-card-head">
          <InIcon fontSize="inherit" />
          <div>
            <h3>What reaches it</h3>
            <p>
              Ingress: who may open connections to its pods, and on which ports.
            </p>
          </div>
          <span className="cl-spacer" />
          <span className="cl-badge">{real(ingress).length}</span>
        </div>
        <FlowList
          flows={real(ingress)}
          side="from"
          empty={
            e.excluded
              ? 'No flow names it. Its namespace is open, so anything reaches it.'
              : 'Nothing reaches it: the default deny drops every connection to its pods.'
          }
        />
        {within ? (
          <div className="cl-note">
            <LoopIcon fontSize="inherit" />
            Its own pods reach each other on every port.
          </div>
        ) : null}
      </div>

      <div className="cl-card">
        <div className="cl-card-head">
          <OutIcon fontSize="inherit" />
          <div>
            <h3>What it reaches</h3>
            <p>Egress: where its pods may connect, besides the cluster DNS.</p>
          </div>
          <span className="cl-spacer" />
          <span className="cl-badge">{real(egress).length}</span>
        </div>
        <FlowList
          flows={real(egress)}
          side="to"
          empty={
            e.excluded
              ? 'No flow from it. Its namespace is open, so it reaches anything.'
              : 'It reaches nothing but its own pods and the cluster DNS.'
          }
        />
      </div>

      {snippet && lines ? (
        <div className="cl-card">
          <div className="cl-card-head">
            <FileIcon fontSize="inherit" />
            <div>
              <h3 className="cl-mono" style={{ fontSize: 14 }}>
                {e.policyName ?? doc?.name}
              </h3>
              <p>
                Its CiliumClusterwideNetworkPolicy:{' '}
                {plural(lines[1] - lines[0] + 1, 'line')} of the rendered file.
              </p>
            </div>
            <span className="cl-spacer" />
            <RouterLink
              className="cl-button cl-button-small"
              to={here({ tab: 'file', endpoint: e.entityRef })}
            >
              Open in the file
              <ChevronIcon fontSize="inherit" />
            </RouterLink>
          </div>
          <CodeView
            text={snippet.text}
            start={snippet.start}
            size="short"
            label={`The policy for ${e.title ?? entityName(e.entityRef)}`}
          />
        </div>
      ) : null}
    </>
  );
}
