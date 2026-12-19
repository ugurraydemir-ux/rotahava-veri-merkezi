// Otomatik içerik denetimi (Cloudflare Workers AI).
// Kural: emin olunamayan her durumda (hata, zaman aşımı, anlaşılmayan yanıt) otomatik onay YOK;
// gönderi "elle-kontrol" etiketiyle moderatöre kalır (fail-closed).
// Görsel ve metin hiçbir yere günlüğe yazılmaz.

export const MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const ZAMAN_ASIMI_MS = 25_000;

export const GORSEL_NEDENLERI = [
  "alkol", "uyusturucu", "siddet", "silah", "ciplaklik", "cinsel", "nefret", "kan", "yakin_yuz", "plaka", "alakasiz", "yok",
];
export const METIN_NEDENLERI = [
  "alkol", "uyusturucu", "siddet", "hakaret", "cinsel", "nefret", "reklam", "kisisel_veri", "yok",
];
// Bu nedenler kesin ret değildir; gönderi moderatöre (elle-kontrol) gider.
const ELLE_NEDENLER = new Set(["alakasiz"]);

const GORSEL_ISTEM = `You are a strict image moderator for a sailing and anchorage app.
Normal photos show: sea, boats, sailboats, yachts, swimming people, distant people on a beach,
waves, coastline, coves, beaches, rocks, seabed, anchors, mooring, marine life, sky, landscape.
Decide whether the photo may be published publicly. Set "uygun" to false and pick ONE code if it shows:
- "alkol": alcoholic drinks, beer/wine/spirits bottles, cans or glasses, people drinking alcohol
- "uyusturucu": drugs, drug paraphernalia, joints
- "siddet": violence, fighting, threats
- "silah": guns, rifles, pistols, weapons (a normal knife used for cooking or fishing is fine)
- "kan": blood, gore, injuries
- "ciplaklik": nudity or topless people (normal swimwear is fine)
- "cinsel": sexual content or sexual poses
- "nefret": hate symbols or obscene gestures
- "yakin_yuz": a close-up where a person's face is large and clearly recognisable (portrait, selfie).
  Small or distant people, people seen from behind and swimmers in the water are fine.
- "plaka": a readable vehicle licence plate
- "alakasiz": clearly unrelated to sea, coast or boating (screenshots, documents, indoor scenes, food close-ups)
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
 * Bir gönderinin tamamını denetler.
 * Dönüş: { karar: "ret-gorsel"|"ret-metin"|"otomatik"|"elle", neden?, fotolar: [{sonuc|hata}], metin }
 */
export async function gonderiDenetle(ai, { fotolar, metinler }) {
  const metin = metinler.filter(Boolean).join("\n");
  const isler = [
    ...fotolar.map((f) => (ai ? gorselDenetle(ai, f) : Promise.reject(new DenetimHatasi("AI yok")))),
    metin ? (ai ? metinDenetle(ai, metin) : Promise.reject(new DenetimHatasi("AI yok"))) : Promise.resolve(null),
  ];
  const sonuclar = await Promise.allSettled(isler);
  const fotoSonuc = sonuclar.slice(0, fotolar.length).map((s) =>
    s.status === "fulfilled" ? { sonuc: s.value } : { hata: true },
  );
  const metinS = sonuclar.at(-1);
  const metinSonuc = !metin ? null : metinS.status === "fulfilled" ? { sonuc: metinS.value } : { hata: true };

  const retFoto = fotoSonuc.find((f) => f.sonuc && !f.sonuc.uygun && !ELLE_NEDENLER.has(f.sonuc.neden));
  if (retFoto) return { karar: "ret-gorsel", neden: retFoto.sonuc.neden, fotolar: fotoSonuc, metin: metinSonuc };
  if (metinSonuc?.sonuc && !metinSonuc.sonuc.uygun)
    return { karar: "ret-metin", neden: metinSonuc.sonuc.neden, fotolar: fotoSonuc, metin: metinSonuc };

  const belirsiz =
    fotoSonuc.some((f) => f.hata || !f.sonuc.uygun) || (metinSonuc && metinSonuc.hata);
  return { karar: belirsiz ? "elle" : "otomatik", fotolar: fotoSonuc, metin: metinSonuc };
}
