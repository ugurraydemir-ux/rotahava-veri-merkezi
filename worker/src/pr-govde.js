// Moderatör için Türkçe PR / Issue metinleri.

const DIP_AD = {
  kum: "Kum", camur: "Çamur", kayalik: "Kayalık", deniz_cayiri: "Deniz çayırı", cakil: "Çakıl", karisik: "Karışık",
};
const TUTUCULUK_AD = { iyi: "İyi", orta: "Orta", zayif: "Zayıf" };
const NEDEN_AD = { yanlis: "Yanlış bilgi", uygunsuz: "Uygunsuz içerik", kisisel_veri: "Kişisel veri", diger: "Diğer" };

/** Markdown tablo hücresi için kaçış. */
export const mdKacis = (s) => String(s).replace(/[\\`*_[\]<>|!~#()]/g, (c) => `\\${c}`).replace(/\n/g, " ");

/** Kod bloğu içinde güvenli metin. */
const kodBlogu = (s) => "```text\n" + (s ? String(s).replace(/`{3,}/g, "ˋˋˋ") : "(boş)") + "\n```";

export const uyeIsareti = (kod) => `<!-- uye:${kod} -->`;

export function gonderiBasligi(k) {
  return `Koy kaydı: ${k.koy_adi ?? `${k.lat.toFixed(5)}, ${k.lon.toFixed(5)}`}`;
}

const GORSEL_NEDEN_AD = {
  alakasiz: "deniz/kıyı ile ilgisiz olabilir",
};

function denetimBolumu(denetim, model) {
  if (!denetim) return "";
  const satir = (s) =>
    s.hata ? "⚠️ denetlenemedi (hata / zaman aşımı)"
      : s.sonuc.uygun ? "✅ uygun"
      : `⚠️ ${GORSEL_NEDEN_AD[s.sonuc.neden] || s.sonuc.neden}`;
  const fotolar = denetim.fotolar.map((f, i) => `- Foto ${i + 1}: ${satir(f)}`).join("\n") || "- Fotoğraf yok";
  const metin = denetim.metin ? `- Koy adı / notlar: ${satir(denetim.metin)}` : "- Koy adı / notlar: (boş)";
  const karar = denetim.karar === "otomatik"
    ? "**Sonuç: temiz.** Bu PR, otomatik kontrol de yeşilse **2 dakika sonra kendiliğinden onaylanır** (etiket: `otomatik-onay`). Durdurmak için PR'ı kapatın veya `otomatik-onay` etiketini kaldırın."
    : "**Sonuç: elle kontrol gerekli** (etiket: `elle-kontrol`). Otomatik denetim emin olamadı; lütfen inceleyip Merge veya Close yapın.";
  return `### Otomatik içerik denetimi (${model})
${fotolar}
${metin}

${karar}
`;
}

export function gonderiGovdesi({ kayit, kayitYolu, depo, commitSha, denetim, model }) {
  const harita = `https://www.openstreetmap.org/?mlat=${kayit.lat}&mlon=${kayit.lon}#map=15/${kayit.lat}/${kayit.lon}`;
  const fotolar = kayit.fotolar.length
    ? kayit.fotolar
        .map((f, i) => `**Foto ${i + 1}**\n\n<img src="https://github.com/${depo}/blob/${commitSha}/${f}?raw=true" width="480">`)
        .join("\n\n")
    : "_Fotoğraf yok._";
  // Fotoğraf görünmezse PR'daki "Files changed" sekmesinden de bakılabilir.
  return `## Yeni koy kaydı — onay bekliyor

| Alan | Değer |
|---|---|
| Kayıt | \`${kayit.id}\` |
| Koy adı | ${kayit.koy_adi ? mdKacis(kayit.koy_adi) : "_(girilmemiş)_"} |
| Konum | [${kayit.lat}, ${kayit.lon}](${harita}) |
| Derinlik | ${kayit.derinlik_m} m |
| Dip yapısı | ${kayit.dip.map((d) => DIP_AD[d]).join(", ")} |
| Tutuculuk | ${kayit.tutuculuk ? TUTUCULUK_AD[kayit.tutuculuk] : "_(belirtilmemiş)_"} |
| Gözlem tarihi | ${kayit.tarih} |
| Üye | ${kayit.uye} |
| Dosya | \`${kayitYolu}\` |

### Notlar
${kodBlogu(kayit.notlar)}

### Fotoğraflar
${fotolar}

${denetimBolumu(denetim, model)}
### Moderatör kontrol listesi
- [ ] Fotoğraflarda **insan / yüz** görünmüyor
- [ ] **Araç plakası, tekne adı veya tekne numarası** okunmuyor
- [ ] Koy adı ve notlarda **kişisel veri yok** (ad-soyad, telefon, e-posta, adres, sosyal medya hesabı)
- [ ] Bilgiler **makul** (konum denizde/koyda, derinlik ve dip yapısı inandırıcı)
- [ ] Uygunsuz, hakaret içeren veya reklam amaçlı ifade yok

> Fotoğraflar görünmüyorsa üstteki **Files changed** sekmesine bakın.

**Onaylamak için:** "Merge pull request" → kayıt açık depoya aktarılır ve birkaç dakika içinde uygulamada yayınlanır.
**Reddetmek için:** "Close pull request" → kayıt yayınlanmaz; yalnızca bu **gizli** depoda kalır ve dalı silinir.
Gerekirse metni düzeltip (ör. notlardan bir kelimeyi silip) sonra onaylayabilirsiniz.

${uyeIsareti(kayit.uye_kodu)}
<!-- kayit:${kayit.id} -->
`;
}

export function silmeGovdesi({ uyeKodu, kayitlar, silinenDosyalar, yalnizYayinda = [], kapatilanPrler }) {
  const liste = kayitlar.map((k) => `- \`${k}\``).join("\n") || "_(yayında kaydı yok)_";
  const dosyalar = silinenDosyalar.map((d) => `- \`${d}\``).join("\n") || "_(bu depoda yok)_";
  const yayinda = yalnizYayinda.length
    ? `\n### Yalnızca açık depoda kalmış dosyalar\nBu PR birleşince aktarım (ayna eşitleme) bunları açık depodan da siler:\n${yalnizYayinda.map((d) => `- \`${d}\``).join("\n")}\n`
    : "";
  const prler = kapatilanPrler.length
    ? kapatilanPrler.map((n) => `- #${n}`).join("\n")
    : "_(yok)_";
  return `## Silme talebi — Üye #${uyeKodu.slice(0, 6)}

Bu üye uygulama üzerinden **tüm kayıtlarının silinmesini** istedi (KVKK md. 11).
Otomatik kontrol yeşilse bu talep **2 dakika sonra kendiliğinden onaylanır** (KVKK md. 11, 13).
Durdurmak için PR'ı kapatın (yalnızca yanlış eşleşme şüphesi varsa).

### Silinecek kayıtlar (${kayitlar.length})
${liste}

### Silinecek dosyalar
${dosyalar}
${yayinda}
### Otomatik kapatılan bekleyen gönderiler
${prler}

### Moderatör kontrol listesi
- [ ] Silinecek dosyalar yalnızca bu üyeye ait (dosyalarda \`"uye_kodu": "${uyeKodu}"\` yazıyor)
- [ ] "Merge pull request" ile onaylayın; kayıtlar açık depodan ve uygulamadan birkaç dakika içinde kalkar

${uyeIsareti(uyeKodu)}
`;
}

export function bildirimBasligi(b) {
  return `Bildirim: ${b.kayit_id} (${NEDEN_AD[b.neden]})`;
}

export function bildirimGovdesi(b) {
  return `## Kullanıcı bildirimi

| Alan | Değer |
|---|---|
| Kayıt | \`${b.kayit_id}\` |
| Neden | ${NEDEN_AD[b.neden]} |

### Açıklama
${kodBlogu(b.aciklama)}

### Yapılacaklar
- [ ] Kaydı bulun: depoda \`${b.kayit_id}\` adlı dosyayı arayın (kayitlar/ klasörü)
- [ ] Bildirim haklıysa kaydı düzeltin veya dosyayı ve fotoğraflarını silin
- [ ] Kişisel veri bildirimi ise **öncelikli** ele alın
- [ ] İşiniz bitince bu bildirimi kapatın
`;
}
