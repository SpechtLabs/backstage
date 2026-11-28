import {
  ApiBlueprint,
  PageBlueprint,
  createFrontendPlugin,
  discoveryApiRef,
  fetchApiRef,
} from '@backstage/frontend-plugin-api';
import {
  EntityCardBlueprint,
  EntityContentBlueprint,
} from '@backstage/plugin-catalog-react/alpha';
import SecurityIcon from '@material-ui/icons/Security';
import { CiliumClient, ciliumApiRef } from './api';
import { rootRouteRef } from './routes';

const isCilium = (kind: string) => kind.toLocaleLowerCase('en-US') === 'cilium';

/**
 * Cilium network policies from the catalog (the cilium backend plugin):
 *
 *  - /cilium: each cluster's policy, its endpoints and their flows, why each
 *    flow is allowed, its problems, and the rendered manifests;
 *  - a Network policy tab on each Cilium policy entity, with the same;
 *  - on a Cilium rule entity's page, the flows it adds;
 *  - on Component, Resource and API pages, what reaches the entity and what
 *    it reaches.
 */
export const ciliumPlugin = createFrontendPlugin({
  pluginId: 'cilium',
  routes: { root: rootRouteRef },
  extensions: [
    ApiBlueprint.make({
      params: defineParams =>
        defineParams({
          api: ciliumApiRef,
          deps: { discoveryApi: discoveryApiRef, fetchApi: fetchApiRef },
          factory: deps => new CiliumClient(deps),
        }),
    }),
    PageBlueprint.make({
      params: {
        path: '/cilium',
        title: 'Network policy',
        icon: <SecurityIcon />,
        routeRef: rootRouteRef,
        loader: () =>
          import('./components/PolicyConsole').then(m => <m.CiliumPage />),
      },
    }),
    EntityContentBlueprint.make({
      name: 'policy',
      params: {
        path: 'network-policy',
        title: 'Network policy',
        filter: entity =>
          isCilium(entity.kind) && entity.spec?.type === 'policy',
        loader: () =>
          import('./components/PolicyConsole').then(m => <m.PolicyTab />),
      },
    }),
    EntityCardBlueprint.make({
      name: 'rule',
      params: {
        type: 'content',
        filter: entity => isCilium(entity.kind) && entity.spec?.type === 'rule',
        loader: () =>
          import('./components/EntityCards').then(m => <m.CiliumRuleCard />),
      },
    }),
    EntityCardBlueprint.make({
      name: 'flows',
      params: {
        type: 'content',
        // The card renders nothing for entities no policy has.
        filter: entity =>
          ['component', 'resource', 'api'].includes(
            entity.kind.toLocaleLowerCase('en-US'),
          ),
        loader: () =>
          import('./components/EntityCards').then(m => (
            <m.EntityNetworkPolicyCard />
          )),
      },
    }),
  ],
});

export default ciliumPlugin;
export { ciliumApiRef, CiliumClient } from './api';
export type { CiliumApi } from './api';
