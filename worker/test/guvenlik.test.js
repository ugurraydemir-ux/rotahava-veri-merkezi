// Güvenlik sertleştirmesi: CORS, başlıklar, sınırlar, kota, yönetici kaba kuvvet, piksel sınırı.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, { kokenIzinli, yoneticiMi } from "../src/index.js";
import { fotoSorunu, jpegBoyutu, webpBoyutu } from "../../scripts/lib/gorsel.js";
import { SINIR, MAX_KAYIT } from "../../scripts/lib/sabitler.js";
import { gunDamgasi } from "../src/kimlik.js";
import { CIHAZ, CIHAZ2, ADMIN, iyiGovde, sahteGitHub, ortam, istek } from "./yardimci.js";

const asilFetch = globalThis.fetch;
let gh;
let env;
beforeEach(() => {
  gh = sahteGitHub();
  globalThis.fetch = gh.fetchFn;
  env = ortam({ IZINLI_KOKENLER: "https://uygulama.example" });
});
afterEach(() => {
  globalThis.fetch = asilFetch;
});
const cagir = async (yol, govde, sec) => {
  const y = await worker.fetch(istek(yol, govde, sec), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json().catch(() => null), y };
};

test("güvenlik başlıkları her yanıtta; CORS yalnız izinli kökenlere", async () => {
  for (const r of [await cagir("/v1/saglik"), await cagir("/v1/yok"), await cagir("/v1/koy-kaydi", "{bozuk")]) {
    assert.equal(r.y.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(r.y.headers.get("Referrer-Policy"), "no-referrer");
    assert.match(r.y.headers.get("Strict-Transport-Security"), /max-age=\d+/);
    assert.match(r.y.headers.get("Content-Security-Policy"), /default-src 'none'/);
    assert.equal(r.y.headers.get("X-Frame-Options"), "DENY");
    assert.equal(r.y.headers.get("Access-Control-Allow-Origin"), null);
  }
  const koken = (o) => cagir("/v1/saglik", undefined, { basliklar: { Origin: o } });
  assert.equal((await koken("http://localhost:5000")).y.headers.get("Access-Control-Allow-Origin"), "http://localhost:5000");
  assert.equal((await koken("https://uygulama.example")).y.headers.get("Access-Control-Allow-Origin"), "https://uygulama.example");
  assert.equal((await koken("https://kotu.example")).y.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal((await koken("http://localhost.kotu.example")).y.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(kokenIzinli("null", env), false);
});

test("hata yanıtları genel: yığın izi yok", async () => {
  const r = await cagir("/v1/koy-kaydi", "{bozuk");
  assert.deepEqual(r.veri, { hata: "Geçersiz JSON." });
  assert.equal(r.durum, 400);
  assert.equal((await cagir("/v1/koy-kaydi", { ...iyiGovde(), fazla: 1 })).durum, 400);
});

test("yönetici: sabit süreli karşılaştırma; yanlış anahtar günlük sınırdan sonra 429 (doğru anahtar da)", async () => {
  assert.equal(await yoneticiMi(istek("/x", undefined, { basliklar: { Authorization: `Bearer ${ADMIN}` } }), env), true);
  assert.equal(await yoneticiMi(istek("/x", undefined, { basliklar: { Authorization: ADMIN } }), env), false);
  assert.equal(await yoneticiMi(istek("/x", undefined, { basliklar: { Authorization: `Bearer ${ADMIN}` } }), { ADMIN_TOKEN: "kisa" }), false);
  const yanlis = { basliklar: { Authorization: "Bearer yanlis" } };
  for (let i = 0; i < SINIR.yoneticiHataIpGunluk; i++) assert.equal((await cagir("/v1/yonetim/gizliler", undefined, yanlis)).durum, 401);
  assert.equal((await cagir("/v1/yonetim/gizliler", undefined, yanlis)).durum, 429);
  const dogru = { basliklar: { Authorization: `Bearer ${ADMIN}` } };
  assert.equal((await cagir("/v1/yonetim/gizliler", undefined, dogru)).durum, 429);
  assert.equal((await cagir("/v1/yonetim/gizliler", undefined, { ...dogru, ip: "198.51.100.9" })).durum, 200);
});

test("faydalı: üye başına günlük sınır", async () => {
  const id = (await cagir("/v1/koy-kaydi", iyiGovde())).veri.kayit_id;
  const { uyeKodu } = await import("../src/kimlik.js");
  const kod = await uyeKodu(env.HMAC_SECRET, CIHAZ2);
  env._depolama.m.set(`s:${gunDamgasi()}:fu:${kod}`, SINIR.faydaliUyeGunluk);
  assert.equal((await cagir("/v1/faydali", { kayit_id: id, cihaz_anahtari: CIHAZ2 }, { ip: "198.51.100.3" })).durum, 429);
});

test("toplam günlük kayıt sınırı ve depo kotası", async () => {
  env._depolama.m.set(`s:${gunDamgasi()}:toplam`, SINIR.toplamGunluk);
  env._depolama.m.set("temizlik", gunDamgasi());
  assert.equal((await cagir("/v1/koy-kaydi", iyiGovde())).durum, 429);
  env._depolama.m.delete(`s:${gunDamgasi()}:toplam`);
  for (let i = 0; i < MAX_KAYIT; i++) env._depolama.m.set(`k:dolu${i}`, { id: `dolu${i}`, gizli: true });
  const r = await cagir("/v1/koy-kaydi", iyiGovde(), { ip: "198.51.100.4" });
  assert.equal(r.durum, 507);
  assert.equal(gh.dosyalar ? [...gh.dosyalar("ornek/veri-merkezi").keys()].length : 0, 0, "kota doluyken arşive yazılmaz");
});

test("yazma patlama sınırı (Rate Limiting bağlaması) 429 döndürür; okuma ayrı", async () => {
  let n = 0;
  env.YAZMA_HIZ = { limit: async () => ({ success: ++n <= 1 }) };
  env.OKUMA_HIZ = { limit: async () => ({ success: true }) };
  assert.equal((await cagir("/v1/faydali", { kayit_id: "20200101-00000000", cihaz_anahtari: CIHAZ })).durum, 404);
  const r = await cagir("/v1/faydali", { kayit_id: "20200101-00000000", cihaz_anahtari: CIHAZ });
  assert.equal(r.durum, 429);
  assert.equal(r.y.headers.get("Retry-After"), "60");
  assert.equal((await cagir("/v1/kayitlar")).durum, 200);
  env.YAZMA_HIZ = { limit: async () => { throw new Error("yok"); } };
  assert.equal((await cagir("/v1/faydali", { kayit_id: "20200101-00000000", cihaz_anahtari: CIHAZ })).durum, 404, "hizmet hatası açık kalır");
});

test("DO: yalnız tanımlı işlemler çağrılabilir", async () => {
  const stub = env.DEPO.get(env.DEPO.idFromName("ana"));
  for (const islem of ["constructor", "fetch", "kaldir", "__proto__", "toString"]) {
    const y = await stub.fetch("https://depo/rpc", { method: "POST", body: JSON.stringify({ islem }) });
    assert.equal(y.status, 400, islem);
  }
});

// ---------- piksel sınırı ----------
const jpegSof = (w, h) => Uint8Array.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6, 0xff, 0xd9,
]);
const webpVp8x = (w, h) => {
  const v = [8, 0, 0, 0, (w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16, (h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16];
  const govde = [..."VP8X"].map((c) => c.charCodeAt(0)).concat([10, 0, 0, 0], v, [..."VP8 "].map((c) => c.charCodeAt(0)), [4, 0, 0, 0, 1, 2, 3, 4]);
  return Uint8Array.from([..."RIFF"].map((c) => c.charCodeAt(0)).concat([4 + govde.length, 0, 0, 0], [..."WEBP"].map((c) => c.charCodeAt(0)), govde));
};

test("fotoğraf piksel sınırı: başlıktan okunur, 4096 üstü reddedilir", () => {
  assert.deepEqual(jpegBoyutu(jpegSof(1280, 960)), { w: 1280, h: 960 });
  assert.equal(fotoSorunu(jpegSof(1280, 960), "jpeg"), null);
  assert.equal(fotoSorunu(jpegSof(20000, 20000), "jpeg").durum, 400);
  assert.equal(fotoSorunu(jpegSof(4096, 4097), "jpeg").durum, 400);
  assert.deepEqual(webpBoyutu(webpVp8x(1600, 1200)), { w: 1600, h: 1200 });
  assert.equal(fotoSorunu(webpVp8x(1600, 1200), "webp"), null);
  assert.equal(fotoSorunu(webpVp8x(16000, 100), "webp").durum, 400);
});
