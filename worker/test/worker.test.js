import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { uyeKodu } from "../src/kimlik.js";
import { kayitDosyasiDogrula, API_ALANLARI } from "../../scripts/lib/kayit.js";
import {
  CIHAZ, CIHAZ2, CIHAZ3, GIZLI, ADMIN, IP, ONAY_DEPO, YAYIN_DEPO,
  iyiGovde, sahteGitHub, sahteAI, ortam, istek, b64, jpegTemiz,
} from "./yardimci.js";

const asilFetch = globalThis.fetch;
let gh;
let env;
const kur = (durum, ek) => {
  gh = sahteGitHub(durum);
  globalThis.fetch = gh.fetchFn;
  env = ortam(ek);
};
beforeEach(() => kur());
afterEach(() => {
  globalThis.fetch = asilFetch;
});

const cagir = async (yol, govde, sec) => {
  const y = await worker.fetch(istek(yol, govde, sec), env, { waitUntil() {} });
  return { durum: y.status, veri: y.status === 204 ? null : await y.json(), y };
};
const olustur = async (ek = {}, sec) => cagir("/v1/koy-kaydi", iyiGovde(ek), sec);
const liste = async (sorgu = "") => (await cagir(`/v1/kayitlar${sorgu}`)).veri.kayitlar;
const yayinYollari = () => [...gh.dosyalar(YAYIN_DEPO).keys()].sort();
const onayYollari = () => [...gh.dosyalar(ONAY_DEPO).keys()].sort();
const yonetici = { basliklar: { Authorization: `Bearer ${ADMIN}` } };

// ---------- temel ----------
test("GET /v1/saglik, OPTIONS, 404/405, bozuk JSON, 413", async () => {
  assert.deepEqual((await cagir("/v1/saglik")).veri, { ok: true });
  const o = await worker.fetch(new Request("https://x.dev/v1/koy-kaydi", { method: "OPTIONS" }), env);
  assert.equal(o.status, 204);
  assert.equal(o.headers.get("Access-Control-Allow-Origin"), null, "Origin yoksa CORS izni yok");
  assert.equal((await cagir("/v1/yok", {})).durum, 404);
  assert.equal((await cagir("/v1/koy-kaydi")).durum, 405);
  assert.equal((await cagir("/v1/koy-kaydi", "{bozuk")).veri.hata, "Geçersiz JSON.");
  assert.equal((await cagir("/v1/koy-kaydi", JSON.stringify({ x: "a".repeat(2_100_000) }))).durum, 413);
});

// ---------- anında yayın ----------
test("kayıt anında yayınlanır: 201, açık arşive commit, GET'te görünür", async () => {
  const r = await olustur({ fotolar: [{ b64: b64(jpegTemiz()), tur: "jpeg", w: 1280, h: 960 }] });
  assert.equal(r.durum, 201);
  assert.equal(r.veri.durum, "yayinda");
  const id = r.veri.kayit_id;
  assert.match(id, /^\d{8}-[0-9a-f]{8}$/);
  const k = r.veri.kayit;
  assert.deepEqual(Object.keys(k), API_ALANLARI);
  assert.deepEqual(k.fotolar, [`https://raw.githubusercontent.com/${YAYIN_DEPO}/main/foto/${id}-1.jpg`]);
  const kod = await uyeKodu(GIZLI, CIHAZ);
  assert.equal(k.uye, `Üye #${kod.slice(0, 6)}`);
  assert.equal(k.faydali, 0);
  assert.match(k.olusturma, /^\d{4}-\d{2}-\d{2}$/);

  // Açık arşivde dosyalar; kayıt dosyası şemaya uygun ve uye_kodu içermiyor
  assert.deepEqual(yayinYollari(), [`foto/${id}-1.jpg`, `kayitlar/sw7m9/${id}.json`]);
  const dosya = JSON.parse(gh.metin(YAYIN_DEPO, `kayitlar/sw7m9/${id}.json`));
  assert.deepEqual(kayitDosyasiDogrula(dosya), []);
  assert.ok(!JSON.stringify(dosya).includes(kod));
  // PR yok, gizli depoya yazılmadı
  assert.ok(!gh.cagrilar.some((c) => c.url.includes("/pulls")));
  assert.equal(onayYollari().length, 0);

  const l = await liste();
  assert.deepEqual(l.map((x) => x.id), [id]);
  assert.deepEqual(l[0], k);
});

