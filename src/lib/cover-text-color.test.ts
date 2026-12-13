import assert from 'node:assert/strict';
import test from 'node:test';
import { coverTextContrast, readableCoverControl, readableCoverTextColor } from './cover-text-color.ts';
import type { CoverColor, CoverPalette } from './cover-color';

const allegro: CoverPalette = {
  primary: { r: 10, g: 13, b: 22 },
  secondary: { r: 110, g: 100, b: 151 },
  tertiary: { r: 184, g: 192, b: 206 },
};

function tintedBackground(base: CoverColor, primary: CoverColor): CoverColor {
  return {
    r: Math.round(base.r * .96 + primary.r * .04),
    g: Math.round(base.g * .96 + primary.g * .04),
    b: Math.round(base.b * .96 + primary.b * .04),
  };
}

test('Allegro uses a readable palette colour in dark mode without altering the source palette', () => {
  const snapshot = structuredClone(allegro);
  const dark = readableCoverTextColor(allegro, 'dark');
  assert.deepEqual(dark, allegro.tertiary);
  assert.ok(coverTextContrast(allegro.primary, { r: 10, g: 10, b: 10 }) < 1.1);
  assert.ok(coverTextContrast(dark, tintedBackground({ r: 10, g: 10, b: 10 }, allegro.primary)) >= 4.5);
  assert.deepEqual(allegro, snapshot);
});

test('light mode may use the original dark primary rather than the dark-mode text colour', () => {
  const light = readableCoverTextColor(allegro, 'light');
  assert.deepEqual(light, allegro.primary);
  assert.ok(coverTextContrast(light, tintedBackground({ r: 255, g: 255, b: 255 }, allegro.primary)) >= 4.5);
  assert.ok(coverTextContrast(allegro.tertiary, { r: 255, g: 255, b: 255 }) < 4.5);
});

test('if all sampled colours fail, adjust towards readable text in both themes', () => {
  const middle = { r: 120, g: 120, b: 120 };
  const palette = { primary: middle, secondary: middle, tertiary: middle };
  const dark = readableCoverTextColor(palette, 'dark');
  const light = readableCoverTextColor(palette, 'light');
  assert.ok(coverTextContrast(middle, tintedBackground({ r: 10, g: 10, b: 10 }, middle)) < 4.5);
  assert.ok(coverTextContrast(middle, tintedBackground({ r: 255, g: 255, b: 255 }, middle)) < 4.5);
  assert.ok(coverTextContrast(dark, tintedBackground({ r: 10, g: 10, b: 10 }, middle)) >= 4.5);
  assert.ok(coverTextContrast(light, tintedBackground({ r: 255, g: 255, b: 255 }, middle)) >= 4.5);
  assert.ok(dark.r > middle.r);
  assert.ok(light.r < middle.r);
});

test('prefer the first passing palette colour; keep vivid covers unchanged', () => {
  const purple = { r: 167, g: 139, b: 250 };
  const palette = { primary: purple, secondary: allegro.secondary, tertiary: allegro.tertiary };
  assert.deepEqual(readableCoverTextColor(palette, 'dark'), purple);
});

test('accented control text stays AA-readable on the surface and hover state', () => {
  // Issue #670: mixed foreground/background colours can miss 4.5:1.
  for (const [name, hex] of [['shallow', '3a5a50'], ['teal', '129786']] as const) {
    const palette: CoverPalette = {
      primary: {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
      },
      secondary: allegro.secondary,
      tertiary: allegro.tertiary,
    };
    for (const theme of ['dark', 'light'] as const) {
      const control = readableCoverControl(palette, theme);
      assert.ok(coverTextContrast(control.ink, control.surface) >= 4.5, `${name} ${theme} surface`);
      assert.ok(coverTextContrast(control.ink, control.hover) >= 4.5, `${name} ${theme} hover`);
    }
  }
});

test('readableCoverControl always resolves a legible pair across mixed covers', () => {
  const backgrounds: Record<'dark' | 'light', CoverColor> = {
    dark: { r: 10, g: 10, b: 10 },
    light: { r: 255, g: 255, b: 255 },
  };
  for (const theme of ['dark', 'light'] as const) {
    for (let r = 0; r <= 255; r += 32) {
      for (let g = 0; g <= 255; g += 32) {
        for (let b = 0; b <= 255; b += 32) {
          const primary = { r, g, b };
          const control = readableCoverControl({ primary, secondary: primary, tertiary: primary }, theme);
          assert.ok(coverTextContrast(control.ink, control.surface) >= 4.5, `${theme} ${r},${g},${b} surface`);
          assert.ok(coverTextContrast(control.ink, control.hover) >= 4.5, `${theme} ${r},${g},${b} hover`);
        }
      }
    }
    // Defensive fallback keeps the neutral page readable too.
    const fallback = readableCoverControl(
      { primary: backgrounds[theme], secondary: backgrounds[theme], tertiary: backgrounds[theme] },
      theme,
    );
    assert.ok(coverTextContrast(fallback.ink, fallback.surface) >= 4.5);
  }
});
