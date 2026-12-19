import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import {
  aisBboxDogrula, tipGrubu, gemiKaydi, gemileriSec, ornekGemiler, AIS_MAX_GEMI, SAGLAYICILAR, karolar, karoKutusu,
} from "../src/ais.js";
import { sahteGitHub, ortam, istek } from "./yardimci.js";

const BODRUM = "36.6,26.9,37.3,27.9";
const asilFetch = globalThis.fetch;
let env;
beforeEach(() => {
  globalThis.fetch = sahteGitHub().fetchFn;
  env = ortam();
});
afterEach(() => {
  globalThis.fetch = asilFetch;
});
const cagir = async (yol, sec) => {
  const y = await worker.fetch(istek(yol, undefined, sec), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json(), y };
};

test("bbox doğrulama: biçim, sıra, en fazla 4°×4°, bölge", () => {
  assert.deepEqual(aisBboxDogrula(BODRUM).bbox, { minLat: 36.6, minLon: 26.9, maxLat: 37.3, maxLon: 27.9 });
  assert.ok(aisBboxDogrula("36,26,40,30").bbox, "tam 4°×4° olur");
  for (const k of [null, "", "36,26,37", "36,26,37,x", "37,26,36,27", "36,26,41,27", "36,26,37,30.5", "50,0,51,1", "36,-10,37,-9", "1e1,2,3,4"])
    assert.ok(aisBboxDogrula(k).hata, String(k));
});

test("AIS tip kodu → grup", () => {
  const b = {
    30: "balikci", 31: "romorkor", 52: "romorkor", 36: "yelkenli", 37: "gezi", 40: "yolcu", 60: "yolcu", 69: "yolcu",
    70: "kargo", 79: "kargo", 80: "tanker", 89: "tanker", 50: "hizmet", 51: "hizmet", 55: "hizmet", 35: "hizmet",
    0: "diger", 20: "diger", 90: "diger",
  };
  for (const [k, v] of Object.entries(b)) assert.equal(tipGrubu(Number(k)), v, k);
  assert.equal(tipGrubu(null), "diger");
});

test("gemi kaydı: AIS 'yok' değerleri null, dolgu karakterleri, yuvarlama, geçersizler", () => {
  const z = "2026-12-19T10:00:00.000Z";
  const g = gemiKaydi({
    mmsi: 271000123, ad: "DENIZ YILDIZI@@@@", cagri: "TC1234 ", imo: 9123456, tip: 36, lat: 37.0312345, lon: 27.4256789,
    sog: 102.3, cog: 360, heading: 511, nav_durum: 15, boy: 0, en: 0, hedef: "BODRUM@@", eta: "12-20 18:00", son_gorulme: z,
  });
  assert.deepEqual(g, {
    mmsi: 271000123, ad: "DENIZ YILDIZI", cagri: "TC1234", imo: 9123456, tip: 36, tip_grubu: "yelkenli",
    lat: 37.03123, lon: 27.42568, sog: null, cog: null, heading: null, nav_durum: null, boy: null, en: null,
    hedef: "BODRUM", eta: "12-20 18:00", son_gorulme: z,
  });
  assert.equal(gemiKaydi({ mmsi: 271000123, lat: 37, lon: 27, sog: 6.44, cog: 95.06, heading: 95, son_gorulme: z }).sog, 6.4);
  assert.equal(gemiKaydi({ mmsi: 123, lat: 37, lon: 27, son_gorulme: z }), null, "kısa MMSI");
  assert.equal(gemiKaydi({ mmsi: 271000123, lat: 91, lon: 181, son_gorulme: z }), null, "konum yok");
  assert.equal(gemiKaydi({ mmsi: 271000123, lat: 0, lon: 0, son_gorulme: z }), null, "0,0");
  assert.equal(gemiKaydi({ mmsi: 271000123, lat: 37, lon: 27, son_gorulme: "x" }), null);
  assert.equal(gemiKaydi({ mmsi: 271000123, lat: 37, lon: 27, tip: 0, son_gorulme: z }).tip_grubu, "diger");
});

test("seçim: 30 dakikadan eski ve bbox dışı atılır, en yeniler önce, üst sınır", () => {
  const simdi = Date.parse("2026-12-19T10:00:00Z");
  const g = (mmsi, dk, lat = 37) => gemiKaydi({ mmsi, lat, lon: 27.4, son_gorulme: new Date(simdi - dk * 60000).toISOString() });
  const bbox = aisBboxDogrula(BODRUM).bbox;
  const s = gemileriSec([g(271000001, 31), g(271000002, 5), g(271000003, 29), g(271000004, 1, 38.5)], bbox, simdi);
  assert.deepEqual(s.map((x) => x.mmsi), [271000002, 271000003]);
  const cok = Array.from({ length: AIS_MAX_GEMI + 50 }, (_, i) => g(271100000 + i, 1));
  assert.equal(gemileriSec(cok, bbox, simdi).length, AIS_MAX_GEMI);
});

test("örnek veri: ~20 sahte gemi (MMSI 999…), Bodrum çevresi, hepsi geçerli", () => {
  const o = ornekGemiler(Date.parse("2026-12-19T10:03:00Z"));
  assert.equal(o.length, 20);
  assert.ok(o.every((x) => x && String(x.mmsi).startsWith("999")));
  assert.ok(new Set(o.map((x) => x.tip_grubu)).size >= 7);
  assert.ok(o.every((x) => x.lat > 36.5 && x.lat < 37.3 && x.lon > 26.9 && x.lon < 27.9));
});

