//! 일반 fit 실패 뒤의 기존 넘침 허용 판정. 상태 변경과 높이 반영은 하지 않는다.

use super::super::{
    line_seg_visible_bounds_px, paragraph_forces_page_boundary_after,
    stored_vpos_overflow_defers_paragraph, stored_zero_vpos_after_near_full_line,
};
use super::metrics::FormattedParagraph;
use crate::model::{
    control::Control,
    paragraph::{ColumnBreakType, LineSeg, Paragraph},
};
use crate::renderer::hwpunit_to_px;

/// 두 판정 사이 상태 변경이 없을 때만 공유하는 값 관측. 각주 차감 가용 높이는 담지 않는다.
pub(in crate::renderer::typeset) struct OverflowPage {
    pub col_count: u16,
    pub current_height: f64,
    pub has_items: bool,
    pub body_height: f64,
    pub body_area_height: f64,
    pub hwp3_layout: bool,
    pub stored_layout_valid: bool,
    pub current_page_vpos_base: Option<i32>,
}

pub(in crate::renderer::typeset) fn atomic_overflow_fits(
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    para_idx: usize,
    page: &OverflowPage,
    available: f64,
    stored_vpos_rewind_overflow_break: bool,
    dpi: f64,
) -> bool {
    // [Task #409 v3] atomic TAC top-fit:
    // 단일 라인 + TAC Picture/Shape (분할 불가능) 항목은 시작점이 본문 안이면
    // 현재 페이지에 배치하고 하단 일부는 하단 여백 (15mm) 으로 흘림 허용.
    // HWP 시멘틱 — atomic 항목은 strict bottom-fit 대신 top-fit 으로 판정.
    // (대상 샘플 23페이지 차트 pi=208: lh=316px, 시작 y=721.4 < 1028(본문 끝),
    //  끝 y=1037.4 가 9.4px 초과하지만 하단 여백 56.7px 안이므로 HWP 가 23페이지 배치.)
    // [Task #1027 Stage E2] atomic top-fit 스필은 진짜 인라인 atomic 개체(차트/그림 등,
    // #409)에만 적용한다. 위아래(TopAndBottom) 글상자(Shape)는 한컴이 본문 항목처럼
    // 다음 페이지로 넘기므로(예: AI 184p box pi=142 → 10쪽) 스필 대상에서 제외 —
    // 그렇지 않으면 하드코딩 60px 허용폭으로 페이지 하단에 잘못 스필되어 overflow.
    let is_atomic_tac_singleton = fmt.line_heights.len() == 1
        && para.controls.iter().any(|c| match c {
            Control::Picture(p) => p.common.treat_as_char,
            Control::Shape(s) => {
                s.common().treat_as_char
                    && !matches!(
                        s.common().text_wrap,
                        crate::model::shape::TextWrap::TopAndBottom
                    )
            }
            _ => false,
        });
    let stored_next_page_atomic = page.col_count == 1
        && stored_zero_vpos_after_near_full_line(
            paragraphs,
            para_idx,
            crate::renderer::px_to_hwpunit(page.body_height, dpi),
        );
    // [hwpx-cowork] 저장 줄이 없어 우리가 줄을 합성한 문단(편집기·AI 가 넣은 그림)은 한/글이 열 때 직접 조판한다 —
    // 글자처럼 취급한 그림 줄도 줄 높이(그림+바깥 여백+캡션, 뒤 줄간격 제외)가 본문 끝을 1HU 라도 넘으면 다음 쪽으로
    // 넘긴다(testdata/매크로테스트용: 42506+23393=65899 > 본문 65762 → [그림 1] 은 2쪽). 아래 60px 넘침 허용은
    // 한/글이 저장한 줄(vpos)이 그렇게 놓은 문서의 증거라 저장 줄에만 쓴다.
    // 경계는 **미만**이다 — 줄 끝이 본문 끝과 꼭 같으면 한/글도 다음 쪽으로 넘긴다(probe_objects `tac-fit-1` 은 그 쪽,
    // `tac-fit+0` 은 다음 쪽). 0.5HU 안쪽이어야 들어간다고 본다.
    let synthesized_lines = !para.line_segs.is_empty()
        && para
            .line_segs
            .iter()
            .all(super::super::is_synthetic_line_seg);
    if is_atomic_tac_singleton && synthesized_lines {
        let safety = super::fit::layout_drift_safety_px(paragraphs);
        // [hwpx-cowork] 2026-11-26 R5C: 줄이 쪽에 드는가 한 판단(`fit_boundary::body_fits_below` — HU 엄격). `available` 은
        // 호출자가 1HU 자리(`layout_drift_safety_px`)를 뺀 값이라 되돌려 진짜 한계와 견준다.
        return super::super::fit_boundary::body_fits_below(
            page.current_height + fmt.height_for_fit,
            available + safety,
            dpi,
        );
    }
    // 저장 vpos 가 이 문단에서 되감기고 통째로는 안 들어가면(#5755) 한글은 이 문단을
    // 다음 쪽 첫머리에 둔 것이다 — top-fit 스필은 저장 사다리가 쪽을 끊지 않은 자리의
    // 규칙이다. 1480000-201900698 pi=88(그림 370px, 저장 vpos 44640 → 300): 남은
    // 334px 에 27px 넘친 채 19쪽에 남아 984.7px 로 본문을 넘쳤고, 한/글 PDF 는 20쪽
    // 첫머리에 둔다.
    // [hwpx-cowork] 2026-12-09(lane M: 한/글은 저장 줄과 무관하게 이 줄도 엄격히 잰다(단 하나 채우기 —
    //
    // 60px 넘침 허용은 엔진 높이가 한/글보다 조금 큰(글꼴·누적 차이) 문서에서 저장 줄이 증언하는 '한/글이 이 쪽에 둠'을 지키는
    // 여유일 뿐이므로, 저장 줄 자체의 기하(이 쪽 기준 vpos + 줄 높이)가 본문 안에 들 때만 쓴다. 저장 줄 기하로도 넘치면
    // 한/글은 다음 쪽으로 보냈을 것이다(낡은·다른 프로그램의 저장 줄) — 엄격 판정으로 둔다.
    let stored_geometry_fits = page.current_page_vpos_base.map_or(true, |base| {
        para.line_segs
            .iter()
            .find(|seg| !super::super::is_synthetic_line_seg(seg))
            .map_or(true, |seg| {
                let body_hu = crate::renderer::px_to_hwpunit(page.body_height, dpi);
                seg.vertical_pos
                    .saturating_sub(base)
                    .saturating_add(seg.line_height)
                    <= body_hu
            })
    });
    if is_atomic_tac_singleton
        && !stored_next_page_atomic
        && !stored_vpos_rewind_overflow_break
        && stored_geometry_fits
        && page.current_height < available
        && page.has_items
    {
        // 추가 가드: 본문 + 하단 여백 안에 들어가야 함 (footer 침범 금지)
        let bottom_margin_px = hwpunit_to_px(
            page.body_area_height as i32, // body_area.height 는 이미 px
            dpi,
        );
        // 보수적 tolerance: 1mm (약 3.78px) 이상 ~ 하단 여백 끝까지 허용
        // body_area.height 가 px 이므로 직접 비교 — base_available_height 와의
        // 차이는 footnote_area 만 (본 케이스 0). bottom_margin 은 PageDef 에서
        // 가져와야 하나 직접 접근 어려우므로 1mm 이상 ~ 60px 정도까지 허용.
        let _ = bottom_margin_px; // (위 변수는 향후 정밀화용 — 현재 사용 안 함)
        let overflow = page.current_height + fmt.height_for_fit - available;
        // 60px 이내 초과 (대략 하단 여백 1.6cm 까지 허용; HWP 표준 15mm 여백 안)
        if overflow <= 60.0 {
            return true;
        }
    }

    false
}

