/**
 * World physics, broad-phase SpatialHashGrid, and static city collision API.
 */

export { SpatialHashGrid, encodeCellKey, type SpatialBoxItem } from './SpatialHashGrid';
export {
  CollisionWorld,
  DEFAULT_GRID_CELL_SIZE,
  type CollisionResolution,
  type GroundHeightResult,
  type GroundSurfaceType,
  type RaycastHit,
  type StaticCollider,
  type StaticColliderType,
} from './CollisionWorld';
