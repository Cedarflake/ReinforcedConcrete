export const text = n => ({ type: "string", minLength: 1, maxLength: n, pattern: "^[^\\u0000-\\u001f\\u007f]+$" })
const number = (minimum, maximum) => ({ type: "number", minimum, maximum })
export const integer = (a, b) => ({ ...number(a, b), type: "integer" })
export const array = (items, minItems, maxItems) => ({ type: "array", items, minItems, maxItems })
export const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false })

export const id = text(48)
export const sheet = text(48)
export const group = text(64)
const kind = { type: "string", enum: ["pipe", "duct"] }
const point = array(number(-1e8, 1e8), 2, 2)
const size = array(integer(1, 50000), 2, 2)
export const segment = object({
  id, sheet, group, kind, diameter: integer(1, 50000), size, repeat: integer(1, 500),
  from: point, to: point, center: point, sweep: number(-360, 360),
  cuts: array(array(number(0, 1e9), 2, 2), 0, 32),
}, ["id", "sheet", "group", "kind", "from", "to"])
const report = object({
  sheet, kind, spec: text(32), quantity: number(0, 1e10), unit: { type: "string", enum: ["m", "m²"] },
}, ["sheet", "kind", "spec", "quantity", "unit"])
export const project = object({
  title: text(80), segments: array(segment, 0, 1200), report: array(report, 0, 1200),
}, ["title", "segments"])

export function validate(schema, value, key = "输入") {
  const fail = () => { throw new Error(key + " 格式或范围不正确") }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
      !schema.required.every(k => Object.hasOwn(value, k))) fail()
    for (const [k, v] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, k)) fail()
      validate(schema.properties[k], v, key + "." + k)
    }
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length > schema.maxItems || value.length < schema.minItems) fail()
    value.forEach((v, i) => validate(schema.items, v, key + "[" + i + "]"))
  } else if (schema.type === "string") {
    if (typeof value !== "string" || !value.isWellFormed() || !value.trim() || value !== value.trim() ||
      value.length < schema.minLength || value.length > schema.maxLength || (schema.enum && !schema.enum.includes(value)) ||
      (schema.pattern && !(new RegExp(schema.pattern)).test(value))) fail()
  } else if (!Number.isFinite(value) || value < schema.minimum || value > schema.maximum ||
    (schema.type === "integer" && !Number.isInteger(value))) fail()
}
