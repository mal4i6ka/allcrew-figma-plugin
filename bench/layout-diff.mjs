/**
 * Pixel comparison for bench/layout-bench.mjs, with no dependencies: PNG → BMP through macOS `sips`,
 * BMP rows read straight from the buffer.
 *
 * Metrics follow figma-to-vanilla's "Measurable Verification": the share of pixels whose colour
 * differs by more than 30 and by more than 100, and the RMSE. The distance is the Euclidean
 * distance in sRGB (0–441), because the skill names ΔE thresholds without fixing a colour space.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Decode a PNG into { width, height, rgb } (3 bytes per pixel, top-down). Transparent pixels are laid
 * over `background` — the frame's own fill — because that is what the browser shows behind them.
 */
export function readPng(file, background = [255, 255, 255]) {
  const bmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ldiff-')), 'x.bmp')
  const r = spawnSync('sips', ['-s', 'format', 'bmp', file, '--out', bmp], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`sips could not convert ${file}: ${r.stderr || r.stdout}`)
  const buf = fs.readFileSync(bmp)
  fs.rmSync(path.dirname(bmp), { recursive: true, force: true })
  const offset = buf.readUInt32LE(10)
  const width = buf.readInt32LE(18)
  const rawHeight = buf.readInt32LE(22)
  const bpp = buf.readUInt16LE(28)
  if (bpp !== 24 && bpp !== 32) throw new Error(`unsupported BMP depth ${bpp} in ${file}`)
  const height = Math.abs(rawHeight)
  const bottomUp = rawHeight > 0
  const stride = Math.ceil((width * bpp) / 32) * 4
  const step = bpp / 8
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    const row = offset + (bottomUp ? height - 1 - y : y) * stride
    for (let x = 0; x < width; x++) {
      const s = row + x * step
      const d = (y * width + x) * 3
      const a = bpp === 32 ? buf[s + 3] / 255 : 1
      rgb[d] = Math.round(buf[s + 2] * a + background[0] * (1 - a))
      rgb[d + 1] = Math.round(buf[s + 1] * a + background[1] * (1 - a))
      rgb[d + 2] = Math.round(buf[s] * a + background[2] * (1 - a))
    }
  }
  return { width, height, rgb }
}

/**
 * Compare the reference placed at (ox, oy) of the render; the origin may be negative when the
 * reference sticks out of the page. Only the overlap is measured, nothing is resampled.
 */
export function compare(ref, render, ox = 0, oy = 0) {
  const x0 = Math.max(0, -ox), y0 = Math.max(0, -oy)
  const x1 = Math.min(ref.width, render.width - ox), y1 = Math.min(ref.height, render.height - oy)
  if (x1 <= x0 || y1 <= y0) return { pixels: 0, over30: 1, over100: 1, rmse: 255, clipped: true }
  let over30 = 0, over100 = 0, sq = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const a = (y * ref.width + x) * 3
      const b = ((y + oy) * render.width + (x + ox)) * 3
      const dr = ref.rgb[a] - render.rgb[b]
      const dg = ref.rgb[a + 1] - render.rgb[b + 1]
      const db = ref.rgb[a + 2] - render.rgb[b + 2]
      const d2 = dr * dr + dg * dg + db * db
      if (d2 > 900) over30++
      if (d2 > 10000) over100++
      sq += d2 / 3
    }
  }
  const pixels = (x1 - x0) * (y1 - y0)
  return { pixels, over30: over30 / pixels, over100: over100 / pixels, rmse: Math.sqrt(sq / pixels),
    clipped: pixels !== ref.width * ref.height }
}

/**
 * Box-average the page region (x0, y0, w, h) down by `scale`, so it lines up pixel for pixel with
 * an export made at that scale. Pixels outside the page read as `background`.
 */
export function downsample(img, x0, y0, w, h, scale, background = [255, 255, 255]) {
  const ow = Math.max(1, Math.round(w * scale)), oh = Math.max(1, Math.round(h * scale))
  const rgb = new Uint8Array(ow * oh * 3)
  for (let oy = 0; oy < oh; oy++) {
    const sy0 = Math.floor(y0 + oy / scale), sy1 = Math.max(sy0 + 1, Math.floor(y0 + (oy + 1) / scale))
    for (let ox = 0; ox < ow; ox++) {
      const sx0 = Math.floor(x0 + ox / scale), sx1 = Math.max(sx0 + 1, Math.floor(x0 + (ox + 1) / scale))
      let r = 0, g = 0, b = 0, n = 0
      for (let y = sy0; y < sy1; y++) {
        for (let x = sx0; x < sx1; x++) {
          if (x < 0 || y < 0 || x >= img.width || y >= img.height) { r += background[0]; g += background[1]; b += background[2] } else {
            const s = (y * img.width + x) * 3
            r += img.rgb[s]; g += img.rgb[s + 1]; b += img.rgb[s + 2]
          }
          n++
        }
      }
      const d = (oy * ow + ox) * 3
      rgb[d] = r / n; rgb[d + 1] = g / n; rgb[d + 2] = b / n
    }
  }
  return { width: ow, height: oh, rgb }
}

/**
 * Find a section in the rendered page. The export, made at `scale`, may be larger than the node
 * (shadows and other effects), so its left/top edge lies up to that margin before the node. Text
 * reflow moves whole sections, so the search also runs `tolerance` page pixels up and down; the
 * distance moved is reported as `shift` (layout), separately from how the section looks.
 */
export function compareNode(ref, render, { x, y, width, height, scale = 1, tolerance = 0, background }) {
  const extraX = Math.max(0, ref.width / scale - width), extraY = Math.max(0, ref.height / scale - height)
  const x0 = x - extraX, y0 = y - extraY - tolerance
  const band = downsample(render, x0, y0, ref.width / scale + extraX, ref.height / scale + extraY + 2 * tolerance, scale, background)
  const maxX = Math.max(0, band.width - ref.width), maxY = Math.max(0, band.height - ref.height)
  let best = null
  const tryAt = (ox, oy) => {
    const m = compare(ref, band, ox, oy)
    if (!best || m.rmse < best.rmse) best = { ...m, ox, oy }
  }
  const step = Math.max(1, Math.round(4 * scale))
  for (let oy = 0; oy <= maxY; oy += step) for (let ox = 0; ox <= maxX; ox += step) tryAt(ox, oy)
  const { ox: cx, oy: cy } = best
  for (let oy = Math.max(0, cy - step); oy <= Math.min(maxY, cy + step); oy++)
    for (let ox = Math.max(0, cx - step); ox <= Math.min(maxX, cx + step); ox++) tryAt(ox, oy)
  // Where the export's top edge landed, against the range the effect margin allows.
  const top = y0 + best.oy / scale
  const shift = top < y - extraY ? y - extraY - top : top > y ? top - y : 0
  const { ox, oy, ...m } = best
  return { ...m, shift: Math.round(shift) }
}

/** Totals over zones, weighted by each section's area on the page (exports differ in scale). */
export function total(zones) {
  const area = zones.reduce((s, z) => s + z.area, 0) || 1
  const mean = (k) => zones.reduce((s, z) => s + k(z) * z.area, 0) / area
  return { area, over30: mean((z) => z.over30), over100: mean((z) => z.over100),
    rmse: Math.sqrt(mean((z) => z.rmse ** 2)), shift: mean((z) => z.shift) }
}