/// 꼬리 넘침 통째 배치의 허용 여부와 그 문턱.
pub(in crate::renderer::typeset) struct TailOverflowAllowance {
    pub allowed: bool,
    /// `true` 면 초과량이 **0 이하**(줄이 온전히 들어감)여야 한다. `false` 면 종전의
    /// "한 줄 미만" 문턱을 쓴다.
    pub requires_whole_line: bool,
}

pub(in crate::renderer::typeset) fn tail_overflow_candidate(
    para: &Paragraph,
    fmt: &FormattedParagraph,
    paragraphs: &[Paragraph],
    para_idx: usize,
    page: &OverflowPage,
    forced_page_break_line: Option<usize>,
    dpi: f64,
) -> TailOverflowAllowance {
    // [Task #1537] 폰트 치환 drift 로 인한 "tail 1줄 spill 후 강제 쪽나누기 고아 페이지" 차단.
    //
    // 증상: 본문 문단 N 이 페이지 하단을 ~한 줄 미만으로 미세 초과(폰트 치환으로 부피가
    // 한컴 대비 커짐)하여 마지막 줄만 새 페이지로 split → 그 직후 문단 N+1 이 명시적
    // 쪽나누기(column_type==Page/Section)를 가지면 또 새 페이지를 강제 → spill 한 1줄이
    // 거의 빈 페이지에 고립된다(2025 행정업무운영 편람: 0-idx page 11/13/17, 본문 1줄+빈공간).
    //
    // 한컴은 폰트 drift 가 없어 문단 N 전체를 현재 페이지에 담고 N+1 의 쪽나누기로 깔끔히
    // 다음 페이지를 시작한다. 우리도 "초과량이 한 줄 미만(=drift)이고 다음 문단이 어차피
    // 쪽나누기로 페이지를 끝낸다"는 두 조건이 모두 맞을 때만 문단 N 을 통째로 현재 페이지에
    // 배치(하단 여백으로 소량 bleed 허용)해 고아 페이지를 제거한다. 일반 본문 흐름(다음
    // 문단이 쪽나누기가 아님)이나 초과량이 한 줄 이상(진짜 split 필요)인 경우는 불변.

    // 다음 문단이 쪽/구역 나누기인가? 사이에 빈 문단(텍스트·컨트롤 없음)이 끼어 있으면
    // 건너뛴다 — 빈 문단은 높이를 거의 차지하지 않고 hide_empty_line 로 흡수되므로,
    // "tail spill → 빈 문단 → 강제 쪽나누기" 패턴에서도 spill 한 줄이 동일하게 고립된다.
    // 단, 텍스트/컨트롤이 있는 일반 문단을 만나면 즉시 중단(false) — 그 문단이
    // 현재 페이지를 마저 채우므로 고아 페이지가 생기지 않는다.
    let next_para_forces_break = {
        let mut idx = para_idx + 1;
        let mut prior_para = para;
        let mut forced = false;
        while let Some(next_para) = paragraphs.get(idx) {
            if paragraph_forces_page_boundary_after(
                prior_para,
                next_para,
                page.col_count,
                page.hwp3_layout,
            ) {
                forced = true;
                break;
            }
            let is_empty = next_para.text.trim().is_empty() && next_para.controls.is_empty();
            if !is_empty {
                break;
            }
            prior_para = next_para;
            idx += 1;
        }
        forced
    };
    // [#6854] 같은 걸음을 **문서가 스스로 선언한 쪽나누기**로만 다시 판정한다.
    // `paragraph_forces_page_boundary_after` 는 저장 사다리에서 **추론한** 경계도
    // 참으로 보는데, 그 추론이 맞아도 흐름이 실제로 거기서 끊기지는 않는 문서가
    // 있다 — 그런 곳에서 아래 완화를 걸면 고아 쪽은 그대로 두고 넘침만 하나 는다
    // (코퍼스 실측 7건). 선언된 `column_type` 은 그런 어긋남이 없다.
    let next_para_declares_page_break = {
        let mut idx = para_idx + 1;
        let mut declared = false;
        while let Some(next_para) = paragraphs.get(idx) {
            if matches!(
                next_para.column_type,
                ColumnBreakType::Page | ColumnBreakType::Section
            ) {
                declared = true;
                break;
            }
            let is_empty = next_para.text.trim().is_empty() && next_para.controls.is_empty();
            if !is_empty {
                break;
            }
            idx += 1;
        }
        declared
    };
    // [#7288] 다음 문단의 **저장 vpos 가 본문 높이를 넘으면** 그 문단은 이 쪽에 있을 수
    // 없다고 **문서가 적은** 것이다 — `#6132` 가 쓰는 바로 그 사실이고, 사다리 패턴에서
    // 추론한 경계가 아니다. 위 경고("추론 경계까지 받으면 쪽 이득 없이 넘침만 는다")는
    // 추론에 대한 것이라 여기에는 해당하지 않는다.
    //
    // 156482639: 표 조각 뒤 빈 문단 `pi=101` 이 잔여를 조금 넘치는데, 다음 `pi=102`
    // ('참고3' 표)의 저장 vpos 73760 = 983.5px 가 본문 977.8px 를 넘어 어차피 새 쪽에서
    // 시작한다. 그때 `pi=101` 을 밀면 그 쪽에는 아무것도 안 들어와 **쪽번호만 남은 빈
    // 쪽**이 된다 — `#6854` 와 같은 고아 쪽이다.
    let next_para_stored_vpos_exceeds_body = paragraphs.get(para_idx + 1).is_some_and(|next| {
        stored_vpos_overflow_defers_paragraph(
            next,
            paragraphs.get(para_idx + 2),
            page.body_height,
            dpi,
        )
    });
    // 본문 높이를 바꾸지 않는 컨트롤(각주/미주)만 허용 — 표/그림/글상자가 있으면
    // 줄 단위 split/배치 규칙이 달라지므로 제외.
    let only_note_controls = para
        .controls
        .iter()
        .all(|c| matches!(c, Control::Footnote(_) | Control::Endnote(_)));
    // [Task #1537] 원래 대상 — 폰트 치환 drift 로 꼬리 한 줄이 흘러넘치는 **글자 있는**
    // 여러 줄 문단.
    // 저장 상자 자체가 본문을 넘으면 대체 글꼴 때문에 커진 꼬리가 아니다.
    // 통째 수용으로 원래 다음 쪽에 속한 줄을 여백에 남기지 않고 줄 분할로 넘긴다.
    // 편집 후 캐시와 합성 줄은 독립적인 저장 소속 근거로 사용하지 않는다.
    let stored_tail_outside_body = page.stored_layout_valid
        && !para.stored_text_partition_dirty
        && !para.cell_format_vpos_dirty
        && para
            .line_segs
            .iter()
            .all(|line| line.tag & LineSeg::TAG_IMPLEMENTATION_PROPERTY == 0)
        && page.current_page_vpos_base.is_some_and(|base| {
            para.line_segs
                .last()
                .and_then(|line| line_seg_visible_bounds_px(line, base, dpi))
                .is_some_and(|(_, bottom)| bottom > page.body_height)
        });
    // [hwpx-cowork] 저장 줄이 하나도 없는 문단(생성 문서 — rhwp 가 줄을 구성)에는 "한컴보다 커진 글꼴" 근거가 없다.
    // 줄 높이·폭을 한/글과 같은 글꼴 폭 표로 재므로 한 줄 미만 넘침도 실제 넘침이고, 한/글은 그 꼬리 줄을 다음 쪽에 둔다
    // — 다음 문단이 쪽 나누기여도 한 줄짜리 쪽을 만든다(2026-11-16 한/글 2022 COM: 표준서식 생성 보고서 본문 245번 문단,
    // 7줄 중 마지막 줄이 6.7px 넘쳐 한/글은 37쪽에 그 한 줄만 두고 다음 쪽 나누기 문단을 38쪽에 놓았다. 엔진은 이 갈래로
    // 통째 수용해 본문 아래에 그렸고 뒤 쪽이 모두 하나씩 당겨졌다). 저장 줄 문단은 종전 #1537 그대로다.
    let font_drift_tail = !para.text.trim().is_empty()
        && fmt.line_heights.len() >= 2
        && !stored_tail_outside_body
        && !crate::renderer::para_has_no_stored_line_segs(para);
    if std::env::var("RHWP_DIAG_6031").is_ok() {
        eprintln!(
            "DIAG_TAIL pi={para_idx} stored_valid={} base={:?} text_dirty={} cell_dirty={} stored_outside={stored_tail_outside_body} font_drift={font_drift_tail}",
            page.stored_layout_valid,
            page.current_page_vpos_base,
            para.stored_text_partition_dirty,
            para.cell_format_vpos_dirty,
        );
    }
    // [#6854] 같은 고아 쪽이 **잉크 없는 빈 문단**으로도 생긴다. 78494 `pi=86` 은
    // 글자가 없는 한 줄짜리 문단인데 8쪽을 **2.3px** 넘겨(953.6+20.0 vs 971.3) 혼자
    // 9쪽을 열고, 바로 다음 `pi=87` 이 명시적 쪽나누기라 그 쪽에 더는 아무것도
    // 안 들어온다 — 꼬리말 `- 9 -` 만 있는 빈 쪽이 되고 이후 전 쪽이 +1 밀린다.
    //
    // 빈 문단은 하단 여백으로 흘려도 **그려지는 것이 없다** — 넘침이 잉크가 되지
    // 않으므로 `#1537` 이 걱정하던 bleed 가 성립하지 않는다. 초과 상한은 그대로
    // "한 줄 미만"을 쓴다(새 문턱을 만들지 않는다).
    //
    // ⚠ 여기서는 **선언된** 쪽나누기만 인정한다 — 사다리에서 추론한 경계까지 받으면
    // 쪽 이득 없이 넘침만 는다.
    //
    // [#7429] 쪽 나누기 **선언만으로는** 한 줄 미만 넘침을 흡수하지 않는다. 한/글 2024 합성
    // 실험(`samples/issue7429/inkless_tail_synthetic`: 한 줄 문단 39개 + 빈 문단 + 쪽 나누기,
    // 첫 문단 글자 크기만 바꿔 넘침량을 100 HWPUNIT 씩 조절)에서 한/글은 빈 문단의 줄 높이가
    // 본문 안에 **온전히** 들어갈 때만(넘침 −0.4 HWPUNIT) 그 쪽에 두고, +100 HWPUNIT(1.3px)만
    // 넘쳐도 다음 쪽으로 넘겨 쪽번호만 남은 빈 쪽을 만든다. 80168 152쪽도 같다(넘침 +7.9px →
    // 한/글 빈 쪽 153).
    //
    // 그러므로 **후보에서 빼는 것이 아니라 문턱을 조인다**(`requires_whole_line`). 빼 버리면
    // 이 갈래가 하던 다른 일까지 사라진다 — 빈 문단은 넘쳐도 잉크가 없으므로 drift 안전마진
    // (`LAYOUT_DRIFT_SAFETY_PX`)이 걸릴 자리가 아닌데, 후보가 아니면 그 마진 때문에 **줄이
    // 온전히 들어가는** 빈 꼬리까지 다음 쪽으로 밀린다(위 fixture B1·B2: 잔여 14.67·13.36 에
    // 잉크 높이 13.33 → 한/글은 같은 쪽).
    // 후보 집합은 `#7429` **이전과 같다** — 바깥 관문을 넓히면 다음 문단이 쪽나누기가 아닌
    // 꼬리까지 들어와 근거(fixture 형상: 빈 문단 바로 뒤 **선언된** 쪽 나누기) 밖으로 나간다.
    let inkless_tail = para.text.trim().is_empty()
        && fmt.line_heights.len() == 1
        && (next_para_declares_page_break || next_para_stored_vpos_exceeds_body);
    // 문서가 다음 문단의 저장 vpos 로 그 쪽 끝을 적어 둔 경우(#7288)만 종전의 "한 줄 미만"
    // 흡수를 남긴다. 그 밖의 잉크 없는 꼬리는 줄이 온전히 들어가야 한다.
    let requires_whole_line = inkless_tail && !next_para_stored_vpos_exceeds_body;
    // ⚠ 새 사실은 **잉크 없는 갈래만** 연다. 바깥 관문까지 넓히면 글자 있는
    // `font_drift_tail` 도 함께 열려 다른 문서의 쪽 귀속이 바뀐다 — 실측으로
    // `issue_1749`·`issue_2470` 핀과 본문 넘침 래칫 3구획이 깨졌다.
    let allowed = page.col_count == 1
        && forced_page_break_line.is_none()
        && (next_para_forces_break || inkless_tail)
        && only_note_controls
        && page.has_items
        && (font_drift_tail || inkless_tail);
    TailOverflowAllowance {
        allowed,
        requires_whole_line: allowed && requires_whole_line,
    }
}