test("hiçbir yanıtta, arşivde veya depoda cihaz anahtarı / IP / 16 haneli kod sızmaz", async () => {
  const r = await olustur();
  const kod = await uyeKodu(GIZLI, CIHAZ);
  const getir = await cagir("/v1/kayitlar");
  for (const metin of [JSON.stringify(r.veri), JSON.stringify(getir.veri)]) {
    assert.ok(!metin.includes(kod), "16 haneli kod sızdı");
    assert.ok(!metin.includes("uye_kodu"));
  }
  for (const c of gh.cagrilar) {
    const m = `${c.url} ${c.govde || ""}`;
    assert.ok(!m.includes(CIHAZ) && !m.includes(IP) && !m.includes(kod), c.url);
  }
  const depo = JSON.stringify([...env._depolama.m]);
  assert.ok(!depo.includes(CIHAZ) && !depo.includes(IP));
});

test("isteğe bağlı alanlar: yalnız foto, yalnız derinlik, yalnız dip; hiçbiri yoksa 400", async () => {
  const sadece = (ek) => {
    const g = iyiGovde(ek);
    delete g.koy_adi;
    delete g.notlar;
    delete g.tutuculuk;
    return g;
  };
  let g = sadece({});
  delete g.derinlik_m;
  delete g.dip;
  assert.equal((await cagir("/v1/koy-kaydi", g)).durum, 201);
  const k = (await liste())[0];
  assert.equal(k.derinlik_m, null);
  assert.deepEqual(k.dip, []);
  assert.equal(k.koy_adi, null);

  g = sadece({ fotolar: [] });
  delete g.dip;
  assert.equal((await cagir("/v1/koy-kaydi", g)).durum, 201);
  g = sadece({ fotolar: [] });
  delete g.derinlik_m;
  assert.equal((await cagir("/v1/koy-kaydi", g)).durum, 201);
  g = sadece({ fotolar: [], dip: [] });
  delete g.derinlik_m;
  const r = await cagir("/v1/koy-kaydi", g);
  assert.equal(r.durum, 400);
  assert.match(r.veri.hata, /En az bir/);
});

test("dal ilerlemişse (ref çakışması) commit yeniden denenir", async () => {
  kur({ cakisma: 1 });
  const r = await olustur();
  assert.equal(r.durum, 201);
  assert.equal(gh.cagrilar.filter((c) => c.yontem === "PATCH").length, 2);
  assert.equal(yayinYollari().length, 2);
});

test("GitHub hatası 502 ve kayıt canlı depoya girmez", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  const r = await olustur();
  assert.equal(r.durum, 502);
  globalThis.fetch = gh.fetchFn;
  assert.equal((await liste()).length, 0);
});

// ---------- süzgeç ----------
test("uygunsuz görsel / metin → 422, hiçbir şey saklanmaz", async () => {
  kur({}, { AI: sahteAI({ gorsel: '{"uygun": false, "neden": "alkol"}' }) });
  let r = await olustur();
  assert.equal(r.durum, 422);
  assert.deepEqual(r.veri, { hata: "Uygunsuz görsel reddedildi", kod: "uygunsuz_gorsel", neden: "alkol" });
  assert.equal(gh.cagrilar.length, 0);
  assert.equal((await liste()).length, 0);

  kur({}, { AI: sahteAI({ metin: '{"uygun": false, "neden": "uyusturucu"}' }) });
  r = await olustur();
  assert.equal(r.durum, 422);
  assert.deepEqual(r.veri, { hata: "Uygunsuz metin reddedildi", kod: "uygunsuz_metin", neden: "uyusturucu" });
  assert.equal(gh.cagrilar.length, 0);
});

test("alakasız fotoğraf ve AI hatası kabul edilir (fail-open, denetlenemedi işaretlenir)", async () => {
  kur({}, { AI: sahteAI({ gorsel: '{"uygun": false, "neden": "alakasiz"}' }) });
  let r = await olustur();
  assert.equal(r.durum, 201);
  assert.equal(env._depolama.m.get(`k:${r.veri.kayit_id}`).denetlenemedi, false);

  for (const ai of [sahteAI({ gorsel: new Error("kota bitti") }), sahteAI({ gorsel: "anlamsız yanıt" }), undefined]) {
    kur({}, { AI: ai });
    r = await olustur();
    assert.equal(r.durum, 201);
    assert.equal(env._depolama.m.get(`k:${r.veri.kayit_id}`).denetlenemedi, true);
    assert.ok(!("denetlenemedi" in r.veri.kayit));
  }
});

