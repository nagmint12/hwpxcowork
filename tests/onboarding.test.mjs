import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DEPLOYMENTS, SUBSCRIPTIONS, CLI_AI, setupPlan, safeNext, appDestination, consumeWelcomeIntent } from '../web/onboarding-model.js';
import { parseSetupArgs } from '../scripts/setup-personal.mjs';

function runFirstVisit(fragment, storageAvailable = true) {
  const source = fs.readFileSync(new URL('../web/intro.js', import.meta.url), 'utf8');
  const href = 'https://example.test/?mode=review' + fragment;
  const redirects = [];
  const dataset = {};
  const writes = [];
  vm.runInNewContext(source, {
    URL, document: { documentElement: { dataset } },
    window: { location: { href, replace: uri => redirects.push(uri) } },
    localStorage: {
      getItem() { if (!storageAvailable) throw Error('storage blocked'); return null; },
      setItem(key) { writes.push(key); },
    },
  });
  return { redirects, dataset, writes };
}

test('F-01: 저장소가 비거나 차단되어도 초대 링크는 HTTP 안내로 옮기지 않는다', () => {
  for (const fragment of ['#/t/fake-invitation', '#/t/fake-invitation/doc/demo']) {
    for (const storageAvailable of [true, false]) {
      assert.deepEqual(runFirstVisit(fragment, storageAvailable), { redirects: [], dataset: {}, writes: [] });
    }
  }
});

test('첫 일반 방문에서 자격 증명이 없는 문서 경로는 안내를 계속 거친다', () => {
  const { redirects, dataset, writes } = runFirstVisit('#/doc/demo');
  assert.equal(redirects.length, 1);
  const intro = new URL(redirects[0], 'https://example.test');
  assert.equal(intro.pathname, '/teaser/');
  assert.equal(intro.searchParams.get('next'), '/?mode=review#/doc/demo');
  assert.equal(dataset.introRedirect, '1');
  assert.deepEqual(writes, ['hwpx-cowork.teaserSeen']);
});

test('두 운영 방식과 세 구독의 여섯 조합은 실제 설치 CLI 계약과 일치한다', () => {
  assert.equal(DEPLOYMENTS.length * SUBSCRIPTIONS.length, 6);
  for (const deployment of DEPLOYMENTS) for (const subscription of SUBSCRIPTIONS) {
    const plan = setupPlan(deployment.id, subscription.id);
    const installCli = subscription.id === 'none' ? '' : ' --install-cli';
    assert.equal(plan.command, `.\\scripts\\setup-user.bat --mode ${deployment.id} --ai ${CLI_AI[subscription.id]} --start`);
    assert.equal(plan.commandNode, `node scripts/setup-personal.mjs --mode ${deployment.id} --ai ${CLI_AI[subscription.id]}${installCli} --start`);
    // 2026-11-16: 운영 방식마다 Windows 설치 묶음 하나, AI 는 설치 뒤 AI 연결.bat 에서 고른다(VS Code 붙여넣기 없음)
    assert.equal(plan.target, `windows-${deployment.id}`);
    assert.equal(plan.prompt, undefined);
    assert.equal(plan.steps.length, 3);
    assert.match(plan.steps[1], /시작\.bat/);
    if (subscription.id === 'none') assert.equal(plan.aiChoice, '');
    else { assert.match(plan.aiChoice, /^AI 연결\.bat/); assert.match(plan.steps[2], /AI 연결\.bat/); }
    assert.ok(!/setx|api.key|publicUrl|https:\/\/localhost/i.test(plan.command));
    assert.equal(plan.needsLogin, subscription.id !== 'none');
    const args = plan.commandNode.split(' ').slice(2);
    const parsed = parseSetupArgs(args);
    assert.equal(parsed.mode, deployment.id);
    assert.equal(parsed.ai, CLI_AI[subscription.id]);
    assert.equal(parsed.installCli, subscription.id !== 'none');
    assert.equal(parsed.start, true);
  }
  assert.throws(() => setupPlan('cloud', 'chatgpt'));
  assert.throws(() => setupPlan('shared', 'api'));
});

