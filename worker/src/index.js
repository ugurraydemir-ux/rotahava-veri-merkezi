// RotaHava Veri Merkezi — Cloudflare Worker
// Uç noktalar: POST /v1/koy-kaydi, POST /v1/sil, POST /v1/bildir, GET /v1/saglik
// KVKK: cihaz_anahtari ve IP adresi hiçbir yere yazılmaz; yalnızca HMAC özetleri kullanılır.
import { koyKaydiDogrula, silDogrula, bildirDogrula, IstekHatasi } from "./dogrulama.js";
import { uyeKodu, ipOzeti, gunDamgasi, tarihDamgasi, kayitIdUret, geceYarisinaSaniye } from "./kimlik.js";
import { GitHub } from "./github.js";
import { gonderiDenetle, MODEL } from "./moderasyon.js";
import { kayitDosyasiOlustur, kayitYolu, uyeEtiketi } from "../../scripts/lib/kayit.js";
import {
  gonderiBasligi, gonderiGovdesi, silmeGovdesi, bildirimBasligi, bildirimGovdesi, uyeIsareti,
} from "./pr-govde.js";
import {
  MAX_GOVDE_BAYT, SINIR, ETIKET, OTOMATIK_ONAY_BEKLEME_MS, CRON_MAX_BIRLESTIRME,
} from "../../scripts/lib/sabitler.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(veri, durum = 200, ek = {}) {
  return new Response(JSON.stringify(veri), {
    status: durum,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...ek },
  });
}
const hataYaniti = (durum, mesaj, ek, ekVeri) => json({ hata: mesaj, ...ekVeri }, durum, ek);

async function govdeOku(istek) {
  const beyan = Number(istek.headers.get("Content-Length") || 0);
  if (beyan > MAX_GOVDE_BAYT) throw new IstekHatasi(413, "İstek çok büyük.");
  const bayt = await istek.arrayBuffer();
  if (bayt.byteLength > MAX_GOVDE_BAYT) throw new IstekHatasi(413, "İstek çok büyük.");
  try {
    return JSON.parse(new TextDecoder().decode(bayt));
  } catch {
    throw new IstekHatasi(400, "Geçersiz JSON.");
  }
}

function ortamiDenetle(env) {
  if (!env.GITHUB_TOKEN || !env.HMAC_SECRET || !env.RATE || !env.ONAY_REPO || !env.YAYIN_REPO)
    throw new IstekHatasi(500, "Sunucu yapılandırması eksik.");
}

const istemciIp = (istek) => istek.headers.get("CF-Connecting-IP") || "yerel";

/** Sayaçları okur; biri dolmuşsa 429 fırlatır, değilse hepsini birer artırır. */
async function sinirUygula(kv, sayaclar) {
  const degerler = await Promise.all(sayaclar.map(([a]) => kv.get(a)));
  sayaclar.forEach(([, limit], i) => {
    if (parseInt(degerler[i] || "0", 10) >= limit)
      throw new IstekHatasi(429, "Günlük gönderim sınırına ulaştınız. Lütfen yarın tekrar deneyin.", {
        "Retry-After": String(geceYarisinaSaniye()),
      });
  });
  await Promise.all(
    sayaclar.map(([a], i) => kv.put(a, String(parseInt(degerler[i] || "0", 10) + 1), { expirationTtl: 86400 })),
  );
}

// Tüm PR, dal ve Issue'lar GİZLİ onay deposunda (ONAY_REPO) açılır.
// Açık yayın deposu (YAYIN_REPO) yalnızca silme taramasında okunur; Worker oraya yazmaz.
const onayGH = (env) => new GitHub({ token: env.GITHUB_TOKEN, depo: env.ONAY_REPO });
const yayinGH = (env) => new GitHub({ token: env.GITHUB_TOKEN, depo: env.YAYIN_REPO });
const anaDal = (env) => env.GITHUB_BRANCH || "main";

