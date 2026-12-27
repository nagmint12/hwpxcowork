// 문서함 화면 조각(docs/LIBRARY_SPEC.md §4): 왼쪽 문서함 나무(공용 문서함 · 개인 문서함 · 공유받은 문서함) + 권한 창 + 옮기기 창 + 이름 창.
// 문서 목록 화면(app.js DocList)이 GET /api/library 를 읽어 넘긴다. 보이는 글은 이름표만(docs/UI_TERMS.md §1) — 설명은 title 로.
// 자리·권한 계산(순수 함수)은 web/library-model.js.
import { ref, reactive, computed, onMounted, onBeforeUnmount } from '/vendor/vue.esm-browser.prod.js';
import { api, toast } from './util.js';
import { FloatWin, Hint } from './ui.js';
import { ICON } from './icons.js';
import { docApiBase } from './genoffice-lib.js';   // [genoffice] office 문서(DOCX·PPTX·PDF·XLSX·MD·HTML)의 권한·옮기기는 /api/office/:id
import { fileIcon } from './file-icons.js';
import { newDocStyleOn, loadNewDocStyle, styleSummary, choiceName } from './new-doc-style.js';   // [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록
import { PERM_LABELS, PERM_TIPS, PUBLIC_ROOT, everyoneLabel, locKey, parseLocKey, sameLoc, foldersAt, docsAt, sharedOwners, permColumns, togglePerm, moveTargets, rootLabel } from './library-model.js';

export * from './library-model.js';
const folderLoc = (f) => ({ space: f.space, owner: f.space === 'private' ? f.owner : null, folderId: f.id });

// 문서함 창(권한·옮기기)은 초점이 창 밖(연 단추·목록)에 있어도 Esc 로 닫는다(2026-12-07 — [새 문서로 시작]은 입력 칸에 초점이 가서 닫혔고 권한 창은 안 닫혔다).
// 다른 곳이 이미 쓴 Esc(입력 칸 고르기 상자 등 — defaultPrevented)와 다른 떠 있는 창 안의 Esc 는 건드리지 않는다
function useEscClose(emit) {
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
    const own = e.target?.closest?.('.floatwin');
    if (own && !own.classList.contains('libdlg')) return;
    emit('close');
  };
  onMounted(() => document.addEventListener('keydown', onKey));
  onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
}

// ───────── 문서함 나무 ─────────

const EXPAND_KEY = 'hwpx.lib.open';
const readOpen = () => { try { return new Set(JSON.parse(localStorage.getItem(EXPAND_KEY) || '[]')); } catch { return new Set(); } };
const writeOpen = (set) => { try { localStorage.setItem(EXPAND_KEY, JSON.stringify([...set].slice(-300))); } catch { /* 저장 못 함 */ } };

const TreeNode = {
  name: 'TreeNode',
  props: { lib: Object, folder: Object, cur: Object, open: Object, depth: Number, active: { type: Boolean, default: true } },
  emits: ['go', 'toggle'],
  template: `<li>
    <div class="lt-row" :class="{ on: active && isCur, nav: folder.nav }" :style="{ paddingLeft: (depth * 14 + 4) + 'px' }" :data-folder="folder.id" @click="$emit('go', loc)" :title="folder.nav ? '길만 보임(이 폴더 문서는 볼 권한이 없습니다)' : folder.name">
      <button class="icon lt-tog" v-if="kids.length" :aria-label="isOpen ? '접기' : '펴기'" @click.stop="$emit('toggle', folder.id)" v-html="isOpen ? ICON.down : ICON.chevron"></button><span class="lt-tog sp" v-else></span>
      <span class="lt-ic" v-html="folder.local && folder.local.root ? ICON.pc : ICON.folder"></span><span class="lt-name">{{ folder.name }}</span><span class="lt-pc" v-if="folder.local && folder.local.root" title="연결한 PC 폴더 — 열어서 고치면 그 파일에 저장됩니다">PC</span>
    </div>
    <ul v-if="isOpen && kids.length"><TreeNode v-for="k in kids" :key="k.id" :lib="lib" :folder="k" :cur="cur" :active="active" :open="open" :depth="depth + 1" @go="$emit('go', $event)" @toggle="$emit('toggle', $event)"/></ul>
  </li>`,
  setup(props) {
    const loc = computed(() => folderLoc(props.folder));
    const kids = computed(() => foldersAt(props.lib, loc.value));
    const isOpen = computed(() => props.open.has(props.folder.id));
    const isCur = computed(() => sameLoc(props.cur, loc.value));
    return { loc, kids, isOpen, isCur, ICON };
  },
};

