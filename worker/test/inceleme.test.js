// Mağaza inceleme kodu (POST /v1/inceleme).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { INCELEME_GUN } from "../src/index.js";
import { SINIR } from "../../scripts/lib/sabitler.js";
import { ortam, istek } from "./yardimci.js";

const KOD = "TEST-INCELEME-KODU-1234";
let env;
beforeEach(() => {
  env = ortam({ INCELEME_KODU: KOD });
});
const cagir = async (govde, sec) => {
  const y = await worker.fetch(istek("/v1/inceleme", govde, sec), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json() };
};

test("doğru kod Premium'u 30 gün açar; boşluk sorun olmaz", async () => {
  for (const kod of [KOD, `  ${KOD} `]) {
    const r = await cagir({ kod });
    assert.equal(r.durum, 200);
    assert.equal(r.veri.gecerli, true);
    assert.equal(r.veri.katman, "premium");
    const gun = (Date.parse(r.veri.bitis) - Date.now()) / 864e5;
    assert.ok(gun > INCELEME_GUN - 0.01 && gun <= INCELEME_GUN);
  }
});

test("yanlış, boş, uzun ve metin olmayan kod reddedilir; yanıt kodu sızdırmaz", async () => {
  assert.equal((await cagir({ kod: "yanlis" })).durum, 403);
  assert.equal((await cagir({ kod: KOD.slice(0, -1) })).durum, 403);
  assert.equal((await cagir({ kod: "" })).durum, 400);
  assert.equal((await cagir({ kod: "x".repeat(65) })).durum, 400);
  assert.equal((await cagir({ kod: 1 })).durum, 400);
  assert.equal((await cagir({})).durum, 400);
  assert.ok(!JSON.stringify((await cagir({ kod: "yanlis" })).veri).includes(KOD));
});

test("gizli tanımlı değilse ya da kısaysa uç nokta kapalı", async () => {
  for (const k of [undefined, "", "kisa"]) {
    env.INCELEME_KODU = k;
    assert.equal((await cagir({ kod: k || "x" })).durum, 404);
  }
});

test("yanlış denemeler günlük sınırla kesilir; başka IP etkilenmez", async () => {
  let ip = 0;
  // Dakikalık yazma sınırına takılmamak için sayaç doğrudan denenir.
  let son;
  for (let i = 0; i < SINIR.incelemeHataIpGunluk + 2; i++) son = await cagir({ kod: "yanlis" });
  assert.equal(son.durum, 429);
  assert.equal((await cagir({ kod: KOD })).durum, 429);
  assert.equal((await cagir({ kod: KOD }, { ip: `198.51.100.${++ip}` })).durum, 200);
});

test("GET desteklenmez", async () => {
  const y = await worker.fetch(istek("/v1/inceleme"), env, { waitUntil() {} });
  assert.equal(y.status, 405);
});
