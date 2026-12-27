// 관리자 설정의 '기능 설정' 탭(2026-11-18). 저장하면 서버에 바로 적용된다(재시작 없음).
// 개인 토큰 발급: 켜면 로그인 화면에 [개인 토큰 발급받기]가 생기고, 누구나 이름을 넣어 자기 접속 토큰을 받는다(POST /api/self-token).
// 2026-12-02 0.7.1: 설정 양식 꼴(체크 상자는 이름 바로 왼쪽, 도움말은 그 아래 — 꾸밈은 /admin-features.css, 이 탭 안에서만),
//   혼자 쓰기(개인용 설치 — 서버 features.personal·/api/config personal)면 개인 토큰 발급 대신 안내 한 줄,
//   Windows 앱(preload 의 hwpxDesktopEnvironment.resetAll 이 있을 때만)에는 맨 아래 '모든 사용 내역 초기화'.
import { ref, computed, onMounted } from '/vendor/vue.esm-browser.prod.js';
import { api, state, toastError, formatSessionDuration, saveBrowserSession } from './util.js';

const ROLE_LABELS = { editor: '편집자', viewer: '보기만' };
const changedMessage = '다른 곳에서 설정이 바뀌었습니다. 최신 상태를 다시 읽었습니다. 확인한 뒤 다시 저장하세요.';
const CSS_HREF = '/admin-features.css?v=20261207';
function ensureCss() {
  if (typeof document === 'undefined' || document.querySelector('link[data-admin-features-css]')) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = CSS_HREF; l.dataset.adminFeaturesCss = '1';
  document.head.appendChild(l);
}
// 2026-12-11: '첨부 파일 크기' — 첨부 한 파일 최대(MB, 1~2048 = 최대 2GB, 사용자 지시). 저장하면 다음 올리기부터(서버 attachments.maxBytes)
const mbText = (mb) => (mb >= 1024 ? `${Number((mb / 1024).toFixed(mb % 1024 ? 1 : 0))}GB` : `${mb}MB`);
// Windows 앱의 창(편집기 preload — deploy/desktop/editor-preload.cjs)인가. 메뉴 [사용 방식]은 앱에만 있다
const desktopEnv = () => (typeof window !== 'undefined' ? window.hwpxDesktopEnvironment : null) || null;

