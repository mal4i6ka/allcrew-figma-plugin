/**
 * Agent listener — a video on the canvas.
 *
 * The paint vocabulary has carried `{ video: { hash | bytes } }` for a while, but nothing an
 * agent can call put an mp4 on a layer without pushing the whole file through its own context as
 * base64 — and Figma's own MCP refuses `createVideoAsync` outright. `video.place` is the one call
 * that does it: the bridge reads `path` off disk (and the MP4's size out of its header), the
 * sandbox makes the video and paints it.
 *
 * What is pure here (the fill plan, the refusal wording) is exported for the tests; the rest
 * needs a live Figma.
 */

import { describePaints } from '../canvas/apply.ts'
import type { OpDef } from './protocol.ts'
import { ParamError } from './protocol.ts'
import { resolveSceneNode } from './subtree.ts'

/** Figma's own ceiling for one video (Help Center, "Add videos to designs"). */
export const VIDEO_MAX_BYTES = 100 * 1024 * 1024

export type VideoScaleMode = 'FILL' | 'FIT' | 'CROP' | 'TILE'
export type VideoFillMode = 'picture' | 'all' | 'add'

const isPicture = (paint: Paint) => paint.type === 'IMAGE' || paint.type === 'VIDEO'

/**
 * The layer's new fill list. `picture` swaps the TOPMOST image or video (the last one — Figma
 * lists fills bottom to top) and keeps what it carried — opacity, visibility, blend, and its
 * scale mode unless one was asked for — so a GIF preview becomes a video preview and nothing
 * else about the layer moves. With no picture to swap it lays the video on top.
 */
export function planVideoFills(
  current: readonly Paint[],
  videoHash: string,
  mode: VideoFillMode,
  scaleMode?: VideoScaleMode
): { fills: Paint[]; replaced: number | null } {
  const fresh = (base?: Paint): VideoPaint => {
    const kept: { -readonly [K in keyof VideoPaint]?: VideoPaint[K] } = {}
    if (base) {
      if (base.opacity !== undefined) kept.opacity = base.opacity
      if (base.visible !== undefined) kept.visible = base.visible
      if (base.blendMode !== undefined) kept.blendMode = base.blendMode
    }
    const inherited = base && 'scaleMode' in base ? (base.scaleMode as VideoScaleMode) : undefined
    return { type: 'VIDEO', videoHash, scaleMode: scaleMode ?? inherited ?? 'FILL', ...kept }
  }
  if (mode === 'all') return { fills: [fresh()], replaced: null }
  if (mode === 'picture') {
    for (let index = current.length - 1; index >= 0; index--) {
      if (!isPicture(current[index])) continue
      const fills = [...current]
      fills[index] = fresh(current[index])
      return { fills, replaced: index }
    }
  }
  return { fills: [...current, fresh()], replaced: null }
}

/**
 * Figma's refusal, said so that the next step is obvious. The plan case is the one people hit:
 * video fills are a paid-plan feature and the API's message does not say so in those words.
 */
export function explainVideoRefusal(message: string): string {
  const said = message.trim() || 'no reason given'
  if (/plan|upgrade|paid|professional|not (allowed|available|supported)|permission|starter|free/i.test(said)) {
    return (
      `this file's plan does not allow video — Figma said: "${said}". Video fills need the file to live in a ` +
      'paid team (Professional, Organization or Enterprise); move the file there, or place an image instead.'
    )
  }
  return (
    `Figma refused the video: "${said}". It takes MP4, MOV or WebM up to 100 MB, and only on a paid plan ` +
    '(Professional, Organization or Enterprise).'
  )
}

function brief(node: SceneNode) {
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    ...('width' in node ? { width: Math.round(node.width), height: Math.round(node.height) } : {}),
  }
}

