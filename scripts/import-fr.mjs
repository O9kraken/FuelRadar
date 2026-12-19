import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'

// City centers are view presets. The inclusion test uses the full IGN geometry.
const municipalities = [
  { slug: 'paris', code: '75056', region: '11', name: 'Париж', center: [2.3522, 48.8566], postal: /^75(00[1-9]|01\d|020|116)$/ },
  { slug: 'versailles', code: '78646', region: '11', name: 'Версаль', center: [2.1301, 48.8014], postal: /^78000$/ },
  { slug: 'lyon', code: '69123', region: '84', name: 'Лион', center: [4.8357, 45.764], postal: /^6900[1-9]$/ },
  { slug: 'grenoble', code: '38185', region: '84', name: 'Гренобль', center: [5.7245, 45.1885], postal: /^38[01]00$/ },
]
const regions = { 11: 'Иль-де-Франс', 84: 'Овернь — Рона — Альпы' }
const fuels = ['SP95', 'E10', 'SP98', 'Gazole', 'E85', 'GPLc'].map(name => ({
  id: name.toLowerCase(), name,
}))
const dataset = 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/prix-des-carburants-en-france-flux-instantane-v2'
const boundaries = new URL('https://data.geopf.fr/wfs/ows')
boundaries.search = new URLSearchParams({
  SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature',
  TYPENAMES: 'ADMINEXPRESS-COG.LATEST:commune', OUTPUTFORMAT: 'application/json',
  SRSNAME: 'EPSG:4326',
  CQL_FILTER: 'code_insee in (' + municipalities.map(city => "'" + city.code + "'").join(',') + ')',
})

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' })
  if (!response.ok) throw new Error(response.status + ' ' + url)
  return response.json()
}

function isPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)
    && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90
}

function inRing([lon, lat], ring) {
  let inside = false
  for (let index = 1; index < ring.length; index++) {
    const [x, y] = ring[index - 1]
    const [nextX, nextY] = ring[index]
    if ((y > lat) === (nextY > lat)) continue
    const intersection = x + ((lat - y) * (nextX - x)) / (nextY - y)
    if (intersection > lon) inside = !inside
  }
  return inside
}

function cityFilter(geometry, center) {
  if (geometry.type !== 'MultiPolygon' || !geometry.coordinates.length) {
    throw new Error('Ожидалась граница IGN в формате MultiPolygon')
  }
  for (const polygon of geometry.coordinates) {
    if (!polygon.length) throw new Error('Пустой полигон IGN')
    for (const ring of polygon) {
      if (ring.length < 4 || !ring.every(isPoint) || ring[0].join() !== ring.at(-1).join()) {
        throw new Error('Некорректное кольцо IGN')
      }
    }
  }
  const contains = point => geometry.coordinates.some(([outer, ...holes]) =>
    inRing(point, outer) && !holes.some(hole => inRing(point, hole)))
  if (!contains(center)) throw new Error('Центр вне муниципалитета. Проверьте порядок lon, lat')
  return contains
}

function toCatalog(city, features, records, date) {
  const matches = features.filter(f => f.properties.code_insee === city.code)
  if (matches.length !== 1 || matches[0].properties.code_insee_de_la_region !== city.region) {
    throw new Error('Проверьте код INSEE ' + city.code)
  }
  const contains = cityFilter(matches[0].geometry, city.center)
  const stations = []
  for (const record of records) {
    const point = [record.geom?.lon, record.geom?.lat]
    const close = Math.abs(point[0] - city.center[0]) < 0.3 && Math.abs(point[1] - city.center[1]) < 0.3
    const inside = isPoint(point) && close && contains(point)
    const sameName = record.ville?.trim().toLowerCase() === city.slug
    const samePostal = city.postal.test(record.cp)
    if (!inside && !sameName && !samePostal) continue
    if (!inside || !sameName || !samePostal) {
      console.warn('На сверку границы и адреса', city.slug, record.id, record.ville, record.cp)
      continue
    }
    const street = record.adresse?.replace(/\s+/gu, ' ').trim()
    if (!street || !Number.isSafeInteger(record.id) || record.id <= 0 || !/^\d{5}$/.test(record.cp)) {
      throw new Error('Проверьте реквизиты АЗС ' + record.id)
    }
    stations.push({
      id: 'fr-' + record.id, name: 'АЗС · ' + city.name,
      address: street + ', ' + record.cp, point,
    })
  }
  if (!stations.length) throw new Error('Получен пустой каталог ' + city.slug)
  for (const station of stations) {
    if (stations.some(other => other !== station && other.address === station.address)) {
      station.name += ' · ID ' + station.id.slice(3)
    }
  }
  stations.sort((left, right) => left.id.localeCompare(right.id))
  console.log(city.name, stations.length)
  return {
    id: 'fr-' + city.slug, country: 'Франция', region: regions[city.region], name: city.name,
    center: city.center, timezone: 'Europe/Paris', currency: 'EUR', date,
    source: 'DGCCRF · IGN', fuels, stations,
  }
}

async function run() {
  const [metadata, points, contours] = await Promise.all([
    download(dataset), download(dataset + '/exports/json?select=id,ville,adresse,cp,geom'),
    download(boundaries),
  ])
  const info = metadata.metas.default
  if (info.license !== 'Licence Ouverte v2.0 (Etalab)' || info.publisher !== 'DGCCRF') {
    throw new Error('Изменились условия или издатель DGCCRF')
  }
  if (!Array.isArray(points) || points.length !== info.records_count) {
    throw new Error('Число записей не совпало со снимком DGCCRF. Повторите после обновления')
  }
  const date = new Date(info.data_processed).toISOString().slice(0, 10)
  console.log('DGCCRF', info.data_processed, points.length)
  const catalog = municipalities.map(city => toCatalog(city, contours.features, points, date))
  const all = catalog.flatMap(city => city.stations)
  if (new Set(all.map(station => station.id)).size !== all.length) throw new Error('Повтор ID АЗС')

  const directory = new URL('../data/', import.meta.url)
  const output = new URL('fr.json', directory)
  const previous = await readFile(output, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const city of previous) {
    const current = catalog.find(item => item.id === city.id)
    const missing = city.stations.filter(station =>
      !current?.stations.some(s => s.id === station.id) &&
      !process.argv.includes('--reviewed=' + station.id))
    if (city.date > date || missing.length) {
      throw new Error('Нужна ручная сверка предыдущего снимка ' + city.id + ' ' + missing.map(s => s.id))
    }
  }
  if (process.argv.includes('--check')) return
  await mkdir(directory, { recursive: true })
  const temporary = new URL('fr-' + randomUUID() + '.tmp', directory)
  await writeFile(temporary, JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' })
  await rename(temporary, output)
}

await run()
