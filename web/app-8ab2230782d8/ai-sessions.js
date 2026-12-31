// AI 대화·작업 폴더(2026-12-23 사용자 지시 — 서버 server/ai-sessions.js, 세션은 실행기 PC 의 server/runner-sessions.js).
//  · AiSessionsPanel : 문서함 [AI 설정] — 이어가기 단위·작업 폴더 위치·권한·세션 목록
//  · AiSessionWin    : 문서 [대화] 탭 ⋯ → 이 문서의 작업 폴더(열기·기억 지우기·삭제)
import { ref, reactive, computed, onMounted } from '/vendor/vue.esm-browser.prod.js';
import { state, api, toast, toastError, fmt, fmtSize } from './util.js';
import { FloatWin } from './ui.js';

const API = '/api/me/ai-sessions';
const KIND = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', 'gemini-cli': 'Gemini' };
export const aiSessionsOn = () => !!state.config?.features?.aiSessions;

/** 명령을 보내고 그 PC 의 실행기가 끝낼 때까지 기다린다 */
async function send(host, key, action, root) {
  const c = await api(`${API}/commands`, { method: 'POST', body: { host, key, action, root } });
  for (;;) {
    await new Promise((r) => setTimeout(r, 400));
    const s = await api(`${API}/commands/${c.id}`);
    if (s.state === 'done') return; if (s.state === 'failed') throw new Error(s.error || '처리하지 못했습니다');
  }
}

const SessionList = {
  props: { hosts: Array, docId: { type: String, default: null }, all: Boolean },
  emits: ['changed'],
  template: `<div class="ais-list">
    <template v-for="h in shown" :key="h.host">
      <div class="ais-host"><b>{{ h.host }}</b><span class="muted">{{ h.online ? '실행기 켜짐' : '실행기 꺼짐 — 켜면 열고 지울 수 있습니다' }}</span></div>
      <div v-for="s in h.sessions" :key="s.key" class="ais-row" :data-session="s.key">
        <div class="ais-what"><b :title="s.path">{{ s.title }}</b>
          <span class="muted">{{ [s.kinds.map((k) => KIND[k] || k).join(' · '), '파일 ' + s.files + '개 ' + fmtSize(s.bytes), fmt(s.updatedAt)].filter(Boolean).join(' · ') }}</span>
          <code v-if="docId">{{ s.path }}</code></div>
        <div class="ais-act"><span v-if="busy === s.key || s.busy" class="muted">{{ busy === s.key ? '처리 중' : 'AI 작업 중' }}</span>
          <button class="small" :disabled="off(h)" title="그 PC의 화면에서 엽니다" @click="run(h, s, 'open')">폴더 열기</button>
          <button class="small" :disabled="off(h) || s.busy" title="이어지던 대화와 기록만 지웁니다 — 파일은 그대로" @click="run(h, s, 'forget')">기억 지우기</button>
          <button class="small danger" :disabled="off(h) || s.busy" title="대화와 작업 폴더를 모두 지웁니다" @click="run(h, s, 'delete')">삭제</button></div>
      </div>
    </template>
    <p v-if="!shown.length" class="muted">{{ docId ? '아직 작업 폴더가 없습니다. 내 PC의 실행기가 이 문서의 요청을 처리하면 생깁니다.' : '아직 없습니다. 내 PC의 실행기가 요청을 처리하면 여기에 보입니다.' }}</p></div>`,
  setup(props, { emit }) {
    const busy = ref(null);
    const shown = computed(() => (props.hosts || []).map((h) => ({ ...h, sessions: h.sessions.filter((s) => !props.docId || s.docId === props.docId || (props.all && s.mode === 'all')) })).filter((h) => h.sessions.length));
    const off = (h) => !h.online || !!busy.value;
    async function run(h, s, action) {
      if (action === 'forget' && !confirm(`「${s.title}」에 대한 AI의 기억을 지울까요?\n이어지던 대화와 기록을 지웁니다. 작업 폴더의 파일은 그대로입니다.`)) return;
      if (action === 'delete' && !confirm(`「${s.title}」의 대화와 작업 폴더를 지울까요?\n폴더의 파일 ${s.files}개도 함께 지웁니다(휴지통이 있는 드라이브면 휴지통으로 옮깁니다). 문서는 그대로입니다.`)) return;
      busy.value = s.key;
      try { await send(h.host, s.key, action, h.root); toast({ open: `${h.host}에서 폴더를 열었습니다`, forget: 'AI의 기억을 지웠습니다', delete: '대화와 작업 폴더를 지웠습니다' }[action]); }
      catch (e) { toastError(e); if (e.code === 'ROOT_CHANGED') emit('changed'); }
      finally { busy.value = null; if (action !== 'open') setTimeout(() => emit('changed'), 600); }
    }
    return { KIND, busy, shown, off, run, fmt, fmtSize };
  },
};

