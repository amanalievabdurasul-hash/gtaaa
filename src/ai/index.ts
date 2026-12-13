/**
 * AI navigation & future traffic/pedestrian agent module.
 */

export {
  NavigationGraph,
  isPointInsideAABB,
  type NavigationGraphStats,
  type PedestrianEdge,
  type PedestrianNode,
  type RoadEdge,
  type RoadNode,
  type TurnKind,
} from './NavigationGraph';

export interface AISystemContract {
  update(dt: number): void;
  dispose(): void;
}
