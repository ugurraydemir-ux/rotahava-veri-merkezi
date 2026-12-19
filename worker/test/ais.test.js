import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import {
  aisBboxDogrula, sorguKutusu, tipGrubu, gemiKaydi, gemileriSec, ornekGemiler, izSadelestir, atiflarBul,
  AIS_MAX_GEMI, ATIF,
} from "../src/ais.js";
import { owHam } from "../src/openwaters.js";
import { sahteGitHub, ortam, istek, GIZLI, IP } from "./yardimci.js";

const BODRUM = "36.8,27.0,37.2,27.6";
const asilFetch = globalThis.fetch;
const TOKEN = "test-ow-anahtari-gizli";

// ---------- Sahte Open Waters ----------
function sahteOW({ anahtarDurum = 200, vesselsDurum = 200, ilk401 = false } = {}) {
  const c = { anahtar: 0, istekler: [], yetkiler: [] };
  let gecersiz = ilk401;
  const simdi = () => new Date().toISOString();
  const ozellik = (mmsi, source, ek = {}) => ({
    type: "Feature", id: mmsi, geometry: { type: "Point", coordinates: [27.43, 37.03] },
    properties: { mmsi, name: `GEMI ${mmsi}@@`, type: 60, sog: 12, cog: 90, heading: 91, nav_status: 0, seen: simdi(),
      source, station: source, msg_type: "PositionReport", to_bow: 10, to_stern: 30, to_port: 4, to_starboard: 4,
      callsign: "TC1", destination: "KOS", eta: "12-20 10:00", flag: "TR", draught: 2.5, near: "Bodrum, Türkiye", ...ek },
  });
  const gh = sahteGitHub().fetchFn;
  const fetchFn = async (url, sec = {}) => {
    const u = new URL(url);
    if (u.host !== "ais.openwaters.io") return gh(url, sec);
    const h = new Headers(sec.headers);
    c.istekler.push(`${sec.method || "GET"} ${u.pathname}${u.search}`);
    assert.match(h.get("User-Agent"), /^RotaHava\/1\.0 \(\+https:\/\/github\.com\//);
    const y = (v, d = 200) => new Response(JSON.stringify(v), { status: d, headers: { "Content-Type": "application/json" } });
    if (u.pathname === "/v1/keys") {
      c.anahtar++;
      const g = JSON.parse(sec.body);
      assert.ok(g.pubkey && g.sig && Number.isInteger(g.ts));
      return anahtarDurum === 200 ? y({ token: `${TOKEN}-${c.anahtar}` }) : y({ error: "x" }, anahtarDurum);
    }
    c.yetkiler.push(h.get("Authorization"));
    if (gecersiz) {
      gecersiz = false;
      return y({ error: "unauthorized" }, 401);
    }
    if (u.pathname === "/v1/vessels" && u.searchParams.get("bbox")) {
      if (vesselsDurum !== 200) return y({}, vesselsDurum);
      return y({ type: "FeatureCollection", attribution: { aishub: "x", aisstream: "y" },
        features: [ozellik(271000001, "aishub"), ozellik(271000002, "aisstream"), ozellik(271000003, "abc-station", { type: 36 })] });
    }
    if (u.pathname === "/v1/vessels" && u.searchParams.get("q"))
      return y({ type: "FeatureCollection", features: [ozellik(271000001, "aishub"), ozellik(271000002, "aisstream")] });
    if (u.pathname === "/v1/vessels/271000001")
      return y({ ...ozellik(271000001, "aishub", { first_seen: "2026-01-01T00:00:00Z" }), attribution: { aishub: "x" } });
    if (u.pathname === "/v1/vessels/271000001/track") {
      const n = 500;
      return y({ type: "Feature", attribution: { aishub: "x" },
        geometry: { type: "LineString", coordinates: Array.from({ length: n }, (_, i) => [27 + i / 1000, 37]) },
        properties: { times: Array.from({ length: n }, (_, i) => new Date(Date.now() - (n - i) * 60000).toISOString()),
          sog: Array.from({ length: n }, () => 5), truncated: false } });
    }
    return y({ error: "not found" }, 404);
  };
  return { c, fetchFn };
}

let env, ow;
const kur = (sec, ek = {}) => {
  ow = sahteOW(sec);
  globalThis.fetch = ow.fetchFn;
  env = ortam({ AIS_SAGLAYICI: "openwaters", AIS_HARIC_KAYNAKLAR: "aisstream", ...ek });
};
beforeEach(() => kur());
afterEach(() => {
  globalThis.fetch = asilFetch;
});
const cagir = async (yol, sec) => {
  const y = await worker.fetch(istek(yol, undefined, sec), env, { waitUntil() {} });
  const metin = await y.text();
  assert.ok(!metin.includes(TOKEN), "anahtar yanıtta görünmemeli");
  return { durum: y.status, veri: JSON.parse(metin), y };
};

// ---------- Birim testleri ----------
test("bbox: biçim/sıra hatası 400; bölgeye kırpılır; bölge dışı hata", () => {
  assert.deepEqual(aisBboxDogrula(BODRUM).bbox, { minLat: 36.8, minLon: 27, maxLat: 37.2, maxLon: 27.6 });
  const g = aisBboxDogrula("25,10,50,45");
  assert.deepEqual(g.bbox, { minLat: 30, minLon: 19, maxLat: 47.5, maxLon: 42 });
  assert.equal(g.bolgeyeKirpildi, true);
  for (const k of [null, "", "36,26,37", "36,26,37,x", "37,26,36,27", "50,0,51,1", "1e1,2,3,4"])
    assert.ok(aisBboxDogrula(k).hata, String(k));
});

test("sorgu kutusu: 0,25° ızgaraya dışa yuvarlanır; büyük görünüm merkezden ≤390 derece²", () => {
  assert.deepEqual(sorguKutusu({ minLat: 36.81, minLon: 27.01, maxLat: 37.19, maxLon: 27.59 }),
    { kutu: { minLat: 36.75, minLon: 27, maxLat: 37.25, maxLon: 27.75 }, kirpildi: false });
  const { kutu, kirpildi } = sorguKutusu({ minLat: 30, minLon: 19, maxLat: 47.5, maxLon: 42 });
  assert.equal(kirpildi, true);
  assert.ok((kutu.maxLat - kutu.minLat) * (kutu.maxLon - kutu.minLon) <= 390);
  assert.ok(Math.abs((kutu.minLat + kutu.maxLat) / 2 - 38.75) < 0.3, "merkez korunur");
  for (const v of Object.values(kutu)) assert.equal(Math.round(v * 4), v * 4);
});

test("AIS tip kodu → grup", () => {
  const b = { 30: "balikci", 31: "romorkor", 52: "romorkor", 36: "yelkenli", 37: "gezi", 40: "yolcu", 60: "yolcu",
    70: "kargo", 80: "tanker", 50: "hizmet", 55: "hizmet", 0: "diger", 90: "diger" };
  for (const [k, v] of Object.entries(b)) assert.equal(tipGrubu(Number(k)), v, k);
});

test("gemi kaydı: 'yok' değerleri null, dolgu, kaynak; Open Waters eşlemesi", () => {
  const z = "2026-12-19T10:00:00.000Z";
  const g = gemiKaydi({ mmsi: 271000123, ad: "DENIZ@@YILDIZI@@", lat: 37.0312345, lon: 27.4256789, sog: 102.3, cog: 360,
    heading: 511, nav_durum: 15, boy: 0, son_gorulme: z, kaynak: "aishub" });
  assert.equal(g.ad, "DENIZ YILDIZI");
  assert.deepEqual([g.sog, g.cog, g.heading, g.nav_durum, g.boy, g.lat, g.kaynak], [null, null, null, null, null, 37.03123, "aishub"]);
  assert.equal(gemiKaydi({ mmsi: 123, lat: 37, lon: 27, son_gorulme: z }), null);
  const h = owHam({ geometry: { type: "Point", coordinates: [27.4, 37.1] }, properties: { mmsi: 271000001, type: 36,
    nav_status: 8, seen: z, to_bow: 3, to_stern: 9, beam: 4, destination: "BODRUM", source: "aishub", callsign: "X" } });
  assert.deepEqual([h.lat, h.lon, h.tip, h.nav_durum, h.boy, h.en, h.hedef, h.cagri], [37.1, 27.4, 36, 8, 12, 4, "BODRUM", "X"]);
});

test("seçim: bayat ve bbox dışı atılır; üst sınır; iz sadeleştirme; atıflar", () => {
  const simdi = Date.parse("2026-12-19T10:00:00Z");
  const g = (mmsi, dk, lat = 37) => gemiKaydi({ mmsi, lat, lon: 27.4, son_gorulme: new Date(simdi - dk * 60000).toISOString() });
  const bbox = aisBboxDogrula(BODRUM).bbox;
  assert.deepEqual(gemileriSec([g(271000001, 31), g(271000002, 5), g(271000004, 1, 38.5)], bbox, simdi).map((x) => x.mmsi), [271000002]);
  assert.equal(gemileriSec(Array.from({ length: AIS_MAX_GEMI + 9 }, (_, i) => g(271100000 + i, 1)), bbox, simdi).length, AIS_MAX_GEMI);
  const n = Array.from({ length: 1000 }, (_, i) => [i, i, null, null]);
  const s = izSadelestir(n);
  assert.equal(s.length, 300);
  assert.deepEqual([s[0][0], s.at(-1)[0]], [0, 999]);
  assert.deepEqual(atiflarBul(["aishub", "bilinmeyen-istasyon"]), [
    "Open Waters AIS (https://openwaters.io/ais/)", ATIF._gonullu, ATIF.aishub].sort((a, b) => (a.startsWith("Open") ? -1 : b.startsWith("Open") ? 1 : a < b ? -1 : 1)));
});

test("örnek veri: 20 sahte gemi (MMSI 999…), Bodrum çevresi", () => {
  const o = ornekGemiler();
  assert.equal(o.length, 20);
  assert.ok(o.every((x) => String(x.mmsi).startsWith("999") && x.lat > 36.5 && x.lat < 37.3));
});

// ---------- Uç noktalar ----------
test("sağlayıcı tanımlı değilse 503 ais_kaynak_yok (tüm AIS uçları)", async () => {
  kur({}, { AIS_SAGLAYICI: undefined });
  for (const yol of [`/v1/ais?bbox=${BODRUM}`, "/v1/ais/gemi/271000001", "/v1/ais/iz/271000001", "/v1/ais/ara?q=gemi"]) {
    const r = await cagir(yol);
    assert.equal(r.durum, 503, yol);
    assert.deepEqual(r.veri, { hata: "AIS veri kaynağı tanımlı değil", kod: "ais_kaynak_yok" });
  }
  // Anahtar alınamazsa da 503
  kur({ anahtarDurum: 429 });
  assert.equal((await cagir(`/v1/ais?bbox=${BODRUM}`)).veri.kod, "ais_kaynak_yok");
});

test("GET /v1/ais: anahtar otomatik alınır ve saklanır, sözleşme, atıflar, hariç kaynak, paylaşılan önbellek", async () => {
  const r = await cagir(`/v1/ais?bbox=${BODRUM}`);
  assert.equal(r.durum, 200);
  assert.deepEqual(Object.keys(r.veri), ["surum", "guncelleme", "kaynak", "durum", "yenile_sn", "kesildi", "atiflar", "gemiler"]);
  assert.equal(r.veri.kaynak, "Open Waters AIS");
  assert.equal(r.veri.yenile_sn, 60);
  assert.equal(r.veri.kesildi, false);
  assert.deepEqual(r.veri.gemiler.map((g) => g.mmsi).sort(), [271000001, 271000003], "aisstream kaydı çıkarıldı");
  const g1 = r.veri.gemiler.find((g) => g.mmsi === 271000001);
  assert.deepEqual([g1.ad, g1.tip_grubu, g1.boy, g1.en, g1.kaynak], ["GEMI 271000001", "yolcu", 40, 8, "aishub"]);
  assert.deepEqual(r.veri.atiflar, atiflarBul(["aishub", "abc-station"]));
  assert.equal(ow.c.anahtar, 1);
  assert.equal(env._depolama.m.get("ow:token"), `${TOKEN}-1`);
  assert.equal(ow.c.yetkiler[0], `Bearer ${TOKEN}-1`);
  assert.ok(ow.c.istekler.includes("GET /v1/vessels?bbox=36.75,27,37.25,27.75"));
  // Aynı ızgara kutusuna düşen başka görünüm: kaynağa gidilmez
  await cagir("/v1/ais?bbox=36.85,27.05,37.15,27.55");
  assert.equal(ow.c.istekler.filter((x) => x.includes("bbox")).length, 1);
  // Büyük görünüm: kırpılır
  const b = await cagir("/v1/ais?bbox=30,19,47.5,42");
  assert.equal(b.veri.kesildi, true);
});

test("401 → yeni anahtar alınır ve istek bir kez yinelenir", async () => {
  kur({ ilk401: true }, { OPENWATERS_TOKEN: "eski-gecersiz" });
  const r = await cagir(`/v1/ais?bbox=${BODRUM}`);
  assert.equal(r.durum, 200);
  assert.deepEqual(ow.c.yetkiler, ["Bearer eski-gecersiz", `Bearer ${TOKEN}-1`]);
  assert.equal(env._depolama.m.get("ow:token"), `${TOKEN}-1`);
});

test("kaynak hatası 502; dakikalık bütçe dolunca 429 (önbellek yoksa)", async () => {
  kur({ vesselsDurum: 500 });
  const r = await cagir(`/v1/ais?bbox=${BODRUM}`);
  assert.equal(r.durum, 502);
  assert.equal(r.veri.kod, "ais_kaynak_hatasi");
  kur();
  let son;
  for (let i = 0; i < 51; i++) son = await cagir(`/v1/ais?bbox=${36 + (i % 10) * 0.5},${26 + Math.floor(i / 10) * 0.5},${36.2 + (i % 10) * 0.5},${26.2 + Math.floor(i / 10) * 0.5}`);
  assert.equal(son.durum, 429);
  assert.equal(son.y.headers.get("Retry-After"), "10");
});

test("GET /v1/ais/gemi/{mmsi}: ayrıntı; geçersiz 400; yok 404", async () => {
  const r = await cagir("/v1/ais/gemi/271000001");
  assert.equal(r.durum, 200);
  assert.deepEqual([r.veri.gemi.mmsi, r.veri.gemi.bayrak, r.veri.gemi.draft, r.veri.gemi.yakin, r.veri.gemi.sinif, r.veri.gemi.cagri, r.veri.gemi.hedef],
    [271000001, "TR", 2.5, "Bodrum, Türkiye", "A", "TC1", "KOS"]);
  assert.deepEqual(r.veri.atiflar, atiflarBul(["aishub"]));
  assert.equal((await cagir("/v1/ais/gemi/12ab")).durum, 400);
  assert.equal((await cagir("/v1/ais/gemi/271999999")).durum, 404);
});

test("GET /v1/ais/iz/{mmsi}: son 24 saat, ≤300 nokta", async () => {
  const r = await cagir("/v1/ais/iz/271000001");
  assert.equal(r.durum, 200);
  assert.equal(r.veri.noktalar.length, 300);
  assert.equal(r.veri.kesildi, true);
  assert.deepEqual(r.veri.noktalar[0].length, 4);
  const yol = ow.c.istekler.find((x) => x.includes("/track"));
  assert.match(yol, /from=\d{4}-\d\d-\d\dT\d\d%3A\d\d%3A\d\dZ&to=/);
});

test("GET /v1/ais/ara: en az 2 karakter, around, hariç kaynak, ≤50", async () => {
  assert.equal((await cagir("/v1/ais/ara?q=a")).durum, 400);
  assert.equal((await cagir("/v1/ais/ara?q=ge&around=x")).durum, 400);
  const r = await cagir("/v1/ais/ara?q=gemi&around=37.03,27.43");
  assert.equal(r.durum, 200);
  assert.deepEqual(r.veri.sonuclar.map((s) => s.mmsi), [271000001]);
  assert.deepEqual(Object.keys(r.veri.sonuclar[0]), ["mmsi", "ad", "tip", "tip_grubu", "lat", "lon", "yakin", "son_gorulme", "kaynak"]);
  assert.ok(ow.c.istekler.some((x) => x.includes("q=gemi&around=37,27.4")));
});

test("?ornek=1: tüm AIS uçları sahte veriyle, kaynağa gitmeden", async () => {
  const l = await cagir(`/v1/ais?bbox=36.6,26.9,37.3,27.9&ornek=1`);
  assert.equal(l.veri.gemiler.length, 20);
  assert.equal((await cagir("/v1/ais?bbox=40,28,41,29&ornek=1")).veri.gemiler.length, 0);
  assert.equal((await cagir("/v1/ais/gemi/999000003?ornek=1")).veri.gemi.ad, "ORNEK FERIBOT KOS");
  assert.equal((await cagir("/v1/ais/iz/999000003?ornek=1")).veri.noktalar.length, 25);
  assert.ok((await cagir("/v1/ais/ara?q=yelken&ornek=1")).veri.sonuclar.length >= 3);
  assert.equal(ow.c.istekler.length, 0);
});

test("IP başına günlük sınır", async () => {
  const { gunDamgasi, ipOzeti } = await import("../src/kimlik.js");
  const gun = gunDamgasi();
  env._depolama.m.set(`s:${gun}:ais:${await ipOzeti(GIZLI, IP, gun)}`, 3000);
  env._depolama.m.set("temizlik", gun);
  assert.equal((await cagir(`/v1/ais?bbox=${BODRUM}`)).durum, 429);
});
