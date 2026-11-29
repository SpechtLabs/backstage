import type { ReactNode } from 'react';
import ArrowIcon from '@material-ui/icons/ArrowForward';
import type { Flow } from '../api';
import {
  Because,
  PeerChip,
  Ports,
  ReasonBadge,
  peerKey,
  plural,
} from './primitives';

/** Which end of the flows to show: both, or only the other end. */
export type Side = 'both' | 'from' | 'to';

function Why(props: { flow: Flow }) {
  return (
    <div className="cl-flow-why">
      <span className="cl-because">
        <ReasonBadge via={props.flow.reason.via} />{' '}
        <Because flow={props.flow} />
      </span>
    </div>
  );
}

export function FlowRow(props: { flow: Flow; side?: Side }) {
  const { flow } = props;
  const side = props.side ?? 'both';
  const ports = <Ports ports={flow.ports} from={flow.portsFrom} />;
  if (side !== 'both') {
    return (
      <div className="cl-flow cl-flow-one" data-testid="flow">
        <div>
          <PeerChip peer={flow[side]} />
        </div>
        <div>{ports}</div>
        <Why flow={flow} />
      </div>
    );
  }
  return (
    <div className="cl-flow" data-testid="flow">
      <div>
        <PeerChip peer={flow.from} />
      </div>
      <div className="cl-flow-arrow" aria-label="reaches">
        <ArrowIcon fontSize="inherit" />
      </div>
      <div>
        <PeerChip peer={flow.to} />
      </div>
      <div>{ports}</div>
      <Why flow={flow} />
    </div>
  );
}

export function FlowHeader(props: { side?: Side }) {
  const side = props.side ?? 'both';
  if (side !== 'both') {
    return (
      <div className="cl-flow cl-flow-one cl-flow-head" aria-hidden>
        <div className="cl-label">{side === 'from' ? 'From' : 'To'}</div>
        <div className="cl-label">Ports</div>
        <div className="cl-label">Because</div>
      </div>
    );
  }
  return (
    <div className="cl-flow cl-flow-head" aria-hidden>
      <div className="cl-label">From</div>
      <div />
      <div className="cl-label">To</div>
      <div className="cl-label">Ports</div>
      <div className="cl-label">Because</div>
    </div>
  );
}

/** Flows as rows, with column headings, or `empty`. */
export function FlowList(props: {
  flows: Flow[];
  side?: Side;
  empty?: ReactNode;
  /** Show this many, and a line for the rest. */
  limit?: number;
  more?: (hidden: number) => ReactNode;
}) {
  if (!props.flows.length) {
    return <div className="cl-empty-inline">{props.empty ?? 'None.'}</div>;
  }
  const shown = props.limit ? props.flows.slice(0, props.limit) : props.flows;
  const hidden = props.flows.length - shown.length;
  return (
    <>
      <FlowHeader side={props.side} />
      <div className="cl-flows">
        {shown.map(f => (
          <FlowRow key={f.id} flow={f} side={props.side} />
        ))}
      </div>
      {hidden > 0 && props.more ? (
        <div className="cl-more">{props.more(hidden)}</div>
      ) : null}
    </>
  );
}

/** Flows grouped by where they start: the source once, then where it goes. */
export function GroupedFlows(props: { flows: Flow[]; empty?: ReactNode }) {
  if (!props.flows.length) {
    return <div className="cl-empty-inline">{props.empty ?? 'None.'}</div>;
  }
  const groups = new Map<string, Flow[]>();
  for (const f of props.flows) {
    const key = peerKey(f.from);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return (
    <>
      <FlowHeader side="to" />
      {[...groups.values()].map(list => (
        <section key={peerKey(list[0].from)} className="cl-flow-group">
          <div className="cl-flow-group-head">
            <PeerChip peer={list[0].from} />
            <span className="cl-small cl-muted">
              reaches {plural(list.length, 'destination')}
            </span>
          </div>
          <div className="cl-flows">
            {list.map(f => (
              <FlowRow key={f.id} flow={f} side="to" />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
