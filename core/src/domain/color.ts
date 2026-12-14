// Colour helpers so any company theme colour stays readable (WCAG contrast).

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Invalid colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function toHex([r, g, b]: [number, number, number]): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white text, whichever reads better on the given background. */
export function readableTextOn(bg: string): '#000000' | '#ffffff' {
  return contrastRatio(bg, '#000000') >= contrastRatio(bg, '#ffffff') ? '#000000' : '#ffffff';
}

/** Darken (amount < 0) or lighten (amount > 0) a colour by mixing with black/white. */
export function shade(hex: string, amount: number): string {
  const [r, g, b] = parseHex(hex);
  const target = amount < 0 ? 0 : 255;
  const t = Math.abs(amount);
  return toHex([r + (target - r) * t, g + (target - g) * t, b + (target - b) * t]);
}

/**
 * A version of the brand colour dark (or, on a dark background, light) enough for
 * text/links (≥ 4.5:1). Small steps, so it stays as close to the brand as it can.
 */
export function brandTextColor(hex: string, on = '#ffffff', min = 4.5): string {
  const darkBg = luminance(on) < 0.2;
  let c = hex;
  for (let i = 0; i < 100 && contrastRatio(c, on) < min; i++) c = shade(c, darkBg ? 0.03 : -0.03);
  return c;
}

/** The page backgrounds links sit on (keep in step with --surface / --surface-2 in styles.css). */
export const PAGE_BACKGROUNDS = {
  light: ['#ffffff', '#f3f4f6'],
  dark: ['#111317', '#1c1f25'],
} as const;

/** Brand-coloured text that reads at ≥ 4.5:1 on every light and every dark page background. */
export function brandInkColors(brand: string): { light: string; dark: string } {
  // The hardest background in each theme: the grey page in light, the lighter panel in dark.
  const hardest = (bgs: readonly string[]) => bgs.reduce((a, b) => (contrastRatio(brand, a) < contrastRatio(brand, b) ? a : b));
  return { light: brandTextColor(brand, hardest(PAGE_BACKGROUNDS.light)), dark: brandTextColor(brand, hardest(PAGE_BACKGROUNDS.dark)) };
}
