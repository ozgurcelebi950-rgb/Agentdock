# AgentDock mimarisi

AgentDock bir orkestratör değildir. Her ajan kendi panelinde, kullanıcının yazdığı mesajla çalışır.

## Süreçler

```
Renderer (React, sandbox'lı)          Ana süreç (Node)                       Ajan süreçleri
 ajan panelleri, editör, terminal ──▶  ipc.ts  (zod doğrulama)
                                       core.ts (Electron'dan bağımsız çekirdek)
                                        ├─ agents/manager ─ agents/claude ──▶ claude  (stream-json + kontrol protokolü)
                                        │                 ─ agents/codex  ──▶ codex app-server (JSON-RPC)
                                        │                 ─ agents/acp    ──▶ gemini / agy / opencode / özel (ACP)
                                        │                 ─ agents/oneshot ─▶ ACP konuşmayan özel CLI
                                        ├─ policy, seatbelt   izin kararı ve çekirdek düzeyi dosya sınırı
                                        ├─ snapshots, conflicts   tur başına değişiklik ve çakışma takibi
                                        ├─ git, files, watcher, terminal
                                        ├─ comms + mcp   127.0.0.1 üzerinde yerel MCP sunucusu ◀── ajanlar
                                        └─ db (node:sqlite), secrets (safeStorage / Keychain)
```

`core.ts` Electron içe aktarmaz; testler gerçek CLI'ları arayüz olmadan sürebilir.

## Kararlar

| Konu | Karar | Neden |
|---|---|---|
| CLI bağlantısı | TUI çıktısı ayrıştırılmaz, her CLI'nın yapılandırılmış protokolü kullanılır | Akış, izin isteği, durdurma ve oturum sürdürme güvenilir biçimde gelir |
| SQLite | `node:sqlite` | Electron ile gelir; yerel modül derlemesi gerekmez |
| İzinler | Bütün istekler tek `policy.decide()` fonksiyonundan geçer | Davranış ajandan ajana değişmez, test edilebilir |
| Dosya sınırı | Claude ve ACP ajanları `sandbox-exec` profiliyle, Codex kendi Seatbelt sandbox'ıyla çalışır | İç içe Seatbelt macOS'ta çalışmaz |
| Değişiklik takibi | Uygulama verisinde tutulan gölge git deposunda tur başı / sonu ağaç | Projenin `.git` klasörüne dokunmaz, git olmayan projede de çalışır |
| Klasör kilidi | Yazma isteği izin kapısında bekletilir, kilit tur bitince açılır (`locks.ts`) | CLI'ların desteğine gerek kalmaz; bekleyen istek zaten yanıtlanmamış izin isteğidir |
| Ajan mesajları | Varsayılan olarak kullanıcı onayı bekler | Kontrol kullanıcıda kalır |
| Boştaki ajan | Süreç 10 dakika sonra kapanır, oturum kimliğiyle sürdürülür | RAM |

## İzin modları

| Mod | Dosya yazma | Komut |
|---|---|---|
| Salt okunur | reddedilir | yalnızca okuma komutları |
| Her şeyi sor | sorulur | sorulur |
| Düzenlemeye izin ver | proje içinde serbest | sorulur (okuma komutları serbest) |
| Otomatik | proje içinde serbest | serbest |

Her modda geçerli: tehlikeli komut sorulur, yasaklı yol reddedilir, izinli klasörlerin dışına yazma sorulur, başka bir ajanın o anda düzenlediği dosya sorulur.

## Klasör kilidi

- Kilit, yazılan dosyanın klasörünü ve alt klasörlerini kapsar. Proje kökündeki dosyada yalnızca o dosya kilitlenir. Okuma beklemez.
- Sıra ilk gelen ilk alır. Worktree'ler ayrı mutlak yollar olduğu için birbirini kilitlemez.
- Tur sırasında başka bir ajanın değiştirdiği dosyaya yapılan ilk yazma geri çevrilir ve ajandan güncel içeriği okuması istenir. Gerekçeyi modele iletmeyen CLI'larda (ACP, Codex) bu istek tur sonunda yeni mesaj olarak gider.
- Karşılıklı beklemede karar kullanıcıya bırakılır.
- Kabuk komutlarında yönlendirme hedefleri ve `rm`, `mv`, `cp`, `sed -i` gibi komutların yolları kilitlenir. Formatlayıcı, paket kurulumu, `git checkout` gibi geniş etkili komutlar başka bir ajan kilit tutuyorsa sorulur. Test ve derleme komutları serbesttir.

## Kullanım limitleri

- `usage.ts`: Codex için kısa ömürlü `codex app-server` açıp `account/rateLimits/read`, Antigravity için `agy usage --json`. Görev sonunda ve 5 dakikada bir.
- Konuşma sırasında gelenler: Codex `account/rateLimits/updated`, Claude `rate_limit_event` (`unifiedWindows`). Adaptör `limits` olayıyla iletir.
- Son değerler `usage.json` içinde saklanır. Rakam tahmin edilmez; okunamayınca hata gösterilir.

## Liman (ortak klasör ve mesajlar)

- Ad `Settings.hubName` içindedir ve MCP yönergesiyle ajanlara verilir. Ad değişince ajan süreçleri yeniden başlatılır.
- `Comms.resolve` kısa adları çözer ("Gemini" -> "Antigravity (Gemini)"), birden fazla ajan uyarsa hata döner.
- `shared.ts`, proje başına `userData/dock/shared/<proje>` klasörünü yönetir. Diskteki dosyalar esastır, veritabanı yalnızca göndereni tutar.
- Ajanlar `share_file`, `list_shared_files`, `read_shared_file` MCP araçlarını kullanır. Görseller modele görsel olarak döner, büyükler `sips` ile küçültülür.
- `share_file` ana süreçte, sandbox dışında okur. Bu yüzden kaynak yol `AgentManager.shareSource` içinde denetlenir: proje, izinli klasörler, geçici klasör ve CLI klasörlerindeki yalnızca görsel dosyalar.

## Aşamalar

1. Çekirdek, adaptörler, bağımsız sohbet panelleri (MVP)
2. Proje, dosya ağacı, editör, terminal, dosya izleme
3. MCP sunucusu, ajan mesajları, ortak hafıza
4. Git, worktree, ajan başına değişiklik inceleme, çakışma uyarısı
5. Güvenlik sıkılaştırma, paketleme