// ---------- GET süzme ----------
test("GET ?lat&lon&r mesafeye göre süzer; geçersiz parametre 400; önbellek başlığı", async () => {
  await olustur();
  await olustur({ lat: 37.03, lon: 27.4, cihaz_anahtari: CIHAZ2 });
  assert.equal((await liste()).length, 2);
  assert.equal((await liste("?lat=37.03&lon=27.40&r=1000")).length, 1);
  assert.equal((await liste("?lat=36.5&lon=27.2&r=200000")).length, 2);
  assert.equal((await cagir("/v1/kayitlar?lat=37")).durum, 400);
  assert.equal((await cagir("/v1/kayitlar?lat=37&lon=27&r=-5")).durum, 400);
  const y = await cagir("/v1/kayitlar");
  assert.equal(y.veri.surum, 2);
  assert.match(y.y.headers.get("Cache-Control"), /max-age=60/);
});

// ---------- silme ----------
test("kayit-sil: sahibi siler (arşivden de), başkası 403, olmayan 404", async () => {
  const { veri } = await olustur();
  const id = veri.kayit_id;
  let r = await cagir("/v1/kayit-sil", { kayit_id: id, cihaz_anahtari: CIHAZ2 });
  assert.equal(r.durum, 403);
  assert.deepEqual(r.veri, { hata: "Bu kayıt size ait değil" });
  assert.equal(yayinYollari().length, 2);

  r = await cagir("/v1/kayit-sil", { kayit_id: id, cihaz_anahtari: CIHAZ });
  assert.deepEqual([r.durum, r.veri], [200, { durum: "silindi" }]);
  assert.deepEqual(yayinYollari(), []);
  assert.equal((await liste()).length, 0);
  assert.equal((await cagir("/v1/kayit-sil", { kayit_id: id, cihaz_anahtari: CIHAZ })).durum, 404);
});

test("/v1/sil: üyenin tüm kayıtları (gizli olanlar dahil) anında silinir", async () => {
  const a = (await olustur()).veri.kayit_id;
  const b = (await olustur({ lat: 37.03, lon: 27.4 })).veri.kayit_id;
  const baskasi = (await olustur({ cihaz_anahtari: CIHAZ2 })).veri.kayit_id;
  // b gizlensin (kişisel veri bildirimi)
  await cagir("/v1/bildir", { kayit_id: b, neden: "kisisel_veri", aciklama: "" });
  assert.ok(onayYollari().some((y) => y.startsWith(`gizlenen/${b}/`)));

  const r = await cagir("/v1/sil", { cihaz_anahtari: CIHAZ });
  assert.deepEqual([r.durum, r.veri], [200, { durum: "silindi", adet: 2 }]);
  assert.ok(yayinYollari().every((y) => y.includes(baskasi)));
  assert.ok(!onayYollari().some((y) => y.startsWith("gizlenen/")));
  assert.deepEqual((await liste()).map((k) => k.id), [baskasi]);
  assert.ok(![...env._depolama.m.keys()].some((x) => x.includes(a) || x.includes(b)));

  assert.deepEqual((await cagir("/v1/sil", { cihaz_anahtari: CIHAZ3 })).veri, { durum: "silindi", adet: 0 });
});

// ---------- bildirim ----------
test("bildirim: 3 farklı kişide gizlenir, aynı kişi iki kez sayılmaz, kopya gizli depoya taşınır", async () => {
  const id = (await olustur()).veri.kayit_id;
  const bildir = (cihaz, ip = IP) =>
    cagir("/v1/bildir", { kayit_id: id, neden: "yanlis", aciklama: "Derinlik yanlış", ...(cihaz ? { cihaz_anahtari: cihaz } : {}) }, { ip });
  assert.deepEqual((await bildir(CIHAZ2)).veri, { durum: "alindi" });
  await bildir(CIHAZ2);
  await bildir(null, "198.51.100.1");
  assert.equal((await liste()).length, 1, "2 farklı bildirimde hâlâ yayında");
  await bildir(CIHAZ3);
  assert.equal((await liste()).length, 1, "aynı IP'den yeni cihaz anahtarı ayrı kişi sayılmaz");
  await bildir(CIHAZ3, "198.51.100.2");
  assert.equal((await liste()).length, 0, "3. farklı bildirimde gizlendi");
  assert.deepEqual(yayinYollari(), []);
  assert.deepEqual(onayYollari(), [`gizlenen/${id}/${id}-1.webp`, `gizlenen/${id}/kayit.json`]);
  const kopya = JSON.parse(gh.metin(ONAY_DEPO, `gizlenen/${id}/kayit.json`));
  assert.equal(kopya.gizlenme.neden, "yanlis");
  // Her bildirim bir Issue; sonuncusu gizlendiğini söyler
  const issuelar = gh.cagrilar.filter((c) => c.yontem === "POST" && c.url.endsWith(`${ONAY_DEPO}/issues`));
  assert.equal(issuelar.length, 5);
  const son = JSON.parse(issuelar.at(-1).govde);
  assert.deepEqual(son.labels, ["bildirim"]);
  assert.match(son.body, /otomatik gizlendi/);
  assert.ok(!issuelar.some((c) => c.govde.includes(IP) || c.govde.includes(CIHAZ2)));
  // Gizli kayda faydalı oyu verilemez
  assert.equal((await cagir("/v1/faydali", { kayit_id: id, cihaz_anahtari: CIHAZ2 })).durum, 404);
});

