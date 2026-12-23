// 튜토리얼 묻기 창(2026-12-18 사용자 지시): 튜토리얼을 한 번도 해 보지 않은 사용자(토큰별 — 서버 /api/me 의 tutorialAsk)에게
// 첫 화면 위에서 '튜토리얼을 해 보시겠어요?'를 묻는다. 강제로 열지 않는다 — [튜토리얼 시작]은 튜토리얼 메뉴로, [나중에]는 닫기.
// 묻는 조건·기억은 tutorial-entry.js(shouldAskTutorial·rememberTutorialAnswer).
import { ref, onMounted } from '/vendor/vue.esm-browser.prod.js';
import { FloatWin } from './ui.js';

export const TutorialAsk = {
  components: { FloatWin },
  emits: ['go', 'later'],
  template: `<FloatWin :anchor="null" :width="400" title="튜토리얼" cls="libdlg tutorial-ask" @close="later">
    <div class="ld-body" data-testid="tutorial-ask">
      <p class="tutorial-ask-lead">튜토리얼을 해 보시겠어요?</p>
      <p class="muted">연습 문서에서 AI 요청부터 반영까지 직접 따라 해 보며 익힙니다. 나중에는 왼쪽 위 메뉴의 [튜토리얼]에서 열 수 있습니다.</p>
      <label class="tutorial-ask-never"><input type="checkbox" v-model="never" data-testid="tutorial-ask-never"> 다시 묻지 않기</label>
      <div class="row end"><span class="spacer"></span>
        <button type="button" class="small" data-testid="tutorial-ask-later" @click="later">나중에</button>
        <button ref="goButton" type="button" class="small primary" data-testid="tutorial-ask-go" @click="go">튜토리얼 시작</button></div>
    </div></FloatWin>`,
  setup(_, { emit }) {
    const never = ref(false);
    const goButton = ref(null);
    onMounted(() => goButton.value?.focus({ preventScroll: true }));
    const go = () => emit('go');
    const later = () => emit('later', never.value);
    return { never, goButton, go, later };
  },
};