export const LibraryTree = {
  components: { TreeNode },
  props: { lib: Object, cur: Object, me: Object, section: String },
  emits: ['go', 'drive', 'ai'],
  template: `<nav class="libtree" aria-label="문서함">
    <section v-for="r in roots" :key="r.key" class="lt-sec">
      <div class="lt-row lt-root" :class="{ on: isCur(r.loc) }" :data-root="r.key" @click="go(r.loc)" :title="r.title">
        <span class="lt-ic" v-html="ICON[r.icon]"></span><span class="lt-name">{{ r.label }}</span><span class="lt-count muted" v-if="r.count">{{ r.count }}</span></div>
      <ul><TreeNode v-for="f in r.folders" :key="f.id" :lib="lib" :folder="f" :cur="cur" :active="section === 'library'" :open="open" :depth="1" @go="go" @toggle="toggle"/></ul>
    </section>
    <section v-if="!me.browserPersonal" class="lt-sec" data-testid="lib-drive"><button class="lt-row lt-root lt-drive" :class="{on: section === 'drive'}" :aria-current="section === 'drive' ? 'page' : undefined" @click="$emit('drive')" title="Google Drive 또는 두레이 드라이브 열기"><span class="lt-ic" aria-hidden="true" v-html="ICON.folder"></span><span class="lt-name">드라이브</span></button></section>
    <section v-if="!me.browserPersonal" class="lt-sec"><button class="lt-row lt-root" :class="{on: section === 'ai'}" :aria-current="section === 'ai' ? 'page' : undefined" data-testid="lib-ai-settings" @click="$emit('ai')"><span class="lt-ic" aria-hidden="true" v-html="ICON.suggest"></span><span class="lt-name">AI 설정</span></button></section>
    <section class="lt-sec" v-if="shared.length" data-testid="lib-shared">
      <div class="lt-head muted">{{ me.role === 'admin' ? '다른 사람 문서함' : '공유받은 문서함' }}</div>
      <template v-for="r in shared" :key="r.key">
        <div class="lt-row" :class="{ on: isCur(r.loc) }" :style="{ paddingLeft: '4px' }" @click="go(r.loc)" :title="r.label + '의 개인 문서함'"><span class="lt-tog sp"></span><span class="lt-ic" v-html="ICON.people"></span><span class="lt-name">{{ r.label }}</span></div>
        <ul><TreeNode v-for="f in r.folders" :key="f.id" :lib="lib" :folder="f" :cur="cur" :active="section === 'library'" :open="open" :depth="1" @go="go" @toggle="toggle"/></ul>
      </template>
    </section>
  </nav>`,
  setup(props, { emit }) {
    const open = reactive(readOpen());
    const mine = computed(() => ({ space: 'private', owner: props.me?.name, folderId: null }));
    const roots = computed(() => [
      { key: 'public', loc: PUBLIC_ROOT, label: '공용 문서함', icon: 'folder', title: '함께 쓰는 문서함 — 폴더마다 권한', folders: foldersAt(props.lib, PUBLIC_ROOT), count: docsAt(props.lib, PUBLIC_ROOT).length },
      { key: 'private', loc: mine.value, label: '개인 문서함', icon: 'lock', title: '나만 보는 문서함 — 폴더·문서를 골라 공유', folders: foldersAt(props.lib, mine.value), count: docsAt(props.lib, mine.value).length },
    ]);
    const shared = computed(() => sharedOwners(props.lib, props.me).map((o) => { const loc = { space: 'private', owner: o, folderId: null }; return { key: `p:${o}`, label: o, loc, folders: foldersAt(props.lib, loc) }; }));
    const isCur = (loc) => props.section === 'library' && sameLoc(props.cur, loc);
    function toggle(id) { if (open.has(id)) open.delete(id); else open.add(id); writeOpen(open); }
    // 고른 폴더의 위는 펴 둔다(목록에서 폴더를 눌러 들어갔을 때도 나무에서 보이게)
    function go(loc) {
      const byId = new Map((props.lib?.folders || []).map((f) => [f.id, f]));
      let changed = false;
      for (let f = byId.get(byId.get(loc.folderId)?.parentId); f; f = byId.get(f.parentId)) { if (!open.has(f.id)) { open.add(f.id); changed = true; } if (open.size > 300) break; }
      if (changed) writeOpen(open);
      emit('go', loc);
    }
    return { roots, shared, open, isCur, toggle, go, ICON };
  },
};

