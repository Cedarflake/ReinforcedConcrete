interface PageRequest {
  offset?: number
  limit?: number
}

export function paginate<T>(rows: T[], { offset = 0, limit = 30 }: PageRequest) {
  const items = rows.slice(offset, offset + limit)
  return { count: rows.length, items, nextOffset: offset + items.length < rows.length ? offset + items.length : null }
}
