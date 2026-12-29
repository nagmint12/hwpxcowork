// [hwpx-cowork] office 문서(GenOffice) 탭에서 기존 대화 탭(chat.js ChatTab)을 그대로 쓰기 위한 작은 문서 store(2026-11-30).
// ChatTab·ChatTurn·RequestActivity·requestBadge 가 inject('doc') 로 쓰는 것만 갖춘다:
//   id · base(/api/office/<id> — 대화 경로 base + '/chat') · s.requests·attachments·sel·info·memos·settings·activity · on('ws') · request(rid) · proposalsOf
// office 탭이 읽은 문서로 sync() 를 부르면 바뀐 요청을 'ws' 알림 꼴로 흘려 준다(2026-12-21 부터 서버가 realtime 을 알리면 허브 알림 뒤에 읽고, 옛 서버면 2초마다)
// (ChatTab 은 request add·update 를 받으면 문서 대화를 다시 읽는다).
// 대화와 AI 작업은 같은 Office 제안·메모·결과 첨부를 조회한다.
// 2026-12-01: 첨부(HWPX 첨부함과 같은 뜻 — /api/office/<id>/attachments)와 실행기 연결 상태(agentMe — 요청 창의 '모델' 설정이 읽는다)를 더했다.
//   서버가 첨부를 모르면(옛 서버 — 문서에 attachments 칸 없음) 예전처럼 첨부를 받지 않는다
import { reactive } from '/vendor/vue.esm-browser.prod.js';
import { state, api, toast, toastError } from './util.js';

/** office 요청 → 대화 부품이 읽는 요청 꼴(HWPX 요청 칸 이름으로) */
function asRequest(r) {
  return {
    rid: r.rid, status: r.status, tutorialStep: r.tutorialStep || null, by: r.by, at: r.at, doneAt: r.doneAt || null, handledBy: r.handledBy || null,
    aiSummary: r.aiSummary || '', error: r.error || null, chat: r.chat || null, agencySkill: r.agencySkill, kind: 'instruct',
    instruction: r.textHidden ? null : r.text, instructionHidden: !!r.textHidden,
    // 요청 대상(2026-12-03 — 편집기에서 고른 곳, server/office.js normalizeTarget 꼴을 office 에 그대로)
    target: r.target ? { scope: 'selection', ref: r.target.label, text: r.target.text || '', office: r.target } : { scope: 'document' }, attachments: (r.attachments || []).map((a) => a.aid),
    clarifications: r.clarifications, comments: r.comments || [], proposals: r.proposals || [], resultAttachments: r.resultAttachments || [],
    model: r.model, office: { mode: r.mode, open: r.open || 0 },
  };
}

const TUTORIAL_FIELDS = ['tutorialSession', 'tutorialOwnAi', 'tutorialId', 'tutorialSourceId', 'tutorialModules', 'tutorialTitle', 'tutorialDescription', 'tutorialGuided', 'tutorialCompletedAt'];

