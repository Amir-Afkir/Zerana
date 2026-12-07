const profile = Object.freeze({ id:'orleans-v1', bayGuardDepth:.16, guardHeight:1.04, preferStreetFrontage:true });

export function orleansBalconyProfile({anchor}) {
  const place=anchor?.geodetic;
  const lon=place?.longitudeRad*180/Math.PI, lat=place?.latitudeRad*180/Math.PI;
  return lon>=1.84&&lon<=1.97&&lat>=47.87&&lat<=47.96 ? profile : undefined;
}
