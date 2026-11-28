import { createBackendModule } from '@backstage/backend-plugin-api';
import type { Entity } from '@backstage/catalog-model';
import {
  catalogProcessingExtensionPoint,
  processingResult,
  type CatalogProcessor,
  type CatalogProcessorEmit,
  type LocationSpec,
} from '@backstage/plugin-catalog-node';
import {
  ciliumRelations,
  isCilium,
  validateCiliumSpec,
} from '@spechtlabs/backstage-plugin-cilium-common';

/** Validates Cilium entities and relates them to what they name. */
export class CiliumEntityProcessor implements CatalogProcessor {
  getProcessorName() {
    return 'CiliumEntityProcessor';
  }

  async validateEntityKind(entity: Entity): Promise<boolean> {
    if (!isCilium(entity)) return false;
    const errors = validateCiliumSpec(entity.spec);
    if (errors.length) {
      throw new Error(
        `Invalid Cilium ${String(entity.spec?.type ?? 'entity')}: ${errors.join(
          '; ',
        )}`,
      );
    }
    return true;
  }

  async postProcessEntity(
    entity: Entity,
    _location: LocationSpec,
    emit: CatalogProcessorEmit,
  ): Promise<Entity> {
    if (!isCilium(entity)) return entity;
    for (const relation of ciliumRelations(entity)) {
      emit(processingResult.relation(relation));
    }
    return entity;
  }
}

/**
 * Registers kind: Cilium with the catalog: validation, and the relations to
 * each entity's policy, owner, system, cluster and the entities a rule names.
 *
 * @public
 */
export const catalogModuleCilium = createBackendModule({
  pluginId: 'catalog',
  moduleId: 'cilium-kind',
  register(reg) {
    reg.registerInit({
      deps: { catalog: catalogProcessingExtensionPoint },
      async init({ catalog }) {
        catalog.addProcessor(new CiliumEntityProcessor());
      },
    });
  },
});