export function officeDocStore(id) {
  const listeners = new Map();
  const s = reactive({ requests: [], proposals: [], attachments: [], sel: null, info: { title: '', office: true }, memos: [], settings: {}, activity: {}, attachOn: false, agentMe: { online: false, sessions: [] } });
  const emit = (evt, msg) => { for (const fn of listeners.get(evt) || []) { try { fn(msg); } catch (e) { console.error(e); } } };
  let known = null;   // rid → status (처음 sync 는 알림 없이)
  const base = `/api/office/${encodeURIComponent(id)}`;
  return {
    id, base, s, office: true,
    attachment(aid) { return s.attachments.find((a) => a.aid === aid) || null; },
    /** 내 실행기 연결(Codex·Claude Code — 요청 창의 '모델' 설정에서 '연결됨'을 본다). HWPX store 의 agents 갱신과 같은 경로 */
    async refreshAgents() {
      try { const st = await api('/api/agent/status'); s.agentMe = { online: !!st?.me?.online, sessions: Array.isArray(st?.me?.sessions) ? st.me.sessions : [] }; } catch { /* 연결 상태는 없어도 된다 */ }
    },
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
      return () => listeners.get(evt)?.delete(fn);
    },
    request(rid) { return s.requests.find((r) => r.rid === Number(rid)) || null; },
    proposalsOf(rid) { return s.proposals.filter((p) => p.rid === rid); },
    progress(r) { const open = s.proposals.filter((p) => p.rid === r.rid && p.status === 'pending').length; return { open, resolved: open === 0 }; },
    // 대화 입력의 대상: office 탭(genoffice-view.js)이 편집기에서 고른 곳을 s.sel 에 두고 이 함수를 바꿔 끼운다(2026-12-03). 그 전·옛 화면은 문서 전체
    targetFromCw() { return null; },
    // 편집기 자리 옮기기 — office 탭이 바꿔 끼운다(goto: 답의 인용 링크, gotoStored: 요청 대상)
    goto() {},
    gotoStored() {},
    targetProblem() { return ''; },
    /** 첨부 올리기(HWPX store uploadFiles 와 같은 꼴 — 올린 첨부 목록을 돌려준다) */
    async uploadFiles(files) {
      if (!s.attachOn) { toast('이 서버는 DOCX·PPTX 문서에 첨부를 받지 않습니다', { kind: 'warn' }); return []; }
      const out = [];
      for (const f of files) {
        const max = state.config?.attachments?.maxBytes;
        if (max && f.size > max) { toast(`${f.name}: 크기 한도(${Math.round(max / 1048576)}MB)를 넘습니다`, { kind: 'error' }); continue; }
        try { out.push(await api(`${base}/attachments`, { method: 'POST', raw: true, body: f, headers: { 'x-file-name': encodeURIComponent(f.name), 'Content-Type': f.type || 'application/octet-stream' } })); }
        catch (e) { toastError(e, `${f.name} 올리기 실패: `); }
      }
      if (out.length) { s.attachments = [...s.attachments, ...out.filter((a) => !s.attachments.some((x) => x.aid === a.aid))]; toast(`첨부 ${out.length}개 올림`); }
      return out;
    },
    // [hwpx-cowork] 2026-12-21 서버가 realtime 을 알리면 탭이 허브 WebSocket 에 붙고(office-realtime.js), 받은 대화 알림(type:'chat')을 그대로 'ws' 로 흘린다
    //   (HWPX store 처럼 — 대화 탭이 대화 파일만 다시 읽는다). office 알림은 탭이 문서를 다시 읽고 아래 sync() 가 요청 알림을 만든다
    emitWs(msg) { if (msg && typeof msg === 'object') emit('ws', msg); },
    /** office 문서(GET /api/office/<id>)로 맞추고, 새 요청·상태 바뀜을 'ws' 알림으로 */
    sync(doc) {
      if (!doc) return;
      // 튜토리얼 연습 문서(2026-12-29 — server/tutorial-office.js)면 그 칸도: 안내 실행기(tutorial.js runTour)가 HWPX 와 같은 이름으로 읽는다
      s.info = { title: doc.title, office: true, kind: doc.kind, version: doc.version, ...Object.fromEntries(TUTORIAL_FIELDS.filter((k) => doc[k] !== undefined).map((k) => [k, doc[k]])) };
      s.attachOn = Array.isArray(doc.attachments);
      s.attachments = doc.attachments || [];
      s.proposals = doc.proposals || [];
      s.memos = doc.memos || [];
      s.requests = (doc.requests || []).map(asRequest);
      const now = new Map(s.requests.map((r) => [r.rid, r.status]));
      if (known) {
        for (const [rid, st] of now) {
          if (!known.has(rid)) emit('ws', { type: 'request', action: 'add', rid });
          else if (known.get(rid) !== st) emit('ws', { type: 'request', action: 'update', rid });
        }
      }
      known = now;
    },
  };
}
