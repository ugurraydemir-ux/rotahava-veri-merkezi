// Testler için ortak yardımcılar: sahte görseller, sahte KV ve sahte GitHub.

export const CIHAZ = "a".repeat(32) + "0123456789abcdef0123456789abcdef";
export const GIZLI = "test-gizli-anahtar-yalnizca-test";
export const IP = "203.0.113.7";
export const ONAY_DEPO = "ornek/veri-merkezi-onay";
export const YAYIN_DEPO = "ornek/veri-merkezi";

const bayt = (...parcalar) =>
  Uint8Array.from(parcalar.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

const le32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];

export function jpegTemiz(dolgu = 16) {
  return bayt(
    [0xff, 0xd8],
    [0xff, 0xe0, 0x00, 0x10], "JFIF", [0, 1, 1, 0, 0, 1, 0, 1, 0, 0],
    [0xff, 0xdb, 0x00, 0x04, 0x00, 0x00],
    [0xff, 0xda, 0x00, 0x08, 1, 2, 3, 4, 5, 6],
    new Array(dolgu).fill(0x55),
    [0xff, 0xd9],
  );
}

export function jpegExif() {
  return bayt(
    [0xff, 0xd8],
    [0xff, 0xe1, 0x00, 0x10], "Exif", [0, 0], "MM", [0, 42, 0, 0, 0, 8],
    [0xff, 0xda, 0x00, 0x04, 0, 0],
    [0xff, 0xd9],
  );
}

function webp(parcalar) {
  const govde = parcalar.flatMap(([ad, veri]) => {
    const p = [...ad].map((c) => c.charCodeAt(0));
    return [...p, ...le32(veri.length), ...veri, ...(veri.length & 1 ? [0] : [])];
  });
  return bayt("RIFF", le32(4 + govde.length), "WEBP", govde);
}

export const webpTemiz = () => webp([["VP8 ", [1, 2, 3, 4, 5, 6]]]);
export const webpExif = () =>
  webp([["VP8X", [8, 0, 0, 0, 0, 0, 0, 0, 0, 0]], ["VP8 ", [1, 2, 3, 4]], ["EXIF", [...Buffer.from("Exif\0\0MM")]]]);

export const b64 = (b) => Buffer.from(b).toString("base64");

export function iyiGovde(ek = {}) {
  return {
    v: 1,
    lat: 36.12345,
    lon: 27.12345,
    koy_adi: "Kargı Koyu",
    derinlik_m: 7.5,
    dip: ["kum", "deniz_cayiri"],
    tutuculuk: "iyi",
    notlar: "Kuzey rüzgârına kapalı. 36.12345, 27.12345 civarında 5-7 m kum.",
    tarih: "2026-07",
    cihaz_anahtari: CIHAZ,
    fotolar: [{ b64: b64(webpTemiz()), tur: "webp", w: 1280, h: 960 }],
    riza: { surum: "1.0", foto_yayin: true, yurt_disi: true },
    ...ek,
  };
}

export function sahteKV() {
  const m = new Map();
  return {
    m,
    putlar: [],
    async get(a) {
      return m.has(a) ? m.get(a) : null;
    },
    async put(a, v, secenek) {
      this.putlar.push({ a, v, secenek });
      m.set(a, v);
    },
  };
}

const yanit = (veri, durum = 200) =>
  new Response(veri === null ? null : JSON.stringify(veri), {
    status: durum,
    headers: { "Content-Type": "application/json" },
  });

/**
 * Sahte GitHub + Pages.
 * durum: { prler, agac, bloblar (onay deposu), yayinAgaci, yayinBloblari (açık depo), yayin (index.json) }
 * Her çağrı cagrilar[] içine { yontem, url, govde } olarak kaydedilir.
 */
