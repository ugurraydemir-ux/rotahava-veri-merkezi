import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker, { otomatikBirlestir } from "../src/index.js";
import { yanitCoz, GORSEL_NEDENLERI, gonderiDenetle, MODEL } from "../src/moderasyon.js";
import { iyiGovde, sahteKV, sahteGitHub, sahteAI, ortam, istek, ONAY_DEPO, b64, jpegTemiz } from "./yardimci.js";

const asilFetch = globalThis.fetch;
let gh;
const kur = (durum) => {
  gh = sahteGitHub(durum);
  globalThis.fetch = gh.fetchFn;
};
beforeEach(() => kur());
afterEach(() => {
  globalThis.fetch = asilFetch;
});

const gonder = async (ai, govde = iyiGovde()) => {
  const y = await worker.fetch(istek("/v1/koy-kaydi", govde), ortam(sahteKV(), { AI: ai }));
  return { durum: y.status, veri: await y.json() };
};
const etiketler = () => JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/issues/42/labels")).govde).labels;

// ---------- Yanıt çözümleme ----------
test("model yanıtı: metin içindeki JSON, nesne yanıt, tutarsız yanıt", () => {
  assert.deepEqual(yanitCoz({ response: 'Sure: {"uygun": false, "neden": "alkol"} done' }, GORSEL_NEDENLERI), {
    uygun: false, neden: "alkol",
  });
  assert.deepEqual(yanitCoz({ response: { uygun: true, neden: "whatever" } }, GORSEL_NEDENLERI), {
    uygun: true, neden: "yok",
  });
  assert.throws(() => yanitCoz({ response: "Bu fotoğraf uygundur." }, GORSEL_NEDENLERI));
  assert.throws(() => yanitCoz({ response: '{"uygun": false, "neden": "yok"}' }, GORSEL_NEDENLERI));
  assert.throws(() => yanitCoz({ response: '{"uygun": false, "neden": "baska"}' }, GORSEL_NEDENLERI));
  assert.throws(() => yanitCoz({ response: '{"uygun": "evet"}' }, GORSEL_NEDENLERI));
});

test("görsel modele data URI olarak, doğru modelle gider", async () => {
  const ai = sahteAI();
  await gonderiDenetle(ai, { fotolar: [{ b64: "QUJD", tur: "jpeg" }], metinler: ["Kum dip"] });
  const g = ai.cagrilar.find((c) => c.gorselMi);
  assert.equal(g.model, MODEL);
  assert.equal(g.girdi.messages.at(-1).content[1].image_url.url, "data:image/jpeg;base64,QUJD");
  assert.equal(g.girdi.temperature, 0);
  assert.ok(ai.cagrilar.some((c) => !c.gorselMi));
});

// ---------- Uç nokta davranışı ----------
test("temiz gönderi: otomatik-onay etiketi ve PR'da denetim sonucu", async () => {
  const r = await gonder(sahteAI());
  assert.equal(r.durum, 202);
  assert.deepEqual(etiketler(), ["onay-bekliyor", "otomatik-onay"]);
  const pr = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/pulls")).govde);
  assert.match(pr.body, /Foto 1: ✅ uygun/);
  assert.match(pr.body, /2 dakika sonra/);
});

for (const neden of ["alkol", "silah", "uyusturucu", "ciplaklik", "yakin_yuz", "plaka"]) {
  test(`uygunsuz görsel (${neden}) → 422, GitHub'a hiç gidilmez`, async () => {
    const r = await gonder(sahteAI({ gorsel: `{"uygun": false, "neden": "${neden}"}` }));
    assert.equal(r.durum, 422);
    assert.deepEqual(r.veri, { hata: "Uygunsuz görsel reddedildi", kod: "uygunsuz_gorsel", neden });
    assert.equal(gh.cagrilar.length, 0);
  });
}

test("üç fotoğraftan biri uygunsuzsa tüm gönderi reddedilir", async () => {
  let n = 0;
  const ai = sahteAI({ gorsel: () => (++n === 2 ? '{"uygun": false, "neden": "kan"}' : '{"uygun": true, "neden": "yok"}') });
  const f = { b64: b64(jpegTemiz()), tur: "jpeg", w: 10, h: 10 };
  const r = await gonder(ai, iyiGovde({ fotolar: [f, f, f] }));
  assert.equal(r.durum, 422);
  assert.equal(r.veri.neden, "kan");
  assert.equal(gh.cagrilar.length, 0);
});

test("uygunsuz metin → 422 uygunsuz_metin, GitHub'a hiç gidilmez", async () => {
  const r = await gonder(sahteAI({ metin: '{"uygun": false, "neden": "alkol"}' }), iyiGovde({ notlar: "Akşam rakı içtik" }));
  assert.equal(r.durum, 422);
  assert.deepEqual(r.veri, { hata: "Uygunsuz metin reddedildi", kod: "uygunsuz_metin", neden: "alkol" });
  assert.equal(gh.cagrilar.length, 0);
});

test("AI hatası / anlaşılmaz yanıt / AI yok / alakasız → elle-kontrol (otomatik onay yok)", async () => {
  for (const ai of [
    sahteAI({ gorsel: new Error("AI çöktü") }),
    sahteAI({ metin: new Error("zaman aşımı") }),
    sahteAI({ gorsel: "Bu fotoğrafta deniz var." }),
    sahteAI({ gorsel: '{"uygun": false, "neden": "alakasiz"}' }),
    undefined,
  ]) {
    kur();
    const r = await gonder(ai);
    assert.equal(r.durum, 202);
    assert.deepEqual(etiketler(), ["onay-bekliyor", "elle-kontrol"]);
    const pr = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/pulls")).govde);
    assert.match(pr.body, /elle kontrol gerekli/);
  }
});

