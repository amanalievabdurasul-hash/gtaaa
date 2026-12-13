import type { NavigationGraph } from '../../ai/NavigationGraph';
import type { CityData } from '../../world/CityLayout';

export interface MapPoint2D {
  x: number;
  y: number;
}

export interface WorldPoint2D {
  x: number;
  z: number;
}

export type MapPoiKind = 'park' | 'pier' | 'downtown' | 'ramp';

export interface MapPoiMarker {
  readonly id: string;
  readonly kind: MapPoiKind;
  readonly label: string;
  readonly x: number;
  readonly z: number;
}

export interface MapDistrictLabel {
  readonly id: string;
  readonly title: string;
  readonly x: number;
  readonly z: number;
}

export interface MapProjectionMetrics {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly worldSpanX: number;
  readonly worldSpanZ: number;
  readonly canvasSize: number;
  readonly pixelsPerMeter: number;
}

const OCEAN_BAKE_MARGIN_M = 240;

/**
 * Pure invertible projection metrics shared by MinimapBaker, RadarRenderer, FullMapModal, and unit tests.
 */
export function createMapProjectionMetrics(
  cityData: CityData,
  canvasSize: number
): MapProjectionMetrics {
  const b = cityData.bounds;
  const cx = (b.minX + b.maxX) * 0.5;
  const cz = (b.minZ + b.maxZ) * 0.5;
  const halfSpan = Math.max(b.width, b.depth) * 0.5 + OCEAN_BAKE_MARGIN_M;
  const minX = cx - halfSpan;
  const maxX = cx + halfSpan;
  const minZ = cz - halfSpan;
  const maxZ = cz + halfSpan;
  const worldSpan = halfSpan * 2;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    worldSpanX: worldSpan,
    worldSpanZ: worldSpan,
    canvasSize,
    pixelsPerMeter: canvasSize / worldSpan,
  };
}

export function projectWorldToMap(
  metrics: MapProjectionMetrics,
  worldX: number,
  worldZ: number,
  out: MapPoint2D = { x: 0, y: 0 }
): MapPoint2D {
  out.x = (worldX - metrics.minX) * metrics.pixelsPerMeter;
  out.y = (worldZ - metrics.minZ) * metrics.pixelsPerMeter;
  return out;
}

export function unprojectMapToWorld(
  metrics: MapProjectionMetrics,
  mapX: number,
  mapY: number,
  out: WorldPoint2D = { x: 0, z: 0 }
): WorldPoint2D {
  out.x = metrics.minX + mapX / metrics.pixelsPerMeter;
  out.z = metrics.minZ + mapY / metrics.pixelsPerMeter;
  return out;
}

/**
 * Computes iconic city POIs (Central Park, Waterfront & Pier, Downtown, Stunt Ramp)
 * directly from live CityData & ramp placement.
 */
export function buildCityPois(
  cityData: CityData,
  stuntRampPos?: { x: number; z: number }
): MapPoiMarker[] {
  const pois: MapPoiMarker[] = [];

  // 1. Central Park (centered on the park pond)
  const pond = cityData.park.pond;
  pois.push({
    id: 'poi_park',
    kind: 'park',
    label: 'Центральный парк',
    x: (pond.minX + pond.maxX) * 0.5,
    z: (pond.minZ + pond.maxZ) * 0.5,
  });

  // 2. Waterfront & Pier (first pier center)
  const pier = cityData.waterfront.piers[0];
  if (pier) {
    pois.push({
      id: 'poi_pier',
      kind: 'pier',
      label: 'Пирс и пляж',
      x: (pier.minX + pier.maxX) * 0.5,
      z: (pier.minZ + pier.maxZ) * 0.5,
    });
  }

  // 3. Downtown Financial Center (average of downtown blocks)
  let dtX = 0;
  let dtZ = 0;
  let dtCount = 0;
  for (let i = 0; i < cityData.grid.blocks.length; i++) {
    const b = cityData.grid.blocks[i];
    if (b.zone === 'downtown') {
      dtX += (b.bounds.minX + b.bounds.maxX) * 0.5;
      dtZ += (b.bounds.minZ + b.bounds.maxZ) * 0.5;
      dtCount++;
    }
  }
  if (dtCount > 0) {
    pois.push({
      id: 'poi_downtown',
      kind: 'downtown',
      label: 'Деловой центр',
      x: dtX / dtCount,
      z: dtZ / dtCount,
    });
  }

  // 4. Stunt Jump Ramp
  if (stuntRampPos) {
    pois.push({
      id: 'poi_ramp',
      kind: 'ramp',
      label: 'Трамплин',
      x: stuntRampPos.x,
      z: stuntRampPos.z,
    });
  }

  return pois;
}