// ───────── 이름 창(새 폴더·이름 바꾸기) ─────────

export const NameDialog = {
  components: { FloatWin },
  props: { title: String, value: { type: String, default: '' }, action: { type: String, default: '만들기' }, label: { type: String, default: '폴더 이름' }, maxlength: { type: Number, default: 60 } },
  emits: ['close', 'submit'],
  template: `<FloatWin :anchor="null" :width="340" :title="title" cls="libdlg" @close="$emit('close')">
    <div class="ld-body"><input ref="inp" v-model="name" :maxlength="maxlength" :placeholder="label" :aria-label="label" data-testid="folder-name" @keyup.enter="submit"/>
      <div class="err" v-if="error">{{ error }}</div>
      <div class="row end"><span class="spacer"></span><button class="small" @click="$emit('close')">취소</button>
        <button class="small primary" data-testid="folder-name-ok" :disabled="busy || !name.trim()" @click="submit">{{ action }}</button></div></div>
  </FloatWin>`,
  setup(props, { emit, expose }) {
    const name = ref(props.value); const inp = ref(null); const busy = ref(false); const error = ref('');
    onMounted(() => { inp.value?.focus(); inp.value?.select(); });
    // 부르는 쪽이 submit(name) 에서 Promise 를 돌려주면 끝날 때까지 기다리고, 실패하면 창 안에 알린다
    async function submit() {
      if (busy.value || !name.value.trim()) return;
      busy.value = true; error.value = '';
      try { await new Promise((resolve, reject) => emit('submit', name.value.trim(), { resolve, reject })); emit('close'); } catch (e) { error.value = e.message || String(e); } finally { busy.value = false; }
    }
    expose({ submit });
    return { name, inp, busy, error, submit };
  },
};

// ───────── 새 문서 창(2026-12-01 — 한글 말고도 Word·PowerPoint·Excel·Markdown·HTML 고르기) ─────────
// kinds = [{ kind, label, ext }] — 하나뿐이면(office 꺼짐·PC 폴더) 고르기 없이 이름만(전과 같은 창). 고른 종류는 이 브라우저에 기억.
// submit(name, kind, { resolve, reject, style }) — NameDialog 와 같이 실패는 창 안에 알린다.
// style(2026-12-10) = 한글 문서에 쓸 스타일 목록 mine|server|standard(server/new-doc-style.js — 고르기는 서버가 알린 것만, 처음 값은 지금 쓰이는 것)

