import type { Model, Point, Segment } from "./model.js"
import type { ProjectChanges } from "./projects.js"

export interface Store<T> {
  read(key: string): T | null | undefined
  save(key: string, data: T): void
}
export interface MemoryPorts {
  readExample(): Model
  versions: Store<Model>
  plans: Store<unknown>
  fingerprint(content: string): string
}

export interface Table {
  id: string
  title: string
  rows: number
}

export interface Area {
  name: string
  tableId: string
  min?: Point
  max?: Point
}

export interface Quantity {
  rowId: string
  rowNumber: number
  tableId: string
  table: string
  name: string
  area: string
  category: string
  specification: string
  unit: string
  quantity: string
  expression: string
  part?: string
  system?: string
  material?: string
  multiplier?: number
  includeInSummary?: boolean
  editable?: boolean
  handle?: string
  position?: Point
}

export interface ProjectLine extends Segment {
  rowId: string
  tableId: string
  area: string
  specification: string
  storedM: number
  lengthMm: number
  includeInSummary: boolean
  editable: boolean
  resizableTo?: Point[]
}

export interface Capabilities {
  readRows: boolean
  readLines: boolean
  updateRows: boolean
  resizeDucts?: boolean
  add: Array<"pipe" | "duct">
  replace: Array<"pipe" | "duct">
  remove: Array<"pipe" | "duct">
  notes: string[]
}

export interface ProjectSnapshot {
  title: string
  tables: Table[]
  areas: Area[]
  rows: Quantity[]
  lines: ProjectLine[]
  capabilities: Capabilities
}

export interface Calibration {
  baseline: Uint8Array
  template: Uint8Array
  clips: Array<{ area: string; stream: string }>
  handles: Map<string, string>
}

export interface FormatAdapter {
  readonly id: string
  readonly label: string
  readonly extensions: readonly string[]
  readonly maxBytes: number
  read(data: Uint8Array): ProjectSnapshot
  lineId?(table: string, id: string): string
  revise(data: Uint8Array, changes: ProjectChanges, context?: Calibration): Uint8Array
}

export interface Candidate {
  file: string
  size: number
}

export interface Workspace {
  candidates(): Candidate[]
  read(file: string, limit: number): Uint8Array
  publish(file: string, data: Uint8Array): boolean
  digest(data: Uint8Array): string
}

export interface ProjectPorts {
  workspace?: Workspace
  formats: readonly FormatAdapter[]
  plans: Store<unknown>
  fingerprint(content: string): string
}

export interface JsonFiles {
  readInput(file: string): unknown
  createFile(file: string, model: Model): void
}
