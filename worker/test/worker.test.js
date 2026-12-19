import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { uyeKodu } from "../src/kimlik.js";
import {
  CIHAZ, GIZLI, IP, ONAY_DEPO, iyiGovde, sahteKV, sahteGitHub, ortam, istek, commitlenenler, b64, jpegTemiz,
} from "./yardimci.js";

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

const cagir = async (yol, govde, env = ortam(), sec) => {
  const y = await worker.fetch(istek(yol, govde, sec), env);
  return { durum: y.status, veri: y.status === 204 ? null : await y.json(), y };
};

test("GET /v1/saglik", async () => {
  const y = await worker.fetch(new Request("https://x.dev/v1/saglik"), ortam());
  assert.equal(y.status, 200);
  assert.deepEqual(await y.json(), { ok: true });
  assert.equal(y.headers.get("Access-Control-Allow-Origin"), "*");
});

test("OPTIONS ön kontrolü CORS başlıklarını döner", async () => {
  const y = await worker.fetch(new Request("https://x.dev/v1/koy-kaydi", { method: "OPTIONS" }), ortam());
  assert.equal(y.status, 204);
  assert.match(y.headers.get("Access-Control-Allow-Methods"), /POST/);
});

test("bilinmeyen yol 404, yanlış yöntem 405, bozuk JSON 400 (Türkçe)", async () => {
  assert.equal((await cagir("/v1/yok", {})).durum, 404);
  const y = await worker.fetch(new Request("https://x.dev/v1/koy-kaydi"), ortam());
  assert.equal(y.status, 405);
  const b = await cagir("/v1/koy-kaydi", "{bozuk");
  assert.equal(b.durum, 400);
  assert.equal(b.veri.hata, "Geçersiz JSON.");
});

test("çok büyük gövde 413", async () => {
  const r = await cagir("/v1/koy-kaydi", JSON.stringify({ x: "a".repeat(2_100_000) }));
  assert.equal(r.durum, 413);
  assert.equal(gh.cagrilar.length, 0);
});