export function buildDistrictMapLabels(cityData: CityData): MapDistrictLabel[] {
  const labels: MapDistrictLabel[] = [];
  const zones: Array<{ zone: 'downtown' | 'residential' | 'park'; title: string }> = [
    { zone: 'downtown', title: 'DOWNTOWN' },
    { zone: 'residential', title: 'RESIDENTIAL' },
    { zone: 'park', title: 'CENTRAL PARK' },
  ];

  for (const zDef of zones) {
    let sx = 0;
    let sz = 0;
    let count = 0;
    for (let i = 0; i < cityData.grid.blocks.length; i++) {
      const b = cityData.grid.blocks[i];
      if (b.zone === zDef.zone) {
        sx += (b.bounds.minX + b.bounds.maxX) * 0.5;
        sz += (b.bounds.minZ + b.bounds.maxZ) * 0.5;
        count++;
      }
    }
    if (count > 0) {
      labels.push({
        id: zDef.zone,
        title: zDef.title,
        x: sx / count,
        z: sz / count,
      });
    }
  }

  const wf = cityData.waterfront;
  labels.push({
    id: 'waterfront',
    title: 'WATERFRONT & PIER',
    x: (wf.beachSand.minX + wf.beachSand.maxX) * 0.5,
    z: (wf.beachSand.minZ + wf.beachSand.maxZ) * 0.5 + 14,
  });

  labels.push({
    id: 'highway',
    title: 'COASTAL HIGHWAY',
    x: (cityData.bounds.minX + cityData.bounds.maxX) * 0.5,
    z: cityData.bounds.minZ + 12,
  });

  return labels;
}

/**
 * Step 27: Single-Pass Offscreen Static City Map Baker (`MinimapBaker`).
 *
 * Pre-renders the entire static city (deep ocean + shallow coast shelf, beach, wooden piers,
 * city blocks, Central Park lawns & alleys, pond, streets, ring Highway, crosswalks, and
 * height-graded GTA V building silhouettes) ONCE into a crisp offscreen canvas
 * (`1024x1024` Mobile / `1536x1536` PC) so radar & full map render at 60 FPS with 1 blit!
 */
export class MinimapBaker {
  public readonly canvas: HTMLCanvasElement;
  public readonly metrics: MapProjectionMetrics;
  public readonly pois: readonly MapPoiMarker[];
  public readonly districtLabels: readonly MapDistrictLabel[];
  private disposed = false;

  constructor(
    cityData: CityData,
    navGraph: NavigationGraph,
    options: { isMobile?: boolean; stuntRampPos?: { x: number; z: number } } = {}
  ) {
    const size = options.isMobile ? 1024 : 1536;
    this.metrics = createMapProjectionMetrics(cityData, size);
    this.pois = buildCityPois(cityData, options.stuntRampPos);
    this.districtLabels = buildDistrictMapLabels(cityData);

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    this.canvas = canvas;

    this.bakeStaticCity(cityData, navGraph);
  }

  public worldToMap(worldX: number, worldZ: number, out: MapPoint2D = { x: 0, y: 0 }): MapPoint2D {
    return projectWorldToMap(this.metrics, worldX, worldZ, out);
  }

