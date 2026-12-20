import { test } from "node:test";
import assert from "node:assert/strict";
import { koyKaydiDogrula, silDogrula, bildirDogrula, kayitVeCihazDogrula, IstekHatasi } from "../src/dogrulama.js";
import { fotoSorunu } from "../../scripts/lib/gorsel.js";
import { icerikSorunu, temizle } from "../../scripts/lib/metin.js";
import { iyiGovde, b64, jpegTemiz, jpegExif, webpTemiz, webpExif, CIHAZ } from "./yardimci.js";

const reddet = (govde, durum = 400, desen) => {
  assert.throws(
    () => koyKaydiDogrula(govde),
    (e) => e instanceof IstekHatasi && e.durum === durum && (!desen || desen.test(e.message)),
  );
};

test("geçerli gövde kabul edilir ve cihaz anahtarı veriye girmez", () => {
  const s = koyKaydiDogrula(iyiGovde());
  assert.equal(s.veri.lat, 36.12345);
  assert.deepEqual(s.veri.dip, ["kum", "deniz_cayiri"]);
  assert.equal(s.cihazAnahtari, CIHAZ);
  assert.equal(s.fotolar.length, 1);
  assert.ok(!JSON.stringify(s.veri).includes(CIHAZ));
  assert.ok(!("cihaz_anahtari" in s.veri));
});

test("isteğe bağlı alanlar olmadan da geçerli", () => {
  const g = iyiGovde();
  delete g.koy_adi;
  delete g.notlar;
  delete g.fotolar;
  g.tutuculuk = null;
  g.riza.foto_yayin = false;
  const s = koyKaydiDogrula(g);
  assert.equal(s.veri.koy_adi, null);
  assert.equal(s.veri.notlar, "");
  assert.equal(s.veri.tutuculuk, null);
  assert.deepEqual(s.fotolar, []);
});

test("bilinmeyen anahtarlar reddedilir (üst düzey, riza, foto)", () => {
  reddet(iyiGovde({ email: "x" }), 400, /Bilinmeyen alan/);
  reddet(iyiGovde({ riza: { surum: "1.0", foto_yayin: true, yurt_disi: true, ip: "1" } }), 400, /riza\.ip/);
  const g = iyiGovde();
  g.fotolar[0].exif = {};
  reddet(g, 400, /Bilinmeyen alan/);
});

test("konum, derinlik, dip, tarih, sürüm ve cihaz anahtarı denetimi", () => {
  reddet(iyiGovde({ lat: 29.9 }), 400, /bölge/);
  reddet(iyiGovde({ lon: 42.1 }), 400, /bölge/);
  reddet(iyiGovde({ lat: "36.1" }));
  reddet(iyiGovde({ derinlik_m: -1 }));
  reddet(iyiGovde({ derinlik_m: 100.5 }));
  reddet(iyiGovde({ dip: "kum" }));
  reddet(iyiGovde({ fotolar: [], dip: [], derinlik_m: null }));
  reddet(iyiGovde({ dip: ["kum", "lav"] }));
  reddet(iyiGovde({ tutuculuk: "cok_iyi" }));
  reddet(iyiGovde({ tarih: "2026-13" }));
  reddet(iyiGovde({ tarih: "2099-01" }));
  reddet(iyiGovde({ v: 2 }));
  reddet(iyiGovde({ cihaz_anahtari: "abc" }));
  reddet(iyiGovde({ cihaz_anahtari: "z".repeat(64) }));
});

test("rıza: yurt dışı aktarım şart, foto_yayin olmadan foto yok", () => {
  reddet(iyiGovde({ riza: { surum: "1.0", foto_yayin: true, yurt_disi: false } }), 400, /yurt dışı/);
  reddet(iyiGovde({ riza: { surum: "1.0", foto_yayin: false, yurt_disi: true } }), 400, /yayın onayı/);
  reddet(iyiGovde({ riza: { surum: "1.0", foto_yayin: true } }));
});

test("fotoğraf sayısı ve boyut sınırları", () => {
  const f = { b64: b64(webpTemiz()), tur: "webp", w: 10, h: 10 };
  reddet(iyiGovde({ fotolar: [f, f, f, f] }), 400, /En fazla 3/);
  const buyuk = new Uint8Array(400 * 1024 + 1);
  buyuk.set(jpegTemiz());
  reddet(iyiGovde({ fotolar: [{ b64: b64(buyuk), tur: "jpeg", w: 10, h: 10 }] }), 413);
  reddet(iyiGovde({ fotolar: [{ ...f, w: 0 }] }));
  reddet(iyiGovde({ fotolar: [{ ...f, b64: "@@@@" }] }), 400, /base64/);
});