export const VIDEO_OPS: readonly OpDef[] = [
  {
    name: 'video.place',
    summary: 'Put an MP4 / MOV / WebM on the canvas as a real video fill — on an existing layer, or on a new frame sized to the video.',
    agent:
      'Hand the file over by `path` (absolute, on the machine running the bridge): the bridge reads it, checks it is a video ' +
      'under 100 MB and reads an MP4/MOV\'s size from its header — nothing passes through your context. `bytes` (base64) is ' +
      'for small clips (the bridge takes 4 MB of request at most); `hash` reuses a video the file already holds. With ' +
      '`nodeId` the topmost image or video fill of that layer is swapped for the video (`fills:"picture"`, keeping its ' +
      'scale mode and opacity); without it a frame is created at the video\'s size. Needs a paid plan — on a free file ' +
      'the answer says so. Check the result with node.screenshot (it shows a still frame).',
    mutates: true,
    params: {
      nodeId: {
        type: 'string',
        description: 'The layer to paint (anything with fills: frame, rectangle, ellipse…). Omit to create a new frame sized to the video.',
      },
      path: {
        type: 'string',
        description:
          'Absolute path of the video file on the machine running the bridge (~ allowed). The bridge reads it and sends the bytes on — use this for anything bigger than a thumbnail.',
      },
      bytes: {
        type: 'string',
        description: 'The video as base64, for small clips only. One of path, bytes or hash.',
      },
      hash: {
        type: 'string',
        description: 'A video the file already holds, by the hash a read printed (`video:<hash> FILL`).',
      },
      scaleMode: {
        type: 'string',
        enum: ['FILL', 'FIT', 'CROP', 'TILE'],
        description: 'How the video sits in the layer. Default: the scale mode of the picture it replaces, else FILL.',
      },
      fills: {
        type: 'string',
        enum: ['picture', 'all', 'add'],
        default: 'picture',
        description:
          '`picture` swaps the topmost image/video fill (or adds on top when there is none); `all` makes the video the only fill; `add` lays it on top of what is there.',
      },
      name: { type: 'string', description: 'Rename the layer (or name the new frame; default "Video").' },
      width: {
        type: 'number',
        min: 1,
        description: 'Width of a new frame. The bridge fills it in from an MP4/MOV header; give it for WebM.',
      },
      height: {
        type: 'number',
        min: 1,
        description: 'Height of a new frame. The bridge fills it in from an MP4/MOV header; give it for WebM.',
      },
      parentId: { type: 'string', description: 'Where a new frame goes (frame, section or page). Default: the current page.' },
      x: { type: 'number', description: 'X of a new frame. Default: the centre of the view.' },
      y: { type: 'number', description: 'Y of a new frame. Default: the centre of the view.' },
    },
    async run(params) {
      if (params.path !== undefined) {
        throw new ParamError(
          '`path` reached the plugin unread — the bridge turns it into bytes before the call is sent. This bridge predates ' +
            'video.place: restart it from the plugin\'s current build (or pass `bytes`).'
        )
      }
      const sources = (['bytes', 'hash'] as const).filter((key) => typeof params[key] === 'string' && params[key] !== '')
      if (sources.length !== 1) throw new ParamError('name exactly one of path, bytes or hash')

      const mode = (params.fills as VideoFillMode | undefined) ?? 'picture'
      const scaleMode = params.scaleMode as VideoScaleMode | undefined

      // The target first and the video second: a wrong id must not cost an upload, and a refused
      // video must not leave an empty frame behind — so a new frame is made only after both.
      let target: SceneNode | null = null
      if (typeof params.nodeId === 'string' && params.nodeId !== '') {
        target = await resolveSceneNode(params.nodeId)
        if (!('fills' in target)) throw new ParamError(`${target.name} is a ${target.type} — it has no fills to hold a video`)
        if (target.fills === figma.mixed) {
          throw new ParamError(`${target.name} has mixed fills (text styled per range) — paint a frame or rectangle instead`)
        }
      } else if (!(typeof params.width === 'number' && typeof params.height === 'number')) {
        throw new ParamError(
          'no nodeId and no size: a new frame needs width and height — the bridge reads them from an MP4/MOV, give them for WebM'
        )
      }
      let parent: (BaseNode & ChildrenMixin) | null = null
      if (!target && typeof params.parentId === 'string' && params.parentId !== '') {
        const found = await figma.getNodeByIdAsync(params.parentId)
        if (!found || !('appendChild' in found)) throw new ParamError(`${params.parentId} cannot hold a frame`)
        parent = found as BaseNode & ChildrenMixin
      }

      let videoHash = params.hash as string | undefined
      let bytes: number | undefined
      if (!videoHash) {
        const data = figma.base64Decode(params.bytes as string)
        bytes = data.length
        if (bytes > VIDEO_MAX_BYTES) {
          throw new ParamError(`the video is ${(bytes / 1048576).toFixed(1)} MB — Figma takes 100 MB at most`)
        }
        try {
          videoHash = (await figma.createVideoAsync(data)).hash
        } catch (error) {
          throw new Error(explainVideoRefusal(String((error as Error)?.message ?? error)))
        }
      }

      let created = false
      if (!target) {
        const frame = figma.createFrame()
        frame.name = typeof params.name === 'string' && params.name !== '' ? params.name : 'Video'
        frame.resize(params.width as number, params.height as number)
        frame.fills = []
        if (parent) parent.appendChild(frame)
        const centre = figma.viewport.center
        frame.x = typeof params.x === 'number' ? params.x : Math.round(centre.x - frame.width / 2)
        frame.y = typeof params.y === 'number' ? params.y : Math.round(centre.y - frame.height / 2)
        target = frame
        created = true
      } else if (typeof params.name === 'string' && params.name !== '') {
        target.name = params.name
      }

      const holder = target as SceneNode & MinimalFillsMixin
      const current = holder.fills as readonly Paint[]
      const before = await describePaints(current)
      const plan = planVideoFills(current, videoHash, mode, scaleMode)
      try {
        holder.fills = plan.fills
      } catch (error) {
        throw new Error(explainVideoRefusal(String((error as Error)?.message ?? error)))
      }

      return {
        node: brief(target),
        created,
        videoHash,
        ...(bytes === undefined ? {} : { bytes }),
        replaced: plan.replaced,
        fills: { before, after: await describePaints(holder.fills) },
      }
    },
  },
]
