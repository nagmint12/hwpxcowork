/**
 * [hwpx-cowork] 2026-12-30 한 글꼴의 언어별 번호 일곱(한글·영문·한자·일어·외국어·기호·사용자).
 *
 * 글자 모양의 글꼴 번호는 언어마다 제 글꼴 목록의 번호다. 목록의 차례와 길이는 문서마다, 언어마다 다를 수 있어 한 언어에서 구한
 * 번호를 다른 언어에 쓰면 다른 글꼴이 되거나 없는 번호가 되어 저장이 거절된다.
 */
export function fontIdsOf(
  wasm: { findOrCreateFontIdForLang(lang: number, name: string): number },
  name: string,
): number[] | null {
  const ids = Array.from({ length: 7 }, (_, lang) => wasm.findOrCreateFontIdForLang(lang, name));
  return ids.every(id => id >= 0) ? ids : null;
}
