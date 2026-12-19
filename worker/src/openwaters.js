// Open Waters AIS bağdaştırıcısı (https://ais.openwaters.io, REST yoklama).
// Kişisel anahtar: RotaHava'nın kendi anahtarıdır (başka ürünle paylaşılmaz). Yoksa veya 401 dönerse
// POST /v1/keys ile Ed25519 imzalı istekle yenisi alınır ve Durable Object deposunda saklanır.
// Anahtar hiçbir yanıta, günlüğe veya dosyaya yazılmaz.
import { SAGLAYICILAR } from "./ais.js";

export const OW = "https://ais.openwaters.io";
export const UA = "RotaHava/1.0 (+https://github.com/ugurraydemir-ux/rotahava-veri-merkezi)";

export class KaynakYokHatasi extends Error {}

const b64url = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Yeni kişisel anahtar alır (Ed25519 cihaz anahtarı her seferinde yeniden üretilir, saklanmaz). */
export async function owTokenAl(fetchFn = fetch) {
  const cift = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = b64url(await crypto.subtle.exportKey("raw", cift.publicKey));
  const ts = Math.floor(Date.now() / 1000);
  const mesaj = new TextEncoder().encode(["aiscast-key", pub, String(ts), "0", "", ""].join("\n"));
  const sig = b64url(await crypto.subtle.sign({ name: "Ed25519" }, cift.privateKey, mesaj));
  const y = await fetchFn(`${OW}/v1/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({ pubkey: pub, ts, sig }),
    signal: AbortSignal.timeout(15000),
  });
  const g = await y.json().catch(() => ({}));
  if (!y.ok || typeof g.token !== "string" || !g.token) throw new KaynakYokHatasi(`anahtar alınamadı (HTTP ${y.status})`);
  return g.token;
}

/** Open Waters GeoJSON özelliği → gemiKaydi() girdisi. */
export function owHam(f) {
  const p = f?.properties || {};
  const c = f?.geometry?.type === "Point" ? f.geometry.coordinates : null;
  if (!c) return null;
  const top = (a, b) => (Number(a) || 0) + (Number(b) || 0) || null;
  return {
    mmsi: p.mmsi, ad: p.name, cagri: p.callsign, imo: p.imo, tip: p.type, lat: c[1], lon: c[0],
    sog: p.sog, cog: p.cog, heading: p.heading, nav_durum: p.nav_status,
    boy: p.length || top(p.to_bow, p.to_stern), en: p.beam || top(p.to_port, p.to_starboard),
    hedef: p.destination, eta: p.eta, son_gorulme: p.seen, kaynak: p.source,
  };
}

const kaynaklarOf = (d, ozellikler = []) =>
  [...new Set([...Object.keys(d?.attribution || {}), ...ozellikler.map((p) => p?.source).filter(Boolean)])];

export function openWaters(baglam) {
  const fetchFn = baglam.fetchFn || fetch;
  async function istek(yol) {
    for (let deneme = 0; deneme < 2; deneme++) {
      if (!baglam.token) {
        baglam.token = await owTokenAl(fetchFn);
        await baglam.tokenKoy(baglam.token);
      }
      const y = await fetchFn(OW + yol, {
        headers: { "User-Agent": UA, Accept: "application/geo+json, application/json", Authorization: `Bearer ${baglam.token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (y.status === 401 && deneme === 0) {
        baglam.token = null; // anahtar geçersiz: yenisini al
        continue;
      }
      if (y.status === 404 || y.status === 300) return null;
      if (!y.ok) {
        const e = new Error(`Open Waters ${y.status}`);
        e.owDurum = y.status;
        throw e;
      }
      return y.json();
    }
    throw new KaynakYokHatasi("anahtar kabul edilmedi");
  }

  return {
    kaynak: "Open Waters AIS",
    async gemiler(k) {
      const d = await istek(`/v1/vessels?bbox=${k.minLat},${k.minLon},${k.maxLat},${k.maxLon}`);
      const f = d?.features || [];
      return { ham: f.map(owHam).filter(Boolean), kesildi: !!d?.truncated || f.length >= 500, kaynaklar: kaynaklarOf(d, f.map((x) => x.properties)) };
    },
    async gemi(mmsi) {
      const d = await istek(`/v1/vessels/${mmsi}`);
      if (!d?.geometry) return null;
      const p = d.properties || {};
      const mt = String(p.msg_type || "");
      return {
        ham: owHam(d),
        ek: {
          bayrak: typeof p.flag === "string" ? p.flag.slice(0, 3) : null,
          draft: Number.isFinite(p.draught) && p.draught > 0 ? p.draught : null,
          yakin: typeof p.near === "string" ? p.near.slice(0, 60) : null,
          ilk_gorulme: typeof p.first_seen === "string" ? p.first_seen : null,
          sinif: /ClassB/i.test(mt) ? "B" : mt ? "A" : null,
        },
        kaynaklar: kaynaklarOf(d, [p]),
      };
    },
    async iz(mmsi, { from, to }) {
      const d = await istek(`/v1/vessels/${mmsi}/track?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&interval=5m&limit=1000`);
      if (!d?.geometry) return null;
      const g = d.geometry;
      const koord = g.type === "LineString" ? g.coordinates : g.type === "MultiLineString" ? g.coordinates.flat() : [];
      const p = d.properties || {};
      const noktalar = koord.map((c, i) => [
        Math.round(c[1] * 1e5) / 1e5, Math.round(c[0] * 1e5) / 1e5,
        typeof p.times?.[i] === "string" ? p.times[i] : null,
        Number.isFinite(p.sog?.[i]) && p.sog[i] < 102.3 ? p.sog[i] : null,
      ]);
      return { noktalar, kesildi: !!(p.truncated ?? d.truncated), kaynaklar: kaynaklarOf(d) };
    },
    async ara(q, around) {
      const d = await istek(`/v1/vessels?q=${encodeURIComponent(q)}${around ? `&around=${around.lat},${around.lon}` : ""}`);
      const f = (d?.features || []).slice(0, 50);
      return {
        ham: f.map((x) => ({ ...owHam(x), yakin: x?.properties?.near })).filter((x) => x.mmsi),
        kaynaklar: kaynaklarOf(d, f.map((x) => x.properties)),
      };
    },
  };
}

SAGLAYICILAR.openwaters = openWaters;
