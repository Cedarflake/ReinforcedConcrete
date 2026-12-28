import type { Rate } from "../contracts/site.js"

export function normalizeUnit(value: string) {
  return value.trim().replace(/m²|㎡/gi, "m2").replace(/m³|㎥/gi, "m3")
}

export function basicUnit(rate: Rate) {
  const unit = normalizeUnit(rate.unit)
  const group = /^(\d+)([^\d].*)$/u.exec(unit)
  if (group && Number(group[1]) !== rate.factor) throw new Error(rate.id + " 的定额单位与换算系数不符")
  const base = normalizeUnit(rate.baseUnit ?? group?.[2] ?? unit)
  if (group && group[2] !== base) throw new Error(rate.id + " 的计量单位不符")
  return base
}

export function price(rate: Rate, quantity: number, unit: string) {
  if (normalizeUnit(unit) !== basicUnit(rate)) throw new Error(rate.id + " 请按基本单位 " + basicUnit(rate) + " 输入")
  const count = Math.round(quantity * 1e6)
  if (!Number.isSafeInteger(count) || quantity < 0 || Math.abs(quantity * 1e6 - count) > 0.0001)
    throw new Error("工程量请取至六位小数以内")
  const divisor = BigInt(rate.factor) * 1000000n
  function extend(value: number) {
    const cents = Math.round(value * 100)
    if (!Number.isSafeInteger(cents) || Math.abs(cents - value * 100) > 0.00001)
      throw new Error("定额单价请取至分")
    const result = (BigInt(cents) * BigInt(count) + divisor / 2n) / divisor
    if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("金额超出可计算范围")
    return Number(result) / 100
  }
  const components = Object.fromEntries(Object.entries(rate.components ?? {}).map(([name, value]) => [name, extend(value)]))
  const base = extend(rate.price)
  return { quantity, unit, quotaQuantity: quantity / rate.factor, quotaUnit: rate.unit, base, scaled: { ...components, base },
    formula: quantity + " ÷ " + rate.factor + " × " + rate.price.toFixed(2),
    resources: rate.materials?.map(({ name, unit, amount }) => ({ name, unit, amount: Number((amount * quantity / rate.factor).toFixed(8)) })) }
}
