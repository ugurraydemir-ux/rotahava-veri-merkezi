// Küçük GitHub REST istemcisi (Git Data API ile çok dosyalı commit).

export class GitHubHatasi extends Error {
  constructor(yontem, yol, durum) {
    super(`GitHub ${yontem} ${yol} -> ${durum}`);
    this.githubDurum = durum;
  }
}

export class GitHub {
  constructor({ token, depo, fetchFn = (...a) => fetch(...a) }) {
    this.token = token;
    this.depo = depo; // "sahip/depo"
    this.fetch = fetchFn;
  }

  async istek(yol, { yontem = "GET", govde } = {}) {
    const tamYol = yol.startsWith("/") ? yol : `/repos/${this.depo}/${yol}`;
    const yanit = await this.fetch(`https://api.github.com${tamYol}`, {
      method: yontem,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "rotahava-veri-merkezi-worker",
        ...(govde ? { "Content-Type": "application/json" } : {}),
      },
      body: govde ? JSON.stringify(govde) : undefined,
    });
    if (!yanit.ok) throw new GitHubHatasi(yontem, tamYol, yanit.status);
    if (yanit.status === 204) return null;
    return yanit.json();
  }

  /** main dalının son commit'i ve ağacı. */
  async dalDurumu(dal) {
    const ref = await this.istek(`git/ref/heads/${dal}`);
    const commit = await this.istek(`git/commits/${ref.object.sha}`);
    return { commitSha: ref.object.sha, agacSha: commit.tree.sha };
  }

  async agacListesi(agacSha) {
    const a = await this.istek(`git/trees/${agacSha}?recursive=1`);
    return { girdiler: a.tree || [], kesik: !!a.truncated };
  }

  async blobMetni(sha) {
    const b = await this.istek(`git/blobs/${sha}`);
    const ikili = atob(String(b.content).replace(/\s/g, ""));
    const bayt = Uint8Array.from(ikili, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bayt);
  }

  /**
   * Birden fazla dosyayı tek commit'te yeni bir dala yazar.
   * dosyalar: [{ yol, icerik, kodlama: "utf-8"|"base64" } | { yol, sil: true }]
   */
  async cokluCommit({ taban, dal, mesaj, dosyalar }) {
    const girdiler = [];
    for (const d of dosyalar) {
      if (d.sil) {
        girdiler.push({ path: d.yol, mode: "100644", type: "blob", sha: null });
        continue;
      }
      const blob = await this.istek("git/blobs", {
        yontem: "POST",
        govde: { content: d.icerik, encoding: d.kodlama },
      });
      girdiler.push({ path: d.yol, mode: "100644", type: "blob", sha: blob.sha });
    }
    // Değişiklik yoksa (ör. yalnızca yayında kalmış kayıtların silme talebi) ağaç aynen kullanılır.
    const agacSha = girdiler.length
      ? (await this.istek("git/trees", { yontem: "POST", govde: { base_tree: taban.agacSha, tree: girdiler } })).sha
      : taban.agacSha;
    const commit = await this.istek("git/commits", {
      yontem: "POST",
      govde: { message: mesaj, tree: agacSha, parents: [taban.commitSha] },
    });
    await this.istek("git/refs", { yontem: "POST", govde: { ref: `refs/heads/${dal}`, sha: commit.sha } });
    return { commitSha: commit.sha };
  }

  /**
   * Dosyaları doğrudan bir dala (main) commit'ler. Dal o sırada ilerlemişse (çakışma) baştan dener.
   * dosyalar: [{ yol, icerik, kodlama } | { yol, sil: true }]. Var olmayan dosyaların silinmesi atlanır.
   * Dönüş: { commitSha } veya değişiklik yoksa { commitSha: null }.
   */
  async dogrudanCommit({ dal = "main", mesaj, dosyalar, deneme = 3 }) {
    const bloblar = new Map();
    for (const d of dosyalar) {
      if (d.sil) continue;
      const b = await this.istek("git/blobs", { yontem: "POST", govde: { content: d.icerik, encoding: d.kodlama } });
      bloblar.set(d.yol, b.sha);
    }
    const silinecek = dosyalar.filter((d) => d.sil).map((d) => d.yol);
    for (let i = 1; ; i++) {
      const taban = await this.dalDurumu(dal);
      let mevcut = null;
      if (silinecek.length) {
        const { girdiler } = await this.agacListesi(taban.agacSha);
        mevcut = new Set(girdiler.filter((e) => e.type === "blob").map((e) => e.path));
      }
      const girdiler = [
        ...[...bloblar].map(([path, sha]) => ({ path, mode: "100644", type: "blob", sha })),
        ...silinecek.filter((y) => mevcut.has(y)).map((path) => ({ path, mode: "100644", type: "blob", sha: null })),
      ];
      if (girdiler.length === 0) return { commitSha: null };
      const agac = await this.istek("git/trees", { yontem: "POST", govde: { base_tree: taban.agacSha, tree: girdiler } });
      const commit = await this.istek("git/commits", {
        yontem: "POST",
        govde: { message: mesaj, tree: agac.sha, parents: [taban.commitSha] },
      });
      try {
        await this.istek(`git/refs/heads/${dal}`, { yontem: "PATCH", govde: { sha: commit.sha, force: false } });
        return { commitSha: commit.sha };
      } catch (e) {
        if (e.githubDurum !== 422 || i >= deneme) throw e; // 422: hızlı ileri alınamadı → yeniden dene
      }
    }
  }

  /** Bir dosyanın içeriğini base64 olarak okur (yoksa null). */
  async dosyaBase64(yol, dal = "main") {
    try {
      const d = await this.istek(`contents/${yol}?ref=${encodeURIComponent(dal)}`);
      return String(d.content || "").replace(/\s/g, "");
    } catch (e) {
      if (e.githubDurum === 404) return null;
      throw e;
    }
  }

  prAc({ baslik, dal, taban, govde }) {
    return this.istek("pulls", { yontem: "POST", govde: { title: baslik, head: dal, base: taban, body: govde } });
  }

  etiketEkle(no, etiketler) {
    return this.istek(`issues/${no}/labels`, { yontem: "POST", govde: { labels: etiketler } });
  }

  prYorumlari(no) {
    return this.istek(`issues/${no}/comments?per_page=100`);
  }

  prBirlestir(no, sha) {
    return this.istek(`pulls/${no}/merge`, { yontem: "PUT", govde: { merge_method: "squash", sha } });
  }

  acikPrler() {
    return this.istek("pulls?state=open&per_page=100");
  }

  prKapat(no) {
    return this.istek(`pulls/${no}`, { yontem: "PATCH", govde: { state: "closed" } });
  }

  yorumYaz(no, govde) {
    return this.istek(`issues/${no}/comments`, { yontem: "POST", govde: { body: govde } });
  }

  dalSil(dal) {
    return this.istek(`git/refs/heads/${dal}`, { yontem: "DELETE" });
  }

  issueAc({ baslik, govde, etiketler }) {
    return this.istek("issues", { yontem: "POST", govde: { title: baslik, body: govde, labels: etiketler } });
  }
}
