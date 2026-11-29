import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { Flow, Peer, PolicyView } from '../api';
import {
  PEER_KINDS,
  REASONS,
  entityName,
  matches,
  peerKey,
  plural,
  type Via,
} from './primitives';

/*
 * Who reaches whom. The cluster's endpoints in the middle, sorted by
 * namespace; what is outside the cluster on the right, past the boundary.
 * Flows between endpoints are arcs on the left, flows across the boundary
 * cross it; arrowheads point at the destination, colours say why.
 */

const TOP = 44;
const ROW = 24;
const NODE = 20;
const GAP = 8;
const CHAR = 6.6;
const MONO_CHAR = 6.9;

const COLOUR: Record<Via, string> = {
  consumesApi: 'var(--cl-consumes)',
  dependsOn: 'var(--cl-depends)',
  allow: 'var(--cl-allow)',
  rule: 'var(--cl-rule)',
  metrics: 'var(--cl-metrics)',
  within: 'var(--cl-within)',
};

const OUTSIDE_ORDER: Peer['kind'][] = ['entity', 'cidr', 'tailnet', 'fqdn'];

export interface MapNode {
  key: string;
  side: 'endpoint' | 'outside';
  label: string;
  /** Endpoint: its namespace label. Outside: its kind. */
  group: string;
  y: number;
  open?: boolean;
  /** A folded domain: the DNS names in it. */
  names?: string[];
  kind: Peer['kind'];
  value: string;
}