test("koy kaydı: dal + commit + PR + etiket; dosyalarda cihaz anahtarı ve IP yok", async () => {
  const kv = sahteKV();
  const g = iyiGovde({
    fotolar: [
      { b64: b64(jpegTemiz()), tur: "jpeg", w: 1280, h: 960 },
      iyiGovde().fotolar[0],
    ],
  });
  const r = await cagir("/v1/koy-kaydi", g, ortam(kv));
  assert.equal(r.durum, 202);
  assert.equal(r.veri.durum, "onay-bekliyor");
  assert.match(r.veri.kayit_id, /^\d{8}-[0-9a-f]{8}$/);
  const id = r.veri.kayit_id;
  const kod = await uyeKodu(GIZLI, CIHAZ);

  // Çağrı sırası
  const ozet = gh.cagrilar.map((c) => `${c.yontem} ${new URL(c.url).pathname.replace(/^\/repos\/[^/]+\/[^/]+\//, "")}`);
  assert.deepEqual(ozet, [
    "GET git/ref/heads/main",
    "GET git/commits/anasha",
    "POST git/blobs",
    "POST git/blobs",
    "POST git/blobs",
    "POST git/trees",
    "POST git/commits",
    "POST git/refs",
    "POST pulls",
    "POST issues/42/labels",
  ]);

  // Ağaç: kayıt dosyası + 2 foto
  const agac = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/git/trees")).govde);
  assert.equal(agac.base_tree, "agacsha");
  assert.deepEqual(
    agac.tree.map((t) => t.path),
    [`kayitlar/sw7m9/${id}.json`, `foto/${id}-1.jpg`, `foto/${id}-2.webp`],
  );
  const ref = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/git/refs")).govde);
  assert.equal(ref.ref, `refs/heads/gonderi/${id}`);

  // Kayıt dosyası içeriği
  const kayit = JSON.parse(commitlenenler(gh.cagrilar)[0]);
  assert.deepEqual(Object.keys(kayit), [
    "id", "lat", "lon", "koy_adi", "derinlik_m", "dip", "tutuculuk", "notlar", "tarih", "uye", "fotolar",
    "uye_kodu", "olusturma", "riza_surum",
  ]);
  assert.equal(kayit.uye, `Üye #${kod.slice(0, 6)}`);
  assert.match(kayit.uye_kodu, /^[0-9a-f]{16}$/);
  assert.equal(kayit.uye_kodu, kod);
  assert.match(kayit.olusturma, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(kayit.riza_surum, "1.0");

  // Hiçbir GitHub isteğinde cihaz anahtarı veya IP yok
  for (const c of gh.cagrilar) {
    const metin = `${c.url} ${c.govde || ""}`;
    assert.ok(!metin.toLowerCase().includes(CIHAZ), `cihaz anahtarı sızdı: ${c.url}`);
    assert.ok(!metin.includes(IP), `IP sızdı: ${c.url}`);
  }
  for (const icerik of commitlenenler(gh.cagrilar)) {
    assert.ok(!icerik.includes(CIHAZ));
    assert.ok(!icerik.includes(IP));
  }

  // PR başlığı, gövdesi ve etiketi
  const pr = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/pulls")).govde);
  assert.equal(pr.title, "Koy kaydı: Kargı Koyu");
  assert.equal(pr.head, `gonderi/${id}`);
  assert.match(pr.body, /Moderatör kontrol listesi/);
  assert.match(pr.body, new RegExp(`github\\.com/${ONAY_DEPO}/blob/yenicommit/foto/${id}-1\\.jpg\\?raw=true`));
  assert.match(pr.body, new RegExp(`<!-- uye:${kod} -->`));
  const etiket = JSON.parse(gh.cagrilar.at(-1).govde);
  assert.deepEqual(etiket.labels, ["onay-bekliyor", "otomatik-onay"]);
  assert.match(pr.body, /Otomatik içerik denetimi/);
  // Gönderi tamamen gizli onay deposuna gider
  for (const c of gh.cagrilar) assert.ok(c.url.includes(`/repos/${ONAY_DEPO}/`), c.url);

  // KV: ham IP / cihaz anahtarı anahtar adlarında yok, 24 saat ömür
  for (const p of kv.putlar) {
    assert.ok(!p.a.includes(IP) && !p.a.includes(CIHAZ));
    assert.equal(p.secenek.expirationTtl, 86400);
  }
});

test("koy adı yoksa PR başlığı koordinat olur", async () => {
  const g = iyiGovde({ fotolar: [] });
  delete g.koy_adi;
  await cagir("/v1/koy-kaydi", g);
  const pr = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/pulls")).govde);
  assert.equal(pr.title, "Koy kaydı: 36.12345, 27.12345");
});

test("doğrulama hatası GitHub'a hiç gitmez", async () => {
  const r = await cagir("/v1/koy-kaydi", iyiGovde({ notlar: "mail: a@b.com" }));
  assert.equal(r.durum, 400);
  assert.match(r.veri.hata, /e-posta/);
  assert.equal(gh.cagrilar.length, 0);
});

test("hız sınırı: üye başına günde 10", async () => {
  const env = ortam(sahteKV());
  for (let i = 0; i < 10; i++) {
    const r = await cagir("/v1/koy-kaydi", iyiGovde({ fotolar: [] }), env, { ip: `198.51.100.${i}` });
    assert.equal(r.durum, 202);
  }
  const r = await cagir("/v1/koy-kaydi", iyiGovde({ fotolar: [] }), env, { ip: "198.51.100.99" });
  assert.equal(r.durum, 429);
  assert.ok(Number(r.y.headers.get("Retry-After")) > 0);
});

test("hız sınırı: IP başına günde 30", async () => {
  const env = ortam(sahteKV());
  for (let i = 0; i < 30; i++) {
    const cihaz = i.toString(16).padStart(64, "0");
    const r = await cagir("/v1/koy-kaydi", iyiGovde({ fotolar: [], cihaz_anahtari: cihaz }), env);
    assert.equal(r.durum, 202);
  }
  const r = await cagir("/v1/koy-kaydi", iyiGovde({ fotolar: [], cihaz_anahtari: "f".repeat(64) }), env);
  assert.equal(r.durum, 429);
});

test("GitHub hatası 502 ve Türkçe mesaj", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  const r = await cagir("/v1/koy-kaydi", iyiGovde({ fotolar: [] }));
  assert.equal(r.durum, 502);
  assert.match(r.veri.hata, /Veri merkezine/);
});

test("eksik yapılandırma 500", async () => {
  const env = ortam();
  delete env.GITHUB_TOKEN;
  const r = await cagir("/v1/koy-kaydi", iyiGovde(), env);
  assert.equal(r.durum, 500);
});