const NEW_KIND_KEY = 'hwpx.lib.newKind';
export const NewDocDialog = {
  components: { FloatWin },
  props: { kinds: { type: Array, default: () => [{ kind: 'hwpx', label: '한글', ext: '.hwpx' }] }, value: { type: String, default: '새 문서' } },
  emits: ['close', 'submit'],
  template: `<FloatWin :anchor="null" :width="kinds.length > 1 ? 420 : 340" title="새 문서로 시작" cls="libdlg newdocdlg" @close="$emit('close')">
    <div class="ld-body">
      <div class="nd-kinds" v-if="kinds.length > 1" role="radiogroup" aria-label="문서 종류" data-testid="newdoc-kinds">
        <label v-for="k in kinds" :key="k.kind" class="nd-kind" :class="{ on: kind === k.kind }" :data-kind="k.kind" :title="k.label + ' 문서(' + k.ext + ')'">
          <input type="radio" name="nd-kind" :value="k.kind" v-model="kind" @keyup.enter="submit"/>
          <span class="nd-ic" aria-hidden="true" v-html="fileIcon(k.kind)"></span><span class="nd-label">{{ k.label }}</span><span class="nd-ext">{{ k.ext }}</span>
        </label>
      </div>
      <input ref="inp" v-model="name" maxlength="100" placeholder="문서 이름" aria-label="문서 이름" data-testid="folder-name" @keyup.enter="submit"/>
      <div class="nd-style" v-if="kind === 'hwpx' && styleView" data-testid="newdoc-style">
        <label class="nd-style-row"><span class="nd-style-label" title="새 문서를 시작할 기관 서식 — 표준서식·내 기본·서버 기본(스타일 목록) 또는 만든 기관 서식(그 서식의 스타일·용지로 빈 문서를 만들고 이 문서에 지정). 기본 스타일 목록은 문서를 연 뒤 [문서 작업] → [새 문서 기본 스타일]에서 정합니다">기관 서식</span>
          <select v-model="style" data-testid="newdoc-style-select" aria-label="새 문서 기관 서식" :title="pickName">
            <option v-for="k in styleChoices" :key="k" :value="k">{{ choiceName(styleView, k) }}</option>
            <optgroup v-if="bundles.length" label="만든 기관 서식"><option v-for="b in bundles" :key="b.id" :value="'skill:' + b.id" :data-bundle="b.id">{{ b.name }}</option></optgroup>
          </select></label>
        <span class="nd-style-sum" data-testid="newdoc-style-sum">{{ pickSummary }}</span>
      </div>
      <div class="err" v-if="error">{{ error }}</div>
      <div class="row end"><span class="spacer"></span><button class="small" @click="$emit('close')">취소</button>
        <button class="small primary" data-testid="folder-name-ok" :disabled="busy || !name.trim()" @click="submit">만들기</button></div></div>
  </FloatWin>`,
  setup(props, { emit }) {
    const saved = (() => { try { return localStorage.getItem(NEW_KIND_KEY); } catch { return null; } })();
    const kind = ref(props.kinds.some((k) => k.kind === saved) ? saved : props.kinds[0]?.kind || 'hwpx');
    const name = ref(props.value); const inp = ref(null); const busy = ref(false); const error = ref('');
    const styleView = ref(null); const style = ref(null);
    // [hwpx-cowork] 2026-12-20 표준서식도 서식묶음 하나 — 차례: 표준서식 · 내 기본 · 서버 기본 · 만든 서식묶음(서버 view.bundles → style 'skill:<id>')
    const styleChoices = computed(() => ['standard', 'mine', 'server'].filter((k) => k === 'standard' || styleView.value?.[k]));
    const bundles = computed(() => (Array.isArray(styleView.value?.bundles) ? styleView.value.bundles : []).filter((b) => b && b.id && b.name));
    const pickedBundle = computed(() => (String(style.value || '').startsWith('skill:') ? bundles.value.find((b) => 'skill:' + b.id === style.value) || null : null));
    const pickName = computed(() => (pickedBundle.value ? '기관 서식 「' + pickedBundle.value.name + '」' : choiceName(styleView.value, style.value)));
    const pickSummary = computed(() => {
      const b = pickedBundle.value;
      if (b) return [b.version ? '최신 ' + b.version + '판' : '', '그 서식의 스타일·용지로 빈 문서를 만들고 기관 서식으로 지정', b.description || ''].filter(Boolean).join(' · ');
      return styleSummary(style.value === 'standard' ? styleView.value?.standard : styleView.value?.[style.value]);
    });
    onMounted(() => {
      inp.value?.focus(); inp.value?.select();
      // 새 문서 기본 스타일 목록 — 읽지 못하면 고르기 없이 전처럼(서버가 내 기본 → 서버 기본 → 표준서식으로 정한다)
      if (props.kinds.some((k) => k.kind === 'hwpx') && newDocStyleOn()) loadNewDocStyle().then((v) => { styleView.value = v; style.value = v.effective; }).catch(() => {});
    });
    async function submit() {
      if (busy.value || !name.value.trim()) return;
      busy.value = true; error.value = '';
      try {
        try { localStorage.setItem(NEW_KIND_KEY, kind.value); } catch { /* 저장 못 함 */ }
        await new Promise((resolve, reject) => emit('submit', name.value.trim(), kind.value, { resolve, reject, style: kind.value === 'hwpx' && styleView.value ? style.value : null }));
        emit('close');
      } catch (e) { error.value = e.message || String(e); } finally { busy.value = false; }
    }
    return { kind, name, inp, busy, error, submit, fileIcon, styleView, style, styleChoices, styleSummary, choiceName, bundles, pickName, pickSummary };
  },
};

