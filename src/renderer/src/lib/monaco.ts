import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new JsonWorker()
    if (['css', 'scss', 'less'].includes(label)) return new CssWorker()
    if (['html', 'handlebars', 'razor'].includes(label)) return new HtmlWorker()
    if (['typescript', 'javascript'].includes(label)) return new TsWorker()
    return new EditorWorker()
  },
}

monaco.editor.defineTheme('dock-light', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#ffffff' } })
monaco.editor.defineTheme('dock-dark', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#191919' } })

// Tek dosya açıkken modül çözümü yapılamaz; yanlış "modül bulunamadı" uyarısı verilmesin.
const ts = (monaco as any).typescript ?? (monaco.languages as any).typescript
for (const d of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
  d?.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
  d?.setCompilerOptions({ jsx: 4, allowJs: true, allowNonTsExtensions: true, target: 99, module: 99 })
}

export const options: monaco.editor.IEditorOptions = {
  fontFamily: "'SF Mono', Menlo, monospace", fontSize: 12.5, lineHeight: 19, minimap: { enabled: false }, scrollBeyondLastLine: false,
  automaticLayout: true, renderLineHighlight: 'line', padding: { top: 8, bottom: 8 }, smoothScrolling: true, fixedOverflowWidgets: true,
}

const languages = monaco.languages.getLanguages()
export function languageOf(path: string): string {
  const name = path.split(/[\\/]/).at(-1)!.toLowerCase()
  return languages.find((l) => l.filenames?.some((f) => f.toLowerCase() === name) || l.extensions?.some((e) => name.endsWith(e)))?.id ?? 'plaintext'
}

let serial = 0
/** Dil işçisi dosya türünü (ör. tsx) addan çıkarır; bu yüzden model gerçek yolu taşır. */
export const createModel = (path: string, text: string): monaco.editor.ITextModel =>
  monaco.editor.createModel(text, languageOf(path), monaco.Uri.from({ scheme: 'dock', path: `/${++serial}/${path}` }))

export { monaco }