// ---------- POST /v1/koy-kaydi ----------
async function koyKaydi(istek, env) {
  const g = await govdeOku(istek);
  const { veri, cihazAnahtari, fotolar } = koyKaydiDogrula(g);
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  const gun = gunDamgasi();
  const ipH = await ipOzeti(env.HMAC_SECRET, istemciIp(istek), gun);
  await sinirUygula(env.RATE, [
    [`ip:${ipH}:${gun}`, SINIR.ipGunluk],
    [`u:${kod}:${gun}`, SINIR.uyeGunluk],
  ]);

  // Otomatik içerik denetimi. Uygunsuzsa hiçbir şey saklanmaz, PR açılmaz.
  const denetim = await gonderiDenetle(env.AI, { fotolar, metinler: [veri.koy_adi, veri.notlar] });
  if (denetim.karar === "ret-gorsel")
    throw new IstekHatasi(422, "Uygunsuz görsel reddedildi", undefined, { kod: "uygunsuz_gorsel", neden: denetim.neden });
  if (denetim.karar === "ret-metin")
    throw new IstekHatasi(422, "Uygunsuz metin reddedildi", undefined, { kod: "uygunsuz_metin", neden: denetim.neden });

  const id = kayitIdUret();
  const kayit = kayitDosyasiOlustur(veri, {
    id, uyeKodu: kod, olusturma: tarihDamgasi(), fotoTurleri: fotolar.map((f) => f.tur),
  });
  const yol = kayitYolu(id, kayit.lat, kayit.lon);
  const dosyalar = [
    { yol, icerik: JSON.stringify(kayit, null, 2) + "\n", kodlama: "utf-8" },
    ...fotolar.map((f, i) => ({ yol: kayit.fotolar[i], icerik: f.b64, kodlama: "base64" })),
  ];

  const gh = onayGH(env);
  const dal = `gonderi/${id}`;
  const taban = await gh.dalDurumu(anaDal(env));
  const baslik = gonderiBasligi(kayit);
  const { commitSha } = await gh.cokluCommit({ taban, dal, mesaj: baslik, dosyalar });
  const pr = await gh.prAc({
    baslik,
    dal,
    taban: anaDal(env),
    govde: gonderiGovdesi({ kayit, kayitYolu: yol, depo: env.ONAY_REPO, commitSha, denetim, model: MODEL }),
  });
  await gh.etiketEkle(pr.number, [ETIKET.onay, denetim.karar === "otomatik" ? ETIKET.otomatik : ETIKET.elle]);
  return json({ kayit_id: id, durum: "onay-bekliyor" }, 202);
}

// ---------- POST /v1/sil ----------
const KAYIT_DOSYA_RE = /^kayitlar\/[^/]+\/(\d{8}-[0-9a-f]{8})\.json$/;
const MAX_BLOB_OKUMA = 40; // Workers alt istek sınırı için

/** Yayındaki index.json'dan id → "Üye #xxxxxx" haritası (ön eleme için). */
async function yayindakiEtiketler(env) {
  if (!env.YAYIN_URL) return null;
  try {
    const y = await fetch(env.YAYIN_URL, { headers: { "Cache-Control": "no-cache" } });
    if (!y.ok) return null;
    const veri = await y.json();
    return new Map((veri.kayitlar || []).map((k) => [k.id, k.uye]));
  } catch {
    return null;
  }
}

const kayitGirdileri = (girdiler) =>
  girdiler
    .filter((e) => e.type === "blob" && KAYIT_DOSYA_RE.test(e.path))
    .map((e) => ({ yol: e.path, id: KAYIT_DOSYA_RE.exec(e.path)[1], sha: e.sha }));