interface MapEdge {
  key: string;
  from: string;
  to: string;
  vias: Via[];
  ports: string[];
  flows: Flow[];
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

/** The columns for a map `width` pixels wide: drawn at its size, not scaled. */
function columns(width: number) {
  const epX = Math.round(clamp(width * 0.16, 110, 210));
  const epW = Math.round(clamp(width * 0.35, 250, 320));
  const outW = Math.round(clamp(width * 0.27, 210, 300));
  const outX = width - outW - 1;
  return {
    width,
    epX,
    epW,
    outX,
    outW,
    boundary: Math.round((epX + epW + outX) / 2),
    arcMax: epX - 12,
  };
}

/** The width of the element `ref` points at, as it changes. */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(entries => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w > 0) setWidth(w);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const clip = (text: string, width: number, char: number) => {
  const max = Math.floor(width / char);
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
};

/** The domain a DNS name is folded into: its last two labels. */
export const domainOf = (name: string) =>
  name.replace(/^\*\./, '').split('.').slice(-2).join('.');

function namespaceLabel(e: PolicyView['endpoints'][0]) {
  if (e.namespace) return e.namespace;
  if (e.namespaces.length > 1) return `${e.namespaces.length} namespaces`;
  return 'every namespace';
}

/** The map's nodes and edges for a policy, folded and filtered. */
export function layout(
  policy: PolicyView,
  options: { hidden: Set<Via>; fold: boolean; expanded: Set<string> },
) {
  const flows = policy.flows.filter(
    f => f.reason.via !== 'within' && !options.hidden.has(f.reason.via),
  );

  // Endpoints: every one of the policy, and any other a flow names.
  const endpoints = policy.endpoints.map(e => ({
    key: `endpoint:${e.entityRef}`,
    label: e.title ?? entityName(e.entityRef),
    group: namespaceLabel(e),
    open: e.excluded,
    value: e.entityRef,
  }));
  for (const f of policy.flows) {
    for (const p of [f.from, f.to]) {
      if (p.kind === 'endpoint' && !endpoints.some(e => e.value === p.value)) {
        endpoints.push({
          key: peerKey(p),
          label: p.title ?? entityName(p.value),
          group: 'not an endpoint',
          open: false,
          value: p.value,
        });
      }
    }
  }
  const special = (g: string) =>
    /^\d+ namespaces$|^every |^not /.test(g) ? 1 : 0;
  endpoints.sort(
    (a, b) =>
      special(a.group) - special(b.group) ||
      a.group.localeCompare(b.group) ||
      a.label.localeCompare(b.label),
  );

  // Outside the cluster: every peer a visible flow names, DNS names folded
  // by domain.
  const names = new Map<string, Set<string>>();
  for (const f of flows) {
    for (const p of [f.from, f.to]) {
      if (p.kind === 'fqdn') {
        const d = domainOf(p.value);
        names.set(d, (names.get(d) ?? new Set()).add(p.value));
      }
    }
  }
  const outsideKey = (p: Peer) => {
    if (p.kind !== 'fqdn' || !options.fold) return peerKey(p);
    const d = domainOf(p.value);
    return (names.get(d)?.size ?? 0) > 1 && !options.expanded.has(d)
      ? `domain:${d}`
      : peerKey(p);
  };
  const keyOf = (p: Peer) =>
    p.kind === 'endpoint' ? peerKey(p) : outsideKey(p);

  const outside = new Map<string, Omit<MapNode, 'y'>>();
  for (const f of flows) {
    for (const p of [f.from, f.to]) {
      if (p.kind === 'endpoint') continue;
      const key = outsideKey(p);
      if (outside.has(key)) continue;
      const folded = key.startsWith('domain:');
      const d = domainOf(p.value);
      outside.set(key, {
        key,
        side: 'outside',
        label: folded ? d : p.value,
        group: PEER_KINDS[p.kind].plural,
        kind: p.kind,
        value: folded ? d : p.value,
        names: folded ? [...names.get(d)!].sort() : undefined,
      });
    }
  }

  const nodes: MapNode[] = [];
  const groups: Array<{
    side: 'endpoint' | 'outside';
    label: string;
    y: number;
    height: number;
    size: number;
    open: boolean;
  }> = [];
  let y = TOP;
  let current: (typeof groups)[0] | undefined;
  for (const e of endpoints) {
    if (current?.label !== e.group) {
      if (current) y += GAP;
      current = {
        side: 'endpoint',
        label: e.group,
        y: y - 3,
        height: 0,
        size: 0,
        open: false,
      };
      groups.push(current);
    }
    nodes.push({
      key: e.key,
      side: 'endpoint',
      label: e.label,
      group: e.group,
      y,
      open: e.open,
      kind: 'endpoint',
      value: e.value,
    });
    current.size += 1;
    current.open ||= !!e.open;
    current.height = y + NODE + 3 - current.y;
    y += ROW;
  }
  const endpointBottom = y;

  y = TOP;
  const headings: Array<{ label: string; y: number; hint: string }> = [];
  for (const kind of OUTSIDE_ORDER) {
    const inKind = [...outside.values()]
      .filter(n => n.kind === kind)
      .sort((a, b) => a.label.localeCompare(b.label));
    if (!inKind.length) continue;
    headings.push({
      label: PEER_KINDS[kind].plural,
      y: y + 12,
      hint: PEER_KINDS[kind].hint,
    });
    y += 20;
    for (const n of inKind) {
      nodes.push({ ...n, y });
      y += ROW;
    }
    y += GAP;
  }
  const height = Math.max(endpointBottom, y) + 8;

  const edges = new Map<string, MapEdge>();
  for (const f of flows) {
    const from = keyOf(f.from);
    const to = keyOf(f.to);
    const key = `${from}\u0000${to}`;
    const edge = edges.get(key) ?? {
      key,
      from,
      to,
      vias: [],
      ports: [],
      flows: [],
    };
    if (!edge.vias.includes(f.reason.via)) edge.vias.push(f.reason.via);
    for (const p of f.ports.length ? f.ports : ['every port']) {
      if (!edge.ports.includes(p)) edge.ports.push(p);
    }
    edge.flows.push(f);
    edges.set(key, edge);
  }
  const order = REASONS.map(r => r.via);
  for (const e of edges.values()) {
    e.vias.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }

  return {
    nodes,
    groups,
    headings,
    edges: [...edges.values()],
    height,
    keyOf,
    flows,
  };
}

/** The flows that touch a map node. */
export function flowsOf(
  key: string,
  flows: Flow[],
  keyOf: (p: Peer) => string,
): Flow[] {
  return flows.filter(f => keyOf(f.from) === key || keyOf(f.to) === key);
}

export function FlowMap(props: {
  policy: PolicyView;
  hidden: Set<Via>;
  fold: boolean;
  expanded: Set<string>;
  /** The selected node's key. */
  selected?: string;
  onSelect: (key?: string) => void;
  /** Endpoints to bring forward (a namespace). */
  focus?: Set<string>;
  query?: string;
}) {
  const [hover, setHover] = useState<string>();
  const { ref, width } = useWidth(1000);
  const {
    width: WIDTH,
    epX: EP_X,
    epW: EP_W,
    outX: OUT_X,
    outW: OUT_W,
    boundary: BOUNDARY,
    arcMax: ARC_MAX,
  } = columns(Math.max(720, width));
  const { nodes, groups, headings, edges, height } = useMemo(
    () =>
      layout(props.policy, {
        hidden: props.hidden,
        fold: props.fold,
        expanded: props.expanded,
      }),
    [props.policy, props.hidden, props.fold, props.expanded],
  );
  const byKey = useMemo(() => new Map(nodes.map(n => [n.key, n])), [nodes]);

  const active = useMemo(() => {
    if (hover) return new Set([hover]);
    if (props.selected && byKey.has(props.selected))
      return new Set([props.selected]);
    if (props.focus?.size) return props.focus;
    if (props.query?.trim()) {
      const hit = nodes.filter(n =>
        matches(props.query!, n.label, n.value, n.group, n.names),
      );
      return new Set(hit.map(n => n.key));
    }
    return undefined;
  }, [hover, props.selected, props.focus, props.query, nodes, byKey]);

  const litEdges = new Set(
    active
      ? edges
          .filter(e => active.has(e.from) || active.has(e.to))
          .map(e => e.key)
      : [],
  );
  const litNodes = new Set<string>(active ?? []);
  for (const e of edges) {
    if (litEdges.has(e.key)) {
      litNodes.add(e.from);
      litNodes.add(e.to);
    }
  }
  const degree = (key: string) => ({
    out: edges.filter(e => e.from === key).length,
    in: edges.filter(e => e.to === key).length,
  });

  const centre = (n: MapNode) => n.y + NODE / 2;
  const path = (e: MapEdge) => {
    const a = byKey.get(e.from);
    const b = byKey.get(e.to);
    if (!a || !b) return undefined;
    if (a.side === 'endpoint' && b.side === 'endpoint') {
      const y1 = centre(a);
      const y2 = centre(b);
      const bend = Math.min(ARC_MAX, 22 + Math.abs(y2 - y1) * 0.3);
      return `M${EP_X},${y1} C${EP_X - bend},${y1} ${EP_X - bend},${y2} ${
        EP_X - 1
      },${y2}`;
    }
    const right = EP_X + EP_W;
    if (a.side === 'endpoint') {
      const y1 = centre(a);
      const y2 = centre(b);
      const mid = (right + OUT_X) / 2;
      return `M${right},${y1} C${mid},${y1} ${mid},${y2} ${OUT_X - 1},${y2}`;
    }
    if (b.side === 'endpoint') {
      const y1 = centre(a);
      const y2 = centre(b);
      const mid = (right + OUT_X) / 2;
      return `M${OUT_X},${y1} C${mid},${y1} ${mid},${y2} ${right + 1},${y2}`;
    }
    return undefined;
  };

  const select = (key: string) =>
    props.onSelect(props.selected === key ? undefined : key);
  const onKey = (key: string) => (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(key);
    } else if (event.key === 'Escape') {
      props.onSelect(undefined);
    }
  };