  public mapToWorld(mapX: number, mapY: number, out: WorldPoint2D = { x: 0, z: 0 }): WorldPoint2D {
    return unprojectMapToWorld(this.metrics, mapX, mapY, out);
  }

  private bakeStaticCity(cityData: CityData, navGraph: NavigationGraph): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;

    const m = this.metrics;
    const ppm = m.pixelsPerMeter;
    const tx = (x: number) => (x - m.minX) * ppm;
    const ty = (z: number) => (z - m.minZ) * ppm;
    const tw = (w: number) => w * ppm;

    const fillAABB = (box: { minX: number; maxX: number; minZ: number; maxZ: number }) => {
      ctx.fillRect(tx(box.minX), ty(box.minZ), tw(box.maxX - box.minX), tw(box.maxZ - box.minZ));
    };

    const strokeAABB = (box: { minX: number; maxX: number; minZ: number; maxZ: number }) => {
      ctx.strokeRect(
        tx(box.minX),
        ty(box.minZ),
        tw(box.maxX - box.minX),
        tw(box.maxZ - box.minZ)
      );
    };

    // 1. Deep Pacific Ocean base across entire baked canvas (zero black corners when rotating!)
    ctx.fillStyle = '#162838';
    ctx.fillRect(0, 0, m.canvasSize, m.canvasSize);

    // Subtle ocean bathymetry shelf near shore
    const wf = cityData.waterfront;
    const shelfGrad = ctx.createLinearGradient(
      0,
      ty(wf.beachSand.maxZ - 8),
      0,
      ty(wf.beachSand.maxZ + 85)
    );
    shelfGrad.addColorStop(0, '#22445c');
    shelfGrad.addColorStop(0.5, '#1b364a');
    shelfGrad.addColorStop(1, '#162838');
    ctx.fillStyle = shelfGrad;
    ctx.fillRect(
      tx(wf.ocean.minX - 60),
      ty(wf.beachSand.maxZ - 8),
      tw(wf.ocean.maxX - wf.ocean.minX + 120),
      tw(95)
    );

    // 2. Mainland dark-slate city plateau
    ctx.fillStyle = '#252a30';
    ctx.fillRect(
      tx(cityData.bounds.minX - 4),
      ty(cityData.bounds.minZ - 4),
      tw(cityData.bounds.width + 8),
      tw(wf.promenade.maxZ - cityData.bounds.minZ + 6)
    );

    // 3. Sandy beach strip + promenade edge
    ctx.fillStyle = '#4a463c';
    fillAABB(wf.beachSand);

    ctx.fillStyle = '#333942';
    fillAABB(wf.promenade);

    // 4. Central Park rich pine-green lawns, pond, and walkways
    ctx.fillStyle = '#243b2c';
    for (let i = 0; i < cityData.park.grassPads.length; i++) {
      fillAABB(cityData.park.grassPads[i]);
    }

    // Crisp light park pedestrian walkways
    ctx.fillStyle = '#3f5246';
    for (let i = 0; i < cityData.park.walkways.length; i++) {
      fillAABB(cityData.park.walkways[i]);
    }

    // Also render fine park/waterfront pedestrian paths from NavigationGraph
    ctx.strokeStyle = 'rgba(130, 152, 138, 0.25)';
    ctx.lineWidth = Math.max(1, ppm * 1.4);
    ctx.beginPath();
    const pedMap = new Map<string, { x: number; z: number; zone: string }>();
    for (let i = 0; i < navGraph.pedestrianNodes.length; i++) {
      const pn = navGraph.pedestrianNodes[i];
      pedMap.set(pn.id, pn);
    }
    for (let i = 0; i < navGraph.pedestrianEdges.length; i++) {
      const pe = navGraph.pedestrianEdges[i];
      if (pe.isCrosswalk) continue;
      const a = pedMap.get(pe.fromId);
      const b = pedMap.get(pe.toId);
      if (!a || !b) continue;
      if (a.zone === 'park' || b.zone === 'park') {
        ctx.moveTo(tx(a.x), ty(a.z));
        ctx.lineTo(tx(b.x), ty(b.z));
      }
    }
    ctx.stroke();

