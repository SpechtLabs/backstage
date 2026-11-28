import {
  getCompoundEntityRef,
  parseEntityRef,
  RELATION_HAS_PART,
  RELATION_OWNED_BY,
  RELATION_OWNER_OF,
  RELATION_PART_OF,
  type CompoundEntityRef,
} from '@backstage/catalog-model';
import {
  CILIUM_KIND,
  RELATION_APPLIED_BY,
  RELATION_APPLIES_TO,
  RELATION_HAS_POLICY_PART,
  RELATION_PART_OF_POLICY,
  type CiliumEntity,
} from './model';
import { parsePeer } from './peers';

/** A relation between two entities, as the catalog stores it. */
export interface CiliumRelation {
  source: CompoundEntityRef;
  type: string;
  target: CompoundEntityRef;
}

/**
 * The relations a Cilium entity has, both ways: to its owner, its system,
 * its policy (partOfPolicy / hasPolicyPart), and the entities it applies to
 * (appliesTo / ciliumAppliedBy): a policy's cluster, the catalog entities a
 * rule names.
 */
export function ciliumRelations(entity: CiliumEntity): CiliumRelation[] {
  const self = getCompoundEntityRef(entity);
  const ref = (value: string, defaultKind: string) =>
    parseEntityRef(value, { defaultKind, defaultNamespace: self.namespace });
  const out: CiliumRelation[] = [];
  const pair = (
    target: CompoundEntityRef,
    forward: string,
    backward: string,
  ) => {
    out.push({ source: self, type: forward, target });
    out.push({ source: target, type: backward, target: self });
  };
  const spec = entity.spec;
  pair(ref(spec.owner, 'Group'), RELATION_OWNED_BY, RELATION_OWNER_OF);
  if (spec.system) {
    pair(ref(spec.system, 'System'), RELATION_PART_OF, RELATION_HAS_PART);
  }
  if (spec.type === 'policy') {
    pair(
      ref(spec.cluster, 'Resource'),
      RELATION_APPLIES_TO,
      RELATION_APPLIED_BY,
    );
  } else {
    if (spec.target) {
      pair(
        ref(spec.target, CILIUM_KIND),
        RELATION_PART_OF_POLICY,
        RELATION_HAS_POLICY_PART,
      );
    }
    const named = new Set<string>();
    for (const value of [...spec.from, ...spec.to]) {
      const parsed = parsePeer(value, { defaultNamespace: self.namespace });
      if ('peer' in parsed && parsed.peer.kind === 'catalog') {
        named.add(parsed.peer.value);
      }
    }
    for (const target of named) {
      pair(parseEntityRef(target), RELATION_APPLIES_TO, RELATION_APPLIED_BY);
    }
  }
  return out;
}
