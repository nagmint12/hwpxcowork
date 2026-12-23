// 그림(SVG → PNG) 엔진 하나를 브라우저 안 서버 전체가 함께 쓴다
import * as wasm from '@resvg/resvg-wasm';
let ready = null;
export const resvg = {
  initWasm() {
    ready ||= (async () => {
      const response = await fetch(new URL('vendor/resvg/index_bg.wasm', self.registration.scope));
      if (!response.ok) throw new Error('그림 엔진을 읽지 못했습니다 (' + response.status + ')');
      await wasm.initWasm(response);
    })().catch(error => { ready = null; throw error; });
    return ready;
  },
  Resvg: wasm.Resvg,
};