test("sihirli baytlar: tür uyuşmazlığı ve bilinmeyen biçim", () => {
  reddet(iyiGovde({ fotolar: [{ b64: b64(jpegTemiz()), tur: "webp", w: 1, h: 1 }] }), 400, /uyuşmuyor/);
  reddet(iyiGovde({ fotolar: [{ b64: b64(Buffer.from("GIF89a-----")), tur: "jpeg", w: 1, h: 1 }] }), 400, /WebP veya JPEG/);
  const s = koyKaydiDogrula(iyiGovde({ fotolar: [{ b64: b64(jpegTemiz()), tur: "jpeg", w: 1, h: 1 }] }));
  assert.equal(s.fotolar[0].tur, "jpeg");
});

test("EXIF içeren JPEG ve WebP reddedilir", () => {
  reddet(iyiGovde({ fotolar: [{ b64: b64(jpegExif()), tur: "jpeg", w: 1, h: 1 }] }), 400, /EXIF/);
  reddet(iyiGovde({ fotolar: [{ b64: b64(webpExif()), tur: "webp", w: 1, h: 1 }] }), 400, /EXIF/);
  assert.equal(fotoSorunu(jpegTemiz(), "jpeg"), null);
  assert.equal(fotoSorunu(webpTemiz(), "webp"), null);
  assert.equal(fotoSorunu(jpegExif()).durum, 400);
});

test("notlarda e-posta, telefon, bağlantı ve küfür reddedilir", () => {
  for (const n of [
    "bana yaz ali.veli@ornek.com",
    "ali (at) ornek.com",
    "Arayın 0532 123 45 67",
    "+90 532 123 4567",
    "tel: 05321234567",
    "(0252) 316 12 34",
    "bkz https://ornek.org/koy",
    "www.koyrehberi.net",
    "instagram.com/kaptan",
    "siktir git",
  ]) {
    reddet(iyiGovde({ notlar: n }), 400);
  }
  reddet(iyiGovde({ koy_adi: "Koy 0532 123 45 67" }), 400, /telefon/);
});

test("koordinat, derinlik ve olağan metin telefon sanılmaz", () => {
  for (const n of [
    "36.12345, 27.12345 noktasında 7.5 m",
    "36°58.123' K 027°15.456' D",
    "2024 yazında 5-7 m kum, 10 m'de çayır",
    "Teknenin yanına, damına; tam inanılmaz bir koy",
    "Got a nice pic of the bay",
  ]) {
    assert.equal(icerikSorunu(n), null, n);
  }
});

test("kontrol karakterleri temizlenir, uzunluk sınırları uygulanır", () => {
  const s = koyKaydiDogrula(iyiGovde({ koy_adi: "Kargı\u0000‮ Koyu\n", notlar: "a\u0007b\r\nc" }));
  assert.equal(s.veri.koy_adi, "Kargı Koyu");
  assert.equal(s.veri.notlar, "ab\nc");
  assert.equal(temizle("  x \t y  "), "x y");
  reddet(iyiGovde({ koy_adi: "k".repeat(61) }), 400, /60/);
  reddet(iyiGovde({ notlar: "n".repeat(501) }), 400, /500/);
  koyKaydiDogrula(iyiGovde({ notlar: "ç".repeat(500) }));
});

test("sil ve bildir gövdeleri", () => {
  assert.equal(silDogrula({ cihaz_anahtari: CIHAZ.toUpperCase() }).cihazAnahtari, CIHAZ);
  assert.throws(() => silDogrula({ cihaz_anahtari: CIHAZ, x: 1 }), IstekHatasi);
  const b = bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "kisisel_veri", aciklama: "Fotoğrafta tekne adı okunuyor" });
  assert.equal(b.neden, "kisisel_veri");
  assert.equal(b.cihazAnahtari, null);
  assert.equal(bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "diger", cihaz_anahtari: CIHAZ }).cihazAnahtari, CIHAZ);
  assert.throws(() => bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "diger", cihaz_anahtari: "kisa" }), IstekHatasi);
  assert.equal(kayitVeCihazDogrula({ kayit_id: "20261219-0a1b2c3d", cihaz_anahtari: CIHAZ }).kayit_id, "20261219-0a1b2c3d");
  assert.equal(kayitVeCihazDogrula({ kayit_id: "20261219-0a1b2c3d" }).cihazAnahtari, null, "imzalı istekte anahtar yok; kimliği işleyici ister");
  assert.throws(() => kayitVeCihazDogrula({ kayit_id: "../x", cihaz_anahtari: CIHAZ }), IstekHatasi);
  assert.throws(() => bildirDogrula({ kayit_id: "x", neden: "yanlis" }), IstekHatasi);
  assert.throws(() => bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "baska" }), IstekHatasi);
  assert.throws(() => bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "diger", aciklama: "a".repeat(301) }), IstekHatasi);
  assert.throws(() => bildirDogrula({ kayit_id: "20261219-0a1b2c3d", neden: "diger", aciklama: "ara 0532 123 45 67" }), IstekHatasi);
});
