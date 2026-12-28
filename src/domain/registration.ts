import type { Point } from "../contracts/model.js"
import type { DrawingAnchor, ModelLabel } from "../contracts/setup.js"

export function anchorIndex(items: DrawingAnchor[]) {
  const roots = new Map<string, DrawingAnchor | null>()
  for (const anchor of items) roots.set(anchor.handle, roots.has(anchor.handle) ? null : anchor)
  return roots
}

interface Pair {
  from: Point
  to: Point
}

const delta = (a: Point, b: Point): Point => [b[0] - a[0], b[1] - a[1]]
const norm = ([x, y]: Point) => Math.hypot(x, y)

export function registerDrawing(index: ReturnType<typeof anchorIndex>, labels: ModelLabel[], scale?: number) {
  const pairs: Pair[] = []
  for (const label of labels) {
    const entity = index.get(label.handle)
    if (entity && entity.text === label.text && entity.layer === label.layer)
      pairs.push({ from: entity.at, to: label.anchor })
  }
  if (pairs.length < 3) return
  const origin = pairs[0]
  const far = pairs.reduce((a, b) => norm(delta(origin.from, a.from)) >= norm(delta(origin.from, b.from)) ? a : b)
  const axis = delta(origin.from, far.from)
  const span = norm(axis)
  if (!span) return
  const mmPerUnit = scale ?? Number((norm(delta(origin.to, far.to)) / span).toPrecision(12))
  if (mmPerUnit <= 0 || mmPerUnit > 1e6 || span * mmPerUnit < 1) return
  const shift = (v: number, x: number) => Number((v - x * mmPerUnit).toFixed(6))
  const offset: Point = [shift(origin.to[0], origin.from[0]), shift(origin.to[1], origin.from[1])]
  if (offset.some(v => Math.abs(v) > 1e8)) return
  let height = 0, maxErrorMm = 0
  for (const { from, to } of pairs) {
    const [x, y] = delta(origin.from, from)
    height = Math.max(height, Math.abs(axis[0] * y - axis[1] * x) / span * mmPerUnit)
    const error = Math.hypot(to[0] - from[0] * mmPerUnit - offset[0], to[1] - from[1] * mmPerUnit - offset[1])
    maxErrorMm = Math.max(maxErrorMm, error)
  }
  if (height < 1 || maxErrorMm > 0.001) return
  return { mmPerUnit, offset, matched: pairs.length, maxErrorMm: Number(maxErrorMm.toFixed(9)) }
}
