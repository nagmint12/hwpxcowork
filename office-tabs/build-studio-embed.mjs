import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = path.dirname(fileURLToPath(import.meta.url));

export async function buildStudioEmbed(studioDist) {
  const source = path.join(studioDist, 'index.html');
  const [index, startup] = await Promise.all([
    fs.readFile(source, 'utf8'),
    fs.readFile(path.join(project, 'src/studio-embedded-settings.js'), 'utf8'),
  ]);
  const head = /<head\b[^>]*>/i;
  if (!head.test(index)) throw Error('편집기 시작 페이지를 확인할 수 없습니다.');
  const bootstrap = startup.replace(/<\/script/gi, '<\\/script');
  const wrapper = index.replace(head, tag => `${tag}\n  <script>\n${bootstrap}  </script>\n`);
  const output = path.join(studioDist, 'cowork-embed.html');
  await fs.writeFile(output, wrapper);
  return output;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3) throw Error('사용법: node build-studio-embed.mjs <Studio dist 폴더>');
  console.log(await buildStudioEmbed(path.resolve(process.argv[2])));
}