// ───────── 권한 창 ─────────
// target = { kind: 'folder'|'root'|'doc', id?, name, space, owner?, inherit?, acl?, effective?, docFolder? }

export const AccessDialog = {
  components: { FloatWin, Hint },
  props: { target: Object, me: Object },
  emits: ['close', 'saved'],
  template: `<FloatWin :anchor="null" :width="560" :title="title" cls="libdlg accessdlg" @close="$emit('close')">
    <div class="ld-body" data-testid="access-dialog">
      <div class="acc-mode" v-if="target.kind !== 'root'" role="radiogroup" aria-label="권한 방식">
        <label class="ds-opt" :class="{ on: inherit }" :title="inheritTip"><input type="radio" :checked="inherit" @change="setInherit(true)" data-value="inherit"/> {{ target.kind === 'doc' ? '폴더 권한 따름' : '상위 폴더 따름' }}</label>
        <label class="ds-opt" :class="{ on: !inherit }" :title="target.kind === 'doc' ? '이 문서만 따로 정합니다(폴더 권한 대신)' : '이 폴더와 그 아래(따름으로 둔 하위 폴더)에 씁니다'"><input type="radio" :checked="!inherit" @change="setInherit(false)" data-value="custom"/> 직접 지정</label>
        <Hint :text="target.space === 'private' ? '개인 문서함은 주인과 여기 적은 사람만 봅니다. 관리자는 언제나 볼 수 있습니다.' : '공용 문서함은 폴더마다 여기 적은 사람에게 권한을 줍니다. 관리자는 언제나 볼 수 있습니다.'" href="/help.html#library"/>
      </div>
      <table class="acc-table" :class="{ dim: inherit }">
        <thead><tr><th>사람</th><th v-for="p in cols" :key="p" :title="PERM_TIPS[p]">{{ PERM_LABELS[p] }}</th><th></th></tr></thead>
        <tbody>
          <tr v-if="target.space === 'private'" class="acc-owner"><td>{{ target.owner }} <span class="muted">주인</span></td><td :colspan="cols.length + 1" class="muted">전부</td></tr>
          <tr v-for="e in shown" :key="e.name" :data-person="e.name">
            <td>{{ everyoneLabel(e.name) }}<span class="muted" v-if="roleOf(e.name) === 'viewer'" title="역할이 '보기만'이라 남의 문서함에서는 볼 수만 있습니다"> · 보기만</span></td>
            <td v-for="p in cols" :key="p"><input type="checkbox" :checked="e.perms.includes(p)" :disabled="inherit" :data-perm="p" :aria-label="everyoneLabel(e.name) + ' ' + PERM_LABELS[p]" @change="toggle(e, p, $event.target.checked)"/></td>
            <td><button class="icon" v-if="!inherit" title="빼기" aria-label="빼기" @click="remove(e)" v-html="ICON.x"></button></td>
          </tr>
          <tr v-if="!shown.length"><td :colspan="cols.length + 2" class="muted">{{ inherit && target.kind === 'doc' && !target.docFolder ? '폴더 권한을 따릅니다' : target.space === 'private' ? '공유한 사람 없음' : '아무도 없음' }}</td></tr>
        </tbody>
      </table>
      <div class="row acc-add" v-if="!inherit">
        <select v-model="addName" data-testid="access-add" aria-label="사람 추가" @change="add">
          <option value="">＋ 사람 추가</option>
          <option v-if="target.space === 'public' && !rows.some((r) => r.name === '*')" value="*">모든 사용자</option>
          <option v-for="u in candidates" :key="u.name" :value="u.name">{{ u.name }}{{ u.role === 'admin' ? ' · 관리자' : '' }}</option>
        </select>
        <span class="muted" v-if="loadingUsers"><span class="spin dark"></span></span>
      </div>
      <div class="err" v-if="error" data-testid="access-error">{{ error }}</div>
      <div class="row end ds-foot"><span class="spacer"></span>
        <button class="small" @click="$emit('close')">취소</button>
        <button class="small primary" data-testid="access-save" :disabled="busy" @click="save"><span v-if="busy" class="spin"></span>저장</button></div>
    </div>
  </FloatWin>`,
  setup(props, { emit }) {
    const t = props.target;
    useEscClose(emit);
    const inherit = ref(t.kind !== 'root' && t.inherit !== false);
    const copy = (list) => (list || []).map((e) => ({ name: e.name, perms: [...e.perms] }));
    const rows = ref(copy(t.acl));
    const users = ref([]); const loadingUsers = ref(false);
    const addName = ref(''); const busy = ref(false); const error = ref('');
    const cols = computed(() => permColumns(t.kind === 'doc' ? 'doc' : 'folder', t.space));
    // 따름이면 물려받는 목록(관리 권한이 있는 폴더면 서버가 effective 를 준다 — 문서는 그 폴더의 것)
    const inherited = computed(() => copy(t.kind === 'doc' ? t.docFolder?.effective || (t.docFolder === null ? t.rootAcl : null) : t.effective));
    const shown = computed(() => (inherit.value ? inherited.value : rows.value).filter((e) => !(t.space === 'private' && e.name === t.owner)));
    const title = computed(() => `권한 — ${t.name}`);
    const inheritTip = computed(() => (t.kind === 'doc' ? '이 문서가 든 폴더의 권한을 그대로 씁니다' : '바로 위 폴더(맨 위면 문서함)의 권한을 그대로 씁니다'));
    const roleOf = (name) => users.value.find((u) => u.name === name)?.role || null;
    const candidates = computed(() => users.value.filter((u) => u.name && !rows.value.some((r) => r.name === u.name) && !(t.space === 'private' && u.name === t.owner)));
    onMounted(async () => {
      loadingUsers.value = true;
      try { users.value = await api('/api/users'); } catch (e) { error.value = `사람 목록을 읽지 못했습니다: ${e.message}`; } finally { loadingUsers.value = false; }
    });
    function setInherit(v) {
      error.value = '';
      inherit.value = v;
      // 처음 직접 지정으로 바꾸면 지금 물려받는 목록을 채워 둔다(고칠 것만 고치게)
      if (!v && !rows.value.length && inherited.value.length) rows.value = copy(inherited.value);
    }
    function toggle(e, p, on) { e.perms = togglePerm(e.perms, p, on); if (!e.perms.length) remove(e); }
    function remove(e) { rows.value = rows.value.filter((r) => r !== e); }
    function add() {
      const n = addName.value; addName.value = '';
      if (!n || rows.value.some((r) => r.name === n)) return;
      rows.value = [...rows.value, { name: n, perms: ['read'] }];
    }
    async function save() {
      if (busy.value) return;
      busy.value = true; error.value = '';
      const body = inherit.value ? { inherit: true } : { acl: rows.value.filter((r) => r.perms.length) };
      try {
        let out;
        if (t.kind === 'root') out = await api('/api/library/public/access', { method: 'PUT', body });
        else if (t.kind === 'folder') out = await api(`/api/folders/${encodeURIComponent(t.id)}/access`, { method: 'PUT', body: inherit.value ? { inherit: true } : { inherit: false, acl: body.acl } });
        else out = await api(`${docApiBase(t.id)}/access`, { method: 'PUT', body });   // [genoffice] office 문서는 /api/office/:id/access
        toast('권한을 저장했습니다');
        emit('saved', out); emit('close');
      } catch (e) { error.value = e.message || String(e); } finally { busy.value = false; }
    }
    return { target: t, inherit, rows, shown, cols, title, inheritTip, candidates, addName, loadingUsers, busy, error, roleOf, setInherit, toggle, remove, add, save, PERM_LABELS, PERM_TIPS, everyoneLabel, ICON };
  },
};

