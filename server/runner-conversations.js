// CLI 가 이 PC 에 저장한 대화 하나 지우기(2026-12-23 — 세션 정리). 번호(UUID)가 정확히 같은 것만 지운다. 모델 호출 없음.
//   Claude Code: 지우는 명령이 없다 → <설정 폴더>/projects/*/<번호>.jsonl 과 같은 이름의 폴더(2.1.327 에서 자리 확인)
//   Codex      : codex delete --force <번호>(0.174 확인) · Antigravity: agy conversations clean --yes <번호>(1.6.1 확인 — brain/<번호> 는 남아 따로 지운다)
//   Gemini CLI : 번호로 지우는 명령이 없다 → ~/.gemini/tmp/*/chats/session-*.json(l) 가운데 그 번호가 적힌 파일
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexEnvironment, removeRunDirectory, resolveCodexCommand, runProcess } from './codex-ai.js';
import { resolveGoogleCli } from './google-cli-ai.js';
import { isConversationId } from './runner-sessions.js';

const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => path.join(p, x.name)); } catch { return []; } };
const check = (id) => { if (!isConversationId(id)) throw new Error('대화 번호가 올바르지 않습니다'); };

export function conversationForgetters({ env = process.env, home = env.USERPROFILE || env.HOME || os.homedir(), commands = {}, run = runProcess, resolveCodex = resolveCodexCommand, resolveGoogle = resolveGoogleCli } = {}) {
  const cli = async (launch, args, missing) => {
    const r = await run(launch, args, { env: codexEnvironment(env), timeoutMs: 30000, outputLimit: 256 * 1024 });
    if (r.code !== 0 && !missing.test(`${r.stdout}${r.stderr}`)) throw new Error('CLI 가 대화를 지우지 못했습니다');
  };
  return {
    'claude-code': async (id) => {
      check(id);
      for (const project of dirs(path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'))) {
        try { fs.unlinkSync(path.join(project, `${id}.jsonl`)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        const extra = path.join(project, id); if (fs.existsSync(extra)) await removeRunDirectory(extra);
      }
    },
    codex: async (id) => { check(id); await cli(await resolveCodex(commands.codex || 'codex', env), ['delete', '--force', id], /No active or archived session/i); },
    antigravity: async (id) => {
      check(id); await cli(await resolveGoogle('antigravity', commands.antigravity, env), ['conversations', 'clean', '--yes', id], /not found|no (matching )?conversations?|Matched 0/i);
      const brain = path.join(home, '.gemini', 'antigravity-cli', 'brain', id); if (fs.existsSync(brain)) await removeRunDirectory(brain);
    },
    'gemini-cli': async (id) => {
      check(id);
      for (const project of dirs(path.join(home, '.gemini', 'tmp'))) {
        const chats = path.join(project, 'chats'); let names = []; try { names = fs.readdirSync(chats); } catch { continue; }
        for (const n of names) if (/^session-.*\.jsonl?$/.test(n) && n.includes(id.slice(0, 8)) && fs.readFileSync(path.join(chats, n), 'utf8').includes(id)) fs.unlinkSync(path.join(chats, n));
      }
    },
  };
}
