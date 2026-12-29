import type { WorldSnapshot, WorldPoint, WorldBounds } from "../game/world";
import type { GraphicsSettings } from "../settings/graphics";

export type RenderSurface = {
  width: number;
  height: number;
  pixelRatio: number;
};

/** A renderer consumes the same authoritative world snapshot; it never owns game rules. */
export interface WorldRenderer {
  readonly mode: "map-2d" | "game-3d";
  initialize(surface: HTMLCanvasElement, settings: GraphicsSettings): Promise<void>;
  resize(surface: RenderSurface): void;
  render(world: WorldSnapshot, cameraTarget: WorldPoint, bounds: WorldBounds): void;
  applySettings(settings: GraphicsSettings): void;
  dispose(): void;
}

export type MapViewport = {
  centerX: number;
  centerZ: number;
  zoom: number;
  showPlayers: boolean;
  showResources: boolean;
  showPointsOfInterest: boolean;
};

export type GameplayCamera = {
  position: WorldPoint;
  yaw: number;
  pitch: number;
  fieldOfView: number;
};
