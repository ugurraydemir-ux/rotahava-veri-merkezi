// Gelen isteklerin sıkı şema doğrulaması. Hata durumunda IstekHatasi fırlatır.
import { fotoSorunu } from "../../scripts/lib/gorsel.js";
import { temizle, karakterSayisi, icerikSorunu } from "../../scripts/lib/metin.js";
import {
  BOLGE, DIP_DEGERLERI, TUTUCULUK_DEGERLERI, BILDIRIM_NEDENLERI, KAYIT_ID_RE,
  MAX_FOTO, MAX_FOTO_BAYT, MAX_KOY_ADI, MAX_NOT, MAX_ACIKLAMA, MAX_DERINLIK,
} from "../../scripts/lib/sabitler.js";

export class IstekHatasi extends Error {
  constructor(durum, mesaj, basliklar, ekVeri) {
    super(mesaj);
    this.durum = durum;
    this.basliklar = basliklar;
    this.ekVeri = ekVeri;
  }
}

const hata = (mesaj, durum = 400) => {
  throw new IstekHatasi(durum, mesaj);
};

const nesneMi = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const sayiMi = (x) => typeof x === "number" && Number.isFinite(x);

function anahtarlariDenetle(nesne, izinli, ad) {
  if (!nesneMi(nesne)) hata(`${ad} bir JSON nesnesi olmalı.`);
  for (const a of Object.keys(nesne)) if (!izinli.includes(a)) hata(`Bilinmeyen alan: ${ad === "istek" ? "" : ad + "."}${a}`);
}

const yuvarla = (x, basamak) => Math.round(x * 10 ** basamak) / 10 ** basamak;

function metinAlani(deger, ad, enFazla, { cokSatir = false, bos = null } = {}) {
  if (deger === undefined || deger === null) return bos;
  if (typeof deger !== "string") hata(`${ad} metin olmalı.`);
  const t = temizle(deger, { cokSatir });
  if (karakterSayisi(t) > enFazla) hata(`${ad} en fazla ${enFazla} karakter olabilir.`);
  const sorun = icerikSorunu(t);
  if (sorun) hata(`${ad} ${sorun}.`);
  return t === "" ? bos : t;
}

const KOY_ALANLARI = [
  "v", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih",
  "cihaz_anahtari", "fotolar", "riza",
];
const RIZA_ALANLARI = ["surum", "foto_yayin", "yurt_disi"];
const FOTO_ALANLARI = ["b64", "tur", "w", "h"];
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function cihazAnahtariDenetle(x) {
  if (typeof x !== "string" || !/^[0-9a-fA-F]{64}$/.test(x)) hata("cihaz_anahtari geçersiz.");
  return x.toLowerCase();
}

// İmzalı (açık anahtarlı) isteklerde cihaz_anahtari gönderilmez; kimliği işleyici çözer.
const istegeBagliCihaz = (x) => (x === undefined ? null : cihazAnahtariDenetle(x));

/** POST /v1/anahtar-tasi: { cihaz_anahtari } (eski anahtar, bir kez) */
export function tasiDogrula(g) {
  anahtarlariDenetle(g, ["cihaz_anahtari"], "istek");
  return { cihazAnahtari: cihazAnahtariDenetle(g.cihaz_anahtari) };
}

export function base64Coz(s) {
  const ikili = atob(s);
  const b = new Uint8Array(ikili.length);
  for (let i = 0; i < ikili.length; i++) b[i] = ikili.charCodeAt(i);
  return b;
}

/**
 * POST /v1/koy-kaydi gövdesini doğrular.
 * Dönüş: { veri, cihazAnahtari, fotolar: [{ b64, tur, bayt }] }
 * cihazAnahtari yalnızca uye_kodu türetmek için döner; veri içine asla girmez.
 */
