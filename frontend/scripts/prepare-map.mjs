import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

// The projection and precision match the original SVG. Keep every ring and point.
function pathFor({ type, coordinates }) {
  const polygons = type === 'Polygon' ? [coordinates] : coordinates
  return polygons.map(polygon => polygon.map(ring => ring.map(([lon, lat], i) => {
    const x = (lon - 72) * 10
    const y = 620 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * 520
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid province coordinates')
    return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ') + 'Z').join(' ')).join(' ')
}

export function prepareMap(root) {
  const folder = resolve(root, 'src/assets/maps')
  const source = resolve(folder, 'china-provinces.geo.json')
  const output = resolve(folder, 'china-provinces.paths.json')
  const { features } = JSON.parse(readFileSync(source, 'utf8'))
  const paths = features.filter(feature => feature.properties.name)
    .map(feature => ({ name: feature.properties.name, d: pathFor(feature.geometry) }))
  if (!paths.length) throw new Error('Missing province outlines')
  const body = JSON.stringify(paths)
  if (!existsSync(output) || body !== readFileSync(output, 'utf8')) writeFileSync(output, body)
  return source
}
