// fixture.hwpx 의 p0(선 둘이 머리에 붙은 문단)에 서버 엔진으로 메모를 단 사본 — 메모 = 필드 경계 문단 사례
import fs from 'node:fs';
import { HwpxDoc } from '../../../engine/doc.js';
const [src, dst, ref = 's0/p0'] = process.argv.slice(2);
const doc = await HwpxDoc.load(fs.readFileSync(src));
doc.addMemo(ref, { author: '시험', text: '작업 기록' });
fs.writeFileSync(dst, await doc.save());
console.log('ok', dst);
