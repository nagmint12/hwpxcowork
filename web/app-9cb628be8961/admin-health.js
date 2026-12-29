// [hwpx-cowork] 2026-12-21 관리자 설정의 '상태' 탭: 서버 운영 상태(GET /api/admin/health — server/health.js).
// 힙·RSS·이벤트 루프 지연 추이, 연결 수, AI 요청 대기열, 실행기, PDF 변환, 감독 재시작, 디스크 여유, 경고를 한 화면에.
// 서버가 그 경로를 알릴 때(/api/config features.adminHealth)만 탭이 보인다. 열려 있는 동안 10초마다 다시 읽고, 탭을 떠나면 멈춘다.
import { ref, computed, onMounted, onBeforeUnmount } from '/vendor/vue.esm-browser.prod.js';
import { api } from './util.js';

const MiB = 1024 * 1024;
const bytes = (b) => (b == null ? '—' : b >= 1024 * MiB ? `${(b / (1024 * MiB)).toFixed(1)}GB` : `${Math.round(b / MiB)}MB`);
const ms = (v) => (v == null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(1)}초` : `${Math.round(v)}ms`);
const ago = (sec) => {
  if (sec == null) return '—';
  if (sec < 10) return '방금';
  if (sec < 60) return `${sec}초 전`;
  if (sec < 3600) return `${Math.floor(sec / 60)}분 전`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}시간 전`;
  return `${Math.floor(sec / 86400)}일 전`;
};
const span = (sec) => (sec == null ? '—' : sec < 60 ? `${sec}초` : sec < 3600 ? `${Math.floor(sec / 60)}분` : sec < 86400 ? `${Math.floor(sec / 3600)}시간 ${Math.floor((sec % 3600) / 60)}분` : `${Math.floor(sec / 86400)}일 ${Math.floor((sec % 86400) / 3600)}시간`);
const when = (iso) => { const t = Date.parse(iso); if (!Number.isFinite(t)) return '—'; const d = new Date(t + 9 * 3600e3).toISOString(); return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))} ${d.slice(11, 19)}`; };
const sinceIso = (iso, now) => { const t = Date.parse(iso); return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : null; };
const n = (v) => (v == null ? '—' : String(v));
// 끝난 코드: Windows 예외 코드(0xC0000005 등)는 16진으로
const exitCode = (r) => (Number.isInteger(r?.code) ? (r.code > 255 || r.code < 0 ? `0x${(r.code >>> 0).toString(16).toUpperCase()}` : String(r.code)) : r?.signal || '—');
const REASON = { start: '감독 시작', planned: '정상 재시작', heartbeat: '응답 없음', crash: '비정상 종료', exit: '종료', 'startup-failure': '시작 실패', stop: '중지', unknown: '알 수 없음' };

// 작은 선 그래프(외부 라이브러리 없음): series = [{ key, label, cls }], points = [{ t, … }]
const W = 600; const H = 120;
function linePaths(points, series) {
  const max = Math.max(1, ...points.flatMap((p) => series.map((s) => Number(p[s.key]) || 0)));
  const step = points.length > 1 ? W / (points.length - 1) : 0;
  return { max, lines: series.map((s) => ({ ...s, d: points.map((p, i) => `${i ? 'L' : 'M'}${(i * step).toFixed(1)},${(H - ((Number(p[s.key]) || 0) / max) * (H - 6) - 3).toFixed(1)}`).join(' ') })) };
}

const TrendChart = {
  props: { points: { type: Array, default: () => [] }, series: { type: Array, required: true }, fmt: { type: Function, required: true }, label: { type: String, default: '' } },
  template: `<figure class="health-chart" :aria-label="label">
    <div class="health-chart-head"><span>{{ label }}</span><span class="health-legend"><span v-for="s in series" :key="s.key" :class="['health-key', s.cls]">{{ s.label }}</span></span></div>
    <svg v-if="points.length > 1" :viewBox="'0 0 ' + W + ' ' + H" preserveAspectRatio="none" role="img" :aria-label="label + ' 최근 ' + points.length + '개 표본'">
      <line x1="0" :y1="H - 0.5" :x2="W" :y2="H - 0.5" class="health-axis"/>
      <path v-for="l in [...paths.lines].reverse()" :key="l.key" :d="l.d" :class="['health-line', l.cls]" vector-effect="non-scaling-stroke" fill="none"/>
    </svg>
    <p v-else class="muted health-chart-empty">표본을 모으는 중입니다</p>
    <figcaption v-if="points.length > 1" class="muted">최대 {{ fmt(paths.max) }} · {{ first }} ~ {{ last }}</figcaption>
  </figure>`,
  setup(props) {
    const paths = computed(() => linePaths(props.points, props.series));
    const first = computed(() => when(props.points[0]?.t).slice(-8, -3));
    const last = computed(() => when(props.points[props.points.length - 1]?.t).slice(-8, -3));
    return { paths, first, last, W, H };
  },
};

export const AdminHealthPanel = {
  components: { TrendChart },
  template: `<section class="admin-tabpanel health-panel" data-testid="admin-health" aria-labelledby="admin-health-title">
    <div class="health-top"><h2 id="admin-health-title" class="admin-subtitle">상태</h2><button type="button" data-testid="health-refresh" :disabled="busy" @click="load(true)">새로 고침</button></div>
    <p class="muted">서버 메모리·응답 지연·연결·대기열·실행기를 봅니다. 10초마다 새로 읽습니다.</p>
    <div v-if="error" class="admin-message err" data-testid="admin-load-failed" role="alert">{{ error }}<template v-if="data"> 아래는 마지막으로 읽은 상태입니다.</template></div>
    <p v-if="!error && !data" class="admin-message" role="status">상태를 읽는 중입니다…</p>
    <template v-if="data">
      <ul class="health-warnings" data-testid="health-warnings">
        <li v-for="w in data.warnings" :key="w.code + w.message" :class="['admin-message', w.level === 'danger' ? 'err' : 'pending']">{{ w.message }}</li>
        <li v-if="!data.warnings.length" class="admin-message health-ok" data-testid="health-ok">정상</li>
      </ul>
      <div class="usage-cards health-tiles" data-testid="health-tiles">
        <div class="usage-card" :class="levelOf('HEAP_HIGH')"><span class="muted">힙</span><b class="usage-cost">{{ data.memory.heapUsedPct == null ? '—' : Math.round(data.memory.heapUsedPct) + '%' }}</b><span>{{ bytes(data.memory.heapUsed) }} / {{ bytes(data.memory.heapLimit) }}</span></div>
        <div class="usage-card"><span class="muted">RSS</span><b class="usage-cost">{{ bytes(data.memory.rss) }}</b><span class="muted">외부 {{ bytes(data.memory.external) }}</span></div>
        <div class="usage-card" :class="levelOf('LOOP_BLOCKED')"><span class="muted">응답 지연(p99 / 최대)</span><b class="usage-cost">{{ ms(data.eventLoop.delayMs.p99) }}</b><span>최대 {{ ms(data.eventLoop.delayMs.max) }}<span class="muted"> · 1시간 최악 {{ ms(data.eventLoop.worst?.ms) }}</span></span></div>
        <div class="usage-card" :class="levelOf('DISK_LOW')"><span class="muted">디스크 여유</span><b class="usage-cost">{{ bytes(data.disk.freeBytes) }}</b><span class="muted">{{ data.disk.freePct == null ? '—' : data.disk.freePct + '%' }} · 하한 {{ bytes(data.disk.minFreeBytes) }}</span></div>
        <div class="usage-card"><span class="muted">연결</span><b class="usage-cost">{{ n(data.connections.ws) }}</b><span class="muted">WS · MCP {{ n(data.connections.mcpSessions) }}<template v-if="data.connections.officeMcpSessions != null"> + {{ data.connections.officeMcpSessions }}</template> · 세션 {{ n(data.connections.browserSessions) }}</span></div>
        <div class="usage-card" :class="levelOf('RUNNERS_OFFLINE')"><span class="muted">AI 요청</span><b class="usage-cost">{{ data.requests.working }} / {{ data.requests.pending }}</b><span class="muted">처리 중 / 대기<template v-if="data.requests.working"> · 가장 오래 {{ span(data.requests.oldestWorkingSec) }}</template></span></div>
      </div>
      <h3 class="usage-h">최근 60분</h3>
      <div class="health-charts">
        <TrendChart label="메모리" :points="data.memory.trend" :series="memSeries" :fmt="bytes"/>
        <TrendChart label="응답 지연" :points="data.eventLoop.trend" :series="loopSeries" :fmt="ms"/>
      </div>
      <h3 class="usage-h">실행기</h3>
      <div class="usage-scroll"><table class="admin-users usage-table" data-testid="health-runners">
        <thead><tr><th>실행기</th><th>사용자</th><th>상태</th><th class="r">처리 중</th><th class="r">연속 실패</th><th>마지막 오류</th></tr></thead>
        <tbody><tr v-for="r in data.runners" :key="r.owner + '|' + r.kind">
          <td class="nowrap">{{ r.kind || '—' }}</td><td class="nowrap">{{ r.owner || '—' }}</td>
          <td class="nowrap"><span :class="['health-dot', r.online ? 'on' : 'off']" aria-hidden="true"></span>{{ r.online ? '연결됨' : (r.lastSeenSec == null ? '꺼짐' : '꺼짐 · ' + ago(r.lastSeenSec)) }}</td>
          <td class="r">{{ r.working }}</td><td class="r" :class="{ 'health-bad': r.consecutiveFailures >= 3 }">{{ r.consecutiveFailures }}</td>
          <td class="nowrap"><template v-if="r.lastError"><code>{{ r.lastError.code }}</code> <span class="muted">{{ ago(sinceIso(r.lastError.at, now)) }}</span></template><span v-else class="muted">—</span></td></tr>
          <tr v-if="!data.runners.length"><td colspan="6" class="muted">이 서버가 시작한 뒤 연결된 실행기가 없습니다.</td></tr></tbody></table></div>
      <h3 class="usage-h">PDF 변환 <span class="muted">(시작 뒤)</span></h3>
      <div class="usage-scroll"><table class="admin-users usage-table" data-testid="health-pdf">
        <thead><tr><th class="r">변환 중</th><th class="r">대기</th><th class="r">성공</th><th class="r">실패</th><th class="r">실패율</th><th>마지막 실패</th></tr></thead>
        <tbody><tr><td class="r">{{ n(data.pdf.active) }}</td><td class="r">{{ n(data.pdf.queued) }}</td><td class="r">{{ n(data.pdf.done) }}</td><td class="r">{{ n(data.pdf.failed) }}</td>
          <td class="r">{{ data.pdf.failRate == null ? '—' : Math.round(data.pdf.failRate * 100) + '%' }}</td>
          <td class="nowrap"><template v-if="data.pdf.lastFailure"><code>{{ data.pdf.lastFailure.code }}</code> <span class="muted">{{ ago(sinceIso(data.pdf.lastFailure.at, now)) }}</span></template><span v-else class="muted">—</span></td></tr></tbody></table></div>
      <h3 class="usage-h">서버 재시작 <span class="muted">(최근 {{ data.supervisor.restarts.length }}번)</span></h3>
      <div class="usage-scroll"><table class="admin-users usage-table" data-testid="health-restarts">
        <thead><tr><th>시각</th><th>사유</th><th class="r">끝난 코드</th></tr></thead>
        <tbody><tr v-for="(r, i) in data.supervisor.restarts" :key="i + (r.at || '')">
          <td class="nowrap">{{ when(r.at) }} <span class="muted">{{ ago(sinceIso(r.at, now)) }}</span></td>
          <td :class="{ 'health-bad': ['heartbeat', 'crash', 'startup-failure'].includes(r.reason) }">{{ reason(r.reason) }}</td>
          <td class="r">{{ exitCode(r) }}</td></tr>
          <tr v-if="!data.supervisor.restarts.length"><td colspan="3" class="muted">감독 기록이 없습니다.</td></tr></tbody></table></div>
      <details class="usage-prices health-caches" data-testid="health-caches"><summary>캐시 셈</summary><pre>{{ cachesText }}</pre></details>
      <p class="muted usage-at" data-testid="health-instance">인스턴스 <code>{{ data.instance.id }}</code> · 켜진 지 {{ span(data.instance.uptimeSec) }} · Node {{ data.instance.node }} · {{ when(data.at) }} 기준</p>
    </template>
  </section>`,
  setup() {
    const data = ref(null); const error = ref(''); const busy = ref(false); const now = ref(Date.now());
    let timer = null;
    async function load(force = false) {
      if (busy.value || (!force && document.hidden)) return;
      busy.value = true;
      try {
        const res = await api('/api/admin/health');
        if (!res?.memory || !res?.eventLoop) throw Object.assign(new Error('응답 형식이 맞지 않습니다'), { status: 404 });
        data.value = res; error.value = ''; now.value = Date.parse(res.at) || Date.now();
      }
      catch (e) { error.value = e.status === 404 ? '서버를 다시 시작하면 상태를 볼 수 있습니다.' : `상태를 읽지 못했습니다: ${e.message}`; }
      finally { busy.value = false; }
    }
    const onVisible = () => { if (!document.hidden) load(); };
    onMounted(() => { load(); timer = setInterval(load, 10000); document.addEventListener('visibilitychange', onVisible); });
    onBeforeUnmount(() => { clearInterval(timer); timer = null; document.removeEventListener('visibilitychange', onVisible); });
    const levelOf = (code) => { const w = data.value?.warnings?.find((x) => x.code === code); return w ? (w.level === 'danger' ? 'health-danger' : 'health-warn') : ''; };
    const cachesText = computed(() => { try { return JSON.stringify(data.value?.caches ?? {}, null, 2); } catch { return ''; } });
    const reason = (r) => REASON[r] || r || '—';
    const memSeries = [{ key: 'heapUsed', label: '힙', cls: 'k1' }, { key: 'rss', label: 'RSS', cls: 'k2' }];
    const loopSeries = [{ key: 'p99', label: 'p99', cls: 'k1' }, { key: 'max', label: '최대', cls: 'k2' }];
    return { data, error, busy, now, load, levelOf, cachesText, reason, memSeries, loopSeries, bytes, ms, ago, span, when, sinceIso, n, exitCode };
  },
};
