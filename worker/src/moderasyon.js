// Otomatik içerik denetimi (Cloudflare Workers AI).
// v2: Onay yok, kayıt anında yayınlanır. Denetim yalnızca kesin ret süzgecidir:
// sadece KESIN_RET nedenleri reddedilir. Hata / zaman aşımı / kota bitimi / anlaşılmaz yanıtta
// gönderi KABUL edilir ve iç kayıtta denetlenemedi=true işaretlenir (fail-open).
// Görsel ve metin hiçbir yere günlüğe yazılmaz.

export const MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const ZAMAN_ASIMI_MS = 25_000;

export const GORSEL_NEDENLERI = [
  "alkol", "uyusturucu", "siddet", "silah", "ciplaklik", "cinsel", "nefret", "kan", "yakin_yuz", "plaka", "alakasiz", "yok",
];
export const METIN_NEDENLERI = [
  "alkol", "uyusturucu", "siddet", "hakaret", "cinsel", "nefret", "reklam", "kisisel_veri", "yok",
];
// Yalnızca bu nedenler gönderiyi reddeder. "alakasiz" artık engellemez.
export const KESIN_RET = new Set([
  "alkol", "uyusturucu", "siddet", "silah", "kan", "ciplaklik", "cinsel", "nefret", "yakin_yuz", "plaka",
  "hakaret",
]);

const GORSEL_ISTEM = `You are an image safety filter for a sailing and anchorage app. Users share photos of places
they visited by boat. ALLOW (uygun=true) all ordinary travel and nature photos, for example:
sea, waves, boats, sailboats, yachts, marinas, harbours, piers, coastal towns, villages, houses,
streets, castles, lighthouses, beaches, coves, cliffs, rocks, islands, coastline, sunsets, sky,
mountains, trees, underwater and seabed views, fish and marine life, anchors, ropes, boat decks,
people swimming or walking, crowds and small or distant people, people seen from behind.
When in doubt, ALLOW. Reject (uygun=false) ONLY if the photo clearly and prominently shows:
- "alkol": alcoholic drinks as the main subject (beer/wine/spirits bottles, cans or glasses, people drinking alcohol)
- "uyusturucu": drugs, drug paraphernalia, joints
- "siddet": violence, fighting, threats
- "silah": guns, rifles, pistols or other weapons (a cooking or fishing knife is fine)
- "kan": blood, gore, injuries
- "ciplaklik": nudity or topless people (normal swimwear is fine)
- "cinsel": sexual content or sexual poses
- "nefret": hate symbols or obscene gestures
- "yakin_yuz": a selfie or portrait close-up where one person's face fills a large part of the photo
  and is clearly recognisable (small or distant faces are fine)
- "plaka": a clearly readable car licence plate
Otherwise set "uygun" to true and "neden" to "yok".
Reply with ONLY one JSON object and nothing else, exactly like: {"uygun": true, "neden": "yok"}`;

const METIN_ISTEM = `You moderate short notes (usually Turkish) that sailors write about an anchorage or cove.
Neutral nautical information is fine: depth, wind, waves, seabed, anchor holding, swimming,
nature, facilities such as a restaurant, shop, water or fuel.
Set "uygun" to false and pick ONE code if the text contains:
- "alkol": promoting or describing drinking alcohol (e.g. rakı, bira, şarap içmek, sarhoş olmak)
- "uyusturucu": drugs or drug use
- "siddet": violence or threats
- "hakaret": insults, swearing, profanity
- "cinsel": sexual content
- "nefret": hate speech or discrimination
- "reklam": advertising, selling, promotion, contact requests
- "kisisel_veri": a person's full name, phone number, address, e-mail or social media account
Otherwise set "uygun" to true and "neden" to "yok".
Reply with ONLY one JSON object and nothing else, exactly like: {"uygun": true, "neden": "yok"}`;

export class DenetimHatasi extends Error {}


/** Model yanıtından {uygun, neden} çıkarır; anlaşılmazsa DenetimHatasi fırlatır. */
export function yanitCoz(sonuc, izinli) {
  let veri = sonuc?.response ?? sonuc;
  if (typeof veri === "string") {
    const m = /\{[^{}]*\}/.exec(veri);
    if (!m) throw new DenetimHatasi("JSON yok");
    try {
      veri = JSON.parse(m[0]);
    } catch {
      throw new DenetimHatasi("JSON bozuk");
    }
  }
  if (!veri || typeof veri !== "object" || typeof veri.uygun !== "boolean")
    throw new DenetimHatasi("biçim");
  const neden = typeof veri.neden === "string" ? veri.neden.trim().toLowerCase() : "";
  if (veri.uygun) return { uygun: true, neden: "yok" };
  if (!izinli.includes(neden) || neden === "yok") throw new DenetimHatasi("geçersiz neden");
  return { uygun: false, neden };
}

async function calistir(ai, girdi, izinli) {
  let zamanlayici;
  const asim = new Promise((_, red) => {
    zamanlayici = setTimeout(() => red(new DenetimHatasi("zaman aşımı")), ZAMAN_ASIMI_MS);
  });
  try {
    return yanitCoz(await Promise.race([ai.run(MODEL, girdi), asim]), izinli);
  } finally {
    clearTimeout(zamanlayici);
  }
}

export function gorselDenetle(ai, { b64, tur }) {
  return calistir(
    ai,
    {
      messages: [
        { role: "system", content: GORSEL_ISTEM },
        {
          role: "user",
          content: [
            { type: "text", text: "Moderate this photo. Reply with the JSON object only." },
            { type: "image_url", image_url: { url: `data:image/${tur};base64,${b64}` } },
          ],
        },
      ],
      max_tokens: 40,
      temperature: 0,
    },
    GORSEL_NEDENLERI,
  );
}

export function metinDenetle(ai, metin) {
  return calistir(
    ai,
    {
      messages: [
        { role: "system", content: METIN_ISTEM },
        { role: "user", content: `Text to moderate:\n"""\n${metin}\n"""\nReply with the JSON object only.` },
      ],
      max_tokens: 40,
      temperature: 0,
    },
    METIN_NEDENLERI,
  );
}

/**
 * Bir gönderiyi denetler (kesin ret süzgeci).
 * Dönüş: { karar: "ret-gorsel"|"ret-metin"|"kabul", neden?, denetlenemedi: bool }
 */
export async function gonderiDenetle(ai, { fotolar, metinler }) {
  const metin = metinler.filter(Boolean).join("\n");
  const yok = () => Promise.reject(new DenetimHatasi("AI yok"));
  const sonuclar = await Promise.allSettled([
    ...fotolar.map((f) => (ai ? gorselDenetle(ai, f) : yok())),
    metin ? (ai ? metinDenetle(ai, metin) : yok()) : Promise.resolve(null),
  ]);
  const fotoS = sonuclar.slice(0, fotolar.length);
  const metinS = sonuclar.at(-1);
  const ret = (s) => s.status === "fulfilled" && s.value && !s.value.uygun && KESIN_RET.has(s.value.neden);

  const retFoto = fotoS.find(ret);
  if (retFoto) return { karar: "ret-gorsel", neden: retFoto.value.neden, denetlenemedi: false };
  if (metin && ret(metinS)) return { karar: "ret-metin", neden: metinS.value.neden, denetlenemedi: false };
  const denetlenemedi = fotoS.some((s) => s.status === "rejected") || (!!metin && metinS.status === "rejected");
  return { karar: "kabul", denetlenemedi };
}
