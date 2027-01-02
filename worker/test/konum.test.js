// Üye konum paylaşımı: rıza, yuvarlama, takma ad süzgeci, engelleme, bildirim, silme ve kendiliğinden temizlik.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { imzala, imzaMetni, govdeOzeti, b64url, acikAnahtar } from "../src/imza.js";
import { takmaAd, grupKodu, RIZA_GRUP, GRUP_IP_GUNLUK, GRUP_YANLIS_GUNLUK, RIZA_SURUM, TTL_MS, YENI_IP_GUNLUK } from "../src/konum.js";
import { ortam, istek, sahteAI, jpegTemiz, jpegExif, b64 } from "./yardimci.js";

let env;
beforeEach(() => { env = ortam(); });
const A = "1".repeat(64), B = "2".repeat(64), C = "3".repeat(64), D = "4".repeat(64);
let sayac = 0;
async function gonder(yol, govde, tohum = A, zaman = Date.now() + sayac++, ip = undefined) {
  const m = JSON.stringify(govde), nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const imza = await imzala(tohum, imzaMetni("POST", yol, String(zaman), nonce, await govdeOzeti(new TextEncoder().encode(m))));
  const y = await worker.fetch(istek(yol, m, {
    ip,
    basliklar: { "X-RH-Zaman": String(zaman), "X-RH-Nonce": nonce, "X-RH-Imza": imza, "X-RH-Acik": await acikAnahtar(tohum) },
  }), env, { waitUntil() {} });
  return { durum: y.status, veri: await y.json() };
}
const konum = (ek = {}) => ({ v: 1, riza: RIZA_SURUM, ad: "Mavi Yolcu", lat: 36.82527, lon: 28.27058, hiz: 5.24, rota: 134.6, bitis: null, gizle: [], ...ek });
const paylas = (t, ek, z) => gonder("/v1/konum", konum(ek), t, z);
const liste = async (t, kutu) => (await gonder("/v1/konum-liste", { kutu }, t)).veri.uyeler;

test("paylaş → başka üye görür: yuvarlanmış konum, kendi kaydım listede yok, gizli alan sızmaz", async () => {
  const r = await paylas(A);
  assert.equal(r.durum, 200);
  assert.match(r.veri.ben, /^[0-9a-f]{16}$/);
  const [u, ...diger] = await liste(B);
  assert.equal(diger.length, 0);
  assert.deepEqual([u.uye, u.ad, u.lat, u.lon, u.hiz, u.rota], [r.veri.ben, "Mavi Yolcu", 36.825, 28.271, 5.2, 135]);
  assert.deepEqual(Object.keys(u).sort(), ["ad", "bitis", "hiz", "lat", "lon", "rota", "uye", "zaman"]);
  assert.deepEqual(await liste(A), []);
  assert.equal((await liste(B, [36, 28, 37, 29])).length, 1);
  assert.equal((await liste(B, [38, 25, 39, 27])).length, 0);
  assert.ok(![...env._konum.depolama.m].some(([a, v]) => /36\.8252|28\.2705/.test(a + JSON.stringify(v))), "kesin konum saklanmaz");
});

test("rıza yoksa, imzasızsa ya da alanlar geçersizse yazılmaz", async () => {
  assert.equal((await paylas(A, { riza: "konum-paylasimi-v1" })).veri.kod, "riza_gerekli");
  for (const ek of [{ lat: 95 }, { lon: "28" }, { ad: "x" }, { gizle: ["abc"] }, { bitis: 5 }]) assert.equal((await paylas(A, ek)).durum, 400, JSON.stringify(ek));
  assert.equal((await worker.fetch(istek("/v1/konum", konum()), env, {})).status, 401);
  assert.equal((await worker.fetch(istek("/v1/konum"), env, {})).status, 405);
  assert.deepEqual(await liste(B), []);
});

