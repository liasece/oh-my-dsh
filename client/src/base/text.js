/** 模板替换：`{error}` 这类占位符。 */
export function format(text, values) {
  return String(text).replace(/\{(\w+)\}/g, (whole, key) => (values[key] === undefined ? whole : String(values[key])))
}
export function oneLine(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim()
}
