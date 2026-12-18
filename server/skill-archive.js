// Archive paths never become local filesystem paths.
import JSZip from 'jszip';
import { quote, someOf } from '../engine/errors.js';
const fail = message => Object.assign(new Error(message), { code: 'SKILL_RESOURCE' });
// [hwpx-cowork] 2026-12-04 스타일의 동기 들여오기와 묶음 비동기 열기에 같은 자료 한도를 쓴다.
export const SKILL_ARCHIVE_LIMITS = Object.freeze({ files: 500, entry: 8 * 1048576, total: 32 * 1048576 });
export async function openSkillArchive(bytes, { bounded = false } = {}) {
  const zip = await JSZip.loadAsync(bytes);
  const files = Object.values(zip.files).filter(f => !f.dir);
  if (files.length > SKILL_ARCHIVE_LIMITS.files) throw fail(`스킬 파일은 500개까지 읽을 수 있습니다(이 묶음 ${files.length}개).`);
  let total = 0;
  for (const f of files) {
    const original = f.unsafeOriginalName || f.name;
    // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 경로인지
    if (original !== f.name || /(^\/|\\|(^|\/)\.\.?($|\/)|:)/.test(original)) throw fail(`스킬 안에 안전하지 않은 경로가 있습니다: ${quote(original, 80)}`);
    total += f._data?.uncompressedSize || 0;
    if (total > SKILL_ARCHIVE_LIMITS.total) throw fail(`스킬을 푼 크기가 32MB를 넘습니다(${quote(f.name, 80)} 까지 더해 ${Math.ceil(total / 1048576)}MB).`);
  }
  const mains = files.filter(f => /(^|\/)SKILL\.md$/i.test(f.name));
  if (mains.length !== 1) throw fail(`SKILL.md가 하나 있는 스킬 묶음이 필요합니다(이 묶음 ${mains.length}개${mains.length ? `: ${someOf(mains.map(f => f.name), 4)}` : ''}).`);
  const main = mains[0].name, root = main.slice(0, main.lastIndexOf('/') + 1);
  const resources = files.filter(f => f.name.startsWith(root)).map(f => ({ path: f.name.slice(root.length), size: f._data?.uncompressedSize || 0 }));
  return { resources, async read(resource = 'SKILL.md') {
    if (!resources.some(f => f.path === resource)) throw fail(`스킬 안에 자료 ${quote(resource, 80)} 가 없습니다 — 있는 자료: ${someOf(resources.map(f => f.path), 12) || '(없음)'}`);
    const f = zip.file(root + resource);
    if (f._data.uncompressedSize > SKILL_ARCHIVE_LIMITS.entry) throw fail(`스킬 자료 하나는 8MB까지 읽을 수 있습니다(${quote(resource, 80)} ${Math.ceil(f._data.uncompressedSize / 1048576)}MB).`);
    // [hwpx-cowork] 2026-12-04 외부 기관 서식은 실제로 푼 바이트 수도 검사한다. 그림 전체를 모으기 전에 상한을 적용한다.
    const data = bounded ? await readBounded(f) : await f.async('nodebuffer');
    return { path: resource, bytes: data, text: /\.(md|txt|json|py|mjs|js|toml|yaml|yml|csv|xml|html|css)$/i.test(resource) ? new TextDecoder('utf-8', { fatal: true }).decode(data) : null };
  } };
}
// [hwpx-cowork] 2026-12-15 브라우저(GitHub Pages 개인 편집기 — 기관 서식 튜토리얼의 skill_update·표 꼴 읽기)의 JSZip 에는 Node 흐름(nodeStream)이 없다
// ('nodestream is not supported by this platform'). 그때는 JSZip 의 플랫폼 공통 흐름(internalStream — 같은 조각·같은 끝 알림)으로 읽는다. Node 는 그대로.
// 시험 tests/skill_archive_stream.test.mjs(internal:true 로 브라우저 길을 강제)
export function readBounded(file, { internal = !JSZip.support?.nodestream } = {}) {
  const size = file._data.uncompressedSize;
  return new Promise((resolve, reject) => {
    const stream = internal ? file.internalStream('uint8array') : file.nodeStream('nodebuffer');
    const chunks = [];
    let length = 0;
    let done = false;
    stream.on('error', (e) => { if (!done) { done = true; reject(e); } });
    stream.on('data', chunk => {
      if (done) return;
      length += chunk.length;
      if (length > size) {
        done = true;
        stream.pause();
        stream.destroy?.();
        chunks.length = 0;
        reject(fail(`스킬 자료의 실제 크기가 기록과 다릅니다: ${quote(file.name, 80)}`));
      } else chunks.push(internal ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length) : chunk);
    });
    stream.on('end', () => {
      if (done) return;
      done = true;
      if (length === size) resolve(Buffer.concat(chunks, length)); else reject(fail(`스킬 자료의 실제 크기가 기록과 다릅니다: ${quote(file.name, 80)}`));
    });
    if (internal) stream.resume();   // JSZip 의 StreamHelper 는 resume 해야 흐르기 시작한다
  });
}
export async function skillText(bytes) {
  const archive = await openSkillArchive(bytes), main = await archive.read();
  return { text: `${main.text}\n\n스킬 내부 자료(read_skill_resource의 resource로 읽기):\n${archive.resources.map(f => `${f.path} (${f.size}B)`).join('\n')}`, resources: archive.resources };
}
