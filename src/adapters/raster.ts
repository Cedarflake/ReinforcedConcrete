import { crc32, deflateSync } from "node:zlib"

import type { Image, Stroke } from "../contracts/site-ports.js"

const header = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function image(data: Uint8Array): Image {
  const buffer = Buffer.from(data)
  if (buffer.length > 12 * 1024 * 1024) throw new Error("图像过大，请缩小范围")
  const png = buffer.subarray(0, 8).equals(header)
  if (!png && !(buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff))
    throw new Error("只支持 PNG 或 JPEG 图像")
  return { type: "image", mimeType: png ? "image/png" : "image/jpeg", data: buffer.toString("base64") }
}
function chunk(kind: string, body: Buffer) {
  const data = Buffer.alloc(12 + body.length)
  data.writeUInt32BE(body.length)
  data.write(kind, 4, "ascii")
  body.copy(data, 8)
  data.writeUInt32BE(crc32(data.subarray(4, -4)), data.length - 4)
  return data
}

export function render(strokes: Stroke[], width: number, height: number) {
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 2400)) throw new Error("图幅像素超出范围")
  const row = 1 + width * 3
  const data = Buffer.alloc(row * height, 255)
  for (let y = 0; y < height; y++) data[y * row] = 0
  let budget = 12000000
  for (const { points, color, thickness, closed } of strokes) {
    const radius = Math.min(5, Math.floor(thickness / 2))
    const plot = (px: number, py: number) => {
      const x = Math.round(px), y = Math.round(py)
      for (let j = Math.max(0, y - radius); j <= Math.min(height - 1, y + radius); j++) {
        for (let i = Math.max(0, x - radius); i <= Math.min(width - 1, x + radius); i++)
          data.writeUIntBE(color, j * row + 1 + i * 3, 3)
      }
    }
    const count = points.length
    for (let i = 1; i < count + Number(!!closed); i++) {
      const [x, y] = points[i - 1], [xx, yy] = points[i % count]
      const dx = xx - x, dy = yy - y
      let low = 0, high = 1
      for (const [u, d, last] of [[x, dx, width], [y, dy, height]]) {
        if (d === 0) {
          if (u < 0 || u > last) low = 2
        } else {
          low = Math.max(low, Math.min(-u / d, (last - u) / d))
          high = Math.min(high, Math.max(-u / d, (last - u) / d))
        }
      }
      if (high < low) continue
      const length = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * (high - low)))
      budget -= length
      if (budget < 0) throw new Error("视口线段过多，请缩小范围")
      for (let j = 0; j <= length; j++) {
        const t = low + (high - low) * j / length
        plot(x + dx * t, y + dy * t)
      }
    }
  }
  const info = Buffer.alloc(13)
  info.writeUInt32BE(width)
  info.writeUInt32BE(height, 4)
  info[8] = 8
  info[9] = 2
  return Buffer.concat([header, chunk("IHDR", info), chunk("IDAT", deflateSync(data)), chunk("IEND", Buffer.alloc(0))])
}