async function sil(istek, env) {
  const g = await govdeOku(istek);
  const { cihazAnahtari } = silDogrula(g);
  const kod = await uyeKodu(env.HMAC_SECRET, cihazAnahtari);
  const gun = gunDamgasi();
  const ipH = await ipOzeti(env.HMAC_SECRET, istemciIp(istek), gun);
  await sinirUygula(env.RATE, [[`sil:${ipH}:${gun}`, SINIR.silIpGunluk]]);

  const gh = onayGH(env);
  const isaret = uyeIsareti(kod);

  // 1) Onay deposundaki açık PR'lar: zaten açık silme talebi varsa yenisini açma;
  //    bu üyenin bekleyen gönderilerini kapat ve dallarını sil.
  const prler = await gh.acikPrler();
  if (prler.some((p) => p.head?.ref?.startsWith("silme/") && (p.body || "").includes(isaret)))
    return json({ durum: "silme-onay-bekliyor" }, 202);
  const kapatilan = [];
  for (const p of prler) {
    if (!p.head?.ref?.startsWith("gonderi/") || !(p.body || "").includes(isaret)) continue;
    await gh.yorumYaz(p.number, "Üye silme talebinde bulundu; gönderi otomatik olarak kapatıldı.");
    await gh.prKapat(p.number);
    await gh.dalSil(p.head.ref).catch(() => {});
    kapatilan.push(p.number);
  }

  // 2) Onay deposu main (onaylı her şeyin aynası) + yayın deposu main taranır.
  const taban = await gh.dalDurumu(anaDal(env));
  const onayAgaci = (await gh.agacListesi(taban.agacSha)).girdiler;
  let yayinAgaci = [];
  const ygh = yayinGH(env);
  try {
    yayinAgaci = (await ygh.agacListesi((await ygh.dalDurumu(anaDal(env))).agacSha)).girdiler;
  } catch (e) {
    if (!e.githubDurum) throw e;
    console.error("yayın deposu okunamadı:", e.message);
  }

  const adaylar = new Map(); // id → { onay?, yayin? }
  for (const k of kayitGirdileri(onayAgaci)) adaylar.set(k.id, { ...adaylar.get(k.id), onay: k });
  for (const k of kayitGirdileri(yayinAgaci)) adaylar.set(k.id, { ...adaylar.get(k.id), yayin: k });

  // index.json'daki 6 haneli etiket ön eleme yapar; kesin eşleşme dosyadaki 16 haneli uye_kodu ile.
  const yayindaki = await yayindakiEtiketler(env);
  const etiket = uyeEtiketi(kod);
  const okunacak = [...adaylar].filter(([id]) => !yayindaki || !yayindaki.has(id) || yayindaki.get(id) === etiket);
  if (okunacak.length > MAX_BLOB_OKUMA)
    throw new IstekHatasi(503, "Silme talebi şu an işlenemedi. Lütfen birkaç dakika sonra tekrar deneyin.");

  const eslesen = [];
  for (const [id, a] of okunacak) {
    try {
      const metin = a.onay ? await gh.blobMetni(a.onay.sha) : await ygh.blobMetni(a.yayin.sha);
      if (JSON.parse(metin).uye_kodu === kod) eslesen.push({ id, ...a });
    } catch (e) {
      if (e.githubDurum) throw e;
    }
  }

  if (eslesen.length === 0)
    return json({ durum: kapatilan.length ? "bekleyen-gonderiler-kapatildi" : "kayit-yok" }, 202);

  // 3) Onay deposunda silme PR'ı. Yalnızca yayında kalmış dosyalar, PR birleşince
  //    aktar.yml'nin ayna (mirror) eşitlemesiyle yayından da silinir.
  const silinecek = [];
  const yalnizYayinda = [];
  for (const k of eslesen) {
    if (k.onay) {
      silinecek.push(k.onay.yol);
      for (const e of onayAgaci) if (e.type === "blob" && e.path.startsWith(`foto/${k.id}-`)) silinecek.push(e.path);
    } else {
      yalnizYayinda.push(k.yayin.yol);
      for (const e of yayinAgaci) if (e.type === "blob" && e.path.startsWith(`foto/${k.id}-`)) yalnizYayinda.push(e.path);
    }
  }
  const dal = `silme/${kayitIdUret()}`;
  const baslik = `Silme talebi: ${etiket} (${eslesen.length} kayıt)`;
  await gh.cokluCommit({ taban, dal, mesaj: baslik, dosyalar: silinecek.map((yol) => ({ yol, sil: true })) });
  const pr = await gh.prAc({
    baslik,
    dal,
    taban: anaDal(env),
    govde: silmeGovdesi({
      uyeKodu: kod,
      kayitlar: eslesen.map((k) => k.id),
      silinenDosyalar: silinecek,
      yalnizYayinda,
      kapatilanPrler: kapatilan,
    }),
  });
  await gh.etiketEkle(pr.number, [ETIKET.silme]);
  return json({ durum: "silme-onay-bekliyor", kayit_sayisi: eslesen.length }, 202);
}

// ---------- POST /v1/bildir ----------
async function bildir(istek, env) {
  const g = await govdeOku(istek);
  const b = bildirDogrula(g);
  const gun = gunDamgasi();
  const ipH = await ipOzeti(env.HMAC_SECRET, istemciIp(istek), gun);
  await sinirUygula(env.RATE, [[`bildir:${ipH}:${gun}`, SINIR.bildirIpGunluk]]);
  await onayGH(env).issueAc({ baslik: bildirimBasligi(b), govde: bildirimGovdesi(b), etiketler: [ETIKET.bildirim] });
  return json({ durum: "alindi" }, 202);
}

