// Depo betikleri (scripts/dogrula.mjs, scripts/indeks.mjs) testleri.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { dogrula } from "../../scripts/dogrula.mjs";
import { indeksOlustur } from "../../scripts/indeks.mjs";
import { icKayitOlustur, dosyaKaydi, kayitYolu } from "../../scripts/lib/kayit.js";
import { webpTemiz, webpExif } from "./yardimci.js";

const ID = "20261219-0a1b2c3d";

async function depoKur({ kayitDegistir, foto = webpTemiz() } = {}) {
  const kok = await mkdtemp(path.join(tmpdir(), "veri-merkezi-"));
  await mkdir(path.join(kok, "kayitlar"), { recursive: true });
  await mkdir(path.join(kok, "foto"), { recursive: true });
  await writeFile(path.join(kok, "kayitlar/.gitkeep"), "");
  await writeFile(path.join(kok, "foto/.gitkeep"), "");
  if (kayitDegistir !== null) {
    const k = dosyaKaydi(icKayitOlustur(
      { lat: 36.12345, lon: 27.12345, koy_adi: "Kargı", derinlik_m: 7.5, dip: ["kum"], tutuculuk: "iyi",
        notlar: "Sakin", tarih: "2026-07", riza_surum: "1.0" },
      { id: ID, uyeKodu: "a1b2c3d4e5f60718", olusturma: "2026-12-19", fotoTurleri: ["webp"] },
    ));
    kayitDegistir?.(k);
    const yol = kayitYolu(ID, 36.12345, 27.12345);
    await mkdir(path.dirname(path.join(kok, yol)), { recursive: true });
    await writeFile(path.join(kok, yol), JSON.stringify(k, null, 2));
    await writeFile(path.join(kok, `foto/${ID}-1.webp`), foto);
  }
  return kok;
}

test("boş depo: index.json = {surum:2, kayitlar:[]}", async () => {
  const kok = await depoKur({ kayitDegistir: null });
  const s = await dogrula(kok);
  assert.deepEqual(s.hatalar, []);
  await indeksOlustur(kok, path.join(kok, "dist"));
  const i = JSON.parse(await readFile(path.join(kok, "dist/index.json"), "utf8"));
  assert.equal(i.surum, 2);
  assert.deepEqual(i.kayitlar, []);
  assert.ok(!Number.isNaN(Date.parse(i.olusturma)));
  await rm(kok, { recursive: true });
});

test("geçerli kayıt yayın biçimine çevrilir; iç alanlar yayınlanmaz", async () => {
  const kok = await depoKur();
  assert.deepEqual((await dogrula(kok)).hatalar, []);
  await indeksOlustur(kok, path.join(kok, "dist"), "ornek/veri-merkezi");
  const i = JSON.parse(await readFile(path.join(kok, "dist/index.json"), "utf8"));
  assert.deepEqual(Object.keys(i.kayitlar[0]), [
    "id", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih", "uye", "fotolar",
    "faydali", "olusturma",
  ]);
  assert.equal(i.kayitlar[0].uye, "Üye #a1b2c3");
  // 16 haneli kod ve iç alanlar yayın dosyasında yok
  const ham = await readFile(path.join(kok, "dist/index.json"), "utf8");
  assert.ok(!ham.includes("a1b2c3d4e5f60718"));
  assert.ok(!ham.includes('"uye_kodu"') && !ham.includes('"riza_surum"'));
  assert.deepEqual(i.kayitlar[0].fotolar, [`https://raw.githubusercontent.com/ornek/veri-merkezi/main/foto/${ID}-1.webp`]);
  await readFile(path.join(kok, `dist/foto/${ID}-1.webp`));
  await rm(kok, { recursive: true });
});

test("yasak anahtar (cihaz_anahtari / ip / email) içeren kayıt reddedilir", async () => {
  for (const anahtar of ["cihaz_anahtari", "ip", "email"]) {
    const kok = await depoKur({ kayitDegistir: (k) => (k[anahtar] = "x") });
    const s = await dogrula(kok);
    assert.ok(s.hatalar.some((h) => h.includes(`yasak anahtar: ${anahtar}`)), anahtar);
    await assert.rejects(indeksOlustur(kok, path.join(kok, "dist")));
    await rm(kok, { recursive: true });
  }
});

test("EXIF içeren fotoğraf ve notta telefon reddedilir", async () => {
  let kok = await depoKur({ foto: webpExif() });
  let s = await dogrula(kok);
  assert.ok(s.hatalar.some((h) => /EXIF/.test(h)));
  await rm(kok, { recursive: true });

  kok = await depoKur({ kayitDegistir: (k) => (k.notlar = "Ara 0532 123 45 67") });
  s = await dogrula(kok);
  assert.ok(s.hatalar.some((h) => /telefon/.test(h)));
  await rm(kok, { recursive: true });
});

test("yanlış klasördeki kayıt ve 400 KB üstü fotoğraf reddedilir", async () => {
  const buyuk = new Uint8Array(400 * 1024 + 10);
  buyuk.set(webpTemiz());
  const kok = await depoKur({ foto: buyuk, kayitDegistir: (k) => (k.lat = 40.5) });
  const s = await dogrula(kok);
  assert.ok(s.hatalar.some((h) => /dosya yolu/.test(h)));
  assert.ok(s.hatalar.some((h) => /400 KB/.test(h)));
  await rm(kok, { recursive: true });
});

test("kayıt dosyasında uye_kodu (16 hane) bulunamaz; derinlik/dip isteğe bağlı", async () => {
  let kok = await depoKur({ kayitDegistir: (k) => (k.uye_kodu = "a1b2c3d4e5f60718") });
  let s = await dogrula(kok);
  assert.ok(s.hatalar.some((h) => /bilinmeyen alan: uye_kodu/.test(h)));
  await rm(kok, { recursive: true });

  kok = await depoKur({ kayitDegistir: (k) => ((k.derinlik_m = null), (k.dip = [])) });
  assert.deepEqual((await dogrula(kok)).hatalar, []);
  await rm(kok, { recursive: true });

  kok = await depoKur({ kayitDegistir: (k) => ((k.derinlik_m = null), (k.dip = []), (k.fotolar = [])) });
  s = await dogrula(kok);
  assert.ok(s.hatalar.some((h) => /en az bir/.test(h)));
  await rm(kok, { recursive: true });
});
