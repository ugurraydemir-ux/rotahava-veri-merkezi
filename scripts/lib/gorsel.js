// Fotoğraf denetimi: biçim (sihirli baytlar) ve meta veri (EXIF/XMP/IPTC) kontrolü.
import { MAX_FOTO_BAYT, MAX_FOTO_KENAR, MAX_FOTO_PIKSEL } from "./sabitler.js";

const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

/** "jpeg" | "webp" | null */
export function turTespit(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  return null;
}

/** JPEG: "meta" (APP1 EXIF/XMP veya APP13 IPTC), "bozuk" ya da null. */
export function jpegMetaDurumu(b) {
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return "bozuk";
    while (b[i] === 0xff && i < b.length) i++; // dolgu baytları
    const isaret = b[i];
    i++;
    if (isaret === undefined) return "bozuk";
    if (isaret === 0xd9 || isaret === 0xda) return null; // EOI / SOS: başlıklar bitti
    if (isaret === 0x01 || (isaret >= 0xd0 && isaret <= 0xd7)) continue; // uzunluksuz
    if (i + 2 > b.length) return "bozuk";
    const uzunluk = (b[i] << 8) | b[i + 1];
    if (uzunluk < 2) return "bozuk";
    if (isaret === 0xe1 || isaret === 0xed) return "meta";
    i += uzunluk;
  }
  return "bozuk";
}

/** WebP: "meta" (EXIF veya XMP parçası), "bozuk" ya da null. */
export function webpMetaDurumu(b) {
  const riffBoyu = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  if (riffBoyu + 8 > b.length + 1) return "bozuk";
  let i = 12;
  let parca = 0;
  while (i + 8 <= b.length) {
    const ad = ascii(b, i, 4);
    const boy = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    if (ad === "EXIF" || ad === "XMP ") return "meta";
    i += 8 + boy + (boy & 1);
    if (i > b.length + 1) return "bozuk";
    parca++;
  }
  return parca === 0 ? "bozuk" : null;
}

/** JPEG başlığından (SOFn) genişlik/yükseklik; okunamazsa null. */
export function jpegBoyutu(b) {
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i] === 0xff && i < b.length) i++;
    const isaret = b[i++];
    if (isaret === undefined || isaret === 0xd9 || isaret === 0xda) return null;
    if (isaret === 0x01 || (isaret >= 0xd0 && isaret <= 0xd7)) continue;
    if (i + 2 > b.length) return null;
    const uzunluk = (b[i] << 8) | b[i + 1];
    if (uzunluk < 2) return null;
    if (isaret >= 0xc0 && isaret <= 0xcf && isaret !== 0xc4 && isaret !== 0xc8 && isaret !== 0xcc) {
      if (i + 7 > b.length) return null;
      return { h: (b[i + 3] << 8) | b[i + 4], w: (b[i + 5] << 8) | b[i + 6] };
    }
    i += uzunluk;
  }
  return null;
}

/** WebP başlığından (VP8 / VP8L / VP8X) genişlik/yükseklik; okunamazsa null. */
export function webpBoyutu(b) {
  if (b.length < 30) return null;
  const ad = ascii(b, 12, 4);
  const d = 20;
  if (ad === "VP8X") return { w: 1 + (b[d + 4] | (b[d + 5] << 8) | (b[d + 6] << 16)), h: 1 + (b[d + 7] | (b[d + 8] << 8) | (b[d + 9] << 16)) };
  if (ad === "VP8L" && b[d] === 0x2f) {
    const v = (b[d + 1] | (b[d + 2] << 8) | (b[d + 3] << 16) | (b[d + 4] << 24)) >>> 0;
    return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 };
  }
  if (ad === "VP8 " && b[d + 3] === 0x9d && b[d + 4] === 0x01 && b[d + 5] === 0x2a)
    return { w: (b[d + 6] | (b[d + 7] << 8)) & 0x3fff, h: (b[d + 8] | (b[d + 9] << 8)) & 0x3fff };
  return null;
}

/** Başlıktaki piksel boyutu sınırı aşıyorsa true. */
export function boyutAsiyor(b, tur) {
  const o = tur === "jpeg" ? jpegBoyutu(b) : webpBoyutu(b);
  if (!o) return false;
  return o.w < 1 || o.h < 1 || o.w > MAX_FOTO_KENAR || o.h > MAX_FOTO_KENAR || o.w * o.h > MAX_FOTO_PIKSEL;
}

/**
 * Bayt dizisini denetler. Sorun varsa { durum: 400|413, hata } döndürür, yoksa null.
 * beyanTur: istemcinin bildirdiği tür ("jpeg" | "webp"), bilinmiyorsa undefined.
 */
export function fotoSorunu(b, beyanTur) {
  if (b.length > MAX_FOTO_BAYT) return { durum: 413, hata: "Fotoğraf 400 KB sınırını aşıyor." };
  const tur = turTespit(b);
  if (!tur) return { durum: 400, hata: "Fotoğraf yalnızca WebP veya JPEG olabilir." };
  if (beyanTur && tur !== beyanTur) return { durum: 400, hata: "Fotoğraf biçimi beyan edilen türle uyuşmuyor." };
  if (boyutAsiyor(b, tur)) return { durum: 400, hata: `Fotoğraf boyutu en fazla ${MAX_FOTO_KENAR} piksel olabilir.` };
  const meta = tur === "jpeg" ? jpegMetaDurumu(b) : webpMetaDurumu(b);
  if (meta === "meta")
    return { durum: 400, hata: "Fotoğrafta EXIF/konum bilgisi var. Uygulamayı güncelleyip tekrar deneyin." };
  if (meta === "bozuk") return { durum: 400, hata: "Fotoğraf dosyası bozuk." };
  return null;
}

export const uzanti = (tur) => (tur === "jpeg" ? "jpg" : "webp");