    // Central Park Pond (matching deep ocean teal + gentle shore rim)
    ctx.fillStyle = '#1f3b50';
    ctx.fillRect(
      tx(cityData.park.pond.minX - 2.2),
      ty(cityData.park.pond.minZ - 2.2),
      tw(cityData.park.pond.maxX - cityData.park.pond.minX + 4.4),
      tw(cityData.park.pond.maxZ - cityData.park.pond.minZ + 4.4)
    );
    ctx.fillStyle = '#162838';
    fillAABB(cityData.park.pond);

    // 5. Wooden ocean piers extending south over shallow turquoise shelf
    for (let i = 0; i < wf.piers.length; i++) {
      const p = wf.piers[i];
      ctx.fillStyle = '#6e5a47';
      fillAABB(p);
      ctx.strokeStyle = '#8b735c';
      ctx.lineWidth = Math.max(1, ppm * 0.9);
      strokeAABB(p);
    }

    // Helper to extract world AABB of a RoadSegment or RoadIntersection cleanly
    const drawSegmentBox = (
      seg: (typeof cityData.roadSegments)[number],
      pad: number
    ) => {
      const hw = seg.width * 0.5 + pad;
      const minX =
        seg.direction === 'NS' ? seg.startX - hw : Math.min(seg.startX, seg.endX) - pad;
      const maxX =
        seg.direction === 'NS' ? seg.startX + hw : Math.max(seg.startX, seg.endX) + pad;
      const minZ =
        seg.direction === 'EW' ? seg.startZ - hw : Math.min(seg.startZ, seg.endZ) - pad;
      const maxZ =
        seg.direction === 'EW' ? seg.startZ + hw : Math.max(seg.startZ, seg.endZ) + pad;
      ctx.fillRect(tx(minX), ty(minZ), tw(maxX - minX), tw(maxZ - minZ));
    };

    const drawIntersectionBox = (
      inter: (typeof cityData.intersections)[number],
      pad: number
    ) => {
      const halfX = inter.roadWidthZ * 0.5 + pad;
      const halfZ = inter.roadWidthX * 0.5 + pad;
      ctx.fillRect(
        tx(inter.x - halfX),
        ty(inter.z - halfZ),
        tw(halfX * 2),
        tw(halfZ * 2)
      );
    };

    // 6. Road Network: dark curb casing first, then crisp city streets, then ring Highway
    // 6a. Dark outer curb outline for all roads & intersections
    ctx.fillStyle = '#191d23';
    for (let i = 0; i < cityData.roadSegments.length; i++) {
      const seg = cityData.roadSegments[i];
      drawSegmentBox(seg, seg.isHighway ? 2.4 : 1.7);
    }
    for (let i = 0; i < cityData.intersections.length; i++) {
      const inter = cityData.intersections[i];
      drawIntersectionBox(inter, inter.isHighway ? 2.4 : 1.7);
    }

    // 6b. Standard city streets (#586069)
    ctx.fillStyle = '#586069';
    for (let i = 0; i < cityData.roadSegments.length; i++) {
      const seg = cityData.roadSegments[i];
      if (!seg.isHighway) drawSegmentBox(seg, 0);
    }
    for (let i = 0; i < cityData.intersections.length; i++) {
      const inter = cityData.intersections[i];
      if (!inter.isHighway) drawIntersectionBox(inter, 0);
    }

    // 6c. Perimeter Ring Highway (#727d89 with subtle bright lane edge)
    ctx.fillStyle = '#727d89';
    for (let i = 0; i < cityData.roadSegments.length; i++) {
      const seg = cityData.roadSegments[i];
      if (seg.isHighway) drawSegmentBox(seg, 0);
    }
    for (let i = 0; i < cityData.intersections.length; i++) {
      const inter = cityData.intersections[i];
      if (inter.isHighway) drawIntersectionBox(inter, 0);
    }

