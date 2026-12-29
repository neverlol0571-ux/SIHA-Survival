export type GraphicsPreset = "minimum" | "low" | "medium" | "high" | "ultra" | "custom";
export type GraphicsSettings = {
  preset: GraphicsPreset;
  renderScale: number;
  textureQuality: "low" | "medium" | "high" | "ultra";
  shadowQuality: "off" | "low" | "medium" | "high" | "ultra";
  lighting: "simple" | "standard" | "advanced";
  viewDistance: number;
  antialiasing: "off" | "fxaa" | "msaa";
  postProcessing: boolean;
  targetFps: 30 | 60 | 90 | 120 | 144;
  vegetationDensity: number;
  mapDetail: "simple" | "standard" | "detailed";
};

export const GRAPHICS_PRESETS: Record<Exclude<GraphicsPreset, "custom">, Omit<GraphicsSettings, "preset">> = {
  minimum: { renderScale: .55, textureQuality: "low", shadowQuality: "off", lighting: "simple", viewDistance: 80, antialiasing: "off", postProcessing: false, targetFps: 60, vegetationDensity: .25, mapDetail: "simple" },
  low: { renderScale: .7, textureQuality: "low", shadowQuality: "low", lighting: "simple", viewDistance: 120, antialiasing: "off", postProcessing: false, targetFps: 60, vegetationDensity: .4, mapDetail: "simple" },
  medium: { renderScale: .85, textureQuality: "medium", shadowQuality: "medium", lighting: "standard", viewDistance: 220, antialiasing: "fxaa", postProcessing: false, targetFps: 60, vegetationDensity: .65, mapDetail: "standard" },
  high: { renderScale: 1, textureQuality: "high", shadowQuality: "high", lighting: "advanced", viewDistance: 360, antialiasing: "fxaa", postProcessing: true, targetFps: 60, vegetationDensity: .85, mapDetail: "detailed" },
  ultra: { renderScale: 1, textureQuality: "ultra", shadowQuality: "ultra", lighting: "advanced", viewDistance: 600, antialiasing: "msaa", postProcessing: true, targetFps: 60, vegetationDensity: 1, mapDetail: "detailed" }
};

export const DEFAULT_GRAPHICS: GraphicsSettings = { preset: "medium", ...GRAPHICS_PRESETS.medium };

export function settingsForPreset(preset: Exclude<GraphicsPreset, "custom">): GraphicsSettings {
  return { preset, ...GRAPHICS_PRESETS[preset] };
}

export function normalizeGraphicsSettings(input: Partial<GraphicsSettings>): GraphicsSettings {
  const base = input.preset && input.preset !== "custom" ? settingsForPreset(input.preset) : DEFAULT_GRAPHICS;
  const merged = { ...base, ...input, preset: input.preset ?? base.preset };
  return {
    ...merged,
    renderScale: Math.min(1, Math.max(.5, Number.isFinite(merged.renderScale) ? merged.renderScale : 1)),
    viewDistance: Math.min(1000, Math.max(50, Math.round(merged.viewDistance || 220))),
    vegetationDensity: Math.min(1, Math.max(0, Number.isFinite(merged.vegetationDensity) ? merged.vegetationDensity : .65)),
    targetFps: ([30, 60, 90, 120, 144] as number[]).includes(merged.targetFps) ? merged.targetFps : 60
  };
}

const STORAGE_KEY = "siha-graphics-v1";
export function loadGraphicsSettings(): GraphicsSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeGraphicsSettings(JSON.parse(raw) as Partial<GraphicsSettings>) : DEFAULT_GRAPHICS;
  } catch { return DEFAULT_GRAPHICS; }
}
export function saveGraphicsSettings(settings: GraphicsSettings): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeGraphicsSettings(settings))); } catch { /* storage may be unavailable */ }
}
