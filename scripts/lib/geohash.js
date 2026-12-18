const B32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/** Standart geohash; kayıtlar 5 haneli hücre klasörlerine (~4.9 km) ayrılır. */
export function geohash(lat, lon, hane = 5) {
  const latA = [-90, 90];
  const lonA = [-180, 180];
  let sonuc = "";
  let bit = 0;
  let ch = 0;
  let boylam = true;
  while (sonuc.length < hane) {
    const a = boylam ? lonA : latA;
    const v = boylam ? lon : lat;
    const orta = (a[0] + a[1]) / 2;
    if (v >= orta) {
      ch = (ch << 1) | 1;
      a[0] = orta;
    } else {
      ch <<= 1;
      a[1] = orta;
    }
    boylam = !boylam;
    if (++bit === 5) {
      sonuc += B32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return sonuc;
}