  const nodeView = (n: MapNode) => {
    const dim = active && !litNodes.has(n.key);
    const on = props.selected === n.key || hover === n.key;
    const x = n.side === 'endpoint' ? EP_X : OUT_X;
    const w = n.side === 'endpoint' ? EP_W : OUT_W;
    const d = degree(n.key);
    const description = `${n.label}${
      n.side === 'endpoint' ? `, ${n.group}` : `, ${PEER_KINDS[n.kind].label}`
    }: reaches ${d.out}, reached by ${d.in}${n.open ? ', open namespace' : ''}${
      n.names ? `, ${n.names.length} DNS names` : ''
    }`;
    // The namespace, unless it only repeats the endpoint's name.
    const showGroup =
      n.side === 'endpoint' &&
      n.group !== entityName(n.value) &&
      n.group.toLocaleLowerCase('en-US') !== n.label.toLocaleLowerCase('en-US');
    const groupWidth = showGroup
      ? Math.min(Math.round(w * 0.4), n.group.length * 6.3)
      : 0;
    const countText = n.names ? `${n.names.length} names` : '';
    const labelWidth =
      w -
      26 -
      (showGroup ? groupWidth + 14 : 0) -
      (countText ? countText.length * 6 + 14 : 8);
    const accent =
      n.side === 'endpoint' ? 'var(--cl-accent)' : 'var(--cl-neutral)';
    return (
      <g
        key={n.key}
        className={`cl-map-node${dim ? ' cl-map-dim' : ''}${
          on ? ' cl-map-node-on' : ''
        }`}
        transform={`translate(${x}, ${n.y})`}
        onMouseEnter={() => setHover(n.key)}
        onMouseLeave={() => setHover(undefined)}
        onFocus={() => setHover(n.key)}
        onBlur={() => setHover(undefined)}
        onClick={() => select(n.key)}
        onKeyDown={onKey(n.key)}
        role="button"
        tabIndex={0}
        aria-pressed={props.selected === n.key}
        aria-label={description}
        data-testid="map-node"
      >
        <title>
          {n.names ? `${description}: ${n.names.join(', ')}` : description}
        </title>
        <rect
          className="cl-map-pill"
          width={w}
          height={NODE}
          rx={6}
          style={{
            fill: on
              ? `color-mix(in srgb, ${accent} 20%, var(--bui-bg-neutral-1))`
              : `color-mix(in srgb, ${accent} 8%, var(--bui-bg-neutral-1))`,
            stroke: n.open
              ? 'var(--cl-open)'
              : `color-mix(in srgb, ${accent} ${on ? 80 : 38}%, transparent)`,
            strokeDasharray: n.open ? '4 3' : undefined,
          }}
        />
        <circle cx={11} cy={NODE / 2} r={3.5} style={{ fill: accent }} />
        <text
          x={22}
          y={14}
          className={n.side === 'outside' ? 'cl-map-mono' : undefined}
          style={{ fill: 'var(--bui-fg-primary)' }}
        >
          {clip(n.label, labelWidth, n.side === 'outside' ? MONO_CHAR : CHAR)}
        </text>
        {showGroup ? (
          <text
            x={w - 8}
            y={14}
            textAnchor="end"
            className="cl-map-mono"
            style={{ fill: 'var(--bui-fg-secondary)', fontSize: 10.5 }}
          >
            {clip(n.group, groupWidth, 6.3)}
          </text>
        ) : null}
        {countText ? (
          <text x={w - 8} y={14} textAnchor="end" className="cl-map-count">
            {countText}
          </text>
        ) : null}
      </g>
    );
  };

