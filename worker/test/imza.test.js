// İmzalı yazma istekleri (açık anahtar modeli), anahtar taşıma ve dakikalık kayan pencere sınırı.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { imzala, imzaMetni, govdeOzeti, b64url, acikAnahtar } from "../src/imza.js";
import { SINIR } from "../../scripts/lib/sabitler.js";
import { CIHAZ, CIHAZ2, iyiGovde, sahteGitHub, ortam, istek } from "./yardimci.js";

const asilFetch = globalThis.fetch;
let env;
beforeEach(() => {
  globalThis.fetch = sahteGitHub().fetchFn;
  env = ortam();
});
afterEach(() => {
  globalThis.fetch = asilFetch;
});

const YENI = "1".repeat(64); // telefonda kalan imza tohumu (testte)
const rastgeleNonce = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
async function imzali(yol, govde, { tohum = YENI, acik, zaman = Date.now(), nonce = rastgeleNonce(), gonderilen, ip } = {}) {
  const metin = JSON.stringify(govde);
  const ozet = await govdeOzeti(new TextEncoder().encode(metin));
  const imza = await imzala(tohum, imzaMetni("POST", yol, String(zaman), nonce, ozet));
  const y = await worker.fetch(istek(yol, gonderilen ?? metin, {
    ip, basliklar: { "X-RH-Zaman": String(zaman), "X-RH-Nonce": nonce, "X-RH-Imza": imza, "X-RH-Acik": acik ?? (await acikAnahtar(tohum)) },
  }), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json().catch(() => null), imza: y.headers.get("X-RH-Imza-Durum") };
}
const duz = async (yol, govde, sec) => {
  const y = await worker.fetch(istek(yol, govde, sec), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json().catch(() => null), imza: y.headers.get("X-RH-Imza-Durum") };
};
const kimlikli = { kayit_id: "20200101-00000000" };

test("açık anahtarlı imza: gövdede cihaz_anahtari yok; kayıt, faydalı, silme çalışır", async () => {
  const r = await imzali("/v1/koy-kaydi", (() => { const g = iyiGovde(); delete g.cihaz_anahtari; return g; })());
  assert.equal(r.durum, 201);
  assert.equal(r.imza, "gecerli");
  const id = r.veri.kayit_id;
  assert.deepEqual((await imzali("/v1/faydali", { kayit_id: id })).veri, { faydali: 1, benim: true });
  assert.equal((await imzali("/v1/kayit-sil", { kayit_id: id }, { tohum: "2".repeat(64) })).durum, 403, "başka anahtar silemez");
  assert.equal((await imzali("/v1/kayit-sil", { kayit_id: id })).durum, 200);
});

test("imza hataları her kipte 401; imzalı istekte cihaz_anahtari 400; imzasız ve anahtarsız 400", async () => {
  const nonce = rastgeleNonce();
  assert.equal((await imzali("/v1/faydali", kimlikli, { nonce })).durum, 404);
  const tekrar = await imzali("/v1/faydali", kimlikli, { nonce });
  assert.deepEqual([tekrar.durum, tekrar.veri.neden], [401, "nonce_tekrar"]);
  assert.equal((await imzali("/v1/faydali", kimlikli, { zaman: Date.now() - 6 * 60000 })).veri.neden, "zaman_disi");
  assert.equal((await imzali("/v1/faydali", kimlikli, { gonderilen: JSON.stringify({ kayit_id: "20200101-00000001" }) })).veri.neden, "imza_hatali");
  assert.equal((await imzali("/v1/faydali", kimlikli, { acik: await acikAnahtar("3".repeat(64)) })).veri.neden, "imza_hatali", "başkasının açık anahtarı");
  assert.equal((await imzali("/v1/faydali", { ...kimlikli, cihaz_anahtari: CIHAZ })).durum, 400);
  assert.equal((await duz("/v1/faydali", kimlikli)).durum, 400);
});

