//! [hwpx-cowork] 2026-12-26 표가 앉는 자리를 바꾸는 손질(끌어 옮기기·글자처럼 바꾸기)과, 넘어온 조각 아래에 선 개체(6~11단계, 비트 4863). 기대값은 한/글 2022 기록이다 — 시험지는 `review/s11/qY-51-edit` 의 `w4_big`,
//! `qY-51-open` 의 `z1_layer`·`z2_offunder` 를 한/글이 다시 저장한 파일에서 사례 하나씩만 남긴 것이다.
use super::mixed::{drawn, NEAR};
use super::*;

fn opened(bytes: &[u8]) -> DocumentCore {
    let mut core = DocumentCore::from_bytes(bytes).unwrap();
    core.paginate_if_needed();
    core
}
fn free_sheet(name: &str) -> DocumentCore {
    opened(&std::fs::read(format!("{}/tests/fixtures/free_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap())
}
fn near(got: i32, want: i32) -> bool {
    (got - want).abs() <= NEAR
}
/// 문단마다 첫 줄의 (쪽, 본문 위끝에서의 HU).
fn assert_tops(core: &DocumentCore, page: i32, tops: &[(usize, i32)]) {
    let made = drawn(core);
    for &(para, top) in tops {
        let got = made.lines[&para][0];
        assert!(got[0] == page && near(got[1], top), "문단 {para}: 한/글 {page}쪽 {top} · 엔진 {got:?}");
    }
}

/// 떠 있는 표를 글자처럼 표가 든 문단으로 끌면 그 문단의 글자 수도 부호 하나(여덟 자리)만큼 는다. 떠난 문단에서만 빼면 두 부호가 모두 자리 0 으로 읽혀 줄 고리가 나아가지 못했다 — 빈 줄이 거듭 서고, 저장본을 다시 열면 표가
/// 다음 쪽으로 갔다. 되돌리기도 같다.
#[test]
fn a_table_dragged_into_the_paragraph_of_an_inline_table_takes_its_own_place() {
    let units = |core: &DocumentCore, para: usize| {
        let host = &core.document.sections[0].paragraphs[para];
        assert!(host.text.is_empty(), "이 시험의 전제: 글 없는 문단");
        (host.char_count as usize, host.controls.len() * 8 + 1)
    };
    let mut core = sample("hwpx-01.hwpx");
    core.paginate_if_needed();
    let moved: serde_json::Value = serde_json::from_str(&core.move_table_offset_native(0, 52, 0, 1_000, 9_000).unwrap()).unwrap();
    let at = |key: &str| moved[key].as_u64().unwrap() as usize;
    let (para, control) = (at("ppi"), at("ci"));
    assert_eq!((para, control), (56, 1), "이 시험의 전제: 글자처럼 표가 든 문단에 놓였다");
    for para in [52, para] {
        let (got, want) = units(&core, para);
        assert_eq!(got, want, "문단 {para}");
    }
    core.paginate_if_needed();
    let (live, saved) = (drawn(&core), drawn(&opened(&core.export_hwpx_native().unwrap())));
    assert_eq!(live.lines[&para].len(), 2, "표의 줄과 문단 끝의 줄");
    for made in [&live, &saved] {
        assert!(made.tables[&para].iter().zip(&live.tables[&para]).all(|(a, b)| a[0] == b[0] && near(a[2], b[2])), "{:?}", made.tables[&para]);
        assert!(made.lines[&para].len() == 2 && made.lines[&para].iter().zip(&live.lines[&para]).all(|(a, b)| a[0] == b[0] && near(a[1], b[1])), "{:?}", made.lines[&para]);
    }
    let from = |key: &str| moved[key].as_i64().unwrap() as i32;
    core.restore_table_anchor_native(0, para, control, at("fromPpi"), at("fromPos"), from("fromHorz"), from("fromVert")).unwrap();
    for para in [52, para] {
        let (got, want) = units(&core, para);
        assert_eq!(got, want, "되돌린 뒤 문단 {para}");
    }
    reset_tallies();
}

/// 쪽을 넘어 나뉘던 표를 글자처럼 바꾸면 표 높이도 줄 높이도 온 표의 것이다(한/글 2022 에서 같은 손질: 표 28,800 · 줄 28,800 · 간격 880, 뒤 줄 29,680 과 37,600). 앞 조각의 높이(12,201)로 적으면 다시 연 화면에서 둘째 뒤 문단부터
/// 그 차이만큼 내려간다. 도로 띄우면 처음 화면이다.
#[test]
fn a_split_table_made_inline_is_saved_with_the_height_of_the_whole_table() {
    let mut core = free_sheet("split_to_inline");
    let first = trees(&core);
    assert!(first.len() == 3 && drawn(&core).tables[&28].len() == 2, "이 시험의 전제: 나뉜 표");
    core.set_table_properties_native(0, 28, 0, r#"{"treatAsChar":true}"#).unwrap();
    core.paginate_if_needed();
    for made in [&core, &opened(&core.export_hwpx_native().unwrap()), &opened(&core.export_hwp_native().unwrap())] {
        assert_tops(made, 2, &[(29, 29_680), (30, 37_600), (31, 39_580)]);
    }
    let saved = opened(&core.export_hwpx_native().unwrap());
    let host = &saved.document.sections[0].paragraphs[28];
    let Control::Table(table) = &host.controls[0] else { panic!() };
    let line = &host.line_segs[0];
    assert_eq!((table.common.height, line.line_height, line.text_height, line.line_spacing), (28_800, 28_800, 28_800, 880));
    core.set_table_properties_native(0, 28, 0, r#"{"treatAsChar":false}"#).unwrap();
    core.paginate_if_needed();
    assert!(trees(&core) == first, "도로 띄운 화면");
    reset_tallies();
}

/// 본문 제한을 끈 자리차지 표의 넘어온 조각만 있는 쪽은 흐름이 0 이다. 그 아래 문단의 그림은 조각 아래에서 시작하고 뒤 글은 그림 아래다.
#[test]
fn text_after_a_picture_below_a_carried_piece_stands_below_the_picture() {
    let core = free_sheet("carried_picture");
    let picture = drawn(&core).pictures[&24][0];
    assert!(picture[0] == 2 && near(picture[2], 22_966), "{picture:?}");
    assert_tops(&core, 2, &[(25, 31_966), (26, 33_946), (27, 35_926), (28, 37_906)]);
    reset_tallies();
}

/// 같은 자리의 글 앞 표도 제 줄에 기댄다 — 줄은 조각 아래에 섰는데 표만 쪽 맨 위에 그려 조각을 덮었다. 표는 줄 위끝에서 바깥 위 여백(283)만큼 아래다.
#[test]
fn a_table_in_front_of_the_text_leans_on_its_line_below_a_carried_piece() {
    let core = free_sheet("carried_front");
    let front = drawn(&core).tables[&24][0];
    assert!(front[0] == 2 && near(front[2], 22_966 + 283), "{front:?}");
    assert_tops(&core, 2, &[(24, 22_966), (25, 24_946), (26, 26_926)]);
    reset_tallies();
}

/// 미주가 마지막 본문 아래에 드는지 미리 그려 보는 단에도 새 길 표의 조각을 넘긴다 — 빼면 옛 길로 다시 잰 표가 단을 채워 미주만 든 쪽이 하나 더 생겼다. 한/글 2022 는 2쪽이다.
#[test]
fn an_endnote_stays_below_the_last_text_of_a_page_with_new_tables() {
    let bytes = std::fs::read(format!("{}/samples/hwpx/upstream-092/inner-table-01.hwp", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut core = opened(&bytes);
    core.insert_endnote_native(0, 0, 0).unwrap();
    core.paginate_if_needed();
    assert_eq!(core.page_count(), 2);
    reset_tallies();
}
