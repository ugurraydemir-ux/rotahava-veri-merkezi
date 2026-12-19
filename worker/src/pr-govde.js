// Gizli depoda açılan bildirim Issue metinleri (Türkçe).

const NEDEN_AD = { yanlis: "Yanlış bilgi", uygunsuz: "Uygunsuz içerik", kisisel_veri: "Kişisel veri", diger: "Diğer" };

/** Kod bloğu içinde güvenli metin. */
const kodBlogu = (s) => "```text\n" + (s ? String(s).replace(/`{3,}/g, "ˋˋˋ") : "(boş)") + "\n```";

export function bildirimBasligi(b) {
  return `Bildirim: ${b.kayit_id} (${NEDEN_AD[b.neden]})`;
}

export function bildirimGovdesi(b, { sayi, gizlendi, zatenGizli, gizlemeHatasi }) {
  const durum = gizlemeHatasi
    ? "⚠️ **Kayıt gizlendi** (uygulamada görünmüyor) ama arşivden taşıma sırasında hata oldu; açık depoda `kayitlar/` ve `foto/` içinde elle silin."
    : gizlendi
      ? `🔒 **Kayıt otomatik gizlendi** (${b.neden === "kisisel_veri" ? "kişisel veri bildirimi — KVKK" : `${sayi} farklı bildirim`}). Kopyası bu depoda \`gizlenen/${b.kayit_id}/\` klasöründe.`
      : zatenGizli
        ? "🔒 Kayıt zaten gizli."
        : `Kayıt yayında. Farklı bildiren sayısı: **${sayi}** (3'te otomatik gizlenir).`;
  return `## Kullanıcı bildirimi

| Alan | Değer |
|---|---|
| Kayıt | \`${b.kayit_id}\` |
| Neden | ${NEDEN_AD[b.neden]} |
| Durum | ${durum} |

### Açıklama
${kodBlogu(b.aciklama)}

### Ne yapabilirsiniz?
- **Bildirim haksızsa ve kayıt gizlendiyse:** Actions → **Yönetim** → Run workflow → işlem \`geri-yukle\`, kayıt \`${b.kayit_id}\`.
- **Kaydı tamamen silmek için:** Actions → **Yönetim** → işlem \`sil\`, kayıt \`${b.kayit_id}\`.
- İşiniz bitince bu bildirimi kapatın.
`;
}
