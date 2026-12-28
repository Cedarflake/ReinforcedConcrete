export function ruleEdition(rule?: string) {
  const values = new Set(rule?.match(/(?<!\d)20(?:08|13|24)(?!\d)/g))
  return values.size === 1 ? [...values][0] : undefined
}
