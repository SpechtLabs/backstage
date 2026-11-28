import {
  createApiRef,
  type DiscoveryApi,
  type FetchApi,
} from '@backstage/frontend-plugin-api';
import type { Overview } from '@spechtlabs/backstage-plugin-cilium-common';

export type {
  Diagnostic,
  EndpointView,
  Flow,
  FlowReason,
  Overview,
  Peer,
  PolicyView,
  PublishStatus,
  RuleView,
} from '@spechtlabs/backstage-plugin-cilium-common';

/** @public */
export interface CiliumApi {
  getOverview(): Promise<Overview>;
}

/** @public */
export const ciliumApiRef = createApiRef<CiliumApi>().with({
  id: 'plugin.cilium',
  pluginId: 'cilium',
});

/**
 * Keeps the overview for a minute: the page, the policy tab and every entity
 * card read it, and the backend renders it from the whole catalog.
 *
 * @public
 */
export class CiliumClient implements CiliumApi {
  private cached?: { at: number; overview: Promise<Overview> };

  constructor(
    private readonly deps: { discoveryApi: DiscoveryApi; fetchApi: FetchApi },
  ) {}

  getOverview(): Promise<Overview> {
    if (this.cached && Date.now() - this.cached.at < 60_000) {
      return this.cached.overview;
    }
    const overview = this.get<Overview>('/overview');
    this.cached = { at: Date.now(), overview };
    overview.catch(() => {
      if (this.cached?.overview === overview) this.cached = undefined;
    });
    return overview;
  }

  private async get<T>(path: string): Promise<T> {
    const base = await this.deps.discoveryApi.getBaseUrl('cilium');
    const response = await this.deps.fetchApi.fetch(`${base}${path}`);
    if (!response.ok) {
      throw new Error(`Cilium: ${response.status} ${response.statusText}`);
    }
    return (await response.json()) as T;
  }
}