// ───────── 옮기기 창 ─────────
// item = { kind: 'doc'|'folder', id, name, loc(지금 자리), folder?(폴더면 그 폴더), localOnly? }
// items = 여러 개를 한 번에(2026-12-15 문서함 여러 개 고르기) — 주면 item 대신 쓴다. 자리는 모두가 갈 수 있는 곳만 보인다

/** 하나 옮기기 — 옮기기 창과 끌어 놓기(문서함 목록 → 폴더 줄·위치 줄)가 함께 쓴다 */
export function moveItem(item, loc) {
  return item.kind === 'doc'
    ? api(`${docApiBase(item.id)}/location`, { method: 'PATCH', body: loc.folderId ? { folderId: loc.folderId } : { space: loc.space, owner: loc.owner } })   // [genoffice] office 문서는 /api/office/:id/location
    : api(`/api/folders/${encodeURIComponent(item.id)}`, { method: 'PATCH', body: { parentId: loc.folderId } });
}

/** 이 항목이 갈 수 있는 자리(moveTargets + PC 폴더 항목은 PC 폴더 안만 — 서버가 409 LOCAL_ONLY) */
export function itemTargets(lib, me, item) {
  const all = moveTargets(lib, me, item.kind === 'folder' ? item.folder : null);
  if (!item.localOnly) return all;
  const local = new Set((lib?.folders || []).filter((f) => f.local && (item.kind !== 'folder' || f.local.link === item.folder.local?.link)).map((f) => f.id));
  // PC 에서 연 파일(2026-12-22)은 문서함 자리가 PC 자리와 따로라 내 개인 문서함 안에서도 옮긴다(PC 파일은 제자리)
  return all.filter((t) => (t.loc.folderId && local.has(t.loc.folderId)) || (item.single && t.loc.space === 'private' && t.loc.owner === item.loc?.owner));
}

