// İmzalı yazma istekleri ve dakikalık kayan pencere sınırı.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { imzala, imzaMetni, govdeOzeti, b64url } from "../src/imza.js";
import { SINIR } from "../../scripts/lib/sabitler.js";
import { CIHAZ, iyiGovde, sahteGitHub, ortam, istek } from "./yardimci.js";

const asilFetch = globalThis.fetch;
let env;
beforeEach(() => {
  globalThis.fetch = sahteGitHub().fetchFn;
  env = ortam();
});
afterEach(() => {
  globalThis.fetch = asilFetch;
});

const rastgeleNonce = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
async function imzaliIstek(yol, govde, { anahtar = CIHAZ, zaman = Date.now(), nonce = rastgeleNonce(), bozGovde, ip } = {}) {
  const metin = JSON.stringify(govde);
  const ozet = await govdeOzeti(new TextEncoder().encode(metin));
  const imza = await imzala(anahtar, imzaMetni("POST", yol, String(zaman), nonce, ozet));
  return worker.fetch(istek(yol, bozGovde ?? metin, {
    ip, basliklar: { "X-RH-Zaman": String(zaman), "X-RH-Nonce": nonce, "X-RH-Imza": imza },
  }), env, { waitUntil() {} });
}
const govde = { kayit_id: "20200101-00000000", cihaz_anahtari: CIHAZ };

test("günlük kip (IMZA_ZORUNLU yok): imzasız da geçer, durum başlıkta", async () => {
  const y = await worker.fetch(istek("/v1/faydali", govde), env, {});
  assert.equal(y.status, 404);
  assert.equal(y.headers.get("X-RH-Imza-Durum"), "yok");
  const y2 = await imzaliIstek("/v1/faydali", govde);
  assert.equal(y2.status, 404);
  assert.equal(y2.headers.get("X-RH-Imza-Durum"), "gecerli");
  const y3 = await imzaliIstek("/v1/faydali", govde, { bozGovde: JSON.stringify({ ...govde, kayit_id: "20200101-00000001" }) });
  assert.equal(y3.status, 404, "günlük kipte reddetmez");
  assert.equal(y3.headers.get("X-RH-Imza-Durum"), "gecersiz:imza_hatali");
});

test("zorunlu kip: imzasız 401, geçerli imza geçer, tekrar/zaman/değişmiş gövde 401", async () => {
  env.IMZA_ZORUNLU = "true";
  const imzasiz = await worker.fetch(istek("/v1/faydali", govde), env, {});
  assert.equal(imzasiz.status, 401);
  assert.equal((await imzasiz.json()).kod, "imza_gerekli");
  assert.equal((await imzaliIstek("/v1/faydali", govde)).status, 404, "geçerli imza işleyiciye ulaşır");
  const nonce = rastgeleNonce();
  assert.equal((await imzaliIstek("/v1/faydali", govde, { nonce })).status, 404);
  const tekrar = await imzaliIstek("/v1/faydali", govde, { nonce });
  assert.equal(tekrar.status, 401);
  assert.equal((await tekrar.json()).neden, "nonce_tekrar");
  const eski = await imzaliIstek("/v1/faydali", govde, { zaman: Date.now() - 6 * 60 * 1000 });
  assert.equal((await eski.json()).neden, "zaman_disi");
  const degisik = await imzaliIstek("/v1/faydali", govde, { bozGovde: JSON.stringify({ ...govde, kayit_id: "20200101-00000001" }) });
  assert.equal((await degisik.json()).neden, "imza_hatali");
  const baskaAnahtar = await imzaliIstek("/v1/faydali", govde, { anahtar: "d".repeat(64) });
  assert.equal((await baskaAnahtar.json()).neden, "imza_hatali");
  // Gerçek yazma imzalı olarak çalışır
  const r = await imzaliIstek("/v1/koy-kaydi", iyiGovde(), { ip: "198.51.100.20" });
  assert.equal(r.status, 201);
  // Cihaz anahtarı olmayan anonim bildirim imzasız da kabul edilir
  assert.equal((await worker.fetch(istek("/v1/bildir", { kayit_id: "20200101-00000000", neden: "diger" }), env, {})).status, 404);
  // Okumalar imza istemez
  assert.equal((await worker.fetch(istek("/v1/kayitlar"), env, {})).status, 200);
});

test("dakikalık kayan pencere: okuma sınırı aşılınca 429, başka IP etkilenmez", async () => {
  const kodlar = [];
  for (let i = 0; i < SINIR.dakikaOkuma + 5; i++) kodlar.push((await worker.fetch(istek("/v1/kayitlar"), env, {})).status);
  assert.equal(kodlar.filter((k) => k === 200).length, SINIR.dakikaOkuma);
  assert.equal(kodlar.at(-1), 429);
  assert.equal((await worker.fetch(istek("/v1/kayitlar", undefined, { ip: "198.51.100.30" }), env, {})).status, 200);
});
