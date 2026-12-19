// Kayıt biçimleri (v2): iç kayıt (Worker deposu), depo dosyası (açık arşiv) ve API kaydı.
// Hem Worker hem de scripts/dogrula.mjs ve scripts/indeks.mjs bu dosyayı kullanır.
import { geohash } from "./geohash.js";
import { uzanti } from "./gorsel.js";
import { icerikSorunu, kontrolKarakteriVarMi, karakterSayisi } from "./metin.js";
import {
  BOLGE, DIP_DEGERLERI, TUTUCULUK_DEGERLERI, KAYIT_ID_RE, YASAK_ANAHTAR_RE,
  MAX_FOTO, MAX_KOY_ADI, MAX_NOT, MAX_DERINLIK,
} from "./sabitler.js";

// Açık arşivdeki kayıt dosyası (kayitlar/<geohash5>/<id>.json) alanları. uye_kodu YOK.
export const DOSYA_ALANLARI = [
  "id", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih", "uye", "fotolar",
  "olusturma", "riza_surum",
];
// API (GET /v1/kayitlar) ve Pages index.json kaydı alanları.
export const API_ALANLARI = [
  "id", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih", "uye", "fotolar",
  "faydali", "olusturma",
];

/** Yayınlanan etiket yalnızca ilk 6 haneyi gösterir. */
export const uyeEtiketi = (kod) => `Üye #${String(kod).slice(0, 6)}`;
export const kayitYolu = (id, lat, lon) => `kayitlar/${geohash(lat, lon, 5)}/${id}.json`;
export const fotoYolu = (id, sira, tur) => `foto/${id}-${sira}.${uzanti(tur)}`;
export const hamUrl = (depo, yol) => `https://raw.githubusercontent.com/${depo}/main/${yol}`;

/** Doğrulanmış veriden iç kaydı üretir (yalnızca Worker deposunda; uye_kodu içerir). */
export function icKayitOlustur(veri, { id, uyeKodu, olusturma, fotoTurleri = [], denetlenemedi = false }) {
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
    fotolar: fotoTurleri.map((tur, i) => fotoYolu(id, i + 1, tur)),
    olusturma,
    riza_surum: veri.riza_surum,
    uye_kodu: uyeKodu,
    faydali: 0,
    gizli: false,
    denetlenemedi,
  };
}

/** İç kayıttan açık arşiv dosyası (kişisel/iç alanlar çıkarılır). */
export function dosyaKaydi(k) {
  return {
    id: k.id, lat: k.lat, lon: k.lon, koy_adi: k.koy_adi, derinlik_m: k.derinlik_m, dip: k.dip,
    tutuculuk: k.tutuculuk, notlar: k.notlar, tarih: k.tarih, uye: uyeEtiketi(k.uye_kodu ?? k.uye?.slice(5)),
    fotolar: k.fotolar, olusturma: k.olusturma, riza_surum: k.riza_surum,
  };
}

/** İç kayıt veya dosya kaydından API kaydı (tam fotoğraf adresleriyle). */
export function apiKaydi(k, depo) {
  return {
    id: k.id, lat: k.lat, lon: k.lon, koy_adi: k.koy_adi ?? null, derinlik_m: k.derinlik_m ?? null,
    dip: k.dip ?? [], tutuculuk: k.tutuculuk ?? null, notlar: k.notlar ?? "", tarih: k.tarih,
    uye: k.uye_kodu ? uyeEtiketi(k.uye_kodu) : k.uye,
    fotolar: (k.fotolar || []).map((f) => hamUrl(depo, f)),
    faydali: k.faydali ?? 0, olusturma: k.olusturma,
  };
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

/** Açık arşivdeki bir kayıt dosyasını denetler; hata mesajları listesi döndürür (boşsa geçerli). */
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

  if (k.derinlik_m !== null && (!sayiMi(k.derinlik_m) || k.derinlik_m < 0 || k.derinlik_m > MAX_DERINLIK))
    h.push("derinlik_m geçersiz");

  if (!Array.isArray(k.dip) || new Set(k.dip).size !== k.dip.length || k.dip.some((d) => !DIP_DEGERLERI.includes(d)))
    h.push("dip geçersiz");

  if (k.tutuculuk !== null && !TUTUCULUK_DEGERLERI.includes(k.tutuculuk)) h.push("tutuculuk geçersiz");

  if (typeof k.notlar !== "string" || karakterSayisi(k.notlar) > MAX_NOT) h.push("notlar geçersiz");
  else if (kontrolKarakteriVarMi(k.notlar)) h.push("notlar kontrol karakteri içeriyor");
  else if (icerikSorunu(k.notlar)) h.push(`notlar ${icerikSorunu(k.notlar)}`);

  if (typeof k.tarih !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(k.tarih)) h.push("tarih geçersiz (YYYY-MM)");
  if (typeof k.uye !== "string" || !/^Üye #[0-9a-f]{6}$/.test(k.uye)) h.push("uye geçersiz");
  if (typeof k.olusturma !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(k.olusturma)) h.push("olusturma geçersiz (YYYY-MM-DD)");
  if (typeof k.riza_surum !== "string" || !/^\d{1,3}\.\d{1,3}$/.test(k.riza_surum)) h.push("riza_surum geçersiz");

  if (!Array.isArray(k.fotolar) || k.fotolar.length > MAX_FOTO) h.push("fotolar geçersiz");
  else {
    const kalip = new RegExp(`^foto/${k.id}-[1-${MAX_FOTO}]\\.(webp|jpg)$`);
    for (const f of k.fotolar) if (typeof f !== "string" || !kalip.test(f)) h.push(`foto yolu geçersiz: ${f}`);
    if (new Set(k.fotolar).size !== k.fotolar.length) h.push("fotolar tekrar ediyor");
    if (k.fotolar.length === 0 && k.derinlik_m === null && Array.isArray(k.dip) && k.dip.length === 0)
      h.push("en az bir fotoğraf, derinlik veya dip yapısı olmalı");
  }
  return h;
}
