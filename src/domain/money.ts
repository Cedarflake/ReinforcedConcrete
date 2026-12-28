export function cents(value: number | null) {
  if (value === null) return null
  const result = Math.round(value * 100)
  return Number.isSafeInteger(result) && Math.abs(result / 100 - value) < 1e-8 ? result : null
}

export function tally(declared: number | null, amounts: (number | null)[]) {
  let sum = 0, missingTotals = 0, fractionalCentTotals = 0
  for (const amount of amounts) {
    const value = cents(amount)
    if (amount === null) missingTotals++
    else if (value === null) fractionalCentTotals++
    else sum += value
    if (!Number.isSafeInteger(sum)) throw new Error("合价汇总超出精确计算范围")
  }
  const amount = cents(declared)
  const complete = !missingTotals && !fractionalCentTotals
  const difference = complete && amount !== null && Number.isSafeInteger(sum - amount) ? (sum - amount) / 100 : null
  return { items: amounts.length, missingTotals, fractionalCentTotals, declared,
    lineSum: complete ? sum / 100 : null, difference }
}
