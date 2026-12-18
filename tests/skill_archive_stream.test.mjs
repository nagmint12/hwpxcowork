// node --test tests/skill_archive_stream.test.mjs — skill 묶음 자료를 크기 한도 안에서 읽기(server/skill-archive.js readBounded).
// 2026-12-15: 브라우저(GitHub Pages)의 JSZip 에는 Node 흐름이 없어 기관 서식 튜토리얼의 skill_update·표 꼴 읽기가
// 'nodestream is not supported by this platform' 로 실패했다 — 플랫폼 공통 흐름(internalStream)으로 읽는 길을 Node 에서도 강제해 같은 결과인지 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { openSkillArchive, readBounded } from '../server/skill-archive.js';

async function archive() {
  const zip = new JSZip();
  zip.file('my-skill/SKILL.md', '# 서식\n본문');
  const big = new Uint8Array(300000); for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
  zip.file('my-skill/agency/example.hwpx', big);
  return { bytes: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), big };
}

test('Node 흐름과 플랫폼 공통 흐름이 같은 바이트를 돌려준다', async () => {
  const { bytes, big } = await archive();
  const zip = await JSZip.loadAsync(bytes);
  const f = zip.file('my-skill/agency/example.hwpx');
  const viaNode = await readBounded(f, { internal: false });
  const viaInternal = await readBounded(zip.file('my-skill/agency/example.hwpx'), { internal: true });
  assert.ok(Buffer.isBuffer(viaInternal));
  assert.deepEqual(viaInternal, Buffer.from(big));
  assert.deepEqual(viaNode, viaInternal);
  // 묶음 열기(bounded)도 그대로
  const a = await openSkillArchive(bytes, { bounded: true });
  assert.equal((await a.read('SKILL.md')).text, '# 서식\n본문');
});

test('플랫폼 공통 흐름도 기록보다 큰 실제 크기를 거절한다', async () => {
  const { bytes } = await archive();
  const zip = await JSZip.loadAsync(bytes);
  const f = zip.file('my-skill/agency/example.hwpx');
  f._data.uncompressedSize = 1000;   // 기록을 줄여 '실제로 푼 크기가 더 크다'를 흉내 낸다
  await assert.rejects(readBounded(f, { internal: true }), /실제 크기가 기록과 다릅니다/);
  const g = (await JSZip.loadAsync(bytes)).file('my-skill/agency/example.hwpx');
  g._data.uncompressedSize = 1000;
  await assert.rejects(readBounded(g, { internal: false }), /실제 크기가 기록과 다릅니다/);
});
