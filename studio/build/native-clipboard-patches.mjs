import { pasteWithParagraphFormat } from './native-paste.mjs';

export const NATIVE_CLIPBOARD_PATCHES = [
  {
    id: 'native-paste-empty-paragraph-source-format', file: 'src/core/wasm-bridge.ts',
    why: '빈 문단에서는 첫 복사 문단의 스타일과 직접 지정한 줄 간격·문단 모양을 가져온다',
    anchor: '    return (this.doc as any).pasteDocumentFragment(sec, para, path, offset, bytes);',
    replace: () => `    const paste = ${pasteWithParagraphFormat.toString().replace('function pasteWithParagraphFormat(doc, Document, sec, para, path, offset, bytes)', 'function (doc: any, Document: any, sec: number, para: number, path: string, offset: number, bytes: Uint8Array)').replace('cells.map(c =>', 'cells.map((c: any) =>')};\n    return paste(this.doc, HwpDocument, sec, para, path, offset, bytes);`,
  },
];
