// GPS maths. Flat-earth approximation: accurate to well under a metre within a few km.
const M_PER_DEG_LAT = 111320;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

/** Metres north and east from point A to point B. */
export function offsetMeters(fromLat, fromLon, toLat, toLon) {
  const midLat = (fromLat + toLat) / 2;
  return {
    north: (toLat - fromLat) * M_PER_DEG_LAT,
    east: (toLon - fromLon) * M_PER_DEG_LAT * Math.cos(toRad(midLat)),
  };
}

export function distanceMeters(fromLat, fromLon, toLat, toLon) {
  const { north, east } = offsetMeters(fromLat, fromLon, toLat, toLon);
  return Math.hypot(north, east);
}

/** 0 = north, 90 = east. */
export function bearingDegrees(fromLat, fromLon, toLat, toLon) {
  const { north, east } = offsetMeters(fromLat, fromLon, toLat, toLon);
  return (toDeg(Math.atan2(east, north)) + 360) % 360;
}

export function moveByMeters(lat, lon, north, east) {
  return {
    lat: lat + north / M_PER_DEG_LAT,
    lon: lon + east / (M_PER_DEG_LAT * Math.cos(toRad(lat))),
  };
}

export function compassText(bearing) {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return names[Math.round((((bearing % 360) + 360) % 360) / 45) % 8];
}

export function formatDistance(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}
