// Fotoğraf denetimi: biçim (sihirli baytlar) ve meta veri (EXIF/XMP/IPTC) kontrolü.
import { MAX_FOTO_BAYT } from "./sabitler.js";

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

/**
 * Bayt dizisini denetler. Sorun varsa { durum: 400|413, hata } döndürür, yoksa null.
 * beyanTur: istemcinin bildirdiği tür ("jpeg" | "webp"), bilinmiyorsa undefined.
 */
export function fotoSorunu(b, beyanTur) {
  if (b.length > MAX_FOTO_BAYT) return { durum: 413, hata: "Fotoğraf 400 KB sınırını aşıyor." };
  const tur = turTespit(b);
  if (!tur) return { durum: 400, hata: "Fotoğraf yalnızca WebP veya JPEG olabilir." };
  if (beyanTur && tur !== beyanTur) return { durum: 400, hata: "Fotoğraf biçimi beyan edilen türle uyuşmuyor." };
  const meta = tur === "jpeg" ? jpegMetaDurumu(b) : webpMetaDurumu(b);
  if (meta === "meta")
    return { durum: 400, hata: "Fotoğrafta EXIF/konum bilgisi var. Uygulamayı güncelleyip tekrar deneyin." };
  if (meta === "bozuk") return { durum: 400, hata: "Fotoğraf dosyası bozuk." };
  return null;
}

export const uzanti = (tur) => (tur === "jpeg" ? "jpg" : "webp");
