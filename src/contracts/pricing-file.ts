export type NativePricingFormat = "i20-backup" | "i20-project" | "i20-template"
export type PricingFormat = "cjz" | NativePricingFormat

export function pricingFormat(file: string): PricingFormat | undefined {
  if (/\.cjz$/i.test(file)) return "cjz"
  if (/\.ybkx$/i.test(file)) return "i20-backup"
  if (/\.iyst$/i.test(file)) return "i20-project"
  if (/\.mbgx$/i.test(file)) return "i20-template"
  return undefined
}

export interface FeeLine {
  symbol: string
  name: string
  expression: string
  rate: number | null
  amount: number | null
}

export interface Measures {
  declared: number | null
  amounts: (number | null)[]
}

export interface FeeSheet {
  lines: FeeLine[]
  fixed?: Measures
  measured?: Measures
  safety: number | null
  other: number | null
  taxRows: { symbol: string; amount: number | null }[]
}

export interface PricingUnit {
  id: string
  name: string
  buildingId: string
  building: string
}

export interface PricingHeader {
  format: PricingFormat
  version: string
  product?: string
  standard?: string
  listRule?: string
  rateRule?: string
  templateHint?: string
  edition?: string
  units: PricingUnit[]
  canReadItems: boolean
  canWrite: false
}

export interface PricingRow {
  row: number
  division: string
  code: string
  name: string
  features: string
  unit: string
  expression: string
  quantity: number | null
  unitPrice: number | null
  total: number | null
}

export interface UnitBill {
  unit: PricingUnit
  declared: number | null
  rows: PricingRow[]
  fees?: FeeSheet
}

export interface PricingReader {
  header: PricingHeader
  bill(unitId: string, includeFees?: boolean): UnitBill
}
