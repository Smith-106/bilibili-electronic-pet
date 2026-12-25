/**
 * Barrel re-export for server dependency types and default builder (W2-02 decomposition).
 */

export type { PublishLogStore, ServerDependencies } from './dependencies-types.js';
export {
  buildDefaultServerDependencies,
  type DefaultServerDependenciesInput,
} from './dependencies-builder.js';
