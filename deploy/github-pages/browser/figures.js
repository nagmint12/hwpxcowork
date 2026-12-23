// 튜토리얼 예시 답의 그림은 만들 때 미리 그려 둔 것을 쓴다(build-seed.mjs). 없는 그림(AI 가 새로 만든 것)이면 null — 부르는 쪽이 브라우저에서 그린다
import files from './files.js';
import { createHash } from './crypto.js';
export function prepared(source, { widthMm, maxWidthMm = 300 } = {}) {
  const base = '/project/figures/' + createHash('sha256').update(source).digest('hex');
  if (!files.existsSync(base + '.png')) return null;
  const image = { png: files.readFileSync(base + '.png'), ...JSON.parse(files.readFileSync(base + '.json', 'utf8')) };
  return { ...image, widthMm: Math.min(maxWidthMm, widthMm || image.widthMm) };
}
