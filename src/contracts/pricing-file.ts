export interface PricingUnit {
  id: string
  name: string
  buildingId: string
  building: string
}

export interface PricingHeader {
  format: "cjz" | "i20-backup" | "i20-project"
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
}

export interface PricingReader {
  header: PricingHeader
  bill(unitId: string): UnitBill
}