test("GET /v1/ais: sağlayıcı yoksa 503 ais_kaynak_yok; bbox hatası 400", async () => {
  let r = await cagir(`/v1/ais?bbox=${BODRUM}`);
  assert.equal(r.durum, 503);
  assert.deepEqual(r.veri, { hata: "AIS veri kaynağı tanımlı değil", kod: "ais_kaynak_yok" });
  env.AIS_SAGLAYICI = "olmayan";
  assert.equal((await cagir(`/v1/ais?bbox=${BODRUM}`)).veri.kod, "ais_kaynak_yok");
  assert.equal(r.y.headers.get("Access-Control-Allow-Origin"), "*");
  r = await cagir("/v1/ais?bbox=30,20,40,30");
  assert.equal(r.durum, 400);
  assert.match(r.veri.hata, /4°/);
  assert.equal((await cagir("/v1/ais")).durum, 400);
});

test("GET /v1/ais?ornek=1: sözleşme biçimi, bbox süzgeci", async () => {
  const r = await cagir(`/v1/ais?bbox=${BODRUM}&ornek=1`);
  assert.equal(r.durum, 200);
  assert.deepEqual(Object.keys(r.veri), ["surum", "guncelleme", "kaynak", "durum", "gemiler"]);
  assert.equal(r.veri.surum, 1);
  assert.equal(r.veri.durum, "canli");
  assert.ok(r.veri.gemiler.length >= 15);
  assert.deepEqual(Object.keys(r.veri.gemiler[0]), [
    "mmsi", "ad", "cagri", "imo", "tip", "tip_grubu", "lat", "lon", "sog", "cog", "heading", "nav_durum",
    "boy", "en", "hedef", "eta", "son_gorulme",
  ]);
  const uzak = await cagir("/v1/ais?bbox=40,28,41,29&ornek=1");
  assert.deepEqual(uzak.veri.gemiler, []);
});

test("GET /v1/ais: IP başına günlük sınır", async () => {
  // Sınırı küçültmeden: sayaç anahtarını doğrudan doldur
  const { gunDamgasi, ipOzeti } = await import("../src/kimlik.js");
  const { GIZLI, IP } = await import("./yardimci.js");
  const gun = gunDamgasi();
  env._depolama.m.set(`s:${gun}:ais:${await ipOzeti(GIZLI, IP, gun)}`, 3000);
  env._depolama.m.set("temizlik", gun);
  const r = await cagir(`/v1/ais?bbox=${BODRUM}&ornek=1`);
  assert.equal(r.durum, 429);
});

test("karolar: 0,5° hizalı, örten kutu", () => {
  assert.deepEqual(karolar({ minLat: 36.6, minLon: 26.9, maxLat: 37.3, maxLon: 27.4 }), [
    "36.5:26.5", "36.5:27", "37:26.5", "37:27",
  ]);
  assert.deepEqual(karoKutusu(["36.5:27", "37:26.5"]), { minLat: 36.5, minLon: 26.5, maxLat: 37.5, maxLon: 27.5 });
  assert.equal(karolar({ minLat: 36, minLon: 26, maxLat: 40, maxLon: 30 }).length, 64);
});

test("sağlayıcı + karo önbelleği: eksik karolar tek istekle, 60 sn içinde tekrar istek yok, normalleştirme", async () => {
  const cagrilar = [];
  const simdi = () => new Date().toISOString();
  SAGLAYICILAR.sahte = () => ({
    kaynak: "Sahte AIS",
    async gemiler(kutu) {
      cagrilar.push(kutu);
      return [
        { mmsi: 271000001, ad: "BIR@@", lat: 37.01, lon: 27.41, sog: 5, cog: 90, tip: 36, son_gorulme: simdi() },
        { mmsi: 271000002, lat: 36.7, lon: 27.1, sog: 102.3, tip: 70, son_gorulme: simdi() },
        { mmsi: 271000003, lat: 37.01, lon: 27.41, son_gorulme: new Date(Date.now() - 40 * 60000).toISOString() }, // bayat
        { mmsi: 12, lat: 37, lon: 27, son_gorulme: simdi() }, // geçersiz
      ];
    },
  });
  env.AIS_SAGLAYICI = "sahte";
  try {
    let r = await cagir(`/v1/ais?bbox=${BODRUM}`);
    assert.equal(r.durum, 200);
    assert.equal(r.veri.kaynak, "Sahte AIS");
    assert.deepEqual(r.veri.gemiler.map((g) => g.mmsi), [271000001, 271000002]);
    assert.equal(r.veri.gemiler[0].ad, "BIR");
    assert.equal(r.veri.gemiler[1].sog, null);
    assert.equal(r.veri.gemiler[1].tip_grubu, "kargo");
    assert.equal(cagrilar.length, 1);
    assert.deepEqual(cagrilar[0], { minLat: 36.5, minLon: 26.5, maxLat: 37.5, maxLon: 28 });
    // Aynı bölge 60 sn içinde: sağlayıcıya gidilmez
    r = await cagir(`/v1/ais?bbox=${BODRUM}`);
    assert.equal(r.veri.gemiler.length, 2);
    assert.equal(cagrilar.length, 1);
    // Komşu bölge: yalnızca eksik karolar istenir
    await cagir("/v1/ais?bbox=36.6,27.9,37.3,28.4");
    assert.equal(cagrilar.length, 2);
    assert.deepEqual(cagrilar[1], { minLat: 36.5, minLon: 28, maxLat: 37.5, maxLon: 28.5 });
    // Sağlayıcı hatası → 502
    SAGLAYICILAR.sahte = () => ({ kaynak: "x", gemiler: async () => { throw new Error("kota"); } });
    r = await cagir("/v1/ais?bbox=40,28,40.4,28.4");
    assert.equal(r.durum, 502);
    assert.equal(r.veri.kod, "ais_kaynak_hatasi");
  } finally {
    delete SAGLAYICILAR.sahte;
  }
});
