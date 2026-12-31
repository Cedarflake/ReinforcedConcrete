import type { FormatAdapter, Workspace } from "../contracts/ports.js"
import { sourceProfile } from "../contracts/site.js"
import type { Reference, Source } from "../contracts/site.js"
import type { Asset, SitePorts } from "../contracts/site-ports.js"
import { canonical } from "../domain/revisions.js"

export function requireValue<T>(value: T | null | undefined, message: string): T {
  if (value == null) throw new Error(message)
  return value
}

export function distinct<T>(rows: T[], key: (row: T) => string, label: string) {
  const map = new Map<string, T>()
  for (const row of rows) {
    const id = key(row)
    if (map.has(id)) throw new Error(label + "重复，无法唯一定位")
    map.set(id, row)
  }
  return map
}

export function parseJson(input: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input))
  } catch {
    throw new Error("请核对已登记资料的 JSON 格式和 UTF-8 编码")
  }
}
export const bytesOf = (input: unknown) => new TextEncoder().encode(JSON.stringify(input) + "\n")
const mib = 1024 * 1024
const suffix = (file: string) => file.slice(file.lastIndexOf("."))
export const sameDigest = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export interface Document {
  source: Source
  file: string
  sha256: string
  data: Uint8Array
  revision?: string
  workspaceFile: boolean
}

export function site(ports: SitePorts) {
  const { profile, workspace, digest } = ports
  const sources = distinct(profile.sources, s => s.id, "图源编号")
  const views = distinct(profile.views, item => item.id, "截图编号")
  const reports = distinct(profile.reports, item => item.id, "报表编号")
  distinct(profile.rates, item => item.id, "定额编号")
  distinct(profile.risers, item => item.id, "立管编号")
  for (const entry of profile.sources) {
    if (entry.drawing && sources.get(entry.drawing)?.kind !== "drawing") throw new Error("工程未匹配到登记底图")
    if (entry.blockPoints) {
      if (entry.kind !== "project" || !/\.iaz$/i.test(entry.file) || !entry.offset || !entry.sha256 ||
        !entry.drawing || !sources.get(entry.drawing)?.sha256)
        throw new Error("图块计数须登记工程、原图指纹及底图平移量")
      const paths = entry.blockPoints.flatMap(rule => rule.paths)
      if (paths.length > 2000 || new Set(paths).size !== paths.length) throw new Error("图块放置路径重复或超过 2000 个")
    }
    distinct(entry.frames, f => f.id, "图框编号")
    distinct(entry.routes, r => r.id, "管线位置号")
    distinct(entry.labels, l => l.handle, "设备标注句柄")
    distinct(entry.runs, run => run.preset, "核量预设")
  }
  const fingerprint = (value: object) => digest(JSON.stringify(canonical(value)))
  const writable = (): Workspace => requireValue(workspace, "请在启动时通过 --projects 指定本地副本目录")
  function catalog() {
    const all = new Map(sources)
    if (!workspace) return all
    for (const { file } of workspace.candidates()) {
      if (all.has(file) || file.length > 96 || /^site-[0-9a-f]{12}-|^(?:item|draft|mapping|audit|manifest|profile)-[0-9a-f]{20}/.test(file) ||
        !/\.(?:dwg|iaz|json)$/i.test(file)) continue
      const kind = /\.dwg$/i.test(file) ? "drawing" : "project"
      const candidate = sourceProfile.safeParse({ version: 1, sources: [{ id: file, file, kind }] })
      if (candidate.success) all.set(file, candidate.data.sources[0])
    }
    return all
  }
  function get(id: string, kind?: Source["kind"]) {
    const entry = sources.get(id) ?? catalog().get(id)
    if (!entry || (kind && kind !== entry.kind)) throw new Error("请用 list_sources 选择所需的图纸或工程")
    return entry
  }
  const prefix = (id: string) => "site-" + digest(id).slice(0, 12) + "-"
  function revisions(entry: Source, files = workspace?.candidates() ?? []) {
    const begin = prefix(entry.id)
    const ext = suffix(entry.file)
    const local = files.flatMap(({ file }) => {
      if (!file.startsWith(begin) || !file.endsWith(ext)) return []
      const value = file.slice(begin.length, -ext.length)
      return /^[a-f0-9]{16}$/.test(value) ? [value] : []
    })
    return [...new Set([...Object.keys(entry.revisions ?? {}), ...local])].sort()
  }
  function open(ref: Reference, kind?: Source["kind"]): Document {
    const source = get(ref.source, kind)
    const { revision } = ref
    const explicit = revision && source.revisions?.[revision]
    const asset: Asset = explicit || (revision ? { file: prefix(source.id) + revision + suffix(source.file) } : source)
    const workspaceFile = !sources.has(source.id) || (!!revision && !explicit)
    const limit = source.kind === "drawing" ? 192 * mib : 128 * mib
    const data = workspaceFile ? writable().read(asset.file, limit) : ports.read(asset, limit)
    const sha256 = digest(data)
    if ((revision && !explicit && !sha256.startsWith(revision)) ||
      (ref.expectedSha256 && !sameDigest(ref.expectedSha256, sha256)))
      throw new Error("文件指纹与指定版本不符，请重新查询")
    return { source, file: asset.file, revision, workspaceFile, data, sha256 }
  }
  function format(file: string): FormatAdapter {
    return requireValue(ports.formats.find(f => f.extensions.some(ext => file.toLowerCase().endsWith(ext.toLowerCase()))),
      "工程格式尚未接入，请查看 list_formats")
  }
  function project(ref: Reference) {
    const doc = open(ref, "project")
    const adapter = format(doc.file)
    if (doc.data.length > adapter.maxBytes) throw new Error("工程超过该格式的文件上限")
    return { ...doc, adapter, model: adapter.read(doc.data) }
  }
  function confirm(doc: Document) {
    open({ source: doc.source.id, revision: doc.revision, expectedSha256: doc.sha256 })
  }
  function save(doc: Document, data: Uint8Array) {
    const adapter = format(doc.file)
    if (data.length > adapter.maxBytes) throw new Error("副本大小超出限制")
    const hash = digest(data)
    const revision = hash.slice(0, 16)
    const file = prefix(doc.source.id) + revision + suffix(doc.source.file)
    if (doc.source.revisions?.[revision]) throw new Error("该版本已登记，请直接读取登记副本")
    confirm(doc)
    const created = writable().publish(file, data)
    const reread = project({ source: doc.source.id, revision, expectedSha256: hash })
    return { file, revision, sha256: hash, created, rows: reread.model.rows.length, verified: true }
  }
  function publish(stem: string, ext: string, data: Uint8Array) {
    const sha256 = digest(data)
    const file = stem + "-" + sha256.slice(0, 20) + ext
    const created = writable().publish(file, data)
    if (digest(writable().read(file, data.length)) !== sha256) throw new Error("发布后的文件指纹不一致")
    return { file, sha256, created }
  }
  return { profile, ports, get, open, project, save, confirm, publish, catalog, revisions,
    fingerprint, writable, views, reports, digest, configured: sources.size > 0 }
}

export type Site = ReturnType<typeof site>
export type OpenProject = ReturnType<Site["project"]>