test("günlük kip: eski APK (gövdede cihaz_anahtari, imzasız) çalışır; zorunlu kipte 401", async () => {
  const eski = await duz("/v1/faydali", { ...kimlikli, cihaz_anahtari: CIHAZ });
  assert.deepEqual([eski.durum, eski.imza], [404, "yok"]);
  env.IMZA_ZORUNLU = "true";
  const r = await duz("/v1/faydali", { ...kimlikli, cihaz_anahtari: CIHAZ });
  assert.deepEqual([r.durum, r.veri.kod], [401, "imza_gerekli"]);
  assert.equal((await imzali("/v1/faydali", kimlikli)).durum, 404, "imzalı istek geçer");
  assert.equal((await duz("/v1/bildir", { kayit_id: "20200101-00000000", neden: "diger" })).durum, 404, "anonim bildirim");
  assert.equal((await duz("/v1/kayitlar")).durum, 200, "okumalar imza istemez");
});

test("anahtar taşıma: eski kayıtlar ve oylar yeni anahtara geçer, eski anahtar artık reddedilir", async () => {
  const id = (await duz("/v1/koy-kaydi", iyiGovde())).veri.kayit_id; // eski APK, CIHAZ
  const id2 = (await duz("/v1/koy-kaydi", iyiGovde({ cihaz_anahtari: CIHAZ2 }), { ip: "198.51.100.40" })).veri.kayit_id;
  await duz("/v1/faydali", { kayit_id: id2, cihaz_anahtari: CIHAZ });
  assert.equal((await duz("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ })).durum, 401, "imzasız taşıma yok");
  const t = await imzali("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ });
  assert.deepEqual([t.durum, t.veri], [200, { durum: "tasindi", adet: 1 }]);
  assert.deepEqual((await imzali("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ })).veri, { durum: "tasindi", adet: 0 }, "tekrarı zararsız");
  assert.equal((await imzali("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ }, { tohum: "4".repeat(64) })).durum, 409, "başka anahtara ikinci taşıma yok");
  const red = await duz("/v1/faydali", { kayit_id: id2, cihaz_anahtari: CIHAZ });
  assert.deepEqual([red.durum, red.veri.kod], [401, "anahtar_tasindi"]);
  assert.deepEqual((await imzali("/v1/faydali", { kayit_id: id2 })).veri, { faydali: 0, benim: false }, "oy yeni anahtara taşındı");
  assert.equal((await imzali("/v1/kayit-sil", { kayit_id: id })).durum, 200, "eski kayıt yeni anahtarla silinir");
  assert.equal((await imzali("/v1/anahtar-tasi", { cihaz_anahtari: "kisa" })).durum, 400);
  assert.equal((await imzali("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ, x: 1 })).durum, 400);
});

test("dakikalık kayan pencere: okuma sınırı aşılınca 429, başka IP etkilenmez", async () => {
  const kodlar = [];
  for (let i = 0; i < SINIR.dakikaOkuma + 5; i++) kodlar.push((await duz("/v1/kayitlar")).durum);
  assert.equal(kodlar.filter((k) => k === 200).length, SINIR.dakikaOkuma);
  assert.equal(kodlar.at(-1), 429);
  assert.equal((await duz("/v1/kayitlar", undefined, { ip: "198.51.100.30" })).durum, 200);
});

test("imza istatistiği: yalnız yönetici; sayaçlar ve taşıma sayısı", async () => {
  await imzali("/v1/faydali", kimlikli);
  await duz("/v1/faydali", { ...kimlikli, cihaz_anahtari: CIHAZ });
  await imzali("/v1/anahtar-tasi", { cihaz_anahtari: CIHAZ2 });
  assert.equal((await duz("/v1/yonetim/imza-durumu")).durum, 401);
  const y = await worker.fetch(istek("/v1/yonetim/imza-durumu", undefined, { basliklar: { Authorization: `Bearer ${env.ADMIN_TOKEN}` } }), env, {});
  const v = await y.json();
  assert.equal(v.tasima, 1);
  const s = Object.entries(v.sayaclar).map(([k, n]) => `${k.slice(11)}=${n}`).sort();
  assert.deepEqual(s, ["gecerli|/v1/anahtar-tasi=1", "gecerli|/v1/faydali=1", "tasima_ok=1", "yok|/v1/faydali=1"]);
  assert.ok(!JSON.stringify(v).includes(CIHAZ2));
});