test("bildirim: kişisel veri nedeni tek bildirimde gizler; olmayan kayıt 404", async () => {
  const id = (await olustur()).veri.kayit_id;
  await cagir("/v1/bildir", { kayit_id: id, neden: "kisisel_veri", aciklama: "Yüz görünüyor" });
  assert.equal((await liste()).length, 0);
  assert.equal((await cagir("/v1/bildir", { kayit_id: "20200101-00000000", neden: "diger" })).durum, 404);
});

// ---------- faydalı ----------
test("faydalı: üye başına tek oy, ikinci basış geri alır", async () => {
  const id = (await olustur()).veri.kayit_id;
  const oy = (c) => cagir("/v1/faydali", { kayit_id: id, cihaz_anahtari: c });
  assert.deepEqual((await oy(CIHAZ2)).veri, { faydali: 1, benim: true });
  assert.deepEqual((await oy(CIHAZ3)).veri, { faydali: 2, benim: true });
  assert.deepEqual((await oy(CIHAZ2)).veri, { faydali: 1, benim: false });
  assert.equal((await liste())[0].faydali, 1);
  assert.equal((await cagir("/v1/faydali", { kayit_id: "20200101-00000000", cihaz_anahtari: CIHAZ })).durum, 404);
});

// ---------- hız sınırı ----------
test("hız sınırı: üye başına günde 10 kayıt", async () => {
  for (let i = 0; i < 10; i++) assert.equal((await olustur({ fotolar: [] }, { ip: `198.51.100.${i}` })).durum, 201);
  const r = await olustur({ fotolar: [] }, { ip: "198.51.100.99" });
  assert.equal(r.durum, 429);
  assert.ok(Number(r.y.headers.get("Retry-After")) > 0);
});

// ---------- yönetici ----------
test("yönetici: yetkisiz 401; gizliler, geri yükleme ve silme", async () => {
  assert.equal((await cagir("/v1/yonetim/gizliler")).durum, 401);
  assert.equal((await cagir("/v1/yonetim/gizliler", undefined, { basliklar: { Authorization: "Bearer yanlis" } })).durum, 401);

  const id = (await olustur()).veri.kayit_id;
  await cagir("/v1/bildir", { kayit_id: id, neden: "kisisel_veri" });
  assert.deepEqual((await cagir("/v1/yonetim/gizliler", undefined, yonetici)).veri.kayitlar.map((k) => k.id), [id]);

  const r = await cagir("/v1/yonetim/geri-yukle", { kayit_id: id }, yonetici);
  assert.equal(r.durum, 200);
  assert.equal(r.veri.durum, "geri-yuklendi");
  assert.deepEqual(yayinYollari(), [`foto/${id}-1.webp`, `kayitlar/sw7m9/${id}.json`]);
  assert.deepEqual(onayYollari(), []);
  assert.equal((await liste()).length, 1);
  assert.equal((await cagir("/v1/yonetim/geri-yukle", { kayit_id: id }, yonetici)).durum, 409);

  assert.deepEqual((await cagir("/v1/yonetim/sil", { kayit_id: id }, yonetici)).veri, { durum: "silindi" });
  assert.deepEqual(yayinYollari(), []);
  assert.equal((await liste()).length, 0);
});

test("yönetici: eski akıştan kaydı içe aktarma", async () => {
  const kayit = {
    id: "20261219-612fc427", lat: 38.4407, lon: 26.98912, koy_adi: null, derinlik_m: 2, dip: ["kum"],
    tutuculuk: null, notlar: "", tarih: "2026-12", uye_kodu: "adbfaf9562334a41", olusturma: "2026-12-19", riza_surum: "1.0",
  };
  const r = await cagir("/v1/yonetim/ice-aktar", { kayit, fotolar: [{ b64: b64(jpegTemiz()), tur: "jpeg" }] }, yonetici);
  assert.equal(r.durum, 201);
  assert.equal(r.veri.kayit.uye, "Üye #adbfaf");
  assert.ok(yayinYollari().includes("foto/20261219-612fc427-1.jpg"));
  assert.equal((await liste())[0].id, "20261219-612fc427");
  assert.ok(!JSON.stringify(await liste()).includes("adbfaf9562334a41"));
});
