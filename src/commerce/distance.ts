type Point = { lat: number; lng: number };

export function haversineKm(from: Point, to: Point): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latDelta = radians(to.lat - from.lat);
  const lngDelta = radians(to.lng - from.lng);
  const halfChord = Math.sin(latDelta / 2) ** 2
    + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(lngDelta / 2) ** 2;
  return 2 * 6_371 * Math.asin(Math.sqrt(Math.min(1, halfChord)));
}
