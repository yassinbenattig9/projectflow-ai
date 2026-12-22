# ProjectFlow brand

**The mark:** a request comes in from the left and forks. The rose node marks the branch it gets routed to.
That's the product in one glyph: triage, then the request lands with the right person.

## Colours

| Role | Hex |
|---|---|
| Navy (dominant: tile, wordmark) | `#0e1a2b` |
| Rose (single accent: the node only) | `#ff4f6d` |
| White (glyph on navy) | `#ffffff` |
| Light background | `#fafafa` |

Type: Instrument Sans 600 for the wordmark, tracked tight (-0.03em).

## Clear space and size

- Clear space: keep at least the node's diameter (1/5 of the tile) free on every side.
- Minimum size: 16 px for the tile mark (favicon), 20 px for the bare glyph, 96 px wide for the wordmark.

## Do

- Use the navy tile on light backgrounds and the bare white glyph (`logo-mark-dark.svg`) on navy or dark ones.
- Keep the node rose and keep it the only rose element in the lockup.

## Don't

- Recolour the strokes rose, or the node navy or white.
- Rotate or mirror the mark. Flow reads left to right.
- Add gradients, shadows or outlines, or put the navy tile on a navy background.
- Set "ProjectFlow" in another typeface, or stack it under the mark.

## Files

| File | Use |
|---|---|
| `logo-mark.svg` | Master mark: navy tile, white glyph, rose node |
| `logo-mark-dark.svg` | Bare glyph for navy or dark backgrounds |
| `logo-wordmark.svg` | Tile plus "ProjectFlow" (live text with a font fallback; PNGs are rendered with Instrument Sans) |
| `png/logo-mark-{1024,512,256,64}.png` | Mark exports, transparent corners |
| `png/logo-wordmark-1200.png` | Wordmark, 1200 px wide, transparent |
| `png/social-card-1200x630.png` | Social card (also `apps/web/public/og-image.png`) |

Where it's used:
- Web: `Logo` in `apps/web/src/components/icons.tsx`, plus `apps/web/public/favicon.svg`, `apple-touch-icon.png` and `og-image.png`.
- Mobile: `PfLogo` in `apps/mobile/lib/logo.dart`, plus the iOS `AppIcon.appiconset`, Android `mipmap-*` and the adaptive `ic_launcher_foreground.xml`.
