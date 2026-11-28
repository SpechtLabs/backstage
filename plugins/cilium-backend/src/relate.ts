import {
  parseEntityRef,
  stringifyEntityRef,
  type Entity,
} from '@backstage/catalog-model';
import {
  ciliumRelations,
  isCilium,
} from '@spechtlabs/backstage-plugin-cilium-common';

/**
 * Adds the relations the catalog would: consumesApi, providesApi with
 * apiProvidedBy on the API, dependsOn, and what the Cilium processor emits.
 * For entities read from files.
 */
export function relate(entities: Entity[]): void {
  const byRef = new Map(entities.map(e => [stringifyEntityRef(e), e]));
  const ref = (value: string, kind: string, namespace = 'default') =>
    stringifyEntityRef(
      parseEntityRef(value, { defaultKind: kind, defaultNamespace: namespace }),
    );
  const add = (from: string, type: string, to: string) => {
    const entity = byRef.get(from);
    if (entity) (entity.relations ??= []).push({ type, targetRef: to });
  };
  for (const entity of entities) {
    const self = stringifyEntityRef(entity);
    const ns = entity.metadata.namespace;
    const spec = (entity.spec ?? {}) as Record<string, any>;
    for (const api of spec.consumesApis ?? []) {
      add(self, 'consumesApi', ref(api, 'API', ns));
      add(ref(api, 'API', ns), 'apiConsumedBy', self);
    }
    for (const api of spec.providesApis ?? []) {
      add(self, 'providesApi', ref(api, 'API', ns));
      add(ref(api, 'API', ns), 'apiProvidedBy', self);
    }
    for (const dep of spec.dependsOn ?? []) {
      add(self, 'dependsOn', ref(dep, 'Component', ns));
      add(ref(dep, 'Component', ns), 'dependencyOf', self);
    }
    if (isCilium(entity)) {
      for (const r of ciliumRelations(entity)) {
        add(stringifyEntityRef(r.source), r.type, stringifyEntityRef(r.target));
      }
    }
  }
}
