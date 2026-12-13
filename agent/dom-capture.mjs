/** Runs in the browser, including as `(${captureDom.toString()})(element)`. Keep every
 * dependency inside the function. Read the rendered subtree only; never fetch an asset. */
export async function captureDom(element) {
  const doc = element?.ownerDocument
  const view = doc?.defaultView
  if (!view || element.nodeType !== 1) throw new Error('Select a rendered DOM element to capture.')
  const warnings = new Set()
  const warn = (message) => warnings.add(message)
  if (doc.fonts?.status === 'loading') {
    let timer
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, 3000) })
    await Promise.race([doc.fonts.ready, timeout])
    clearTimeout(timer)
    if (doc.fonts.status === 'loading') warn('Some fonts were still loading when text was measured.')
  }

  let visited = 0
  let nodes = 0
  let characters = 0
  let assetSpace = 1536 * 1024
  let pixelBudget = 12 * 1024 * 1024
  function visit(depth) {
    if (++visited > 5000 || depth > 32) throw new Error('DOM capture exceeds 5,000 inspected nodes or 32 levels. Select a smaller subtree.')
  }
  function count() {
    if (++nodes > 500) throw new Error('DOM capture exceeds 500 layers. Select a smaller subtree.')
  }

  const px = (value) => Number.parseFloat(value) || 0
  const sides = ['Top', 'Right', 'Bottom', 'Left']
  const corners = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft']
  const box = (rect, parent) => ({
    x: rect.left - parent.left, y: rect.top - parent.top,
    width: Math.max(0.01, rect.width), height: Math.max(0.01, rect.height),
  })
  let swatch
  function paint(value) {
    if (!value || value === 'none' || value === 'transparent' || value === 'rgba(0, 0, 0, 0)') return null
    if (/^rgba?\([\d.,% /]+\)$/.test(value) || /^#[0-9a-f]{6}$/i.test(value)) return value
    // Let the browser map newer computed colours (e.g. OKLCH) into the same
    // RGB vocabulary as ordinary HTML and inline SVG. Never resolve a paint URL.
    if (/^(?:oklab|oklch|lab|lch|color)\([^()]+\)$/.test(value)) {
      if (!swatch) {
        const sample = doc.createElement('canvas')
        sample.width = sample.height = 1
        swatch = sample.getContext('2d', { willReadFrequently: true })
      }
      if (swatch) {
        swatch.clearRect(0, 0, 1, 1)
        swatch.fillStyle = value
        swatch.fillRect(0, 0, 1, 1)
        const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data
        warn('Wide-gamut colours were converted to sRGB.')
        return a ? `rgba(${r}, ${g}, ${b}, ${a / 255})` : null
      }
    }
    warn('An unsupported paint was omitted.')
    return null
  }

  // Computed CSS still contains nested colour functions, calc() and quoted URLs.
  // Only split at the outer level; never copy a URL into a paint or a warning.
  function parts(value, words = false) {
    if (!value || value.length > 65536) return []
    const result = []
    let start = 0, depth = 0, quote = ''
    for (let i = 0; i < value.length; i++) {
      const c = value[i]
      if (c === '\\') i++
      else if (quote) { if (c === quote) quote = '' }
      else if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')') { if (--depth < 0) return [] }
      else if (!depth && (words ? /\s/.test(c) : c === ',')) {
        if (!words || i > start) result.push(value.slice(start, i).trim())
        start = i + 1
      }
    }
    if (depth || quote) return []
    if (!words || start < value.length) result.push(value.slice(start).trim())
    return result
  }

  // The effect planner overrides colour alpha, so pass it explicitly. Zero alpha
  // is a real gradient stop, not the absence of a fill.
  function channels(value, css) {
    if (value === 'currentcolor' || value === 'currentColor') value = css.color
    if (value === 'transparent') return { color: '#000000', opacity: 0 }
    if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) {
      const hex = value.length < 6 ? value.replace(/[\da-f]/gi, '$&$&') : value
      return { color: hex.slice(0, 7).toLowerCase(), opacity: hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1 }
    }
    const channel = (v, unit) => Math.max(0, Math.min(1, v.endsWith('%') ? Number(v.slice(0, -1)) / 100 : Number(v) / unit))
    let alpha
    if (/^(?:oklab|oklch|lab|lch|color)\([^()]+\)$/.test(value) && !value.startsWith('color(srgb ')) {
      // Sample an opaque swatch: premultiplication would otherwise erase the
      // colour of a transparent stop and quantise low-alpha shadows.
      value = paint(value.replace(/\s*\/\s*([\d.%]+)\)$/, (_, a) => {
        alpha = channel(a, 1)
        return ')'
      }))
      if (!value) return null
    }
    const rgb = /^(rgba?\(|color\(srgb )([+\-\d.eE,% /]+)\)$/.exec(value)
    if (!rgb) return null
    const values = rgb[2].trim().split(/[, /]+/)
    if (values.length < 3 || values.length > 4) return null
    const opacity = alpha ?? channel(values[3] ?? '1', 1)
    const unit = rgb[1].startsWith('color') ? 1 : 255
    let color = '#'
    for (let i = 0; i < 3; i++) color += Math.round(channel(values[i], unit) * 255).toString(16).padStart(2, '0')
    return color.length === 7 && Number.isFinite(opacity) ? { color, opacity } : null
  }

  const distance = (v, span) => {
    if (v === '0') return 0
    const simple = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(%|px)$/.exec(v)
    if (simple) return Number(simple[1]) * (simple[2] === '%' ? span / 100 : 1)
    const calc = /^calc\(([-\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(v)
    return calc ? Number(calc[1]) * span / 100 + Number(calc[2] + calc[3]) : NaN
  }

  function position(value, w, h) {
    const words = parts(value, true)
    if (words.length > 2) {
      // Edge-offset notation, e.g. "right 8px bottom 10%".
      const point = [w / 2, h / 2]
      for (let i = 0; i < words.length; i++) {
        const edge = words[i]
        if (edge === 'center') continue
        const axis = edge === 'top' || edge === 'bottom' ? 1 : 0
        const span = axis ? h : w
        const offset = distance(words[i + 1], span)
        if (Number.isFinite(offset)) i++
        point[axis] = edge === 'bottom' || edge === 'right' ? span - (offset || 0) : (offset || 0)
      }
      return point
    }
    let [x, y] = words
    if (x === 'top' || x === 'bottom' || y === 'left' || y === 'right') [x, y] = [y, x]
    const axis = (v, start, end, span) => !v || v === 'center' ? span / 2
      : v === start ? 0 : v === end ? span : distance(v, span)
    return [axis(x, 'left', 'right', w), axis(y, 'top', 'bottom', h)]
  }

  function linear(direction, props, { x, y, w, h }) {
    let ux = 0, uy = 1
    if (direction.startsWith('to ')) {
      const sides = direction.slice(3).split(' ')
      // CSS corner directions are perpendicular to the other diagonal.
      ux = sides.includes('right') ? h : sides.includes('left') ? -h : 0
      uy = sides.includes('bottom') ? w : sides.includes('top') ? -w : 0
      const magnitude = Math.hypot(ux, uy)
      ux /= magnitude
      uy /= magnitude
    } else if (direction) {
      const angle = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(deg|turn|grad|rad)$/.exec(direction)
      if (!angle) return null
      const radians = Number(angle[1]) * ({ deg: Math.PI / 180, turn: Math.PI * 2, grad: Math.PI / 200, rad: 1 })[angle[2]]
      ux = Math.sin(radians)
      uy = -Math.cos(radians)
      if (Math.abs(ux) < 1e-12) ux = 0
      if (Math.abs(uy) < 1e-12) uy = 0
    }
    // CSS projects physical pixels onto the gradient line. gradientTransform
    // projects normalized coordinates onto d/|d|², so invert that projection
    // *after* accounting for the aspect ratio (not just a rotated unit line).
    const length = Math.abs(ux) * w + Math.abs(uy) * h
    const a = ux * props.width, b = uy * props.height
    const scale = length / (a * a + b * b)
    const dx = a * scale, dy = b * scale
    return { length, dx, dy, cx: (x + w / 2) / props.width - dx / 2, cy: (y + h / 2) / props.height - dy / 2 }
  }

  function radial(direction, props, { x, y, w, h }) {
    const [shape, center] = direction.split(/\bat\b/)
    const [cx, cy] = position(center?.trim() || 'center', w, h)
    const sizes = parts(shape.trim(), true).filter(v => v !== 'circle' && v !== 'ellipse')
    const size = sizes[0] ?? 'farthest-corner'
    let rx, ry
    if (/^(closest|farthest)-(side|corner)$/.test(size)) {
      const side = size.startsWith('closest') ? Math.min : Math.max
      const dx = side(Math.abs(cx), Math.abs(w - cx))
      const dy = side(Math.abs(cy), Math.abs(h - cy))
      const corner = size.endsWith('corner')
      if (shape.includes('circle')) rx = ry = corner ? Math.hypot(dx, dy) : side(dx, dy)
      else {
        rx = dx * (corner ? Math.SQRT2 : 1)
        ry = dy * (corner ? Math.SQRT2 : 1)
      }
    } else {
      rx = distance(size, w)
      ry = sizes.length === 1 ? rx : distance(sizes[1], h)
    }
    if (!(rx > 0 && ry > 0)) return null
    // CSS radial stop lengths are measured along the horizontal radius.
    return { length: rx, cx: (x + cx) / props.width, cy: (y + cy) / props.height,
      dx: rx / props.width, dy: 0, radiusY: ry / props.height }
  }

  // A radial gradient cannot move its first handle to a negative radius. Clip
  // at the centre, interpolating the crossing stop in premultiplied sRGB.
  function clipCentre(stops) {
    const i = stops.findIndex(s => s.at >= 0)
    if (i < 0) {
      const last = stops.at(-1)
      stops.splice(0, stops.length, { ...last, at: 0 }, { ...last, at: 1 })
      return
    }
    const a = stops[i - 1], b = stops[i]
    const t = -a.at / (b.at - a.at)
    const left = (1 - t) * a.opacity, right = t * b.opacity
    const opacity = left + right
    let color = '#'
    for (const j of [1, 3, 5]) {
      const channel = s => parseInt(s.color.slice(j, j + 2), 16)
      const value = opacity ? (channel(a) * left + channel(b) * right) / opacity : 0
      color += Math.round(value).toString(16).padStart(2, '0')
    }
    stops.splice(0, i, { at: 0, color, opacity })
  }

  let remainingStops = 16000
  function gradient(image, css, props, area) {
    const match = /^(linear|radial)-gradient\((.*)\)$/.exec(image)
    if (!match || !(area.w > 0 && area.h > 0)) return null
    const args = parts(match[2])
    if (args.length < 2 || args.length > 65) return null
    const isLinear = match[1] === 'linear'
    let direction = ''
    if (/^(?:to |at |circle\b|ellipse\b|closest-|farthest-|in |[-+.\d]|calc\()/.test(args[0])) {
      direction = args.shift().replace(/\bin ([a-z0-9-]+)(?: (?:shorter|longer|increasing|decreasing) hue)?\b/, (_, space) => {
        if (space !== 'srgb') warn('Custom gradient colour interpolation was approximated.')
        return ''
      }).trim()
    }
    const line = isLinear ? linear(direction, props, area) : radial(direction, props, area)
    if (!line || !(line.length > 0)) return null
    const stops = []
    for (const arg of args) {
      const [value, ...positions] = parts(arg, true)
      if (!positions.length && Number.isFinite(distance(value, line.length))) {
        warn('Custom gradient transition hints were omitted.')
        continue
      }
      const colour = channels(value, css)
      if (!colour || positions.length > 2) return null
      if (!positions.length) stops.push({ ...colour, at: null })
      for (const v of positions) {
        const at = distance(v, line.length) / line.length
        if (!Number.isFinite(at)) return null
        stops.push({ ...colour, at })
      }
    }
    if (stops.length < 2 || stops.length > 64 || stops.length > remainingStops) return null
    // CSS stop fixup: clamp decreasing positions, then space each unspecified
    // run between its neighbours. Keep duplicate positions for sharp edges.
    stops[0].at ??= 0
    stops.at(-1).at ??= 1
    let last = 0
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].at === null) continue
      const start = stops[last].at
      stops[i].at = Math.max(start, stops[i].at)
      for (let j = last + 1; j < i; j++) stops[j].at = start + (stops[i].at - start) * (j - last) / (i - last)
      last = i
    }
    if (!isLinear && stops[0].at < 0) clipCentre(stops)
    const start = Math.min(0, stops[0].at), end = Math.max(1, stops.at(-1).at)
    if (start || end !== 1) for (const stop of stops) stop.at = (stop.at - start) / (end - start)
    const { cx, cy, dx, dy } = line
    const from = [cx + dx * start, cy + dy * start], to = [cx + dx * end, cy + dy * end]
    if (![...from, ...to].every(Number.isFinite) || (from[0] === to[0] && from[1] === to[1])) return null
    const fill = { gradient: isLinear ? 'LINEAR' : 'RADIAL', from, to, stops }
    if (!isLinear && line.radiusY !== dx) {
      fill.radiusY = line.radiusY * end
      if (!Number.isFinite(fill.radiusY) || fill.radiusY <= 0) return null
    }
    remainingStops -= stops.length
    return fill
  }

  function addFill(props, fill) {
    if (!props.fill) props.fill = fill
    else if (Array.isArray(props.fill)) props.fill.push(fill)
    else props.fill = [props.fill, fill]
  }

  function backgrounds(props, css, reserveImage, box = props) {
    props.fill = paint(css.backgroundColor)
    if (!css.backgroundImage || css.backgroundImage === 'none') return
    const images = parts(css.backgroundImage)
    const limit = 16 - Number(!!props.fill) - Number(reserveImage)
    if (!images.length || images.length > limit) warn('Oversized or excess CSS backgrounds were omitted.')
    const properties = {}
    const layer = (property, i, fallback) => {
      const values = properties[property] ??= parts(css[property])
      return values[i % values.length] || fallback
    }
    // CSS lists the frontmost image first; native fills are bottom-up.
    for (let i = Math.min(images.length, limit) - 1; i >= 0; i--) {
      if (images[i] === 'none') continue
      if (!/^(linear|radial)-gradient\(/.test(images[i])) {
        warn('Unsupported CSS background images were omitted. No URL was fetched.')
        continue
      }
      const origin = layer('backgroundOrigin', i, 'padding-box')
      const inset = side => origin === 'border-box' ? 0 : px(css[`border${side}Width`]) +
        (origin === 'content-box' ? px(css[`padding${side}`]) : 0)
      const x = inset('Left'), y = inset('Top')
      const width = box.width - x - inset('Right'), height = box.height - y - inset('Bottom')
      const [sx, sy] = parts(layer('backgroundSize', i, 'auto'), true)
      const size = (v, span) => !v || ['auto', 'cover', 'contain'].includes(v) ? span : distance(v, span)
      const w = size(sx, width), h = size(sy, height)
      const [dx, dy] = position(layer('backgroundPosition', i, '0% 0%'), width - w, height - h)
      const clip = layer('backgroundClip', i, 'border-box')
      const fill = clip === 'text' ? null : gradient(images[i], css, props, {
        x: x + dx + (box === props ? 0 : box.x), y: y + dy + (box === props ? 0 : box.y), w, h,
      })
      if (!fill) {
        warn('An unsupported or oversized CSS gradient was omitted.')
        continue
      }
      if (dx > 0 || dy > 0 || dx + w < width || dy + h < height || clip !== 'border-box' ||
          layer('backgroundBlendMode', i, 'normal') !== 'normal' || layer('backgroundAttachment', i, 'scroll') !== 'scroll') {
        warn('Gradient tiling, clipping, blending or attachment was approximated.')
      }
      addFill(props, fill)
    }
  }

  function shadows(props, css) {
    if (!css.boxShadow || css.boxShadow === 'none') return
    const list = parts(css.boxShadow)
    if (!list.length || list.length > 16) warn('Oversized or excess box shadows were omitted.')
    for (let i = 0; i < Math.min(16, list.length); i++) {
      const words = parts(list[i], true)
      const inset = words.indexOf('inset')
      if (inset >= 0) words.splice(inset, 1)
      const isLength = v => v === '0' || v?.endsWith('px')
      const value = !isLength(words[0]) ? words.shift() : !isLength(words.at(-1)) ? words.pop() : css.color
      const colour = channels(value, css)
      const [x, y, radius = 0, spread = 0] = words.map(v => isLength(v) ? distance(v, 0) : NaN)
      if (!colour || words.length > 4 || ![x, y, radius, spread].every(Number.isFinite) || radius < 0) {
        warn('An unsupported box shadow was omitted.')
        continue
      }
      if (colour.opacity) (props.effects ??= []).push({
        shadow: inset >= 0 ? 'inner' : 'drop', ...colour, offset: [x, y], radius, spread,
      })
    }
  }

  function decorate(props, css, reserveImage) {
    backgrounds(props, css, reserveImage)
    if (sides.some((side) => px(css[`border${side}Width`]))) {
      if (css.borderTopStyle === 'solid' && sides.every((side) => css[`border${side}Style`] === 'solid' &&
          css[`border${side}Width`] === css.borderTopWidth && css[`border${side}Color`] === css.borderTopColor)) {
        props.stroke = paint(css.borderTopColor)
        props.strokeWeight = px(css.borderTopWidth)
        props.strokeAlign = 'INSIDE'
      } else if (sides.some(side => px(css[`border${side}Width`]) && css[`border${side}Style`] !== 'solid')) {
        warn('Non-solid borders were omitted.')
      }
    }
    const radii = corners.map((corner) => {
      const radius = css[`border${corner[0].toUpperCase()}${corner.slice(1)}Radius`]
      if (radius.includes(' ')) warn('Elliptical corners were approximated with circular radii.')
      const value = radius.split(' ')[0]
      return value.endsWith('%') ? px(value) * Math.min(props.width, props.height) / 100 : px(value)
    })
    if (radii.some(Boolean)) {
      props.cornerRadius = radii.every((r) => r === radii[0])
        ? Math.min(radii[0], props.width / 2, props.height / 2)
        : Object.fromEntries(corners.map((corner, i) => [corner, radii[i]]))
    }
  }

  // Draw the already decoded image, not the URL (or its credentials or metadata). A
  // cross-origin image that taints the scratch canvas cannot be read and stays blank.
  let canvas
  function imageFill(img, css, rect) {
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) {
      warn('An image had not loaded and was omitted.')
      return null
    }
    const stretch = css.objectFit === 'fill'
    const width = stretch ? rect.width : img.naturalWidth
    const height = stretch ? rect.height : img.naturalHeight
    const scale = Math.min(1, 2048 / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    if (w * h > pixelBudget || !assetSpace) {
      warn('Images exceeding the capture budget were omitted.')
      return null
    }
    pixelBudget -= w * h
    canvas ??= doc.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const context = canvas.getContext('2d')
    if (!context) {
      warn('The browser could not rasterise an image.')
      return null
    }
    let png
    try {
      context.drawImage(img, 0, 0, w, h)
      png = canvas.toDataURL('image/png')
    } catch (error) {
      if (error.name !== 'SecurityError' && error.name !== 'InvalidStateError') throw error
      warn('An unreadable or cross-origin image was omitted. No URL was fetched.')
      return null
    }
    const prefix = 'data:image/png;base64,'
    if (!png.startsWith(prefix) || png.length - prefix.length > assetSpace) {
      warn('An image could not be encoded within the capture budget and was omitted.')
      return null
    }
    assetSpace -= png.length - prefix.length
    if (css.objectPosition !== '50% 50%' || !['fill', 'cover', 'contain'].includes(css.objectFit)) {
      warn('Custom image positioning was approximated.')
    }
    return { image: { bytes: png.slice(prefix.length) }, scaleMode: css.objectFit === 'contain' ? 'FIT' : 'FILL' }
  }

  // Rebuild static geometry rather than copying markup. In particular, no links, IDs,
  // event handlers, stylesheet text, foreign content or external paint servers cross over.
  const geometry = {
    svg: ['viewBox', 'preserveAspectRatio'], g: [], path: ['d'], rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
    circle: ['cx', 'cy', 'r'], ellipse: ['cx', 'cy', 'rx', 'ry'], line: ['x1', 'x2', 'y1', 'y2'],
    polygon: ['points'], polyline: ['points'],
  }
  function svgMarkup(svg, rect, depth) {
    const limit = Math.min(128 * 1024, assetSpace)
    let markup = ''
    let shapes = 0
    function append(node, level) {
      if (markup.length > limit) return
      const tag = node.localName
      if (!Object.hasOwn(geometry, tag) || (tag === 'svg' && node !== svg)) {
        warn('Only static inline SVG shapes and groups were included.')
        return
      }
      const css = view.getComputedStyle(node)
      if (css.display === 'none' || css.visibility !== 'visible') return
      const start = markup.length
      markup += `<${tag}`
      if (node === svg) markup += ` xmlns="http://www.w3.org/2000/svg" width="${rect.width}" height="${rect.height}"`
      for (const key of geometry[tag]) {
        const value = node.getAttribute(key)
        if (!value) continue
        const allowed = key === 'd' ? /^[MmZzLlHhVvCcSsQqTtAaEe\d.,+ \t\r\n-]+$/
          : key === 'preserveAspectRatio' ? /^(none|x(Min|Mid|Max)Y(Min|Mid|Max)( (meet|slice))?)$/
          : /^[\d.,+%Ee \t\r\n-]+(?:px)?$/
        if (value.length > limit || !allowed.test(value)) {
          warn('Unsupported or oversized SVG geometry was omitted.')
          markup = markup.slice(0, start)
          return
        }
        markup += ` ${key}="${value}"`
      }
      if (node !== svg) {
        if (Number(css.opacity) < 1) markup += ` opacity="${Number(css.opacity)}"`
        if (/^matrix\([-\d.eE,+ ]+\)$/.test(css.transform)) markup += ` transform="${css.transform}"`
      }
      if (tag === 'svg' || tag === 'g') {
        markup += '>'
        for (const child of node.children) {
          visit(level + 1)
          append(child, level + 1)
        }
        markup += `</${tag}>`
      } else {
        shapes++
        markup += ` fill="${paint(css.fill) ?? 'none'}" stroke="${paint(css.stroke) ?? 'none'}"`
        if (css.fillRule === 'evenodd') markup += ' fill-rule="evenodd"'
        if (Number(css.fillOpacity) < 1) markup += ` fill-opacity="${Number(css.fillOpacity)}"`
        if (css.stroke !== 'none') {
          markup += ` stroke-width="${px(css.strokeWidth)}"`
          if (Number(css.strokeOpacity) < 1) markup += ` stroke-opacity="${Number(css.strokeOpacity)}"`
          if (['round', 'square'].includes(css.strokeLinecap)) markup += ` stroke-linecap="${css.strokeLinecap}"`
          if (['round', 'bevel'].includes(css.strokeLinejoin)) markup += ` stroke-linejoin="${css.strokeLinejoin}"`
          if (css.strokeDasharray !== 'none') warn('Dashed SVG strokes were imported as solid lines.')
        }
        markup += '/>'
      }
    }
    append(svg, depth)
    if (!shapes || markup.length > limit) {
      warn('An oversized or unsupported SVG was omitted.')
      return null
    }
    assetSpace -= markup.length
    return markup
  }

  const weights = ['Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black']
  function font(css) {
    let family = css.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '')
    if (!family || /^(?:-apple-system|BlinkMacSystemFont|system-ui|ui-\w+|sans-serif|serif|monospace|cursive|fantasy|emoji|math|fangsong|\.AppleSystemUIFont)$/i.test(family)) {
      family = 'Inter'
      warn('System and generic font families were mapped to Inter.')
    }
    const weight = Math.max(1, Math.min(9, Math.round((px(css.fontWeight) || 400) / 100)))
    let style = weights[weight - 1]
    if (css.fontStyle !== 'normal') style = style === 'Regular' ? 'Italic' : `${style} Italic`
    return { family, style }
  }

  let range
  function textLayer(node, css, parent) {
    characters += node.length
    if (characters > 100000) throw new Error('DOM capture exceeds 100,000 text characters. Select a smaller subtree.')
    const preserve = /^(pre|pre-wrap|break-spaces)$/.test(css.whiteSpace)
    const raw = node.data
    const start = preserve ? 0 : raw.search(/[^ \t\n\r\f]/)
    if (start < 0 || !raw || !px(css.fontSize)) return null
    let end = raw.length
    if (!preserve) while (end > start && /[ \t\n\r\f]/.test(raw[end - 1])) end--
    const text = preserve ? raw : raw.slice(start, end).replace(css.whiteSpace === 'pre-line' ? /[ \t]+/g : /[ \t\r\n\f]+/g, ' ')
    range ??= doc.createRange()
    range.setStart(node, start)
    range.setEnd(node, end)
    const rect = range.getBoundingClientRect()
    if (!rect.width || !rect.height) return null
    const props = box(rect, parent)
    // A Range measures font rectangles, not the line boxes. Add half-leading on
    // either side without adding it again between already positioned lines.
    const lineHeight = px(css.lineHeight)
    const first = range.getClientRects()[0]
    const singleLine = Math.abs(rect.height - first.height) < 0.5
    if (lineHeight > 0) {
      const extra = lineHeight - first.height
      props.y -= extra / 2
      props.height = Math.max(0.01, rect.height + extra)
    }
    const align = css.textAlign
    const rtl = css.direction === 'rtl'
    props.textAlign = align === 'center' || align === '-webkit-center' ? 'CENTER' : align === 'justify' ? 'JUSTIFIED'
      : align === 'right' || align === '-webkit-right' || (align === 'start' && rtl) || (align === 'end' && !rtl) ? 'RIGHT' : 'LEFT'
    if (css.textTransform === 'uppercase') props.textCase = 'UPPER'
    if (css.textTransform === 'lowercase') props.textCase = 'LOWER'
    if (css.textTransform === 'capitalize') props.textCase = 'TITLE'
    if (css.textDecorationLine.includes('underline')) props.textDecoration = 'UNDERLINE'
    else if (css.textDecorationLine.includes('line-through')) props.textDecoration = 'STRIKETHROUGH'
    count()
    return { kind: 'text', props: {
      ...props, name: 'Text', text, fill: paint(css.color), fontName: font(css), fontSize: Math.max(1, px(css.fontSize)),
      letterSpacing: px(css.letterSpacing), lineHeight: lineHeight || 'AUTO',
      autoResize: singleLine ? 'WIDTH_AND_HEIGHT' : 'HEIGHT',
    } }
  }

  // A matching display mode is not enough: margins, positioned children, order and
  // wrapping can change the result. Replay the candidate layout against every box.
  const axis = { start: 'MIN', 'flex-start': 'MIN', normal: 'MIN', stretch: 'MIN', center: 'CENTER', end: 'MAX', 'flex-end': 'MAX' }
  const offset = (alignment, room) => alignment === 'MAX' ? room : alignment === 'CENTER' ? room / 2 : 0
  const paddingOf = css => sides.map(side => px(css[`padding${side}`]) + px(css[`border${side}Width`]))
  function flex(css, props, children) {
    const row = css.flexDirection === 'row'
    if ((!row && css.flexDirection !== 'column') || css.flexWrap !== 'nowrap' || css.direction === 'rtl') return
    const primaryAxis = css.justifyContent === 'space-between' ? 'SPACE_BETWEEN' : axis[css.justifyContent]
    const counterAxis = axis[css.alignItems]
    if (!primaryAxis || !counterAxis) return
    const padding = paddingOf(css)
    const [top, right, bottom, left] = padding
    const width = props.width - left - right
    const height = props.height - top - bottom
    const gap = px(row ? css.columnGap : css.rowGap)
    const free = (row ? width : height) - children.reduce((sum, { props: child }) => sum + (row ? child.width : child.height), 0)
    const spaces = children.length - 1
    const between = primaryAxis === 'SPACE_BETWEEN' && spaces ? free / spaces : gap
    let pos = (row ? left : top) + offset(primaryAxis, free - gap * spaces)
    for (const { props: child } of children) {
      const cross = (row ? top : left) + offset(counterAxis, row ? height - child.height : width - child.width)
      if (Math.abs((row ? child.x : child.y) - pos) > 0.75 || Math.abs((row ? child.y : child.x) - cross) > 0.75) return
      pos += (row ? child.width : child.height) + between
    }
    return { mode: row ? 'HORIZONTAL' : 'VERTICAL', padding, gap, primaryAxis, counterAxis }
  }

  const privateContent = 'input,textarea,select,option,output,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"]'
  const skipped = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'br', 'wbr'])
  const opaque = new Set(['iframe', 'object', 'embed', 'canvas', 'video', 'audio'])
  function appendChildren(el, css, rect, depth, children) {
    for (const child of el.childNodes) {
      let layer
      if (child.nodeType === 1) layer = walk(child, rect, depth + 1, children)
      else {
        visit(depth + 1)
        if (child.nodeType === 3) layer = textLayer(child, css, rect)
      }
      if (layer) children.push(layer)
    }
  }

  // Hints belong to the capture, not the Figma node's property bag. Only
  // include explicit design metadata, never form values, labels or text.
  function componentHints(frame, el) {
    const label = v => typeof v === 'string' && v.trim() && v.length <= 256
    const component = el.getAttribute('data-figma-component')?.trim()
    if (label(component)) frame.component = component
    else if (component) warn('An oversized Figma component reference was omitted.')
    const semanticName = el.id || el.classList[0]
    if (label(semanticName) && semanticName !== el.localName) frame.semanticName = semanticName
    const raw = el.getAttribute('data-figma-variant')
    if (raw == null) return
    let variant
    try {
      if (raw.length <= 65536) variant = JSON.parse(raw)
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error
    }
    if (variant && typeof variant === 'object' && !Array.isArray(variant) && Object.keys(variant).length <= 32 &&
        Object.entries(variant).every(([key, value]) => label(key) && label(value) &&
          !['__proto__', 'constructor', 'prototype'].includes(key))) frame.variant = variant
    else {
      // A malformed requested variant must not silently select the default.
      delete frame.component
      delete frame.semanticName
      warn('An invalid Figma variant disabled automatic matching for this layer.')
    }
  }

  function walk(el, parent, depth, siblings) {
    visit(depth)
    const tag = el.localName
    if (skipped.has(tag)) return null
    const css = view.getComputedStyle(el)
    if (css.display === 'none' || css.visibility !== 'visible' || css.contentVisibility === 'hidden' || Number(css.opacity) === 0) return null
    const hidden = el.isContentEditable || (parent ? el.matches(privateContent) : el.closest(privateContent)) ||
      (css.webkitTextSecurity && css.webkitTextSecurity !== 'none')
    if (css.display === 'contents' && parent && !hidden) {
      appendChildren(el, css, parent, depth, siblings)
      return null
    }
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height) {
      if (el.childElementCount) warn('Elements without a rendered box were skipped with their contents.')
      return null
    }
    count()
    const name = hidden ? tag : (el.id || el.classList[0] || tag).slice(0, 100)
    const props = { name, ...box(rect, parent ?? rect) }
    if (Number(css.opacity) < 1) props.opacity = Number(css.opacity)
    if (css.transform !== 'none') warn('Transformed elements use their measured bounding boxes.')
    shadows(props, css)
    if (css.filter !== 'none' || css.clipPath !== 'none') warn('Filters and clip paths were omitted.')
    if (tag === 'svg' && !hidden) {
      const of = svgMarkup(el, rect, depth)
      if (of) {
        if (css.backgroundImage !== 'none') warn('CSS backgrounds on inline SVG were omitted.')
        return { kind: 'svg', props, of }
      }
    }
    decorate(props, css, tag === 'img' && !hidden)
    // Project an ancestor's CSS onto the crop, not a screenshot of siblings.
    // A gradient must retain the size and origin of the *ancestor's* paint box.
    if (!parent && !props.fill && css.backgroundImage === 'none') {
      for (let ancestor = el.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const background = view.getComputedStyle(ancestor)
        if (background.backgroundImage !== 'none') {
          const outer = ancestor.getBoundingClientRect()
          if (outer.left <= rect.left && outer.top <= rect.top &&
              outer.left + outer.width >= rect.left + rect.width &&
              outer.top + outer.height >= rect.top + rect.height &&
              background.transform === 'none' && Number(background.opacity) === 1) {
            backgrounds(props, background, tag === 'img', box(outer, rect))
          } else warn('The selected layer extends beyond a supported ancestor background.')
          break
        }
        const colour = paint(background.backgroundColor)
        if (!colour) continue
        if (colour.startsWith('rgb(')) props.fill = colour
        break
      }
    }
    if (tag === 'img' && !hidden) {
      const image = imageFill(el, css, rect)
      if (image) addFill(props, image)
      return { kind: 'rectangle', props }
    }
    props.clipsContent = css.overflowX !== 'visible' || css.overflowY !== 'visible'
    const children = []
    const frame = { kind: 'frame', props, children }
    if (hidden) {
      warn('Form values and editable content were omitted.')
      return frame
    }
    componentHints(frame, el)
    if (opaque.has(tag) || el.shadowRoot) {
      warn('Embedded documents, media, canvas and shadow content were omitted.')
      return frame
    }
    if (tag === 'svg') return frame
    for (const pseudo of ['::before', '::after']) {
      if (!['none', 'normal'].includes(view.getComputedStyle(el, pseudo).content)) warn('Generated pseudo-elements were omitted.')
    }
    appendChildren(el, css, rect, depth, children)
    if (css.display === 'grid' || css.display === 'inline-grid') {
      const style = el.computedStyleMap?.()
      frame.grid = {
        columns: css.gridTemplateColumns, rows: css.gridTemplateRows,
        columnTemplate: style?.get('grid-template-columns')?.toString() ?? '',
        rowTemplate: style?.get('grid-template-rows')?.toString() ?? '',
        padding: paddingOf(css), columnGap: px(css.columnGap), rowGap: px(css.rowGap),
      }
    }
    if (children.length && (css.display === 'flex' || css.display === 'inline-flex')) {
      const layout = flex(css, props, children)
      if (layout) props.layout = layout
      else warn('Complex flex layouts retained measured positions instead of auto-layout.')
    }
    if (!props.layout && children.length === 1 && children[0].kind === 'text') {
      // A tight glyph box can wrap even a button label when the renderer changes.
      // Use the actual content box for a single aligned run, never for inline siblings.
      const t = children[0].props
      const left = px(css.paddingLeft) + px(css.borderLeftWidth)
      const right = px(css.paddingRight) + px(css.borderRightWidth)
      const available = rect.width - left - right
      const room = available - t.width
      const expected = left + (t.textAlign === 'CENTER' ? room / 2 : t.textAlign === 'RIGHT' ? room : 0)
      // A wrapped Range reports the width of its longest ink run. Using it
      // as the line measure can move an entire word to the following line.
      const needsMeasure = t.autoResize === 'HEIGHT' ? t.textAlign === 'LEFT' : t.textAlign !== 'LEFT'
      if (needsMeasure && room > 0 && Math.abs(t.x - expected) < 0.75) {
        t.x = left
        t.width = available
        t.autoResize = 'HEIGHT'
      }
    }
    // Individual CSS edges are not uniform strokes. Keep them as editable
    // rules on fixed frames without adding phantom items to flex containers.
    if (props.strokeWeight === undefined) for (const side of sides) {
      const size = px(css[`border${side}Width`])
      if (!size || css[`border${side}Style`] !== 'solid') continue
      const fill = paint(css[`border${side}Color`])
      if (!fill) continue
      if (props.layout || depth === 32) {
        warn('An individual border was omitted to preserve layout.')
        continue
      }
      count()
      const horizontal = side === 'Top' || side === 'Bottom'
      children.push({kind:'rectangle', props:{
        name:`border-${side.toLowerCase()}`, fill,
        x:side === 'Right' ? rect.width - size : 0, y:side === 'Bottom' ? rect.height - size : 0,
        width:horizontal ? rect.width : size, height:horizontal ? size : rect.height,
      }})
    }
    return frame
  }

  const root = walk(element, null, 1)
  if (!root) throw new Error('The selected element has no visible, non-empty box.')
  // Keep measured widths until layout inference finishes. An explicit resize
  // after setting textAutoResize pins both axes again in Figma.
  function unpinLabels(node) {
    if (node.kind === 'text' && node.props.autoResize === 'WIDTH_AND_HEIGHT') {
      delete node.props.width
      delete node.props.height
    }
    if (node.children) for (const child of node.children) unpinLabels(child)
  }
  unpinLabels(root)
  return { root, warnings: [...warnings] }
}
