import type { FormatAdapter, Workspace } from "./ports.js"
import type { PricingReader } from "./pricing-file.js"
import type { ModelHints } from "./setup.js"
import type { Marker, PointGroup, QuotaCatalog, SiteProfile, Source } from "./site.js"

export interface Asset {
  file: string
  sha256?: string
}

export interface Image {
  type: "image"
  mimeType: "image/jpeg" | "image/png"
  data: string
}

export interface QuotaEntry {
  recordId: number
  depth: number
  title: string
  range: string
}

export interface SitePorts {
  profile: SiteProfile
  workspace?: Workspace
  formats: readonly FormatAdapter[]
  read(asset: Asset, maxBytes: number): Uint8Array
  digest(input: string | Uint8Array): string
  image(data: Uint8Array): Image
  decodeBase64(data: string): Uint8Array
  render(strokes: Stroke[], width: number, height: number): Uint8Array
  dwg(asset: Asset | undefined, task: string, input: object, workspaceFile?: boolean): unknown
  labels(input: Uint8Array, entry: Source): Marker[]
  mark(input: Uint8Array, entry: Source, groups: PointGroup[]): Uint8Array
  table(data: Uint8Array, file: string, sheet?: string): unknown
  modelHints(input: Uint8Array): ModelHints
  quotaDirectory(source: QuotaCatalog | string, expectedSha256?: string): { sha256: string; entries: QuotaEntry[] }
  pricing(input: Uint8Array, file: string): PricingReader
  workbook(tables: SheetData[]): Uint8Array
}

export interface SheetData {
  sheet: string
  rows: (string | number)[][]
}
export interface Stroke {
  points: number[][]
  color: number
  thickness: number
  closed?: boolean
}