test("takma ad: iletişim bilgisi ve görünmez karakter; uygunsuz ad yapay zekâyla, kişi adına benzeyen tekne adı serbest", async () => {
  assert.equal(takmaAd("  Poyraz\u200b  II "), "Poyraz II");
  for (const s of ["a@b.co", "www.x.com", "0532 123 45 67", "..", "x".repeat(25), 5]) assert.equal(takmaAd(s), null, String(s));
  env.AI = sahteAI({ metin: '{"uygun": false, "neden": "hakaret"}' });
  assert.equal((await paylas(A)).veri.kod, "ad_uygunsuz");
  env.AI = sahteAI({ metin: '{"uygun": false, "neden": "kisisel_veri"}' });
  assert.equal((await paylas(A, { ad: "Ayşe Deniz" })).durum, 200);
  env.AI = sahteAI({ metin: new Error("yok") });
  assert.equal((await paylas(B, { ad: "Yeni Ad" })).durum, 503);
  assert.equal((await paylas(A, { ad: "Ayşe Deniz", lat: 37 })).durum, 200, "aynı ad yeniden denetlenmez");
});

test("engellenen beni görmez, diğerleri görür", async () => {
  const b = (await paylas(B, { ad: "Lodos" })).veri.ben;
  await paylas(A, { gizle: [b] });
  assert.deepEqual((await liste(B)).map((x) => x.ad), []);
  assert.deepEqual((await liste(C)).map((x) => x.ad).sort(), ["Lodos", "Mavi Yolcu"]);
});

test("kapatınca hemen silinir; kapatmadan önce imzalanmış geç istek konumu geri getirmez", async () => {
  const t = Date.now();
  await paylas(A, {}, t);
  assert.equal((await gonder("/v1/konum-sil", {}, A, t + 50)).durum, 200);
  assert.deepEqual(await liste(B), []);
  await paylas(A, {}, t + 20);
  assert.deepEqual(await liste(B), []);
  await paylas(A, {}, t + 90);
  assert.equal((await liste(B)).length, 1);
  await gonder("/v1/konum-sil", {}, A, t + 50); // tekrar oynatılan eski silme
  assert.equal((await liste(B)).length, 1);
});

test("üç ayrı üyenin bildirimi paylaşımı kapatır; aynı kişinin tekrarı sayılmaz, kendini bildiremez", async () => {
  const a = (await paylas(A)).veri.ben;
  const bil = (t, uye = a) => gonder("/v1/konum-bildir", { uye, neden: "harass" }, t, undefined, `198.51.100.${t[0]}`);
  assert.equal((await bil(A)).durum, 400);
  for (const t of [B, B, C]) assert.equal((await bil(t)).durum, 200);
  assert.equal((await liste(B)).length, 1);
  await bil(D);
  assert.deepEqual(await liste(B), []);
  const r = await paylas(A);
  assert.deepEqual([r.durum, r.veri.kod], [403, "yasakli"]);
});

test("tek ağdan üretilen anahtarlar bir üyeyi susturamaz; ağ özeti açık adres değildir ve 24 saatte silinir", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const a = (await paylas(A)).veri.ben;
  for (const x of [B, C, D, "5".repeat(64)]) await gonder("/v1/konum-bildir", { uye: a, neden: "spam" }, x, undefined, "203.0.113.77");
  assert.equal((await liste(B)).length, 1);
  const hepsi = () => JSON.stringify([...env._konum.depolama.m]);
  assert.ok(!hepsi().includes("203.0.113"));
  t.mock.timers.tick(TTL_MS + 1000);
  await env._konum.nesne.alarm();
  const kalan = env._konum.depolama.m.get(`r:${a}`);
  assert.ok(kalan.length === 1 && kalan.every((x) => !x.i));
});

test("aynı ağdan günde sınırlı yeni paylaşım: liste sahte teknelerle doldurulamaz, var olan paylaşım sürer", async () => {
  const tohum = (i) => (i + 16).toString(16).padStart(64, "0");
  for (let i = 0; i < YENI_IP_GUNLUK; i++) assert.equal((await paylas(tohum(i))).durum, 200);
  assert.equal((await paylas(tohum(YENI_IP_GUNLUK))).durum, 429);
  assert.equal((await paylas(tohum(0), { lat: 37 })).durum, 200, "var olan güncellenir");
  assert.equal((await gonder("/v1/konum", konum(), tohum(YENI_IP_GUNLUK), undefined, "203.0.113.9")).durum, 200, "başka ağ etkilenmez");
});

