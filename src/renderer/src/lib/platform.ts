/** Arayüz metinleri ve kısayollar işletim sistemine göre. */
export const platform = window.dock.platform
export const isMac = platform === 'darwin'
export const isWin = platform === 'win32'
export const fileManager = isMac ? 'Finder' : isWin ? 'Dosya Gezgini' : 'dosya yöneticisi'
/** "Finder’da" / "Dosya Gezgini’nde" */
export const inFileManager = isMac ? 'Finder’da' : isWin ? 'Dosya Gezgini’nde' : 'dosya yöneticisinde'
export const trashName = isWin ? 'Geri Dönüşüm Kutusu' : 'Çöp Sepeti'
/** "Çöp Sepeti’ne" / "Geri Dönüşüm Kutusu’na" */
export const toTrash = isWin ? 'Geri Dönüşüm Kutusu’na' : 'Çöp Sepeti’ne'
export const fromTrash = isWin ? 'Geri Dönüşüm Kutusu’ndan' : 'Çöp Sepeti’nden'
/** Kısayol tuşu: macOS'ta ⌘, diğerlerinde Ctrl. */
export const modKey = (e: KeyboardEvent | React.KeyboardEvent): boolean => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