  const sorted = [...edges].sort(
    (a, b) => Number(litEdges.has(a.key)) - Number(litEdges.has(b.key)),
  );

  return (
    <div className="cl-map-scroll" ref={ref}>
      <svg
        className="cl-map"
        width={WIDTH}
        height={height}
        viewBox={`0 0 ${WIDTH} ${height}`}
        role="group"
        aria-label="Flow map: the cluster's endpoints, what is outside it, and the flows between them"
      >
        <defs>
          {REASONS.map(r => (
            <marker
              key={r.via}
              id={`cl-arrow-${r.via}`}
              viewBox="0 0 8 8"
              refX={7.5}
              refY={4}
              markerWidth={7}
              markerHeight={7}
              orient="auto"
            >
              <path d="M0,0.5 L8,4 L0,7.5 z" style={{ fill: COLOUR[r.via] }} />
            </marker>
          ))}
        </defs>
        <text className="cl-map-heading" x={EP_X} y={16}>
          In the cluster
        </text>
        <text className="cl-map-heading" x={OUT_X} y={16}>
          Outside the cluster
        </text>
        <line
          className="cl-map-boundary"
          x1={BOUNDARY}
          x2={BOUNDARY}
          y1={6}
          y2={height - 4}
        />
        {groups
          .filter(g => g.size > 1)
          .map(g => (
            <rect
              key={`group:${g.label}`}
              x={EP_X - 4}
              y={g.y}
              width={EP_W + 8}
              height={g.height}
              rx={9}
              style={{
                fill: 'color-mix(in srgb, var(--cl-accent) 5%, transparent)',
                stroke: 'color-mix(in srgb, var(--cl-accent) 16%, transparent)',
                strokeDasharray: g.open ? '3 3' : undefined,
              }}
              aria-hidden
            />
          ))}
        {headings.map(h => (
          <text key={h.label} className="cl-map-group" x={OUT_X} y={h.y}>
            {h.label}
            <title>{h.hint}</title>
          </text>
        ))}
        {sorted.map(e => {
          const d = path(e);
          if (!d) return null;
          const via = e.vias[0];
          const on = litEdges.has(e.key);
          const a = byKey.get(e.from)!;
          const b = byKey.get(e.to)!;
          return (
            <path
              key={e.key}
              d={d}
              className={`cl-map-edge${active && !on ? ' cl-map-dim' : ''}${
                on ? ' cl-map-on' : ''
              }`}
              style={{ stroke: COLOUR[via] }}
              markerEnd={`url(#cl-arrow-${via})`}
              data-via={e.vias.join(' ')}
            >
              <title>
                {`${a.label} reaches ${b.label}: ${e.ports.join(', ')} (${e.vias
                  .map(v => REASONS.find(r => r.via === v)?.label)
                  .join(', ')}${
                  e.flows.length > 1
                    ? `, ${plural(e.flows.length, 'flow')}`
                    : ''
                })`}
              </title>
            </path>
          );
        })}
        {nodes.map(nodeView)}
      </svg>
    </div>
  );
}
