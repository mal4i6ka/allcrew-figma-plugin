import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { prepareDom } from './dom-import.mjs'

test('htmlToFigma arrays retain relative geometry, colour and editable text in one wrapper', () => {
  const plan = prepareDom({parent:'1:1',x:50,snapshot:[
    {type:'FRAME',x:20,y:90,width:200,height:90,children:[{type:'TEXT',characters:'A / B',fontFamily:'Inter',fontWeight:600,x:10,y:12,width:80,height:22,lineHeight:{unit:'PIXELS',value:22}}]},
    {type:'RECTANGLE',x:10,y:190,width:210,height:2,fills:[{type:'SOLID',color:{r:0,g:1,b:0}}]},
  ]})
  const wrapper = plan.command.params.nodes[0]
  assert.equal(wrapper.props.width,210)
  assert.equal(wrapper.props.height,102)
  const [frame,rule] = wrapper.children
  assert.equal(frame.props.x,10)
  assert.equal(rule.props.fill,'rgba(0,255,0,1)')
  assert.equal(frame.children[0].kind,'text')
  assert.equal(frame.children[0].props.text,'A / B')
  assert.equal(frame.children[0].props.lineHeight,22)
})

test('the imported subtree cannot redirect nodes, reference remote media, or overflow the layer cap', () => {
  const check = root => prepareDom({snapshot:{root}})
  for (const props of [{parent:'2:1'},{fill:{image:{url:'https://example.com/a.png'}}},{links:[{url:'https://example.com'}]}]) {
    assert.throws(()=>check({kind:'frame',props}))
  }
  assert.throws(()=>check({kind:'svg',props:{},of:'<svg><image href="external" /></svg>'}),/static/)
  assert.throws(()=>check({kind:'frame',props:{},children:Array(500).fill({kind:'rectangle',props:{}})}),/500/)
})

test('JSON file import is opt-in and cannot escape the designated folder', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'dom-import-'))
  const old = process.env.ALLCREW_CHANNEL_DOM_ROOT
  t.after(()=>{
    if (old===undefined) delete process.env.ALLCREW_CHANNEL_DOM_ROOT
    else process.env.ALLCREW_CHANNEL_DOM_ROOT=old
    fs.rmSync(tmp,{force:true,recursive:true})
  })
  const root = path.join(tmp,'input')
  fs.mkdirSync(root)
  delete process.env.ALLCREW_CHANNEL_DOM_ROOT
  assert.throws(()=>prepareDom({source:'card.json'}),/DOM_ROOT/)
  process.env.ALLCREW_CHANNEL_DOM_ROOT=root
  fs.writeFileSync(path.join(root,'card.json'),JSON.stringify({root:{kind:'frame',props:{name:'Card'}}}))
  assert.equal(prepareDom({source:'card.json'}).command.params.nodes[0].props.name,'Card')
  fs.writeFileSync(path.join(tmp,'private.json'),'{}')
  assert.throws(()=>prepareDom({source:'../private.json'}),/inside/)
  if (process.platform!=='win32') {
    fs.symlinkSync('../private.json',path.join(root,'link.json'))
    assert.throws(()=>prepareDom({source:'link.json'}),/inside/)
  }
})
