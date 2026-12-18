// Depodaki kayıt dosyasının biçimi: oluşturma, yayın biçimine çevirme ve doğrulama.
// Hem Worker hem de scripts/dogrula.mjs ve scripts/indeks.mjs bu dosyayı kullanır.
import { geohash } from "./geohash.js";
import { uzanti } from "./gorsel.js";
import { icerikSorunu, kontrolKarakteriVarMi, karakterSayisi } from "./metin.js";
import {
  BOLGE, DIP_DEGERLERI, TUTUCULUK_DEGERLERI, KAYIT_ID_RE, UYE_KODU_RE, YASAK_ANAHTAR_RE,
  MAX_FOTO, MAX_KOY_ADI, MAX_NOT, MAX_DERINLIK,
} from "./sabitler.js";

// Yayınlanan (index.json) alanlar, sırasıyla.
export const YAYIN_ALANLARI = [
  "id", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih", "uye", "fotolar",
];
// Depodaki dosyada ek olarak bulunan alanlar (yayınlanmaz).
export const EK_ALANLAR = ["uye_kodu", "olusturma", "riza_surum"];
export const DOSYA_ALANLARI = [...YAYIN_ALANLARI, ...EK_ALANLAR];

/** Yayınlanan etiket yalnızca ilk 6 haneyi gösterir. */
export const uyeEtiketi = (kod) => `Üye #${String(kod).slice(0, 6)}`;
export const kayitYolu = (id, lat, lon) => `kayitlar/${geohash(lat, lon, 5)}/${id}.json`;
export const fotoYolu = (id, sira, tur) => `foto/${id}-${sira}.${uzanti(tur)}`;

/** Doğrulanmış veriden depoya yazılacak kayıt nesnesini üretir. */
export function kayitDosyasiOlustur(veri, { id, uyeKodu, olusturma, fotoTurleri = [] }) {
  return {
    id,
    lat: veri.lat,
    lon: veri.lon,
    koy_adi: veri.koy_adi,
    derinlik_m: veri.derinlik_m,
    dip: veri.dip,
    tutuculuk: veri.tutuculuk,
    notlar: veri.notlar,
    tarih: veri.tarih,
    uye: uyeEtiketi(uyeKodu),
    fotolar: fotoTurleri.map((tur, i) => fotoYolu(id, i + 1, tur)),
    uye_kodu: uyeKodu,
    olusturma,
    riza_surum: veri.riza_surum,
  };
}

/** Depo kaydını index.json biçimine çevirir (uye_kodu, olusturma, riza_surum çıkarılır). */
export function yayinKaydi(k) {
  const y = {};
  for (const a of YAYIN_ALANLARI) y[a] = k[a];
  return y;
}

/** Nesnede (iç içe dahil) yasak anahtar adlarını bulur. */
export function yasakAnahtarlar(nesne, yol = "") {
  const bulunan = [];
  if (Array.isArray(nesne)) {
    nesne.forEach((v, i) => bulunan.push(...yasakAnahtarlar(v, `${yol}[${i}]`)));
  } else if (nesne && typeof nesne === "object") {
    for (const [a, v] of Object.entries(nesne)) {
      if (YASAK_ANAHTAR_RE.test(a)) bulunan.push(yol ? `${yol}.${a}` : a);
      bulunan.push(...yasakAnahtarlar(v, yol ? `${yol}.${a}` : a));
    }
  }
  return bulunan;
}

const sayiMi = (x) => typeof x === "number" && Number.isFinite(x);

/** Depodaki bir kayıt dosyasını denetler; hata mesajları listesi döndürür (boşsa geçerli). */
export function kayitDosyasiDogrula(k) {
  const h = [];
  if (!k || typeof k !== "object" || Array.isArray(k)) return ["kayıt bir JSON nesnesi değil"];

  for (const y of yasakAnahtarlar(k)) h.push(`yasak anahtar: ${y}`);
  for (const a of Object.keys(k)) if (!DOSYA_ALANLARI.includes(a)) h.push(`bilinmeyen alan: ${a}`);
  for (const a of DOSYA_ALANLARI) if (!(a in k)) h.push(`eksik alan: ${a}`);

  if (typeof k.id !== "string" || !KAYIT_ID_RE.test(k.id)) h.push("id biçimi geçersiz");
  if (!sayiMi(k.lat) || k.lat < BOLGE.latMin || k.lat > BOLGE.latMax) h.push("lat geçersiz");
  if (!sayiMi(k.lon) || k.lon < BOLGE.lonMin || k.lon > BOLGE.lonMax) h.push("lon geçersiz");

  if (k.koy_adi !== null) {
    if (typeof k.koy_adi !== "string" || !k.koy_adi || karakterSayisi(k.koy_adi) > MAX_KOY_ADI)
      h.push("koy_adi geçersiz");
    else if (kontrolKarakteriVarMi(k.koy_adi) || /\n/.test(k.koy_adi)) h.push("koy_adi kontrol karakteri içeriyor");
    else if (icerikSorunu(k.koy_adi)) h.push(`koy_adi ${icerikSorunu(k.koy_adi)}`);
  }

  if (!sayiMi(k.derinlik_m) || k.derinlik_m < 0 || k.derinlik_m > MAX_DERINLIK) h.push("derinlik_m geçersiz");

  if (!Array.isArray(k.dip) || k.dip.length < 1 || new Set(k.dip).size !== k.dip.length ||
      k.dip.some((d) => !DIP_DEGERLERI.includes(d)))
    h.push("dip geçersiz");

  if (k.tutuculuk !== null && !TUTUCULUK_DEGERLERI.includes(k.tutuculuk)) h.push("tutuculuk geçersiz");

  if (typeof k.notlar !== "string" || karakterSayisi(k.notlar) > MAX_NOT) h.push("notlar geçersiz");
  else if (kontrolKarakteriVarMi(k.notlar)) h.push("notlar kontrol karakteri içeriyor");
  else if (icerikSorunu(k.notlar)) h.push(`notlar ${icerikSorunu(k.notlar)}`);

  if (typeof k.tarih !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(k.tarih)) h.push("tarih geçersiz (YYYY-MM)");
  if (typeof k.uye_kodu !== "string" || !UYE_KODU_RE.test(k.uye_kodu)) h.push("uye_kodu geçersiz");
  else if (k.uye !== uyeEtiketi(k.uye_kodu)) h.push("uye alanı uye_kodu ile uyuşmuyor");
  if (typeof k.olusturma !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(k.olusturma)) h.push("olusturma geçersiz (YYYY-MM-DD)");
  if (typeof k.riza_surum !== "string" || !/^\d{1,3}\.\d{1,3}$/.test(k.riza_surum)) h.push("riza_surum geçersiz");

  if (!Array.isArray(k.fotolar) || k.fotolar.length > MAX_FOTO) h.push("fotolar geçersiz");
  else {
    const kalip = new RegExp(`^foto/${k.id}-[1-${MAX_FOTO}]\\.(webp|jpg)$`);
    for (const f of k.fotolar) if (typeof f !== "string" || !kalip.test(f)) h.push(`foto yolu geçersiz: ${f}`);
    if (new Set(k.fotolar).size !== k.fotolar.length) h.push("fotolar tekrar ediyor");
  }
  return h;
}