export const AiSessionsPanel = {
  components: { SessionList },
  template: `<details v-if="on" class="personal-ai ai-sessions lib-ai-card" data-testid="ai-sessions" @toggle="$event.target.open && load()">
    <summary><span class="lib-ai-card-title">AI 대화·작업 폴더</span><span class="lib-ai-card-state" v-if="view">{{ MODES[view.prefs.mode] }}</span>
      <span class="lib-ai-card-desc">내 PC의 실행기가 앞 대화와 만든 파일을 이어 쓰는 방식</span></summary>
    <div v-if="view" class="ais-form">
      <label><span>이어가기</span><select v-model="f.mode" @change="save({ mode: f.mode })"><option v-for="(t, k) in MODES" :key="k" :value="k">{{ t }}</option></select></label>
      <label><span>작업 폴더 위치</span><input v-model.trim="f.root" :placeholder="defaultRoot || '기본 폴더'" spellcheck="false" autocomplete="off" title="실행기가 있는 PC의 폴더 — 비우면 기본 폴더. 위치를 바꾸면 앞 위치의 폴더는 그대로 남습니다" @change="save({ root: f.root })"/></label>
      <p v-for="h in rootErrors" :key="h.host" class="error">{{ h.host }}: {{ h.rootError }}</p>
      <label><span>파일 접근</span><select v-model="f.files" @change="saveFiles"><option v-for="(t, k) in SCOPES" :key="k" :value="k">{{ t }}</option></select></label>
      <label v-if="f.files === 'folders'"><span>지정한 폴더</span><textarea v-model="f.folders" rows="3" spellcheck="false" placeholder="D:\\자료 (한 줄에 하나)" @change="savePerm({ files: 'folders', folders: lines() })"></textarea></label>
      <div class="ais-checks"><span>허용</span><label><input type="checkbox" v-model="f.shell" @change="savePerm({ shell: f.shell })"/> 명령·코드 실행</label><label><input type="checkbox" v-model="f.web" @change="savePerm({ web: f.web })"/> 웹 검색·받기</label></div>
      <div class="ais-checks" data-testid="ais-personal"><span>개인 도구</span><label><input type="checkbox" v-model="f.mcp" @change="saveMcp"/> 내 MCP</label><label><input type="checkbox" v-model="f.skills" @change="savePerm({ skills: f.skills })"/> 내 스킬</label><label><input type="checkbox" v-model="f.agents" @change="savePerm({ agents: f.agents })"/> 하위 에이전트</label></div>
      <p class="muted">개인 도구는 Claude Code와 Codex에만 적용합니다. 실행기가 있는 PC의 각 AI 설정에서 읽고, 켤수록 사용량이 늘 수 있습니다.</p>
      <p class="muted" v-if="f.shell && f.files !== 'all'">명령·코드 실행을 켜면 Claude Code·Antigravity·Gemini의 명령은 작업 폴더 밖에도 닿을 수 있습니다. Codex는 폴더 밖 쓰기를 막습니다.</p>
      <p class="muted" v-if="f.shell && !f.web">웹을 꺼도 명령으로는 인터넷에 닿을 수 있습니다. 완전히 막으려면 명령·코드 실행도 끄세요.</p>
      <p class="muted">다음 요청부터 적용합니다. 내가 맡긴 요청에만 쓰고, 다른 사람의 요청은 이 폴더와 권한을 쓰지 않습니다.</p>
    </div>
    <SessionList v-if="view" :hosts="view.hosts" @changed="load"/>
    <p v-if="error" class="error">{{ error }}</p>
  </details>`,
  setup() {
    const view = ref(null); const error = ref(''); const f = reactive({ mode: 'file', root: '', files: 'work', folders: '', shell: true, web: true, mcp: false, skills: false, agents: false });
    const MODES = { file: '파일마다 따로', all: '모든 문서를 한 대화로' }; const SCOPES = { work: '작업 폴더만', folders: '지정한 폴더도', all: 'PC 전체' };
    function fill(v) { view.value = v; const p = v.prefs; Object.assign(f, { mode: p.mode, root: p.root, files: p.permissions.files, folders: p.permissions.folders.join('\n'), shell: p.permissions.shell, web: p.permissions.web, mcp: !!p.permissions.mcp, skills: !!p.permissions.skills, agents: !!p.permissions.agents }); error.value = ''; }
    async function load() { try { fill(await api(API)); } catch (e) { error.value = `불러오지 못했습니다: ${e.message}`; } }
    onMounted(() => { if (aiSessionsOn()) load(); });
    async function save(body) { try { fill(await api(API, { method: 'PUT', body })); toast('저장했습니다 — 다음 요청부터'); } catch (e) { toastError(e, '저장하지 못했습니다: '); await load(); } }
    const savePerm = (permissions) => save({ permissions });
    const lines = () => f.folders.split('\n').map((x) => x.trim()).filter(Boolean);
    function saveMcp() {
      if (f.mcp && !confirm('AI가 내 PC에 연결해 둔 MCP 도구를 쓰게 할까요?\n메일·드라이브 같은 도구가 있으면 AI가 묻지 않고 쓸 수 있습니다.')) { f.mcp = false; return; }
      savePerm({ mcp: f.mcp });
    }
    function saveFiles() {
      if (f.files === 'all' && !confirm('AI가 이 PC의 모든 파일을 읽고 고칠 수 있게 할까요?\n지우거나 덮어쓴 파일은 되돌릴 수 없습니다.')) { f.files = view.value.prefs.permissions.files; return; }
      if (f.files === 'folders' && !lines().length) return;   // 폴더를 적으면 함께 저장한다
      savePerm({ files: f.files });
    }
    const defaultRoot = computed(() => view.value?.hosts[0]?.defaultRoot || ''); const rootErrors = computed(() => (view.value?.hosts || []).filter((h) => h.rootError));
    return { on: computed(aiSessionsOn), view, error, f, MODES, SCOPES, load, save, savePerm, saveFiles, saveMcp, lines, defaultRoot, rootErrors };
  },
};

export const AiSessionWin = {
  components: { FloatWin, SessionList }, props: { docId: String }, emits: ['close'],
  template: `<FloatWin title="AI 작업 폴더" cls="ai-session-win" :width="520" @close="$emit('close')">
    <SessionList v-if="view" :hosts="view.hosts" :doc-id="docId" :all="view.prefs.mode === 'all'" @changed="load"/><p v-if="error" class="error">{{ error }}</p>
    <p class="muted">이어가기 단위와 권한은 문서함 [AI 설정]에서 정합니다.</p></FloatWin>`,
  setup() { const view = ref(null); const error = ref(''); async function load() { try { view.value = await api(API); error.value = ''; } catch (e) { error.value = `불러오지 못했습니다: ${e.message}`; } } onMounted(load); return { view, error, load }; },
};
