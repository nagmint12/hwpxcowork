// PDF 변환 엔진(engine/pdf2)을 서비스 워커 안에서 켠다. 엔진은 글꼴 표까지 2MB 가 넘어 서버 묶음과 따로 싣는다(build-worker.mjs 의 personal-pdf-<지문>.js —
// 파일 하나가 6MiB 를 넘으면 Chrome 시크릿 창에서 등록되지 않는다). 함수 하나로 실려 있고 PDF 를 처음 바꿀 때 한 번 부른다.
// Node 모듈·그림 엔진·Buffer 는 브라우저 안 서버와 같은 것을 준다 — 묶음에 두 벌을 싣지 않는다.
import { Buffer } from 'buffer/';
import process from 'process/browser.js';
import files from './files.js';
import crypto from './crypto.js';
import zlib from './zlib.js';
import path from 'path-browserify';
import * as os from 'node:os';
import * as url from 'node:url';
import * as nodeModule from 'node:module';
import * as child_process from 'node:child_process';
import { resvg } from './resvg.js';

const HOST = { fs: files, crypto, zlib, path, os, url, module: nodeModule, child_process, 'cowork:resvg': { resvg } };
const hostRequire = name => {
  const id = String(name).replace(/^node:/, '');
  if (!Object.hasOwn(HOST, id)) throw new Error('PDF 엔진이 부르는 모듈이 없습니다: ' + id);
  return HOST[id];
};
let made = null;
export async function pdfEngine() {
  if (!made) {
    if (typeof self.hwpxPdfEngine !== 'function') throw new Error('PDF 엔진을 읽지 못했습니다. 새로 고쳐 주세요.');
    made = self.hwpxPdfEngine(hostRequire, Buffer, process);
  }
  return made;
}
