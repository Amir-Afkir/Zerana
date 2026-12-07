const PLACE_ARC_PEDESTRIAN_ARRIVAL = Object.freeze([1.905035, 47.906345]);

export function placeArcStreetArrival(longitude, latitude) {
  // The geocoded street pin is under the mall. The pedestrian route starts
  // just below the stairs on rue de la République.
  const longitudeOffset = (longitude - 1.905494) * Math.cos(47.907018 * Math.PI / 180);
  if (111200 * Math.hypot(longitudeOffset, latitude - 47.907018) <= 3) return PLACE_ARC_PEDESTRIAN_ARRIVAL;
}
