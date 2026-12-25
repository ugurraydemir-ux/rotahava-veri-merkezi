// Testler için ortak yardımcılar: sahte görseller, sahte Durable Object, sahte GitHub, sahte AI.
import { VeriDeposu } from "../src/depo.js";
import { KonumDeposu } from "../src/konum.js";

export const CIHAZ = "a".repeat(32) + "0123456789abcdef0123456789abcdef";
export const CIHAZ2 = "b".repeat(64);
export const CIHAZ3 = "c".repeat(64);
export const GIZLI = "test-gizli-anahtar-yalnizca-test";
export const ADMIN = "test-yonetici-anahtari-0123456789";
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

// ---------- Sahte Durable Object ----------
export function sahteDepolama() {
  const m = new Map();
  const kopya = (v) => (v === undefined ? undefined : structuredClone(v));
  let alarm = null;
  return {
    m,
    async getAlarm() {
      return alarm;
    },
    async setAlarm(t) {
      alarm = t;
    },
    async get(a) {
      return kopya(m.get(a));
    },
    async put(a, v) {
      m.set(a, kopya(v));
    },
    async delete(a) {
      for (const x of Array.isArray(a) ? a : [a]) m.delete(x);
    },
    async list({ prefix = "" } = {}) {
      return new Map([...m].filter(([a]) => a.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([a, v]) => [a, kopya(v)]));
    },
  };
}

export function sahteDO(Sinif = VeriDeposu) {
  const depolama = sahteDepolama();
  const nesne = new Sinif({ storage: depolama });
  return {
    depolama,
    nesne,
    baglanti: {
      idFromName: () => "ana",
      get: () => ({ fetch: (url, init) => nesne.fetch(new Request(url, init)) }),
    },
  };
}

// ---------- Sahte AI ----------
/** gorsel / metin: sabit yanıt, fonksiyon veya Error (fırlatılır). Varsayılan: her şey uygun. */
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

// ---------- Sahte GitHub (gerçekçi: dosya ağacı, commit, ref çakışması) ----------
const yanit = (veri, durum = 200) =>
  new Response(veri === null ? null : JSON.stringify(veri), { status: durum, headers: { "Content-Type": "application/json" } });

/**
 * depolar: { [depoAdı]: Map(yol → base64 içerik) }. durum.cakisma: ilk N ref güncellemesi 422 döner
 * (bu sırada başka biri commit atmış gibi dal ilerler).
 */
export function sahteGitHub(durum = {}) {
  const cagrilar = [];
  const depolar = {};
  const depo = (ad) =>
    (depolar[ad] ??= { dosyalar: new Map(), bas: "c0", sayac: 0, bloblar: new Map(), agaclar: new Map(), commitler: new Map() });
  let cakisma = durum.cakisma || 0;
  let issueNo = 0;

  const fetchFn = async (url, secenek = {}) => {
    const yontem = secenek.method || "GET";
    const govde = typeof secenek.body === "string" ? secenek.body : null;
    cagrilar.push({ yontem, url: String(url), govde });
    const u = new URL(url);
    const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(u.pathname);
    if (!m) return yanit({ message: "?" }, 404);
    const d = depo(m[1]);
    const y = m[2];
    const g = govde ? JSON.parse(govde) : null;
    const yeniSha = (o) => `${o}${++d.sayac}`;

    if (yontem === "GET" && y === "git/ref/heads/main") return yanit({ object: { sha: d.bas } });
    if (yontem === "GET" && y.startsWith("git/commits/")) {
      const sha = y.split("/")[2];
      return yanit({ tree: { sha: sha === d.bas ? `agac-${d.bas}` : `agac-${sha}` } });
    }
    if (yontem === "GET" && y.startsWith("git/trees/"))
      return yanit({ tree: [...d.dosyalar.keys()].map((path) => ({ path, type: "blob", sha: `x` })), truncated: false });
    if (yontem === "POST" && y === "git/blobs") {
      const sha = yeniSha("b");
      d.bloblar.set(sha, g.encoding === "base64" ? g.content : Buffer.from(g.content).toString("base64"));
      return yanit({ sha }, 201);
    }
    if (yontem === "POST" && y === "git/trees") {
      for (const e of g.tree)
        if (e.sha === null && !d.dosyalar.has(e.path)) return yanit({ message: "olmayan dosya silinemez" }, 422);
      const sha = yeniSha("t");
      d.agaclar.set(sha, g.tree);
      return yanit({ sha }, 201);
    }
    if (yontem === "POST" && y === "git/commits") {
      const sha = yeniSha("c");
      d.commitler.set(sha, { agac: g.tree, ebeveyn: g.parents[0], mesaj: g.message });
      return yanit({ sha }, 201);
    }
    if (yontem === "PATCH" && y === "git/refs/heads/main") {
      if (cakisma > 0) {
        cakisma--;
        d.bas = yeniSha("c-baska");
        return yanit({ message: "Update is not a fast forward" }, 422);
      }
      const c = d.commitler.get(g.sha);
      if (!c || c.ebeveyn !== d.bas) return yanit({ message: "Update is not a fast forward" }, 422);
      for (const e of d.agaclar.get(c.agac)) {
        if (e.sha === null) d.dosyalar.delete(e.path);
        else d.dosyalar.set(e.path, d.bloblar.get(e.sha));
      }
      d.bas = g.sha;
      return yanit({ object: { sha: g.sha } });
    }
    if (yontem === "GET" && y.startsWith("contents/")) {
      const yol = decodeURIComponent(y.slice("contents/".length));
      return d.dosyalar.has(yol) ? yanit({ content: d.dosyalar.get(yol), encoding: "base64" }) : yanit({ message: "yok" }, 404);
    }
    if (yontem === "POST" && y === "issues") return yanit({ number: ++issueNo }, 201);
    return yanit({ message: "bulunamadı" }, 404);
  };

  const dosyalar = (ad) => depo(ad).dosyalar;
  const metin = (ad, yol) => Buffer.from(depo(ad).dosyalar.get(yol), "base64").toString("utf8");
  return { fetchFn, cagrilar, dosyalar, metin, depo };
}

export function ortam(ek = {}) {
  const dobj = sahteDO();
  const konum = sahteDO(KonumDeposu);
  return {
    AI: sahteAI(),
    GITHUB_TOKEN: "test-token",
    HMAC_SECRET: GIZLI,
    ADMIN_TOKEN: ADMIN,
    ONAY_REPO: ONAY_DEPO,
    YAYIN_REPO: YAYIN_DEPO,
    DEPO: dobj.baglanti,
    _depolama: dobj.depolama,
    KONUM: konum.baglanti,
    _konum: konum,
    ...ek,
  };
}

export function istek(yol, govde, { ip = IP, yontem, basliklar = {} } = {}) {
  return new Request(`https://veri.example.workers.dev${yol}`, {
    method: yontem || (govde === undefined ? "GET" : "POST"),
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, ...basliklar },
    body: govde === undefined ? undefined : typeof govde === "string" ? govde : JSON.stringify(govde),
  });
}
