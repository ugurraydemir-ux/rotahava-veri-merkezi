import { test } from "node:test";
import assert from "node:assert/strict";
import { yanitCoz, GORSEL_NEDENLERI, gonderiDenetle, MODEL } from "../src/moderasyon.js";
import { sahteAI } from "./yardimci.js";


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

// ---------- Kesin ret süzgeci ----------
test("yalnızca kesin ret nedenleri reddeder; alakasız ve hata kabul (fail-open)", async () => {
  const f = [{ b64: "QUJD", tur: "jpeg" }];
  for (const neden of ["alkol", "uyusturucu", "siddet", "silah", "kan", "ciplaklik", "cinsel", "nefret", "yakin_yuz", "plaka"]) {
    const r = await gonderiDenetle(sahteAI({ gorsel: `{"uygun": false, "neden": "${neden}"}` }), { fotolar: f, metinler: [] });
    assert.deepEqual(r, { karar: "ret-gorsel", neden, denetlenemedi: false });
  }
  assert.deepEqual(
    await gonderiDenetle(sahteAI({ gorsel: '{"uygun": false, "neden": "alakasiz"}' }), { fotolar: f, metinler: [] }),
    { karar: "kabul", denetlenemedi: false },
  );
  assert.deepEqual(
    await gonderiDenetle(sahteAI({ gorsel: new Error("x") }), { fotolar: f, metinler: ["not"] }),
    { karar: "kabul", denetlenemedi: true },
  );
  assert.deepEqual(await gonderiDenetle(undefined, { fotolar: [], metinler: ["not"] }), { karar: "kabul", denetlenemedi: true });
  assert.deepEqual(await gonderiDenetle(undefined, { fotolar: [], metinler: [null, ""] }), { karar: "kabul", denetlenemedi: false });
  assert.deepEqual(
    await gonderiDenetle(sahteAI({ metin: '{"uygun": false, "neden": "hakaret"}' }), { fotolar: [], metinler: ["x"] }),
    { karar: "ret-metin", neden: "hakaret", denetlenemedi: false },
  );
  // reklam / kişisel veri tahmini metinde engellemez (yanlış alarm riski)
  assert.equal(
    (await gonderiDenetle(sahteAI({ metin: '{"uygun": false, "neden": "reklam"}' }), { fotolar: [], metinler: ["x"] })).karar,
    "kabul",
  );
});

test("görsel istemi koy, kasaba, liman ve su altı sahnelerini açıkça serbest bırakır", async () => {
  const ai = sahteAI();
  await gonderiDenetle(ai, { fotolar: [{ b64: "QUJD", tur: "jpeg" }], metinler: [] });
  const istem = ai.cagrilar[0].girdi.messages[0].content;
  for (const s of ["coastal towns", "marinas", "harbours", "underwater", "When in doubt, ALLOW"]) assert.ok(istem.includes(s), s);
  assert.ok(!istem.includes('"alakasiz"'));
});
