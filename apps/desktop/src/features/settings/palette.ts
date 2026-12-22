import { builtinWindowBackground, type ThemeColorScheme } from "@pi-desktop/shared";
import { create } from "zustand";

export type Palette = { background: string; foreground: string; accent: string };
type Palettes = Partial<Record<ThemeColorScheme, Palette>>;
const key = "pi.appearance.colors.v1";
export const fields = ["accent", "background", "foreground"] as const;

export function presets(mode: ThemeColorScheme): Record<string, Palette> {
  const light = mode === "light";
  const ink = light ? "#1a1c1f" : "#ffffff";
  return {
    default: { background: builtinWindowBackground(mode), foreground: ink, accent: ink },
    ocean: light
      ? { background: "#f4f8fc", foreground: "#162839", accent: "#135da9" }
      : { background: "#102033", foreground: "#e3efff", accent: "#83c4ff" },
    clay: light
      ? { background: "#fff6ec", foreground: "#422417", accent: "#993f1c" }
      : { background: "#592a1b", foreground: "#fff8ef", accent: "#ffc388" },
    monokai: light
      ? { background: "#faf9f3", foreground: "#282923", accent: "#63508c" }
      : { background: "#272822", foreground: "#f8f8f2", accent: "#a6e22e" },
  };
}

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const channel = parseInt(hex.slice(1 + 2 * index, 3 + 2 * index), 16) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
}

// Controls use inverted text on accent fills. Check both pairs and keep
// their polarity consistent with the OS controls and syntax theme.
export function validPalette(mode: ThemeColorScheme, value: unknown): value is Palette {
  if (!value || typeof value !== "object") return false;
  const colors = value as Partial<Palette>;
  for (const field of fields) {
    const color = colors[field];
    if (typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color)) return false;
  }
  const bg = luminance(colors.background!) + 0.05;
  return [colors.foreground!, colors.accent!].every(color => {
    const ink = luminance(color) + 0.05;
    return (mode === "light" ? bg / ink : ink / bg) >= 4.5;
  });
}

function load(): Palettes {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      light: validPalette("light", stored?.light) ? stored.light : undefined,
      dark: validPalette("dark", stored?.dark) ? stored.dark : undefined,
    };
  } catch { return {}; } // Storage can be unavailable in private windows.
}

export const usePalettes = create<{ colors: Palettes; temporary: boolean }>(() => ({
  colors: load(), temporary: false,
}));

export function savePalette(mode: ThemeColorScheme, value?: Palette) {
  if (value && !validPalette(mode, value)) return;
  const colors = { ...usePalettes.getState().colors, [mode]: value };
  let temporary = false;
  try { localStorage.setItem(key, JSON.stringify(colors)); }
  catch { temporary = true; }
  usePalettes.setState({ colors, temporary });
}

export function applyPalette(root: HTMLElement, colors?: Palette) {
  for (const field of fields) {
    const name = "--pi-" + field;
    if (colors) root.style.setProperty(name, colors[field]);
    else root.style.removeProperty(name);
  }
  root.toggleAttribute("data-custom-colors", !!colors);
}
