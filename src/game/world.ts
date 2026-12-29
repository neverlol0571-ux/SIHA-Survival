/** Shared world data used by the 2D world map and 3D gameplay renderer. No DOM or renderer dependencies. */
export type WorldPoint = { x: number; y: number; z: number };
export type WorldObjectKind = "tree" | "rock" | "berry_bush" | "shelter" | "player" | "poi";
export type WorldObject = {
  id: string;
  kind: WorldObjectKind;
  position: WorldPoint;
  rotationY: number;
  scale: number;
  harvested?: boolean;
  ownerId?: string;
  metadata?: Record<string, string | number | boolean>;
};
export type WorldSnapshot = {
  worldId: string;
  revision: number;
  seed: number;
  day: number;
  objects: WorldObject[];
  players: Array<{ playerId: string; position: WorldPoint; heading: number }>;
};
export type WorldBounds = { minX: number; maxX: number; minZ: number; maxZ: number };

export function isInsideWorld(point: WorldPoint, bounds: WorldBounds): boolean {
  return point.x >= bounds.minX && point.x <= bounds.maxX &&
    point.z >= bounds.minZ && point.z <= bounds.maxZ;
}

/** Stable key shared by map selection, world objects, saves and network messages. */
export function worldCellKey(x: number, z: number): string {
  return `${Math.floor(x)},${Math.floor(z)}`;
}
