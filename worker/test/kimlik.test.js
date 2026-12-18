import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { uyeKodu, ipOzeti, kayitIdUret, gunDamgasi } from "../src/kimlik.js";
import { uyeEtiketi } from "../../scripts/lib/kayit.js";
import { geohash } from "../../scripts/lib/geohash.js";
import { CIHAZ, GIZLI } from "./yardimci.js";

test("uye_kodu = HMAC-SHA256(HMAC_SECRET, cihaz_anahtari) ilk 16 hex (64 bit)", async () => {
  const beklenen = createHmac("sha256", GIZLI).update(CIHAZ).digest("hex").slice(0, 16);
  assert.equal(await uyeKodu(GIZLI, CIHAZ), beklenen);
  assert.match(beklenen, /^[0-9a-f]{16}$/);
});

test("yayınlanan etiket yalnızca ilk 6 haneyi gösterir", async () => {
  const kod = await uyeKodu(GIZLI, CIHAZ);
  assert.equal(uyeEtiketi(kod), `Üye #${kod.slice(0, 6)}`);
  assert.ok(!uyeEtiketi(kod).includes(kod));
});

test("uye_kodu büyük/küçük harften bağımsız, gizli anahtara bağlı", async () => {
  assert.equal(await uyeKodu(GIZLI, CIHAZ.toUpperCase()), await uyeKodu(GIZLI, CIHAZ));
  assert.notEqual(await uyeKodu("baska-gizli", CIHAZ), await uyeKodu(GIZLI, CIHAZ));
});

test("IP özeti ham IP içermez ve günlük değişir", async () => {
  const a = await ipOzeti(GIZLI, "203.0.113.7", "20261219");
  const b = await ipOzeti(GIZLI, "203.0.113.7", "20261220");
  assert.notEqual(a, b);
  assert.ok(!a.includes("203"));
});

test("kayit_id biçimi yyyymmdd-<8 hex>", () => {
  const t = new Date(Date.UTC(2026, 11, 19, 10));
  const id = kayitIdUret(t);
  assert.match(id, /^20261219-[0-9a-f]{8}$/);
  assert.equal(gunDamgasi(t), "20261219");
  assert.notEqual(kayitIdUret(t), id);
});

test("geohash bilinen değer", () => {
  assert.equal(geohash(57.64911, 10.40744, 5), "u4pru");
});