// ---------- Cron: 2 dakikayı dolduran temiz PR'ları birleştir ----------
const kontrolIsareti = (sha, sonuc) => `<!-- kontrol:${sha} sonuc:${sonuc} -->`;

/**
 * "otomatik-onay" veya "silme-talebi" etiketli, en az 2 dakikalık, "elle-kontrol" etiketi olmayan
 * ve pr-kontrol iş akışı mevcut commit için başarılı olan PR'ları squash ile birleştirir.
 * Alt istek: 1 (liste) + PR başına en fazla 3 → en fazla 31.
 */
export async function otomatikBirlestir(env, simdi = Date.now()) {
  const gh = onayGH(env);
  const prler = await gh.acikPrler();
  const adaylar = prler
    .filter((p) => {
      const etiketler = (p.labels || []).map((l) => l.name);
      if (etiketler.includes(ETIKET.elle) || p.draft) return false;
      if (!etiketler.includes(ETIKET.otomatik) && !etiketler.includes(ETIKET.silme)) return false;
      if (p.head?.repo?.full_name !== env.ONAY_REPO) return false;
      if (!/^(gonderi|silme)\//.test(p.head.ref)) return false;
      return simdi - Date.parse(p.created_at) >= OTOMATIK_ONAY_BEKLEME_MS;
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .slice(0, CRON_MAX_BIRLESTIRME);

  const sonuc = { birlestirilen: [], bekleyen: [] };
  for (const p of adaylar) {
    const yorumlar = await gh.prYorumlari(p.number);
    const son = [...yorumlar]
      .reverse()
      .find((y) => y.user?.login === "github-actions[bot]" && (y.body || "").includes(`<!-- kontrol:${p.head.sha} `));
    if (!son || !son.body.includes(kontrolIsareti(p.head.sha, "basarili"))) {
      sonuc.bekleyen.push(p.number);
      continue;
    }
    try {
      await gh.prBirlestir(p.number, p.head.sha);
    } catch (e) {
      if ([405, 409, 422].includes(e.githubDurum)) {
        sonuc.bekleyen.push(p.number);
        continue;
      }
      throw e;
    }
    await gh.dalSil(p.head.ref).catch(() => {});
    sonuc.birlestirilen.push(p.number);
  }
  return sonuc;
}

// ---------- Yönlendirme ----------
const YOLLAR = {
  "POST /v1/koy-kaydi": koyKaydi,
  "POST /v1/sil": sil,
  "POST /v1/bildir": bildir,
};

async function yonlendir(istek, env) {
  const { pathname } = new URL(istek.url);
  if (istek.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (pathname === "/v1/saglik") {
    if (istek.method !== "GET" && istek.method !== "HEAD") return hataYaniti(405, "Bu yöntem desteklenmiyor.");
    return json({ ok: true });
  }
  const isleyici = YOLLAR[`${istek.method} ${pathname}`];
  if (!isleyici) {
    const yolVar = Object.keys(YOLLAR).some((k) => k.endsWith(` ${pathname}`));
    return yolVar ? hataYaniti(405, "Bu yöntem desteklenmiyor.") : hataYaniti(404, "Bulunamadı.");
  }
  ortamiDenetle(env);
  return isleyici(istek, env);
}

export default {
  async scheduled(_olay, env, ctx) {
    ctx.waitUntil(
      otomatikBirlestir(env).catch((e) => console.error("otomatik birleştirme:", e?.githubDurum ? e.message : e?.name)),
    );
  },

  async fetch(istek, env) {
    try {
      return await yonlendir(istek, env);
    } catch (e) {
      if (e instanceof IstekHatasi) return hataYaniti(e.durum, e.message, e.basliklar, e.ekVeri);
      // Günlüğe kişisel veri yazılmaz: yalnızca hata türü / GitHub durum kodu.
      if (e && e.githubDurum) {
        console.error(e.message);
        return hataYaniti(502, "Veri merkezine şu an yazılamıyor. Lütfen daha sonra tekrar deneyin.");
      }
      console.error("beklenmeyen hata:", e && e.name);
      return hataYaniti(500, "Sunucu hatası. Lütfen daha sonra tekrar deneyin.");
    }
  },
};
