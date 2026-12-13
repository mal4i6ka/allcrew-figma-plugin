// A computed grid is all pixels. Recover authored fr tracks when CSS Typed OM
// exposes them, but only promote a grid if it replays the measured rectangles.
const epsilon = 0.75
const near = (a,b) => Math.abs(a - b) <= epsilon
const number = '(?:\\d+(?:\\.\\d+)?|\\.\\d+)'
const pixels = new RegExp(`^${number}px$`)
const fraction = new RegExp(`^${number}fr$`)

function tracks(measured, template, start, gap, available) {
  const parts = measured.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/)
  if (parts.length > 100 || !parts.every(p => pixels.test(p) && parseFloat(p) > 0)) return null
  const sizes = parts.map(p => parseFloat(p))
  const lines = []
  let offset = start
  for (const size of sizes) {
    lines.push({ start: offset, end: offset + size })
    offset += size + gap
  }
  const extent = offset - start - gap
  if (extent > available + epsilon) return null
  // Only simple minmax with a flexible maximum can be replayed as fr. When
  // the minimum actually clamps a track the ratio check below will fail.
  const tokens = template.replace(/\[[^\]]*\]/g,' ')
    .replace(/minmax\((?:[\d.]+px|auto),\s*([\d.]+fr)\)/g,'$1')
    .replace(/repeat\((\d+),\s*([^()]+)\)/g, (match,n,group) => {
      if (+n > sizes.length || group.length > 512) return match
      return (group.trim() + ' ').repeat(+n)
    }).trim().split(/\s+/)
  const flex = tokens.length === sizes.length && tokens.some(t => fraction.test(t))
  let units = 0, space = available - (sizes.length - 1)*gap
  if (flex) {
    tokens.forEach((t,i) => {
      if (fraction.test(t)) units += parseFloat(t)
      else space -= sizes[i]
    })
    if (!tokens.every((t,i) => !fraction.test(t) || near(parseFloat(t)*space/units,sizes[i]))) return null
  }
  return { lines, values:sizes.map((size,i) => flex && fraction.test(tokens[i]) ? tokens[i] : size) }
}

function locate(lines, pos, size) {
  const index = lines.findIndex(line => near(line.start,pos))
  if (index < 0) return null
  const end = lines.findIndex(line => near(line.end,pos + size))
  if (end < index) return null
  return { index, span:end-index+1 }
}

function promote(frame, grid, warnings) {
  const {props, children=[]} = frame
  const {columns,rows,columnTemplate,rowTemplate,padding,columnGap,rowGap} = grid
  if (![columns,rows,columnTemplate,rowTemplate].every(t=>typeof t==='string' && t.length<=4096) ||
      !Array.isArray(padding) || padding.length!==4 || ![...padding,columnGap,rowGap].every(n=>Number.isFinite(n) && n>=0)) {
    throw new Error('invalid DOM grid measurements')
  }
  const [top,right,bottom,left] = padding
  const width = props.width - left - right
  const height = props.height - top - bottom
  if (!children.length || !(width>0 && height>0)) return false
  const x = tracks(columns,columnTemplate,left,columnGap,width)
  const y = tracks(rows,rowTemplate,top,rowGap,height)
  if (!x || !y || x.lines.length*y.lines.length>1000) return false
  const cells = new Set(), placements = []
  for (const child of children) {
    const col = locate(x.lines,child.props.x,child.props.width)
    const row = locate(y.lines,child.props.y,child.props.height)
    if (!col || !row) return false
    for (let i=row.index; i<row.index+row.span; i++) for (let j=col.index; j<col.index+col.span; j++) {
      const key = i*x.lines.length + j
      if (cells.has(key)) return false
      cells.add(key)
    }
    placements.push({col,row})
  }
  // Wrapping Auto Layout can reproduce a regular auto-fit gallery. It would
  // stretch the last partial row, so never promote a ragged grid to a wrap.
  const auto = /^repeat\(auto-(fit|fill),\s*minmax\(([\d.]+)px,\s*1fr\)\)$/.exec(columnTemplate)
  if (auto && +auto[2]>0 && x.lines.length*y.lines.length===children.length &&
      placements.every(({col,row},i)=>row.index*x.lines.length+col.index===i) &&
      children.every(c=>near(c.props.height,children[0].props.height) && near(c.props.width,children[0].props.width)) &&
      near(y.lines.at(-1).end, props.height-bottom) && near(x.lines.at(-1).end,props.width-right)) {
    props.layout={mode:'HORIZONTAL',wrap:true,gap:columnGap,wrapGap:rowGap,padding,sizing:{vertical:'HUG'}}
    for (const child of children) {
      // Empty tiles are layout containers too: keep new content in flow.
      if (child.kind === 'frame' && !child.props.layout && !child.children?.length) {
        child.props.layout = {mode:'VERTICAL'}
      }
      child.props.minWidth=+auto[2]
      child.props.sizing={horizontal:'FILL',vertical:'FIXED'}
    }
    warnings.push(`${props.name}: auto-fit mapped to wrap; Figma stretches partial rows on resize.`)
    return true
  }
  if (auto && near(x.lines.at(-1).end,props.width-right)) x.values.fill('1fr')
  props.layout={mode:'GRID',positioning:'MANUAL',rows:y.lines.length,columns:x.lines.length,
    rowSizes:y.values,columnSizes:x.values,rowGap,columnGap,padding}
  placements.forEach(({row,col},i)=>{
    const p = children[i].props
    p.gridCell = {row:row.index,column:col.index}
    if (col.span>1 || row.span>1) p.gridSpan = {rows:row.span,columns:col.span}
    p.sizing = {horizontal:'FILL',vertical:'FILL'}
  })
  if (auto || !x.values.some(v=>typeof v==='string') && !/^\s*(?:[\d.]+px\s*)+$/.test(columnTemplate)) {
    warnings.push(`${props.name}: grid track count or intrinsic sizes are fixed at the captured breakpoint.`)
  }
  return true
}

export function applyDomGrid(frame,warnings) {
  const grid = frame.grid
  delete frame.grid
  if (!grid || !promote(frame,grid,warnings)) {
    warnings.push(`${frame.props.name}: unsupported or overlapping CSS grid kept at measured positions.`)
  }
}
