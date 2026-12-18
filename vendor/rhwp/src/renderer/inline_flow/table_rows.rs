//! 저장 줄이 없는 TAC 표의 물리 줄 계획 지원 범위.

use crate::model::{control::Control, paragraph::Paragraph};

/// 현재 단에 전체 계획이 들어가지 않으면 기존 행 분할 소유자가 처리한다.
pub(crate) fn standalone_table_fragment_owner(para: &Paragraph) -> bool {
    match standalone_table_fragment_owner_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn standalone_table_fragment_owner_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<bool, S::Error> {
    let flow_objects = para
        .controls
        .iter()
        .filter(|c| matches!(c, Control::Table(_)))
        .count();
    let has_text =
        super::super::composer::expand_pua_display_text_with_storage(&para.text, storage)?
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace());
    Ok(flow_objects == 1
        && !has_text
        && para.controls.iter().any(|control| {
            matches!(control, Control::Table(table)
                if table.common.treat_as_char
                && table.row_count > 1
                && table.layout_page_break() == crate::model::table::TablePageBreak::RowBreak)
        }))
}

/// Reflowed TAC rows also own the text preceding, separating and following
/// their objects. Stored rows and controls with other owners retain that path.
pub(crate) fn supports_table_text_rows(para: &Paragraph) -> bool {
    match supports_table_text_rows_with_storage(para, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn supports_table_text_rows_with_storage<S: crate::storage::Storage>(
    para: &Paragraph,
    storage: &S,
) -> Result<bool, S::Error> {
    // [hwpx-cowork] 글자처럼 취급 표가 없는 문단은 아래 판정이 늘 거짓이다(마지막 식의 `any(… treat_as_char)`).
    // 조판은 모든 문단에 이 판정을 묻는데, 그때마다 문단 글 전체를 PUA 표시 글로 펼쳐 훑었다(글 문서의 쪽 나눔
    // 4.5ms 중 1ms). 결과가 같으므로 먼저 돌려준다. 한정된 Storage(PDF 들여오기)는 할당 셈을 그대로 둔다.
    if S::UNBOUNDED
        && !para
            .controls
            .iter()
            .any(|c| matches!(c, Control::Table(t) if t.common.treat_as_char))
    {
        return Ok(false);
    }
    // 현재 단에 들어가는 전체 물리 줄은 같은 계획으로 측정·배치한다.
    // 분할이 필요하면 호출자가 기존 행 분할 소유자에게 반환한다.
    // 이미 구성한 합성 개체 줄의 소유는 유지한다.
    let flow_objects = para
        .controls
        .iter()
        .filter(|control| matches!(control, Control::Table(_)))
        .count();
    let has_text =
        super::super::composer::expand_pua_display_text_with_storage(&para.text, storage)?
            .chars()
            .any(|ch| ch > '\u{001F}' && ch != '\u{FFFC}' && !ch.is_whitespace());
    // [#8507] 텍스트 스트림이 빈 host 는 줄 재조판이 개체 줄을 한 번 정한다. 필드 시작 뒤로
    // 넘긴 표는 빈 필드 줄 + 표 줄의 두 줄이 되며, 그 줄 구성도 이 계획이 다시 나누지 않는다.
    // 작성 개행·공백만 있는 문단은 여러 줄이어도 기존처럼 이 계획이 줄을 소유한다.
    let single_composed_row = para.line_segs.len() == 1
        && para.line_segs[0].tag & crate::model::paragraph::LineSeg::TAG_IMPLEMENTATION_PROPERTY
            != 0
        && para.controls.iter().enumerate().any(|(control, _)| {
            super::super::composer::owned_rowbreak_tac_height(para, control).is_some()
        });
    let has_composed_object_row = flow_objects == 1
        && !has_text
        && (single_composed_row || super::super::para_has_composed_object_rows(para));
    // 본문 축만 새로 만든 경우 텍스트가 없는 문단의 저장 줄은 여전히
    // 유효한 개체 높이를 소유한다. 줄 하나가 단일 TAC 표의 외곽 상자를
    // 정확히 담을 때만 재구성된 축에서 같은 물리 줄 계획을 사용한다.
    let rebased_single_table_row = para.rebased_single_table_row();
    // 저장 글줄이 남아 있어도 문자 분할이 무효화됐으면 원래 줄 소속을
    // 재사용할 수 없다. 표와 텍스트를 같은 물리 줄 계획에서 다시 구성한다.
    Ok((super::super::para_has_no_stored_line_segs(para)
        || para.stored_text_partition_is_dirty()
        || rebased_single_table_row)
        && !has_composed_object_row
        && !para.text.contains('\t')
        && para
            .controls
            .iter()
            .any(|c| matches!(c, Control::Table(t) if t.common.treat_as_char))
        && para.controls.iter().all(|c| match c {
            Control::Table(t) => {
                // Captions and cell notes have their own placement/reservation owner.
                // [hwpx-cowork] 2026-11-25 글자처럼 표의 캡션은 이 계획이 표의 차지 상자로 함께 소유한다
                // (`tac_table_caption_in_row` — 줄 폭·높이, 그리기는 `layout_table` 이 캡션째 그린다).
                (t.caption.is_none() || tac_table_caption_in_row(t))
                    && !t.cells.iter().any(|cell| {
                        cell.paragraphs.iter().any(|p| {
                            p.controls
                                .iter()
                                .any(|c| matches!(c, Control::Footnote(_) | Control::Table(_)))
                        })
                    })
                    && (t.common.treat_as_char
                        || (matches!(
                            t.common.text_wrap,
                            crate::model::shape::TextWrap::InFrontOfText
                                | crate::model::shape::TextWrap::BehindText
                        ) && matches!(
                            t.common.vert_rel_to,
                            crate::model::shape::VertRelTo::Para
                        ) && matches!(
                            t.common.layout_vert_align(),
                            crate::model::shape::VertAlign::Top
                                | crate::model::shape::VertAlign::Inside
                        ) && matches!(
                            t.common.horz_rel_to,
                            crate::model::shape::HorzRelTo::Column
                                | crate::model::shape::HorzRelTo::Para
                        )))
            }
            // 머리말·꼬리말은 본문 밖 프레임이 소유한다. 이 정의가 같은
            // 문단에 있어도 저장 줄 없는 본문의 표·글줄 재조판을 막지 않는다.
            Control::Header(_) | Control::Footer(_) => true,
            c => super::super::composer::control_is_width_neutral_marker(c),
        }))
}

/// [hwpx-cowork] 2026-11-25 글자처럼 취급 표의 캡션(위·아래·왼·오른)을 공통 물리 줄 계획이 표와 함께 소유하는가.
///
/// 한/글 2022(12.0.0.3146) 실측 — 시험지 `scripts/layout-probe-sets/capside.mjs`, 기준
/// `tests/fixtures/layout/probe_objects_capside_hangul.json`: 글자처럼 표(24000×6000) + 캡션 + 같은 문단의 글에서
/// 표는 개체 '차지 상자'( — 옆 캡션은 폭에 캡션 폭 + 간격, 위·아래 캡션은 높이에 간격 + 캡션 줄)로 줄을 차지한다.
/// 오른 캡션: 뒤 글이 캡션 상자 뒤(표 x + 444.7px)에서 시작하고 남은 폭(42520 − 33353HU)을 넘는 글은 다음 줄로,
/// 가운데 정렬은 그 줄 전체(앞 글 + 차지 상자 + 뒤 글)를 가운데에 둔다. 왼 캡션: 캡션 상자가 줄 앞, 표·뒤 글이 그 뒤.
/// 아래·위 캡션: 줄 높이 7850(= 6000 + 850 + 캡션 1000), 뒤 글은 표 끝 뒤. 표보다 높은 옆 캡션은 줄 높이를 늘리지 않는다.
/// 종전에는 캡션 있는 표를 이 계획에서 빼 합성 줄(표 폭을 세지 않은 줄 나눔)과 표 따로 그리기 경로로 보내,
/// 뒤 글이 표 끝(캡션 위)에서 시작해 줄을 나누지 않고 쪽 밖까지 이어졌다(사용자 보고 문서 5쪽).
/// 캡션 문단의 개체는 번호(자동 번호)·폭 없는 표지만 받는다 — 다른 개체가 든 캡션은 기존 캡션 소유자에 남긴다.
fn tac_table_caption_in_row(table: &crate::model::table::Table) -> bool {
    table.common.treat_as_char
        && table.caption.as_ref().is_some_and(|caption| {
            caption.paragraphs.iter().all(|paragraph| {
                paragraph.controls.iter().all(|control| {
                    matches!(control, Control::AutoNumber(_))
                        || super::super::composer::control_is_width_neutral_marker(control)
                })
            })
        })
}

/// 절대 쪽·종이 기준 어울림 표의 앵커와 TAC 개체도 원본 control 순서의
/// 같은 글줄 구성에 참여한다. 저장 줄 하나라는 이유로 너비 부족이나
/// 작성 개행을 무시하지 않는다. 캡션·중첩 표·각주는 기존 분할 소유자에게 남긴다.
pub(crate) fn supports_page_square_table_rows(para: &Paragraph) -> bool {
    use crate::model::shape::{TextWrap, VertRelTo};
    let page_square = |table: &crate::model::table::Table| {
        !table.common.treat_as_char
            && table.common.text_wrap == TextWrap::Square
            && matches!(table.common.vert_rel_to, VertRelTo::Page | VertRelTo::Paper)
    };
    // [hwpx-cowork] 2026-12-08 rel-square r1: 글자처럼 표가 없는 글 host 도 받는다 — 쪽·종이 기준 개체는 차수 0(차수별 개체 놓기)이라 앵커 줄을
    // 짓기 전에 쪽 배치 목록에 놓이고, host 자기 줄도 그 차지 상자(occupied_box, 바깥 여백 포함)로 깎인다(기록과 줄 상자 겹침). 한/글 2022 실측
    // fl_rel a-page-left-v0(쪽 기준 어울림 15000×4000·여백 283·vOff 0): host 줄 0·1980·3960 = x15566 w26954, 5940 전폭, 원본·재저장 같음.
    // 종전에는 글자처럼 표가 함께 든 문단만 받아, 저장 줄 없는 host 는 세로 자리를 보지 않는 옛 띠(`no_lineseg_square_table_host_band`)로
    // 줄을 깎았다(x15285 w27240 — 표가 쪽 아래 47000 에 있어도). 나뉘어야 하는 표는 계획이 사양해 종전 나눔 길이 맡는다.
    !para.text.contains('\t')
        && para
            .controls
            .iter()
            .any(|c| matches!(c, Control::Table(t) if page_square(t)))
        && para.controls.iter().all(|c| match c {
            Control::Table(t) => {
                (t.common.treat_as_char || page_square(t))
                    && t.caption.is_none()
                    && !t.cells.iter().any(|cell| {
                        cell.paragraphs.iter().any(|p| {
                            p.controls
                                .iter()
                                .any(|c| matches!(c, Control::Footnote(_) | Control::Table(_)))
                        })
                    })
            }
            c => super::super::composer::control_is_width_neutral_marker(c),
        })
}

#[cfg(test)]
mod tac_caption_row_tests {
    //! [hwpx-cowork] 2026-11-25 캡션 있는 글자처럼 표 + 글 문단도 공통 물리 줄 계획이 소유한다(probe_objects_capside).
    use super::{supports_table_text_rows, tac_table_caption_in_row};
    use crate::model::control::{AutoNumber, Control};
    use crate::model::paragraph::Paragraph;
    use crate::model::shape::{Caption, CaptionDirection, CommonObjAttr};
    use crate::model::table::Table;

    fn table(tac: bool, caption: Option<Caption>) -> Table {
        Table {
            common: CommonObjAttr {
                treat_as_char: tac,
                ..Default::default()
            },
            caption,
            ..Default::default()
        }
    }

    fn caption(direction: CaptionDirection, controls: Vec<Control>) -> Caption {
        Caption {
            direction,
            paragraphs: vec![Paragraph {
                text: "[표] 캡션".to_string(),
                controls,
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    #[test]
    fn numbered_caption_of_a_tac_table_rides_in_the_row() {
        for direction in [
            CaptionDirection::Left,
            CaptionDirection::Right,
            CaptionDirection::Top,
            CaptionDirection::Bottom,
        ] {
            let numbered = caption(direction, vec![Control::AutoNumber(AutoNumber::default())]);
            assert!(tac_table_caption_in_row(&table(true, Some(numbered))));
        }
    }

    #[test]
    fn other_caption_owners_are_kept() {
        // 개체가 든 캡션, 글자처럼 아닌 표는 기존 캡션 소유자에 남는다.
        let nested = caption(CaptionDirection::Right, vec![Control::Table(Box::new(Table::default()))]);
        assert!(!tac_table_caption_in_row(&table(true, Some(nested))));
        let plain = caption(CaptionDirection::Right, Vec::new());
        assert!(!tac_table_caption_in_row(&table(false, Some(plain))));
    }

    #[test]
    fn unstored_host_with_captioned_tac_table_and_text_is_supported() {
        let para = Paragraph {
            text: "주1: 뒤 글".to_string(),
            controls: vec![Control::Table(Box::new(table(
                true,
                Some(caption(CaptionDirection::Right, Vec::new())),
            )))],
            ..Default::default()
        };
        assert!(supports_table_text_rows(&para));
    }
}