test("süre: 2 saatten eski görünmez; alarm bitenleri ve 24 saati geçenleri siler", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await paylas(A, { bitis: Date.now() + 3600e3 });
  await paylas(B, { ad: "Uzun" });
  t.mock.timers.tick(90 * 60e3);
  assert.deepEqual((await liste(C)).map((x) => x.ad), ["Uzun"]);
  await env._konum.nesne.alarm();
  assert.equal([...env._konum.depolama.m.keys()].filter((k) => k.startsWith("p:")).length, 1);
  t.mock.timers.tick(60 * 60e3);
  assert.deepEqual(await liste(C), []);
  t.mock.timers.tick(TTL_MS);
  await env._konum.nesne.alarm();
  assert.equal(env._konum.depolama.m.size, 0);
});

// ---------- Gruplar ----------
const E = "6".repeat(64);
const kur = (t, ek = {}) => gonder("/v1/grup-kur", { ad: "Bodrum Yarışı", gun: 3, takma: "Kurucu", ...ek }, t);
const katil = (t, kod, takma = "Üye", ip) => gonder("/v1/grup-katil", { kod, takma }, t, undefined, ip);
const durum = async (t) => (await gonder("/v1/konum-liste", {}, t)).veri;

test("grup: kod okunaklı; kodla katılan üyeler birbirini görür, grup dışı görmez; herkese açık paylaşım etkilenmez", async () => {
  for (let i = 0; i < 50; i++) assert.match(grupKodu(), /^[A-HJKMNP-Z2-9]{8}$/);
  const g = (await kur(A)).veri.grup;
  assert.deepEqual([g.ad, g.kurucu, g.uyeler.length, g.uyeler[0].ad], ["Bodrum Yarışı", true, 1, "Kurucu"]);
  const b = await katil(B, `${g.kod.slice(0, 4).toLowerCase()}-${g.kod.slice(4)}`, "Lodos");
  assert.deepEqual([b.durum, b.veri.grup.kurucu, b.veri.grup.uyeler.length], [200, false, 2]);
  assert.equal((await paylas(A, { riza: RIZA_GRUP })).durum, 200);
  assert.equal((await paylas(D, { ad: "Herkese" })).durum, 200);
  assert.deepEqual((await durum(B)).uyeler.map((u) => [u.ad, u.grup]), [["Mavi Yolcu", true], ["Herkese", undefined]]);
  const c = await durum(C);
  assert.deepEqual([c.uyeler.map((u) => u.ad), c.grup], [["Herkese"], null]);
  assert.deepEqual((await durum(B)).grup.uyeler.map((u) => u.ad), ["Mavi Yolcu", "Lodos"], "paylaşımdaki yeni takma ad gruba yansır");
});

test("grup: üye değilse gruba paylaşamaz; ayrılınca ve çıkarılınca konumu hemen silinir, çıkarılan geri giremez", async () => {
  assert.equal((await paylas(B, { riza: RIZA_GRUP })).veri.kod, "grup_yok");
  const g = (await kur(A)).veri.grup;
  for (const [t, ad] of [[B, "Lodos"], [C, "Poyraz"]]) { await katil(t, g.kod, ad); await paylas(t, { riza: RIZA_GRUP, ad }); }
  const u = (await durum(A)).grup.uyeler, c = u.find((x) => x.ad === "Poyraz").uye;
  assert.equal((await gonder("/v1/grup-ayril", {}, B)).veri.grup, null);
  assert.deepEqual((await durum(A)).uyeler.map((x) => x.ad), ["Poyraz"]);
  assert.equal((await gonder("/v1/grup-cikar", { uye: c }, B)).veri.kod, "grup_yok", "yalnız kurucu çıkarır");
  assert.equal((await gonder("/v1/grup-cikar", { uye: c }, A)).veri.grup.uyeler.length, 1);
  assert.deepEqual((await durum(A)).uyeler, []);
  assert.equal((await katil(C, g.kod)).veri.kod, "grup_yok");
  assert.equal((await katil(B, g.kod)).durum, 200, "kendi ayrılan dönebilir");
});