test("silme: kayıt yoksa kayit-yok", async () => {
  kur({ agac: [{ path: "kayitlar/.gitkeep", type: "blob", sha: "g" }] });
  const r = await cagir("/v1/sil", { cihaz_anahtari: CIHAZ });
  assert.equal(r.durum, 202);
  assert.deepEqual(r.veri, { durum: "kayit-yok" });
  assert.ok(!gh.cagrilar.some((c) => c.yontem === "POST"));
});

test("silme: 16 haneli kodla eşleşir; onay deposunda PR açılır, açık depoya yazılmaz", async () => {
  const kod = await uyeKodu(GIZLI, CIHAZ);
  const etiket = `Üye #${kod.slice(0, 6)}`;
  const benim = "20261201-aaaaaaaa"; // yayında, etiketi benim → dosyadan doğrulanır
  const baskasi = "20261202-bbbbbbbb"; // yayında, başka etiket → hiç okunmaz
  const benimYeni = "20261218-cccccccc"; // henüz index.json'da yok → okunur
  const carpisan = "20261203-dddddddd"; // aynı 6 hane, farklı 16 hane → silinmez
  const yalnizYayinda = "20261101-ffffffff"; // yalnızca açık depoda
  kur({
    agac: [
      { path: `kayitlar/sw7m9/${benim}.json`, type: "blob", sha: "s1" },
      { path: `kayitlar/sw7m9/${baskasi}.json`, type: "blob", sha: "s2" },
      { path: `kayitlar/sw7mb/${benimYeni}.json`, type: "blob", sha: "s3" },
      { path: `kayitlar/sw7mb/${carpisan}.json`, type: "blob", sha: "s4" },
      { path: `foto/${benim}-1.webp`, type: "blob", sha: "f1" },
      { path: `foto/${benim}-2.jpg`, type: "blob", sha: "f2" },
      { path: `foto/${baskasi}-1.webp`, type: "blob", sha: "f3" },
      { path: `foto/${carpisan}-1.webp`, type: "blob", sha: "f4" },
    ],
    bloblar: {
      s1: JSON.stringify({ id: benim, uye_kodu: kod }),
      s3: JSON.stringify({ id: benimYeni, uye_kodu: kod }),
      s4: JSON.stringify({ id: carpisan, uye_kodu: kod.slice(0, 6) + "0000000000" }),
    },
    yayinAgaci: [
      { path: `kayitlar/sw7m9/${benim}.json`, type: "blob", sha: "y1" },
      { path: `kayitlar/sw7m9/${yalnizYayinda}.json`, type: "blob", sha: "y9" },
      { path: `foto/${yalnizYayinda}-1.webp`, type: "blob", sha: "y10" },
    ],
    yayinBloblari: { y9: JSON.stringify({ id: yalnizYayinda, uye_kodu: kod }) },
    yayin: {
      surum: 1,
      kayitlar: [
        { id: benim, uye: etiket },
        { id: baskasi, uye: "Üye #000000" },
        { id: carpisan, uye: etiket },
      ],
    },
    prler: [
      { number: 7, head: { ref: "gonderi/20261219-dddddddd" }, body: `x <!-- uye:${kod} -->` },
      { number: 8, head: { ref: "gonderi/20261219-eeeeeeee" }, body: `x <!-- uye:${kod.slice(0, 6)}0000000000 -->` },
    ],
  });
  const env = ortam(sahteKV(), { YAYIN_URL: "https://ornek.github.io/veri-merkezi/index.json" });
  const r = await cagir("/v1/sil", { cihaz_anahtari: CIHAZ }, env);
  assert.equal(r.durum, 202);
  assert.deepEqual(r.veri, { durum: "silme-onay-bekliyor", kayit_sayisi: 3 });

  // Okunan bloblar: başkasınınki (etiket farklı) okunmadı
  const okunan = gh.cagrilar
    .filter((c) => c.yontem === "GET" && c.url.includes("/git/blobs/"))
    .map((c) => c.url.split("/").at(-1))
    .sort();
  assert.deepEqual(okunan, ["s1", "s3", "s4", "y9"]);

  // Silinen dosyalar yalnızca onay deposunda; çarpışan kayıt dokunulmadı
  const agac = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/git/trees")).govde);
  assert.ok(agac.tree.every((t) => t.sha === null));
  assert.deepEqual(agac.tree.map((t) => t.path).sort(), [
    `foto/${benim}-1.webp`,
    `foto/${benim}-2.jpg`,
    `kayitlar/sw7m9/${benim}.json`,
    `kayitlar/sw7mb/${benimYeni}.json`,
  ]);
  const pr = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/pulls") && c.yontem === "POST").govde);
  assert.match(pr.head, /^silme\//);
  assert.match(pr.title, new RegExp(etiket));
  assert.match(pr.body, /KVKK/);
  assert.ok(pr.body.includes(`kayitlar/sw7m9/${yalnizYayinda}.json`));
  assert.ok(pr.body.includes(`foto/${yalnizYayinda}-1.webp`));
  const lbl = gh.cagrilar.find((c) => c.url.endsWith("/issues/42/labels"));
  assert.deepEqual(JSON.parse(lbl.govde).labels, ["silme-talebi"]);

  // PR #7 kapatıldı, #8 (aynı 6 hane, farklı kod) dokunulmadı
  assert.ok(gh.cagrilar.some((c) => c.yontem === "PATCH" && c.url.endsWith("/pulls/7")));
  assert.ok(!gh.cagrilar.some((c) => c.url.endsWith("/pulls/8")));

  // Tüm yazmalar onay deposuna; açık depoya hiç yazılmadı
  for (const c of gh.cagrilar.filter((x) => x.yontem !== "GET"))
    assert.ok(c.url.includes(`/repos/${ONAY_DEPO}/`), c.url);
  for (const c of gh.cagrilar) assert.ok(!`${c.url} ${c.govde || ""}`.includes(CIHAZ));
});

test("silme: kayıt yalnızca açık depodaysa da onay deposunda (boş değişiklikli) PR açılır", async () => {
  const kod = await uyeKodu(GIZLI, CIHAZ);
  const id = "20261101-ffffffff";
  kur({
    yayinAgaci: [{ path: `kayitlar/sw7m9/${id}.json`, type: "blob", sha: "y9" }],
    yayinBloblari: { y9: JSON.stringify({ id, uye_kodu: kod }) },
  });
  const r = await cagir("/v1/sil", { cihaz_anahtari: CIHAZ });
  assert.deepEqual(r.veri, { durum: "silme-onay-bekliyor", kayit_sayisi: 1 });
  assert.ok(!gh.cagrilar.some((c) => c.url.endsWith("/git/trees") && c.yontem === "POST"));
  const commit = JSON.parse(gh.cagrilar.find((c) => c.url.endsWith("/git/commits") && c.yontem === "POST").govde);
  assert.equal(commit.tree, "agacsha"); // ağaç aynen; birleşince ayna eşitleme siler
  const pr = gh.cagrilar.find((c) => c.url.endsWith("/pulls") && c.yontem === "POST");
  assert.ok(pr.url.includes(`/repos/${ONAY_DEPO}/`));
  assert.ok(JSON.parse(pr.govde).body.includes(`kayitlar/sw7m9/${id}.json`));
});

test("silme: açık silme talebi varsa yenisi açılmaz", async () => {
  const kod = await uyeKodu(GIZLI, CIHAZ);
  kur({ prler: [{ number: 9, head: { ref: "silme/20261219-12345678" }, body: `<!-- uye:${kod} -->` }] });
  const r = await cagir("/v1/sil", { cihaz_anahtari: CIHAZ });
  assert.deepEqual(r.veri, { durum: "silme-onay-bekliyor" });
  assert.ok(!gh.cagrilar.some((c) => c.yontem === "POST"));
});

test("bildirim: 'bildirim' etiketli issue açılır", async () => {
  const r = await cagir("/v1/bildir", { kayit_id: "20261201-aaaaaaaa", neden: "uygunsuz", aciklama: "Reklam yazısı var" });
  assert.equal(r.durum, 202);
  const c = gh.cagrilar.find((x) => x.yontem === "POST" && x.url.endsWith("/issues"));
  const g = JSON.parse(c.govde);
  assert.deepEqual(g.labels, ["bildirim"]);
  assert.match(g.title, /20261201-aaaaaaaa/);
  assert.ok(!c.govde.includes(IP));
  assert.ok(c.url.includes(`/repos/${ONAY_DEPO}/issues`));
});
