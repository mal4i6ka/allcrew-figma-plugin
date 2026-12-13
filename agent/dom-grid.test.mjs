import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareDom } from './dom-import.mjs'
import { planCreate } from '../src/canvas/create.ts'

const tile = (x,y,width,height) => ({kind:'frame', props:{name:'tile',x,y,width,height}})
function grid() {
  return {
    ...tile(0,0,660,244),
    grid:{columns:'120px 160px 320px', rows:'80px 120px', columnTemplate:'120px minmax(0px, 1fr) 2fr',
      rowTemplate:'auto auto', columnGap:10, rowGap:4, padding:[20,20,20,20]},
    children:[tile(20,20,120,204),tile(150,20,490,80),tile(150,104,160,120),tile(320,104,320,120)],
  }
}
function importGrid(root) {
  const {command,warnings}=prepareDom({snapshot:{root}})
  const [frame]=command.params.nodes
  const problems=[]
  planCreate(frame,'root',problems)
  assert.deepEqual(problems,[])
  return {frame,warnings}
}

test('manual mixed grid conserves fixed rail, fractional tracks, both spans and unequal gaps',()=>{
  const source=grid()
  const {frame,warnings}=importGrid(source)
  assert.deepEqual(warnings,[])
  assert.deepEqual(frame.props.layout.columnSizes,[120,'1fr','2fr'])
  assert.deepEqual(frame.props.layout.rowSizes,[80,120])
  assert.deepEqual(frame.children[0].props.gridSpan,{rows:2,columns:1})
  assert.deepEqual(frame.children[1].props.gridSpan,{rows:1,columns:2})
  assert.deepEqual(frame.children[3].props.gridCell,{row:1,column:2})
  assert.deepEqual(frame.children[3].props.sizing,{horizontal:'FILL',vertical:'FILL'})
  assert.equal(source.children[0].props.gridSpan,undefined)
})

test('overlap, shifted edges and clamped fr tracks preserve every child position instead of moving only part of a grid',()=>{
  for (const change of [root=>root.children.push(tile(20,20,120,80)),root=>root.children[3].props.x++,root=>root.grid.columnTemplate='repeat(3, 1fr)']) {
    const root=grid();change(root)
    const {frame,warnings}=importGrid(root)
    assert.equal(frame.props.layout,undefined)
    assert.deepEqual(frame.children,root.children)
    assert.match(warnings.join(' '),/measured positions/)
  }
})

test('auto-fit wraps uniform cards but preserves a partial row as a grid',()=>{
  const root=grid()
  Object.assign(root.grid,{columns:'200px 200px 200px',rows:'100px 100px',columnTemplate:'repeat(auto-fit, minmax(140px, 1fr))'})
  root.children=Array.from({length:6},(_,i)=>tile(20+210*(i%3),20+104*Math.floor(i/3),200,100))
  const {frame}=importGrid(root)
  assert.equal(frame.props.layout.wrap,true)
  assert.equal(frame.children[2].props.minWidth,140)
  root.children.pop()
  assert.equal(importGrid(root).frame.props.layout.mode,'GRID')
})

test('DOM paints cannot inject shader, variable, or remote image via shadow or gradient',()=>{
  const check=props=>prepareDom({snapshot:{root:{kind:'frame',props}}})
  const stop={at:0,color:'#111111',opacity:1}
  const gradient={gradient:'RADIAL',radiusY:1,from:[0,0],to:[1,0],stops:[stop,{...stop,at:1}]}
  const shadow={shadow:'inner',color:'#336699',offset:[-1,4],radius:0,spread:-2,opacity:0.25}
  const result=check({fill:['#ffffff',gradient],effects:[shadow]})
  assert.deepEqual(result.command.params.nodes[0].props.effects,[shadow])
  for(const change of [{fill:[gradient,{image:{url:'https://example.com'}}]}, {fill:{...gradient,shader:'bad'}},
      {effects:[{...shadow,color:{variable:'private'}}]}, {effects:[{...shadow,offset:[{},0]}]}]) assert.throws(()=>check(change))
})