test("grup: kurucu kapatınca herkes için biter; tek anda tek grup; süre dolunca kayıt kalmaz", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const g = (await kur(A)).veri.grup;
  await katil(B, g.kod, "Lodos");
  await paylas(B, { riza: RIZA_GRUP, ad: "Lodos" });
  assert.equal((await kur(B)).veri.kod, "grupta");
  await gonder("/v1/grup-ayril", {}, A);
  const b = await durum(B);
  assert.deepEqual([b.grup, (await durum(A)).uyeler], [null, []]);
  assert.equal((await paylas(B, { riza: RIZA_GRUP })).veri.kod, "grup_yok");
  const y = (await kur(B, { gun: 1 })).veri.grup;
  await katil(C, y.kod);
  t.mock.timers.tick(24 * 3600e3 + 1000);
  assert.equal((await durum(C)).grup, null);
  assert.equal((await katil(D, y.kod)).veri.kod, "grup_yok");
  t.mock.timers.tick(24 * 3600e3 + 1000);
  await env._konum.nesne.alarm();
  assert.equal(env._konum.depolama.m.size, 0);
});

test("grup: uygunsuz ad, geçersiz süre ve kod; yanlış kod denemesi ve grup kurma sınırlı", async () => {
  assert.equal((await kur(A, { gun: 90 })).durum, 400);
  assert.equal((await kur(A, { ad: "www.x.com" })).veri.kod, "ad_uygunsuz");
  env.AI = sahteAI({ metin: '{"uygun": false, "neden": "hakaret"}' });
  assert.equal((await kur(A)).veri.kod, "ad_uygunsuz");
  env.AI = sahteAI();
  assert.equal((await katil(A, "O0I1")).veri.kod, "grup_yok");
  for (let i = 0; i < GRUP_YANLIS_GUNLUK; i++) assert.equal((await katil(E, "ABCDEFGH")).veri.kod, "grup_yok");
  assert.equal((await katil(E, "ABCDEFGH")).veri.kod, "grup_sinir");
  const tohum = (i) => (i + 16).toString(16).padStart(64, "0");
  for (let i = 0; i < GRUP_IP_GUNLUK; i++) assert.equal((await kur(tohum(i))).durum, 200);
  assert.equal((await kur(tohum(GRUP_IP_GUNLUK))).veri.kod, "grup_sinir");
  assert.equal((await worker.fetch(istek("/v1/grup-kur", { ad: "x" }), env, {})).status, 401);
});

test("grup resmi: yalnız kurucu yükler, yalnız üyeler görür; üst verili/uygunsuz resim reddedilir; grupla birlikte silinir", async () => {
  const g = (await kur(A)).veri.grup, resim = b64(jpegTemiz());
  await katil(B, g.kod, "Lodos");
  const yukle = (t, x) => gonder("/v1/grup-resim-yukle", { b64: x }, t);
  assert.equal((await yukle(B, resim)).veri.kod, "grup_yok");
  assert.ok((await yukle(A, b64(jpegExif()))).durum >= 400);
  assert.equal((await yukle(A, b64(new Uint8Array(49 * 1024)))).durum, 413);
  env.AI = sahteAI({ gorsel: '{"uygun": false, "neden": "ciplaklik"}' });
  assert.equal((await yukle(A, resim)).veri.kod, "resim_uygunsuz");
  env.AI = sahteAI({ gorsel: new Error("yok") });
  assert.equal((await yukle(A, resim)).durum, 503);
  env.AI = sahteAI();
  const r = await yukle(A, resim);
  assert.ok(r.veri.grup.resim > 0);
  const gor = async (t) => (await gonder("/v1/grup-resim", {}, t)).veri.b64;
  assert.deepEqual([await gor(B), await gor(C)], [resim, null]);
  assert.equal((await yukle(A, null)).veri.grup.resim, null);
  assert.equal(await gor(B), null);
  await yukle(A, resim);
  await gonder("/v1/grup-ayril", {}, A);
  assert.ok(![...env._konum.depolama.m.keys()].some((k) => /^[fgu]:/.test(k)));
});