export function koyKaydiDogrula(g, simdi = new Date()) {
  anahtarlariDenetle(g, KOY_ALANLARI, "istek");
  if (g.v !== 1) hata("Desteklenmeyen sürüm (v).");

  if (!sayiMi(g.lat) || !sayiMi(g.lon)) hata("lat ve lon sayı olmalı.");
  if (g.lat < BOLGE.latMin || g.lat > BOLGE.latMax || g.lon < BOLGE.lonMin || g.lon > BOLGE.lonMax)
    hata("Konum hizmet bölgesinin dışında.");
  const lat = yuvarla(g.lat, 5);
  const lon = yuvarla(g.lon, 5);

  const koy_adi = metinAlani(g.koy_adi, "Koy adı", MAX_KOY_ADI);

  let derinlik_m = null;
  if (g.derinlik_m !== undefined && g.derinlik_m !== null) {
    if (!sayiMi(g.derinlik_m) || g.derinlik_m < 0 || g.derinlik_m > MAX_DERINLIK)
      hata(`Derinlik 0 ile ${MAX_DERINLIK} metre arasında olmalı.`);
    derinlik_m = yuvarla(g.derinlik_m, 1);
  }

  const hamDip = g.dip === undefined || g.dip === null ? [] : g.dip;
  if (!Array.isArray(hamDip)) hata("dip bir liste olmalı.");
  if (hamDip.length > DIP_DEGERLERI.length) hata("Dip yapısı listesi çok uzun.");
  for (const d of hamDip) if (!DIP_DEGERLERI.includes(d)) hata("Geçersiz dip yapısı değeri.");
  const dip = [...new Set(hamDip)];

  let tutuculuk = null;
  if (g.tutuculuk !== undefined && g.tutuculuk !== null) {
    if (!TUTUCULUK_DEGERLERI.includes(g.tutuculuk)) hata("Geçersiz tutuculuk değeri.");
    tutuculuk = g.tutuculuk;
  }

  const notlar = metinAlani(g.notlar, "Notlar", MAX_NOT, { cokSatir: true, bos: "" });

  if (typeof g.tarih !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(g.tarih)) hata("tarih YYYY-AA biçiminde olmalı.");
  const ileri = new Date(simdi.getTime() + 24 * 3600 * 1000);
  const enGec = `${ileri.getUTCFullYear()}-${String(ileri.getUTCMonth() + 1).padStart(2, "0")}`;
  if (g.tarih < "2000-01" || g.tarih > enGec) hata("tarih geçersiz.");

  const cihazAnahtari = istegeBagliCihaz(g.cihaz_anahtari);

  anahtarlariDenetle(g.riza, RIZA_ALANLARI, "riza");
  const r = g.riza;
  if (typeof r.surum !== "string" || !/^\d{1,3}\.\d{1,3}$/.test(r.surum)) hata("riza.surum geçersiz.");
  if (typeof r.foto_yayin !== "boolean" || typeof r.yurt_disi !== "boolean") hata("Rıza alanları true/false olmalı.");
  if (r.yurt_disi !== true) hata("Verilerin yurt dışındaki sunuculara aktarımına onay vermeden kayıt gönderilemez.");

  const hamFotolar = g.fotolar === undefined || g.fotolar === null ? [] : g.fotolar;
  if (!Array.isArray(hamFotolar)) hata("fotolar bir liste olmalı.");
  if (hamFotolar.length > MAX_FOTO) hata(`En fazla ${MAX_FOTO} fotoğraf gönderilebilir.`);
  if (hamFotolar.length > 0 && r.foto_yayin !== true)
    hata("Fotoğraf yayın onayı verilmeden fotoğraf gönderilemez.");

  const fotolar = hamFotolar.map((f, i) => {
    anahtarlariDenetle(f, FOTO_ALANLARI, `fotolar[${i}]`);
    if (f.tur !== "webp" && f.tur !== "jpeg") hata("Fotoğraf türü webp veya jpeg olmalı.");
    for (const k of ["w", "h"])
      if (!Number.isInteger(f[k]) || f[k] < 1 || f[k] > 8192) hata("Fotoğraf boyutu (w/h) geçersiz.");
    if (typeof f.b64 !== "string" || f.b64.length === 0) hata("Fotoğraf verisi eksik.");
    const dolgu = f.b64.endsWith("==") ? 2 : f.b64.endsWith("=") ? 1 : 0;
    if ((f.b64.length / 4) * 3 - dolgu > MAX_FOTO_BAYT) hata("Fotoğraf 400 KB sınırını aşıyor.", 413);
    if (f.b64.length % 4 !== 0 || !B64_RE.test(f.b64)) hata("Fotoğraf verisi geçerli base64 değil.");
    const bayt = base64Coz(f.b64);
    const sorun = fotoSorunu(bayt, f.tur);
    if (sorun) hata(sorun.hata, sorun.durum);
    return { b64: f.b64, tur: f.tur, bayt };
  });

  if (fotolar.length === 0 && derinlik_m === null && dip.length === 0)
    hata("En az bir fotoğraf, derinlik veya dip yapısı girilmeli.");

  return {
    veri: { lat, lon, koy_adi, derinlik_m, dip, tutuculuk, notlar, tarih: g.tarih, riza_surum: r.surum },
    cihazAnahtari,
    fotolar,
  };
}

/** POST /v1/sil */
export function silDogrula(g) {
  anahtarlariDenetle(g, ["cihaz_anahtari"], "istek");
  return { cihazAnahtari: istegeBagliCihaz(g.cihaz_anahtari) };
}

const kayitIdDenetle = (x) => {
  if (typeof x !== "string" || !KAYIT_ID_RE.test(x)) hata("kayit_id geçersiz.");
  return x;
};

/** POST /v1/bildir (cihaz_anahtari isteğe bağlı) */
export function bildirDogrula(g) {
  anahtarlariDenetle(g, ["kayit_id", "neden", "aciklama", "cihaz_anahtari"], "istek");
  const kayit_id = kayitIdDenetle(g.kayit_id);
  if (!BILDIRIM_NEDENLERI.includes(g.neden)) hata("Geçersiz bildirim nedeni.");
  const aciklama = metinAlani(g.aciklama, "Açıklama", MAX_ACIKLAMA, { cokSatir: true, bos: "" });
  const cihazAnahtari =
    g.cihaz_anahtari === undefined || g.cihaz_anahtari === null ? null : cihazAnahtariDenetle(g.cihaz_anahtari);
  return { kayit_id, neden: g.neden, aciklama, cihazAnahtari };
}

/** POST /v1/kayit-sil ve POST /v1/faydali: { kayit_id, cihaz_anahtari } */
export function kayitVeCihazDogrula(g) {
  anahtarlariDenetle(g, ["kayit_id", "cihaz_anahtari"], "istek");
  return { kayit_id: kayitIdDenetle(g.kayit_id), cihazAnahtari: istegeBagliCihaz(g.cihaz_anahtari) };
}