export const AdminFeaturesPanel = {
  template: `<section class="admin-tabpanel admin-features" data-testid="admin-features" aria-labelledby="admin-features-title">
    <h2 id="admin-features-title" class="admin-subtitle">기능 설정</h2>
    <p class="muted">저장하면 서버에 바로 적용됩니다(재시작 없음).</p>
    <p v-if="loading" class="admin-message" role="status">설정을 읽는 중입니다…</p>
    <template v-else-if="data">
      <form class="admin-form af-form" @submit.prevent="save" novalidate>
        <section class="af-section" aria-labelledby="af-token-title">
          <h3 id="af-token-title" class="af-title">개인 토큰 발급</h3>
          <p v-if="personal" class="muted af-note" data-testid="admin-self-issue-personal">{{ personalNote }}</p>
          <fieldset v-else :disabled="busy"><legend class="sr-only">개인 토큰 발급</legend>
            <label class="af-check"><input type="checkbox" v-model="enabled" aria-describedby="admin-self-issue-help" data-testid="admin-self-issue"/><span>로그인 화면에서 개인 토큰 발급받기</span></label>
            <p id="admin-self-issue-help" class="muted af-help">켜면 접속 주소를 아는 사람은 누구나 이름을 넣고 자기 접속 토큰을 받습니다. 토큰은 서버가 무작위로 만듭니다.</p>
            <!-- 2026-12-07: 발급을 끄면 역할·한도는 쓰이지 않으므로 흐리게 막는다(값은 그대로 저장) -->
            <fieldset class="af-dep" :disabled="!enabled" :title="enabled ? null : '위 [로그인 화면에서 개인 토큰 발급받기]를 켜면 정할 수 있습니다'" data-testid="admin-self-issue-options"><legend class="sr-only">발급 계정 설정</legend><div class="af-row">
              <div class="admin-field"><label for="admin-self-issue-role">발급 계정 역할</label>
                <select id="admin-self-issue-role" v-model="role" data-testid="admin-self-issue-role"><option v-for="r in data.roles" :key="r" :value="r">{{ roleLabel(r) }}</option></select></div>
              <div class="admin-field"><label for="admin-self-issue-max">발급 한도</label>
                <input id="admin-self-issue-max" v-model="max" type="text" inputmode="numeric" autocomplete="off" aria-describedby="admin-self-issue-count" data-testid="admin-self-issue-max"/>
                <p id="admin-self-issue-count" class="muted" data-testid="admin-self-issue-count">{{ data.range.max[0] }}–{{ data.range.max[1] }}개 · 지금까지 발급 {{ data.selfIssue.issued }}개</p></div>
            </div></fieldset>
          </fieldset>
          <p v-if="!personal && enabled && publicOpen" class="admin-message pending" data-testid="admin-self-issue-public">외부 주소로 열린 서버입니다. 발급받은 계정은 [사용자] 탭에서 확인하고 삭제할 수 있습니다.</p>
        </section>
        <section v-if="data.browserSession" class="af-section" aria-labelledby="af-session-title" data-testid="admin-browser-session">
          <h3 id="af-session-title" class="af-title">브라우저 로그인 만료</h3>
          <p v-if="personal" class="muted af-note" data-testid="admin-browser-session-personal">{{ sessionPersonalNote }}</p>
          <fieldset v-else :disabled="busy"><legend class="sr-only">브라우저 로그인 만료</legend>
            <p class="muted af-lead">브라우저에서 지정한 시간 동안 사용하지 않으면(키·마우스·터치 입력 없음) 로그인이 자동으로 풀립니다. 사용하는 동안에는 계속 유지됩니다. 시간을 줄이면 이미 로그인한 브라우저에도 바로 적용됩니다. MCP·AI 실행기 연결은 유지됩니다.</p>
            <div class="admin-field af-default"><label for="admin-browser-session-ttl">사용하지 않을 때 로그아웃까지 (분)</label>
              <input id="admin-browser-session-ttl" v-model="sessionTtl" type="text" inputmode="numeric" autocomplete="off" aria-describedby="admin-browser-session-help" data-testid="admin-browser-session-ttl"/></div>
            <p id="admin-browser-session-help" class="muted af-note" style="margin-top:6px" data-testid="admin-browser-session-help">{{ sessionRange[0] }}–{{ sessionRange[1] }}분(최대 2시간) · 기본 {{ data.browserSession.defaults?.ttlMinutes ?? 120 }}분 · 지금 적용 {{ data.browserSession.ttlMinutes }}분({{ formatSessionDuration(data.browserSession.ttlMinutes) }})</p>
          </fieldset>
        </section>
        <section v-if="data.attachments" class="af-section" aria-labelledby="af-attach-title" data-testid="admin-attach-size">
          <h3 id="af-attach-title" class="af-title">첨부 파일 크기</h3>
          <fieldset :disabled="busy"><legend class="sr-only">첨부 파일 크기</legend>
            <p class="muted af-lead">문서·office 첨부와 AI가 올리는 결과 파일 한 개의 최대 크기입니다. 저장하면 다음 올리기부터 적용됩니다.</p>
            <div class="admin-field af-default"><label for="admin-attach-max">첨부 한 파일 최대 (MB)</label>
              <input id="admin-attach-max" v-model="attachMb" type="text" inputmode="numeric" autocomplete="off" aria-describedby="admin-attach-help" data-testid="admin-attach-max"/></div>
            <p id="admin-attach-help" class="muted af-note" style="margin-top:6px" data-testid="admin-attach-help">{{ attachRange[0] }}–{{ attachRange[1] }}MB(최대 2GB) · 기본 {{ mbText(data.attachments.defaultMb) }} · 지금 적용 {{ mbText(data.attachments.maxMb) }}</p>
            <p class="muted af-note" data-testid="admin-attach-open">{{ mbText(data.attachments.openMb) }}보다 큰 첨부는 서버가 글을 뽑거나 열지 않고 저장·내려받기만 합니다.</p>
          </fieldset>
        </section>
        <!-- 2026-12-14 사용자 지시: 서버가 AI 대신 웹 주소의 파일을 받는가(서버 attachments.webFetch — 끔이 기본, 저장하면 바로) -->
        <section v-if="data.attachments && typeof data.attachments.webFetch === 'boolean'" class="af-section" aria-labelledby="af-webfetch-title" data-testid="admin-web-fetch">
          <h3 id="af-webfetch-title" class="af-title">서버가 웹 파일 받기</h3>
          <fieldset :disabled="busy"><legend class="sr-only">서버가 웹 파일 받기</legend>
            <label class="af-check"><input type="checkbox" v-model="webFetch" aria-describedby="admin-web-fetch-help" data-testid="admin-web-fetch-toggle"/><span>AI가 찾은 웹 주소의 파일을 서버가 받아 첨부하기</span></label>
            <div id="admin-web-fetch-help" data-testid="admin-web-fetch-help">
              <p class="muted af-help">AI가 웹에서 찾은 서식·자료 파일(HWPX·HWP·PDF 등)을 주소로 받아 문서에 첨부하는 기능입니다.</p>
              <p class="muted af-help"><b>켜면</b> 서버 AI(서버에 등록한 API 키 — 사용자의 '내 AI 키' 포함)와 원격 앱 연결(ChatGPT 등)처럼 실행기 PC가 따로 없는 AI도 웹 파일을 받아 첨부합니다.</p>
              <p class="muted af-help"><b>끄면</b> 서버는 웹 주소에 접속하지 않습니다. 이런 AI는 파일을 찾으면 사용자에게 받아서 첨부해 달라고 묻습니다.</p>
              <p class="muted af-help">AI 실행기(Codex·Claude Code·개인 API 실행기)는 이 설정과 상관없이 늘 자기 PC에서 받아 올립니다.</p>
            </div>
            <p v-if="webFetch" class="admin-message pending" data-testid="admin-web-fetch-warn">켜면 이 서버가 AI가 고른 공개 웹 주소에 직접 접속합니다. 내부망·사설 주소와 이 서버 자신은 막고, 받은 파일은 첨부 검사(종류·내용·크기)를 거칩니다. 다만 받는 사이트에는 이 서버의 주소가 남고, 여러 사람이 쓰는 서버라면 누구의 AI 요청이든 서버가 웹에 접속합니다.</p>
          </fieldset>
        </section>
        <section v-if="data.motionThemes" class="af-section" aria-labelledby="af-motion-title">
          <h3 id="af-motion-title" class="af-title">반영 효과</h3>
          <fieldset :disabled="busy"><legend class="sr-only">사용자가 고를 수 있는 반영 효과 테마</legend>
            <p class="muted af-lead">사용자가 고를 수 있는 테마입니다. 기본 테마는 아직 테마를 고르지 않은 사용자에게 쓰입니다.</p>
            <div class="af-themes" data-testid="admin-motion-themes">
              <label v-for="t in data.motionThemes.installed" :key="t.id" class="af-check"><input type="checkbox" v-model="allowed" :value="t.id"/><span>{{ t.name }}</span></label>
            </div>
            <div class="admin-field af-default"><label for="admin-motion-default">기본 테마</label>
              <select id="admin-motion-default" v-model="defaultTheme" data-testid="admin-motion-default"><option v-for="t in data.motionThemes.installed.filter(t => allowed.includes(t.id))" :key="t.id" :value="t.id">{{ t.name }}</option></select></div>
          </fieldset>
        </section>
        <p v-if="error" class="admin-message err" role="alert">{{ error }}</p>
        <p v-if="notice" class="admin-message" role="status" data-testid="admin-features-notice">{{ notice }}</p>
        <div class="admin-actions"><button type="submit" class="primary" :disabled="busy || !dirty" data-testid="admin-features-save">저장</button></div>
      </form>
    </template>
    <div v-else class="admin-message" data-testid="admin-load-failed"><p class="err" role="alert">{{ error }}</p><button type="button" @click="load">다시 읽기</button></div>
    <section v-if="canReset" class="af-danger" aria-labelledby="af-reset-title" data-testid="admin-reset">
      <h3 id="af-reset-title" class="af-title">모든 사용 내역 초기화</h3>
      <p>이 PC 앱의 사용자·로그인·접속 토큰, 서버 설정, 연결한 PC 폴더 목록, 문서함 기록, AI 실행기 설정을 처음 상태로 되돌립니다.
        이 앱 서버에 저장된 문서와 기록도 목록에서 사라집니다(지우지 않고 앱 설정 폴더 안 reset-backup-&lt;시각&gt; 폴더로 옮겨 보관합니다).
        PC 폴더의 파일은 지우지 않으며 연결만 끊습니다. 앱이 다시 시작되고 처음 사용 방식 고르기부터 시작합니다.</p>
      <div class="af-danger-actions"><button type="button" class="danger" :disabled="!!resetState" data-testid="admin-reset-all" @click="resetAll">모든 사용 내역 초기화…</button>
        <span v-if="resetState === 'started'" class="af-danger-status" role="status" data-testid="admin-reset-started">앱을 다시 시작합니다…</span></div>
    </section>
  </section>`,
  setup() {
    ensureCss();
    const data = ref(null); const loading = ref(true); const busy = ref(false); const error = ref(''); const notice = ref('');
    const allowed = ref([]); const defaultTheme = ref('basic');
    const enabled = ref(false); const role = ref('editor'); const max = ref('');
    const sessionTtl = ref('');
    const attachMb = ref('');
    const webFetch = ref(false);
    const roleLabel = (r) => ROLE_LABELS[r] || r;
    // 혼자 쓰기(개인용 설치): 서버가 알려 준 값(기능 설정 응답 personal, 없으면 /api/config personal). 옛 서버면 둘 다 없어 예전 화면 그대로
    const personal = computed(() => data.value?.personal === true || (data.value?.personal === undefined && state.config?.personal === true));
    const personalNote = desktopEnv()
      ? '개인 토큰 발급은 여러 사람과 함께 쓸 때만 필요합니다. 메뉴 [사용 방식]에서 함께 쓰기로 바꾸면 켤 수 있습니다.'
      : '개인 토큰 발급은 여러 사람과 함께 쓸 때만 필요합니다. 함께 쓰기(공동 작업용)로 설치한 서버에서 켤 수 있습니다.';
    const sessionPersonalNote = desktopEnv()
      ? '혼자 쓰기(이 PC에서 나만 쓰는 방식)에서는 브라우저 로그인 만료를 적용하지 않습니다. 메뉴 [사용 방식]에서 함께 쓰기로 바꾸면 설정할 수 있습니다.'
      : '혼자 쓰기(이 PC에서 나만 쓰는 방식)에서는 브라우저 로그인 만료를 적용하지 않습니다. 함께 쓰기(공동 작업용)로 설치한 서버에서 설정할 수 있습니다.';
    const saved = computed(() => data.value?.selfIssue || {});
    const sessionRange = computed(() => data.value?.range?.browserSessionTtlMinutes || [1, 120]);
    const tokenChanged = computed(() => !personal.value && (enabled.value !== saved.value.enabled || role.value !== saved.value.role || String(max.value).trim() !== String(saved.value.max)));
    const attachRange = computed(() => data.value?.range?.attachMaxMb || [1, 2048]);
    const attachChanged = computed(() => !!data.value?.attachments && String(attachMb.value).trim() !== String(data.value.attachments.maxMb));
    const webFetchChanged = computed(() => typeof data.value?.attachments?.webFetch === 'boolean' && webFetch.value !== data.value.attachments.webFetch);
    const sessionChanged = computed(() => !personal.value && !!data.value?.browserSession && String(sessionTtl.value).trim() !== String(data.value.browserSession.ttlMinutes));
    const themeChanged = computed(() => data.value?.motionThemes && (defaultTheme.value !== data.value.motionThemes.defaultTheme || allowed.value.slice().sort().join() !== data.value.motionThemes.allowed.slice().sort().join()));
    const dirty = computed(() => !!data.value && (tokenChanged.value || sessionChanged.value || themeChanged.value || attachChanged.value || webFetchChanged.value));
    // 공유 주소가 있거나 이 PC 밖 주소로 들어왔으면 외부에 열린 서버로 본다(안내 한 줄만)
    const publicOpen = computed(() => !!state.config?.publicUrl || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));
    const fill = (d) => {
      data.value = d;
      allowed.value = [...(d.motionThemes?.allowed || [])];
      defaultTheme.value = d.motionThemes?.defaultTheme;
      enabled.value = d.selfIssue.enabled;
      role.value = d.selfIssue.role;
      max.value = String(d.selfIssue.max);
      if (d.browserSession) sessionTtl.value = String(d.browserSession.ttlMinutes);
      if (d.attachments) attachMb.value = String(d.attachments.maxMb);
      webFetch.value = d.attachments?.webFetch === true;
    };
    async function load() {
      loading.value = true; error.value = '';
      try { fill(await api('/api/admin/features')); } catch (e) { error.value = `설정을 읽지 못했습니다: ${e.message}`; } finally { loading.value = false; }
    }
    async function save() {
      error.value = ''; notice.value = '';
      const [lo, hi] = data.value.range.max; const n = Number(String(max.value).trim());
      if (tokenChanged.value && (!/^\d+$/.test(String(max.value).trim()) || n < lo || n > hi)) { error.value = `발급 한도는 ${lo}–${hi} 사이의 정수로 입력하세요.`; return; }
      const [slo, shi] = sessionRange.value; const ttl = Number(String(sessionTtl.value).trim());
      if (sessionChanged.value && (!/^\d+$/.test(String(sessionTtl.value).trim()) || ttl < slo || ttl > shi)) { error.value = `브라우저 로그인 만료 시간은 ${slo}–${shi}분(최대 2시간) 사이의 정수로 입력하세요.`; return; }
      const [alo, ahi] = attachRange.value; const amb = Number(String(attachMb.value).trim());
      if (attachChanged.value && (!/^\d+$/.test(String(attachMb.value).trim()) || amb < alo || amb > ahi)) { error.value = `첨부 한 파일 최대는 ${alo}–${ahi}MB(최대 2GB) 사이의 정수로 입력하세요.`; return; }
      if (data.value.motionThemes && !allowed.value.includes(defaultTheme.value)) { error.value = '허용한 테마 중 기본 테마를 고르세요.'; return; }
      busy.value = true;
      try {
        const features = {};
        if (themeChanged.value) features.motionThemes = {allowed:allowed.value,defaultTheme:defaultTheme.value};
        if (tokenChanged.value) features.selfIssue = {enabled:enabled.value,role:role.value,max:n};
        if (sessionChanged.value) features.browserSession = { ttlMinutes: ttl };
        if (attachChanged.value || webFetchChanged.value) features.attachments = { ...(attachChanged.value ? { maxMb: amb } : {}), ...(webFetchChanged.value ? { webFetch: webFetch.value } : {}) };
        fill(await api('/api/admin/features', { method: 'PATCH', body: { features, revision: data.value.revision } }));
        // 로그인 화면이 보는 값(/api/config selfIssue·browserSession)도 이 화면에 맞춘다(혼자 쓰기면 늘 끔 — 서버도 받지 않는다)
        if (state.config) {
          state.config = {
            ...state.config,
            selfIssue: data.value.selfIssue.enabled && data.value.personal !== true,
            ...(data.value.attachments ? { attachments: { ...(state.config.attachments || {}), maxBytes: data.value.attachments.maxMb * 1048576 } } : {}),
            ...(data.value.browserSession ? { browserSession: { ...(state.config.browserSession || {}), enabled: data.value.browserSession.active === true, ttlMinutes: data.value.browserSession.ttlMinutes, maxTtlMinutes: sessionRange.value[1] } } : {}),
          };
        }
        const savedNotes = [];
        if (features.selfIssue) savedNotes.push(data.value.selfIssue.enabled ? '개인 토큰 발급을 켰습니다.' : '개인 토큰 발급을 껐습니다.');
        if (features.browserSession) savedNotes.push(`브라우저 로그인 만료 시간을 ${data.value.browserSession.ttlMinutes}분(${formatSessionDuration(data.value.browserSession.ttlMinutes)})으로 저장했습니다.`);
        if (features.attachments?.maxMb !== undefined) savedNotes.push(`첨부 한 파일 최대를 ${mbText(data.value.attachments.maxMb)}로 저장했습니다.`);
        if (features.attachments?.webFetch !== undefined) savedNotes.push(data.value.attachments.webFetch ? '서버가 웹 파일 받기를 켰습니다.' : '서버가 웹 파일 받기를 껐습니다.');
        if (features.motionThemes) savedNotes.push('반영 효과를 저장했습니다.');
        notice.value = savedNotes.length ? `저장했습니다. ${savedNotes.join(' ')}` : '저장했습니다.';
        if (features.motionThemes) dispatchEvent(new Event('hwpx-motion-policy'));
        if (features.browserSession && state.me?.authKind === 'session') {
          try {
            const me = await api('/api/me');
            if (me?.session?.expiresAt) saveBrowserSession({ token: state.token, expiresAt: me.session.expiresAt });
          } catch { /* 401 만료 시 api() 가 자동 로그아웃 처리한다 */ }
        }
      } catch (e) { if (e.code === 'CONFIG_CHANGED') { await load(); error.value = changedMessage; } else error.value = `저장하지 못했습니다: ${e.message}`; }
      finally { busy.value = false; }
    }
    // 모든 사용 내역 초기화(2026-12-02 0.7.1 — Windows 앱만): 확인 창은 앱이 직접 띄운다. resetAll() → { cancelled: true } | { started: true }
    const canReset = typeof desktopEnv()?.resetAll === 'function';
    const resetState = ref('');   // '' | 'busy'(앱 확인 창을 기다리는 중) | 'started'(앱이 다시 시작하는 중 — 단추 잠금)
    async function resetAll() {
      if (resetState.value || !canReset) return;
      resetState.value = 'busy';
      try {
        const r = await desktopEnv().resetAll();
        resetState.value = r?.started ? 'started' : '';
      } catch (e) { resetState.value = ''; toastError(e, '초기화하지 못했습니다: '); }
    }
    onMounted(load);
    return { data, loading, busy, error, notice, allowed, defaultTheme, enabled, role, max, sessionTtl, sessionRange, attachMb, attachRange, webFetch, mbText, sessionPersonalNote, formatSessionDuration, dirty, publicOpen, personal, personalNote, roleLabel, load, save, canReset, resetState, resetAll };
  },
};