test("fotoğrafsız ve notsuz gönderide AI çağrılmaz, otomatik onaylanır", async () => {
  const ai = sahteAI();
  const g = iyiGovde({ fotolar: [], notlar: "" });
  delete g.koy_adi;
  const r = await gonder(ai, g);
  assert.equal(r.durum, 202);
  assert.equal(ai.cagrilar.length, 0);
  assert.deepEqual(etiketler(), ["onay-bekliyor", "otomatik-onay"]);
});

// ---------- Cron: otomatik birleştirme ----------
const SIMDI = Date.parse("2026-12-19T12:00:00Z");
const once = (dk) => new Date(SIMDI - dk * 60_000).toISOString();
const pr = (no, { etiket = ["onay-bekliyor", "otomatik-onay"], dk = 5, ref = `gonderi/20261219-0000000${no % 10}`, depo = ONAY_DEPO } = {}) => ({
  number: no,
  created_at: once(dk),
  labels: etiket.map((name) => ({ name })),
  head: { ref, sha: `sha${no}`, repo: { full_name: depo } },
});
const botYorum = (no, sonuc = "basarili", sha = `sha${no}`) => ({
  user: { login: "github-actions[bot]" },
  body: `### rapor\n<!-- kontrol:${sha} sonuc:${sonuc} -->`,
});

test("cron yalnızca uygun PR'ları birleştirir ve dallarını siler", async () => {
  kur({
    prler: [
      pr(1), // uygun → birleşir
      pr(2, { dk: 1 }), // 2 dakikadan genç
      pr(3), // kontrol başarısız
      pr(4), // henüz kontrol yorumu yok
      pr(5, { etiket: ["onay-bekliyor", "elle-kontrol"] }), // elle kontrol
      pr(6, { etiket: ["silme-talebi"], ref: "silme/20261219-abcdef12" }), // silme → birleşir
      pr(7), // yorum başkasından
      pr(8), // yorum eski commit için
      pr(9, { etiket: ["onay-bekliyor", "otomatik-onay", "elle-kontrol"] }), // iki etiket: elle kazanır
      pr(10, { depo: "yabanci/fork" }), // fork
      pr(11, { etiket: ["onay-bekliyor"] }), // etiketsiz
    ],
    yorumlar: {
      1: [botYorum(1, "basarisiz"), botYorum(1)], // son yorum başarılı
      2: [botYorum(2)],
      3: [botYorum(3, "basarili"), botYorum(3, "basarisiz")],
      5: [botYorum(5)],
      6: [botYorum(6)],
      7: [{ user: { login: "kotu-niyetli" }, body: "<!-- kontrol:sha7 sonuc:basarili -->" }],
      8: [botYorum(8, "basarili", "eskisha")],
      9: [botYorum(9)],
      10: [botYorum(10)],
      11: [botYorum(11)],
    },
  });
  const s = await otomatikBirlestir(ortam(), SIMDI);
  assert.deepEqual(s.birlestirilen.sort((a, b) => a - b), [1, 6]);
  const birlesen = gh.cagrilar.filter((c) => c.yontem === "PUT").map((c) => [c.url.split("/").at(-2), JSON.parse(c.govde)]);
  assert.deepEqual(birlesen.map(([n]) => n).sort(), ["1", "6"]);
  assert.ok(birlesen.every(([n, g]) => g.merge_method === "squash" && g.sha === `sha${n}`));
  const silinen = gh.cagrilar.filter((c) => c.yontem === "DELETE").map((c) => decodeURIComponent(c.url.split("/heads/")[1]));
  assert.deepEqual(silinen.sort(), ["gonderi/20261219-00000001", "silme/20261219-abcdef12"]);
  for (const c of gh.cagrilar) assert.ok(c.url.includes(`/repos/${ONAY_DEPO}/`));
});

test("cron birleştirme hatasında (çakışma) atlar ve devam eder", async () => {
  kur({ prler: [pr(1), pr(2)], yorumlar: { 1: [botYorum(1)], 2: [botYorum(2)] }, birlesmeHatasi: { 1: 405 } });
  const s = await otomatikBirlestir(ortam(), SIMDI);
  assert.deepEqual(s.birlestirilen, [2]);
  assert.deepEqual(s.bekleyen, [1]);
});

test("cron ücretsiz plan sınırında kalır (≤50 alt istek)", async () => {
  const prler = Array.from({ length: 40 }, (_, i) => pr(i + 1));
  const yorumlar = Object.fromEntries(prler.map((p) => [p.number, [botYorum(p.number)]]));
  kur({ prler, yorumlar });
  const s = await otomatikBirlestir(ortam(), SIMDI);
  assert.equal(s.birlestirilen.length, 10);
  assert.ok(gh.cagrilar.length <= 50, `alt istek: ${gh.cagrilar.length}`);
});

test("scheduled işleyicisi cron'u waitUntil ile çalıştırır", async () => {
  kur({ prler: [] });
  const bekleyen = [];
  await worker.scheduled({}, ortam(), { waitUntil: (p) => bekleyen.push(p) });
  await Promise.all(bekleyen);
  assert.equal(gh.cagrilar.length, 1);
});