export function sahteGitHub(durum = {}) {
  const cagrilar = [];
  let blobNo = 0;
  const fetchFn = async (url, secenek = {}) => {
    const yontem = secenek.method || "GET";
    const govde = typeof secenek.body === "string" ? secenek.body : null;
    cagrilar.push({ yontem, url: String(url), govde, basliklar: secenek.headers || {} });
    const u = new URL(url);
    if (u.hostname.endsWith("github.io")) return durum.yayin ? yanit(durum.yayin) : yanit({}, 404);
    const depo = /^\/repos\/([^/]+\/[^/]+)\//.exec(u.pathname)?.[1];
    const y = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+\//, "");
    const anahtar = `${yontem} ${y}`;
    if (depo === YAYIN_DEPO) {
      // Açık depo: Worker yalnızca okuyabilir.
      if (yontem !== "GET") return yanit({ message: "açık depoya yazma yasak" }, 403);
      if (anahtar === "GET git/ref/heads/main") return yanit({ object: { sha: "yayinsha" } });
      if (anahtar === "GET git/commits/yayinsha") return yanit({ tree: { sha: "yayinagac" } });
      if (anahtar === "GET git/trees/yayinagac") return yanit({ tree: durum.yayinAgaci || [], truncated: false });
      const yb = /^GET git\/blobs\/(.+)$/.exec(anahtar);
      if (yb && durum.yayinBloblari?.[yb[1]] !== undefined)
        return yanit({ content: Buffer.from(durum.yayinBloblari[yb[1]]).toString("base64"), encoding: "base64" });
      return yanit({ message: "bulunamadı" }, 404);
    }
    if (depo !== ONAY_DEPO) return yanit({ message: "bilinmeyen depo" }, 404);
    if (anahtar === "GET git/ref/heads/main") return yanit({ object: { sha: "anasha" } });
    if (anahtar === "GET git/commits/anasha") return yanit({ tree: { sha: "agacsha" } });
    if (anahtar === "POST git/blobs") return yanit({ sha: `blob${++blobNo}` }, 201);
    if (anahtar === "POST git/trees") return yanit({ sha: "yeniagac" }, 201);
    if (anahtar === "POST git/commits") return yanit({ sha: "yenicommit" }, 201);
    if (anahtar === "POST git/refs") return yanit({}, 201);
    if (anahtar === "POST pulls") return yanit({ number: 42 }, 201);
    if (/^POST issues\/\d+\/labels$/.test(anahtar)) return yanit([]);
    if (/^POST issues\/\d+\/comments$/.test(anahtar)) return yanit({}, 201);
    const yorum = /^GET issues\/(\d+)\/comments$/.exec(anahtar);
    if (yorum) return yanit(durum.yorumlar?.[yorum[1]] || []);
    const birlestir = /^PUT pulls\/(\d+)\/merge$/.exec(anahtar);
    if (birlestir) {
      const h = durum.birlesmeHatasi?.[birlestir[1]];
      return h ? yanit({ message: "olmadı" }, h) : yanit({ merged: true });
    }
    if (anahtar === "POST issues") return yanit({ number: 5 }, 201);
    if (anahtar === "GET pulls") return yanit(durum.prler || []);
    if (/^PATCH pulls\/\d+$/.test(anahtar)) return yanit({});
    if (/^DELETE git\/refs\/heads\//.test(anahtar)) return yanit(null, 204);
    if (anahtar === "GET git/trees/agacsha") return yanit({ tree: durum.agac || [], truncated: false });
    const blob = /^GET git\/blobs\/(.+)$/.exec(anahtar);
    if (blob && durum.bloblar?.[blob[1]] !== undefined)
      return yanit({ content: Buffer.from(durum.bloblar[blob[1]]).toString("base64"), encoding: "base64" });
    return yanit({ message: "bulunamadı" }, 404);
  };
  return { fetchFn, cagrilar };
}

/**
 * Sahte Workers AI. gorsel / metin: sabit yanıt, fonksiyon veya Error (fırlatılır).
 * Varsayılan: her şey uygun.
 */
export function sahteAI({ gorsel = '{"uygun": true, "neden": "yok"}', metin = '{"uygun": true, "neden": "yok"}' } = {}) {
  const cagrilar = [];
  return {
    cagrilar,
    async run(model, girdi) {
      const gorselMi = Array.isArray(girdi.messages.at(-1).content);
      cagrilar.push({ model, gorselMi, girdi });
      let c = gorselMi ? gorsel : metin;
      if (typeof c === "function") c = c(girdi);
      if (c instanceof Error) throw c;
      return { response: c };
    },
  };
}

export function ortam(kv = sahteKV(), ek = {}) {
  return {
    AI: sahteAI(),
    GITHUB_TOKEN: "test-token",
    HMAC_SECRET: GIZLI,
    ONAY_REPO: ONAY_DEPO,
    YAYIN_REPO: YAYIN_DEPO,
    GITHUB_BRANCH: "main",
    RATE: kv,
    ...ek,
  };
}

export function istek(yol, govde, { ip = IP, yontem = "POST" } = {}) {
  return new Request(`https://veri.example.workers.dev${yol}`, {
    method: yontem,
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: govde === undefined ? undefined : typeof govde === "string" ? govde : JSON.stringify(govde),
  });
}

/** Commit'e giren dosyaların içeriklerini (çözülmüş) döndürür. */
export function commitlenenler(cagrilar) {
  return cagrilar
    .filter((c) => c.yontem === "POST" && c.url.endsWith("/git/blobs"))
    .map((c) => {
      const g = JSON.parse(c.govde);
      return g.encoding === "base64" ? Buffer.from(g.content, "base64").toString("latin1") : g.content;
    });
}