export const MoveDialog = {
  components: { FloatWin },
  props: { lib: Object, me: Object, item: Object, items: Array },
  emits: ['close', 'saved'],
  template: `<FloatWin :anchor="null" :width="380" :title="'옮기기 — ' + title" cls="libdlg movedlg" @close="$emit('close')">
    <div class="ld-body" data-testid="move-dialog">
      <ul class="mv-list" role="listbox" aria-label="옮길 자리">
        <li v-for="t in targets" :key="locKeyOf(t.loc)" role="option" :aria-selected="picked === locKeyOf(t.loc)" :class="{ on: picked === locKeyOf(t.loc), here: isHere(t.loc), root: t.root }"
          :style="{ paddingLeft: (t.depth * 14 + 8) + 'px' }" :data-target="locKeyOf(t.loc)" @click="!isHere(t.loc) && (picked = locKeyOf(t.loc))" @dblclick="!isHere(t.loc) && (picked = locKeyOf(t.loc), save())">
          <span class="lt-ic" v-html="t.root ? (t.loc.space === 'public' ? ICON.folder : t.loc.owner === me.name ? ICON.lock : ICON.people) : ICON.folder"></span> {{ t.label }}<span class="muted" v-if="isHere(t.loc)"> · 지금 자리</span></li>
        <li v-if="!targets.length" class="muted">옮길 수 있는 자리가 없습니다</li>
      </ul>
      <div class="err pre" v-if="error">{{ error }}</div>
      <div class="row end ds-foot"><span class="muted mv-progress" v-if="busy && list.length > 1">{{ done }}/{{ list.length }}</span><span class="spacer"></span><button class="small" @click="$emit('close')">취소</button>
        <button class="small primary" data-testid="move-ok" :disabled="busy || !picked" @click="save"><span v-if="busy" class="spin"></span>옮기기</button></div>
    </div>
  </FloatWin>`,
  setup(props, { emit }) {
    useEscClose(emit);
    const list = computed(() => (props.items?.length ? props.items : props.item ? [props.item] : []));
    const title = computed(() => (list.value.length > 1 ? `${list.value.length}개` : list.value[0]?.name || ''));
    // 폴더는 자기 자리(지금 위) 대신 '지금 자리'로 보이고, 자기 자신·그 아래는 moveTargets 가 뺀다. 여럿이면 모두가 갈 수 있는 자리만(첫 항목의 차례·들여쓰기)
    const targets = computed(() => {
      const [first, ...rest] = list.value;
      if (!first) return [];
      let out = itemTargets(props.lib, props.me, first);
      for (const it of rest) { const ok = new Set(itemTargets(props.lib, props.me, it).map((t) => locKey(t.loc))); out = out.filter((t) => ok.has(locKey(t.loc))); }
      return out;
    });
    const picked = ref(''); const busy = ref(false); const error = ref(''); const done = ref(0);
    // '지금 자리' = 모든 항목이 이미 있는 자리(여럿이 다른 자리에 있으면 표시하지 않고, 이미 거기 있는 항목은 옮기지 않는다)
    const isHere = (loc) => list.value.length > 0 && list.value.every((it) => sameLoc(loc, it.loc));
    async function save() {
      if (busy.value || !picked.value) return;
      busy.value = true; error.value = ''; done.value = 0;
      const loc = parseLocKey(picked.value);
      const fails = []; let moved = 0; let out = null;
      try {
        for (const it of list.value) {
          if (sameLoc(loc, it.loc)) { done.value++; continue; }
          try { out = await moveItem(it, loc); moved++; } catch (e) { fails.push(`${it.name}: ${e.message || e}`); }
          done.value++;
        }
      } finally { busy.value = false; }
      if (moved) toast(moved > 1 ? `${moved}개 옮겼습니다` : '옮겼습니다');
      if (fails.length) {
        error.value = (fails.length > 3 ? [...fails.slice(0, 3), `외 ${fails.length - 3}개`] : fails).join('\n');
        if (moved) emit('saved', out);   // 옮긴 것은 목록에 보이게, 창은 남겨 실패를 보인다
        return;
      }
      emit('saved', out); emit('close');
    }
    return { list, title, targets, picked, busy, error, done, isHere, save, locKeyOf: locKey, ICON };
  },
};
