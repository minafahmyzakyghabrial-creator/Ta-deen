#!/usr/bin/env node
// Generates a single-polygon KML "land" inside Saudi Arabia for location/coordinates steps.
//
// Usage:
//   node make_kml.js <output.kml> [--site <name>] [--center <lon>,<lat>] [--size-km <n>] [--points <n>] [--attempt <n>]
//
// Defaults: a pre-checked remote site inside KSA, a ~5 km square (≈25 km²), 4 corners.
// The ring is ALWAYS clockwise: it is forced and then verified with the shoelace formula, and the
// script refuses to write the file otherwise.
// --attempt n (1..): use for retries after an "intersecting / overlapping land" error. Each attempt
// moves to the next site in the list and shifts the polygon, so successive files never cover the same land.
// Prints the polygon's vertices as DMS too, so the same land can be typed into a coordinates table.

const fs = require('fs');

// Remote points well inside the Kingdom's borders (desert, away from cities/borders),
// so polygons are unlikely to overlap existing licences or fall outside KSA.
const SITES = {
  'rub-al-khali-1': [50.0, 20.0],
  'rub-al-khali-2': [51.5, 21.0],
  'rub-al-khali-3': [48.5, 19.5],
  'dahna': [47.3, 23.2],
  'nafud': [41.8, 28.3],
  'hail-south': [41.5, 26.6],
  'najd-west': [43.0, 23.0],
  'tabuk-east': [38.2, 28.0],
};

// Conservative inside-KSA check: bbox plus exclusions for neighbours that sit inside the bbox.
function insideKSA(lon, lat) {
  if (lon < 36.0 || lon > 55.0 || lat < 17.0 || lat > 31.5) return false; // trimmed bbox
  if (lat > 29.2 && lon > 46.4) return false; // Kuwait / Iraq corner
  if (lat < 24.4 && lat > 22.6 && lon > 51.6) return false; // UAE / Qatar side
  if (lon > 50.7 && lat > 24.4 && lat < 26.3) return false; // Qatar / Bahrain
  if (lat < 17.5 && lon < 47.0) return false; // Yemen border band
  if (lon > 52.0 && lat < 19.0) return false; // Oman border band
  if (lon < 37.0 && lat > 29.0) return false; // Jordan / Aqaba side
  return true;
}

function parseArgs(argv) {
  const a = { out: argv[0], site: 'rub-al-khali-1', sizeKm: 5, points: 4, attempt: 1 };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--site') a.site = argv[++i];
    else if (k === '--center') a.center = argv[++i].split(',').map(Number);
    else if (k === '--size-km') a.sizeKm = Number(argv[++i]);
    else if (k === '--points') a.points = Number(argv[++i]);
    else if (k === '--attempt') a.attempt = Math.max(1, parseInt(argv[++i], 10) || 1);
  }
  return a;
}

function toDMS(v) {
  const d = Math.floor(v);
  const mFloat = (v - d) * 60;
  const m = Math.floor(mFloat);
  const s = +((mFloat - m) * 60).toFixed(2);
  return { d, m, s };
}

// Shoelace with lon = x, lat = y: negative signed area means clockwise on a north-up map.
function signedArea(p) {
  let acc = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i];
    const [x2, y2] = p[(i + 1) % p.length];
    acc += x1 * y2 - x2 * y1;
  }
  return acc / 2;
}

function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.out) {
    console.error('Usage: node make_kml.js <output.kml> [--site name] [--center lon,lat] [--size-km n] [--points n] [--attempt n]');
    console.error('Sites: ' + Object.keys(SITES).join(', '));
    process.exit(1);
  }

  let base = a.center;
  let siteName = 'custom';
  if (!base) {
    if (!SITES[a.site]) { console.error('Unknown site ' + a.site + '. Sites: ' + Object.keys(SITES).join(', ')); process.exit(1); }
    const names = Object.keys(SITES);
    siteName = names[(names.indexOf(a.site) + a.attempt - 1) % names.length];
    base = SITES[siteName];
  }
  // Each retry also shifts the polygon by 0.15° (≈15 km), so no retry reuses the same land.
  const shift = (a.attempt - 1) * 0.15;
  const lon0 = +(base[0] + shift / 2).toFixed(6);
  const lat0 = +(base[1] - shift).toFixed(6);

  const half = a.sizeKm / 2;
  const dLat = half / 110.574;
  const dLon = half / (111.320 * Math.cos((lat0 * Math.PI) / 180));
  let pts;
  if (a.points === 4) {
    // SW -> NW -> NE -> SE
    pts = [[lon0 - dLon, lat0 - dLat], [lon0 - dLon, lat0 + dLat], [lon0 + dLon, lat0 + dLat], [lon0 + dLon, lat0 - dLat]];
  } else {
    pts = [];
    for (let i = 0; i < a.points; i++) {
      const t = Math.PI / 2 - (2 * Math.PI * i) / a.points; // decreasing angle
      pts.push([lon0 + dLon * Math.cos(t), lat0 + dLat * Math.sin(t)]);
    }
  }
  pts = pts.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]);

  if (signedArea(pts) > 0) pts.reverse();
  if (!(signedArea(pts) < 0)) {
    console.error('Refusing: polygon is not clockwise.');
    process.exit(3);
  }

  const bad = pts.filter(([x, y]) => !insideKSA(x, y));
  if (bad.length) {
    console.error('Refusing: vertices outside the conservative Saudi Arabia area: ' + JSON.stringify(bad));
    process.exit(2);
  }

  const ring = [...pts, pts[0]].map(([x, y]) => `${x},${y},0`).join(' ');
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Test Land</name>
    <Placemark>
      <name>Test Land (${siteName}, attempt ${a.attempt}, ${a.sizeKm} km, clockwise)</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${ring}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>
`;
  fs.mkdirSync(require('path').dirname(require('path').resolve(a.out)), { recursive: true });
  fs.writeFileSync(a.out, kml, 'utf8');
  const area = a.points === 4 ? a.sizeKm * a.sizeKm : null;
  console.log(`Wrote ${a.out} — site ${siteName}, attempt ${a.attempt}, centre ${lon0},${lat0}, ${pts.length} vertices${area ? `, ≈${area} km²` : ''}, clockwise (verified)`);
  console.log('Vertices (lon E / lat N as D M S), in order — use these if the step needs typed coordinates:');
  pts.forEach(([x, y], i) => {
    const X = toDMS(x), Y = toDMS(y);
    console.log(`  ${i + 1}. E ${X.d} ${X.m} ${X.s}  |  N ${Y.d} ${Y.m} ${Y.s}`);
  });
}

main();
