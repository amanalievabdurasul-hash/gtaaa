/**
 * Zero-allocation 2D Spatial Hash Grid (cellSize ~28m) for O(1) broad-phase
 * obstacle lookup and fast DDA raycasting without per-frame GC churn.
 */

export interface SpatialBoxItem {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  _queryStamp: number;
}

const CELL_COORD_OFFSET = 32768;

/**
 * Encodes signed integer cell coordinates (cx, cz) into a single 32-bit integer key
 * to avoid string allocations during hot broad-phase queries.
 */
export function encodeCellKey(cx: number, cz: number): number {
  return ((cx + CELL_COORD_OFFSET) << 16) | ((cz + CELL_COORD_OFFSET) & 0xffff);
}

export class SpatialHashGrid<T extends SpatialBoxItem> {
  public readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<number, T[]>();
  private currentQueryStamp = 0;

  constructor(cellSize = 28) {
    this.cellSize = Math.max(4, cellSize);
    this.invCellSize = 1 / this.cellSize;
  }

  public worldToCell(coord: number): number {
    return Math.floor(coord * this.invCellSize);
  }

  public insert(item: T): void {
    const minCx = this.worldToCell(item.minX);
    const maxCx = this.worldToCell(item.maxX);
    const minCz = this.worldToCell(item.minZ);
    const maxCz = this.worldToCell(item.maxZ);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = encodeCellKey(cx, cz);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(item);
      }
    }
  }

  /**
   * Populates outBuffer with unique items overlapping [minX..maxX, minZ..maxZ].
   * Zero heap allocations: reuses caller's array and deduplicates via monotonic stamp.
   */
  public queryAABB(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    outBuffer: T[]
  ): T[] {
    outBuffer.length = 0;
    const stamp = ++this.currentQueryStamp;

    const minCx = this.worldToCell(minX);
    const maxCx = this.worldToCell(maxX);
    const minCz = this.worldToCell(minZ);
    const maxCz = this.worldToCell(maxZ);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.cells.get(encodeCellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (item._queryStamp !== stamp) {
            item._queryStamp = stamp;
            outBuffer.push(item);
          }
        }
      }
    }

    return outBuffer;
  }

  /**
   * Direct cell bucket lookup for 2D DDA raycasting (zero allocations).
   */
  public getCellBucket(cx: number, cz: number): readonly T[] | undefined {
    return this.cells.get(encodeCellKey(cx, cz));
  }

  public nextStamp(): number {
    return ++this.currentQueryStamp;
  }

  public getCellCount(): number {
    return this.cells.size;
  }

  public clear(): void {
    this.cells.clear();
    this.currentQueryStamp = 0;
  }
}