    // Highway median double line & street subtle dashed centerlines
    ctx.save();
    for (let i = 0; i < cityData.roadSegments.length; i++) {
      const seg = cityData.roadSegments[i];
      const isHoriz = seg.direction === 'EW';
      const minX = Math.min(seg.startX, seg.endX);
      const maxX = Math.max(seg.startX, seg.endX);
      const minZ = Math.min(seg.startZ, seg.endZ);
      const maxZ = Math.max(seg.startZ, seg.endZ);

      if (seg.isHighway) {
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(215, 224, 236, 0.34)';
        ctx.lineWidth = Math.max(1, ppm * 1.1);
      } else {
        ctx.setLineDash([Math.max(2.5, ppm * 4), Math.max(2.5, ppm * 4)]);
        ctx.strokeStyle = 'rgba(28, 33, 40, 0.42)';
        ctx.lineWidth = Math.max(0.8, ppm * 0.75);
      }

      ctx.beginPath();
      if (isHoriz) {
        ctx.moveTo(tx(minX + 2), ty(seg.startZ));
        ctx.lineTo(tx(maxX - 2), ty(seg.startZ));
      } else {
        ctx.moveTo(tx(seg.startX), ty(minZ + 2));
        ctx.lineTo(tx(seg.startX), ty(maxZ - 2));
      }
      ctx.stroke();
    }
    ctx.restore();

    // Subtle zebra crosswalk hints at intersections
    ctx.strokeStyle = 'rgba(220, 228, 238, 0.22)';
    ctx.lineWidth = Math.max(0.8, ppm * 1.0);
    ctx.beginPath();
    for (let i = 0; i < navGraph.pedestrianEdges.length; i++) {
      const pe = navGraph.pedestrianEdges[i];
      if (!pe.isCrosswalk) continue;
      const a = pedMap.get(pe.fromId);
      const b = pedMap.get(pe.toId);
      if (!a || !b) continue;
      ctx.moveTo(tx(a.x), ty(a.z));
      ctx.lineTo(tx(b.x), ty(b.z));
    }
    ctx.stroke();

    // 7. Building Footprints (height-graded GTA V silhouettes so Downtown skyscrapers stand out!)
    ctx.lineWidth = Math.max(0.85, ppm * 0.85);
    for (let i = 0; i < cityData.buildings.length; i++) {
      const bld = cityData.buildings[i];
      const h = bld.height;
      const isDowntown = bld.zone === 'downtown';

      if (isDowntown && h >= 58) {
        ctx.fillStyle = '#475261';
        ctx.strokeStyle = '#606e80';
      } else if (isDowntown) {
        ctx.fillStyle = '#3e4754';
        ctx.strokeStyle = '#535f70';
      } else {
        ctx.fillStyle = '#343b44';
        ctx.strokeStyle = '#47505c';
      }

      const rx = tx(bld.aabb.minX);
      const ry = ty(bld.aabb.minZ);
      const rw = tw(bld.aabb.maxX - bld.aabb.minX);
      const rh = tw(bld.aabb.maxZ - bld.aabb.minZ);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeRect(rx + 0.4, ry + 0.4, Math.max(0.5, rw - 0.8), Math.max(0.5, rh - 0.8));
    }

    // Subtle beachfront pavilions
    ctx.fillStyle = '#524b42';
    ctx.strokeStyle = '#6b6256';
    for (let i = 0; i < wf.pavilions.length; i++) {
      const p = wf.pavilions[i];
      const rx = tx(p.x - p.width * 0.5);
      const ry = ty(p.z - p.depth * 0.5);
      ctx.fillRect(rx, ry, tw(p.width), tw(p.depth));
      ctx.strokeRect(rx, ry, tw(p.width), tw(p.depth));
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