test('영상과 시작 안내에서 토큰·쿼리·문서 경로를 보존하고 같은 사이트로 돌아온다', () => {
  const next = '/?mode=user&token=link-token#/t/fake-token/doc/demo-doc';
  assert.equal(safeNext(next), next);
  for (const intent of ['start', 'tutorial']) {
    const url = new URL(appDestination(next, intent), 'https://example.test');
    assert.equal(url.searchParams.get('mode'), 'user');
    assert.equal(url.searchParams.get('token'), 'link-token');
    assert.equal(url.hash, '#/t/fake-token/doc/demo-doc');
    assert.equal(url.searchParams.get('welcome'), intent);
    assert.equal(url.searchParams.get('teaser'), '0');
  }
  for (const bad of ['https://other.test/', '//other.test/', '/\\other.test/', '/\t/other.test/', '/\n/other.test/']) assert.equal(safeNext(bad), '/');
});

test('시작·튜토리얼은 Pages 프로젝트 루트 안에서 쿼리와 문서 위치를 보존한다', () => {
  for (const prefix of ['/hwpxcowork/', '/nested/project/']) {
    const base = new URL(prefix, 'https://pages.test');
    for (const input of [null, '/', '/other/', '//another.test/path', prefix + '../outside']) {
      assert.equal(safeNext(input, base), prefix);
    }
    for (const intent of ['start', 'tutorial']) {
      for (const path of ['/', prefix, prefix.slice(0, -1)]) {
        const url = new URL(appDestination(path + '?mode=review#/doc/demo', intent, base), base);
        assert.equal(url.pathname, prefix);
        assert.equal(url.searchParams.get('welcome'), intent);
        assert.equal(url.searchParams.get('mode'), 'review');
        assert.equal(url.hash, '#/doc/demo');
      }
    }
  }
});

test('명시적 시작 선택은 로그인 성공 후 한 번만 소비하고 나머지 주소는 보존한다', () => {
  for (const intent of ['start', 'tutorial']) {
    let replaced;
    const href = `https://example.test/?mode=user&welcome=${intent}#/doc/example`;
    const location = { href };
    const history = { replaceState(_state, _title, path) { replaced = path; location.href = new URL(path, href).href; } };
    assert.equal(consumeWelcomeIntent(location, history), intent);
    assert.equal(replaced, '/?mode=user#/doc/example');
    assert.equal(consumeWelcomeIntent(location, history), null);
  }
});

test('시작 카드 WebP 다섯 개는 원본 SVG와 함께 존재하고 가벼운 정적 이미지다', () => {
  for (const icon of [...DEPLOYMENTS, ...SUBSCRIPTIONS]) {
    const data = fs.readFileSync(new URL(`../web/onboarding-assets/${icon.icon}.webp`, import.meta.url));
    assert.equal(data.toString('ascii', 0, 4), 'RIFF');
    assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    assert.ok(data.length < 20 * 1024);
    assert.ok(fs.existsSync(new URL(`../web/onboarding-assets/${icon.icon}.svg`, import.meta.url)));
  }
});

test('시작 페이지는 고르는 단계 없이 하는 일과 시작 단추를 한 화면에 두고 설치 안내는 접어 두며, 그림은 밝은·어두운 판의 움직이는 WebP 다', () => {
  const html = fs.readFileSync(new URL('../web/onboarding.html', import.meta.url), 'utf8');
  for (const id of ['skip', 'hero-start', 'tutorial-start', 'download', 'install']) assert.match(html, new RegExp(`id="${id}"`));
  assert.doesNotMatch(html, /data-choice|<details[^>]* open/);
  const pictures = [...html.matchAll(/src="(\/onboarding-assets\/anim\/[\w-]+\.webp)"/g)].map(m => m[1]);
  assert.equal(pictures.length, 2);
  for (const picture of pictures) {
    const data = fs.readFileSync(new URL('../web' + picture, import.meta.url));
    assert.ok(data.includes('ANMF'), picture);
    assert.ok(data.length < 400 * 1024, picture);
  }
});
