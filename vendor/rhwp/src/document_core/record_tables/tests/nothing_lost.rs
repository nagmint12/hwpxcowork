//! [hwpx-cowork] 2026-12-26 새 길이 문단째 맡으면 그 문단의 개체와 글은 어느 쪽엔가 반드시 그려진다(비트 191·255·4863). 앞 절반은 한/글 2022 의 자리와 견주고, 뒤는 시험지마다 모델의 개체를 쪽 나무에서 모두 찾는다.
//!
//! 자료는 한/글 2022 가 저장한 시험지에서 사례 하나씩만 남긴 것이다(`review/s11/qY-105-open` 의 `y3_lost`·`y5_c3`·`y7_b`·`w9_tall`, `qY-105-edit` 의 `v1`~`v5`, `qY-105-defer` 의 `Tn4`). `zero_starts` 만 `parted_row` 의 저장 줄을 글 자리 0 셋으로
//! 바꿔 지었다. 기대값은 모두 한/글 2022 의 줄이다 — 손질한 것은 고친 내용을 줄 없이 한/글이 새로 지은 자리.
use super::mixed::{drawn, NEAR};
use super::*;
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::BTreeSet;

fn sheet(name: &str) -> DocumentCore {
    opened(&std::fs::read(format!("{}/tests/fixtures/free_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap())
}
fn opened(bytes: &[u8]) -> DocumentCore {
    let mut core = DocumentCore::from_bytes(bytes).unwrap();
    core.paginate_if_needed();
    core
}
fn near(got: i32, want: i32) -> bool {
    (got - want).abs() <= NEAR
}
/// 문단의 표마다 (쪽, 위끝 HU). 표의 위끝은 글자처럼이면 줄 위끝, 떠 있으면 바깥 위 여백(283)을 더한 자리다.
fn assert_tables(core: &DocumentCore, para: usize, want: &[(i32, i32)], name: &str) {
    let mut got: Vec<(i32, i32)> = drawn(core).tables.get(&para).into_iter().flatten().map(|table| (table[0], table[2])).collect();
    got.sort_unstable();
    assert!(got.len() == want.len() && got.iter().zip(want).all(|(a, b)| a.0 == b.0 && near(a.1, b.1)), "{name} 문단 {para}: 한/글 {want:?} · 엔진 {got:?}");
}
/// 문단 첫 줄의 (쪽, 위끝 HU).
fn assert_line(core: &DocumentCore, para: usize, want: (i32, i32), name: &str) {
    let got = drawn(core).lines[&para][0];
    assert!(got[0] == want.0 && near(got[1], want.1), "{name} 문단 {para}: 한/글 {want:?} · 엔진 {got:?}");
}

/// 글 없는 문단에 떠 있는 표 둘과 글자처럼 표 둘이 들고 끝 줄만 다음 쪽으로 간다. 앞 쪽에 남은 줄을 '표 둘 뒤의 빈 앵커 줄'로 보아 그리지 않아, 그 줄의 표가 어느 쪽에도 없었다. 저장 줄의 글 자리가 모두 0 이면 같은 줄을
/// 되풀이해 쪽이 늘었다(문서에 따라 끝나지 않았다).
#[test]
fn the_row_left_behind_by_a_parted_paragraph_is_drawn() {
    for name in ["parted_row", "zero_starts"] {
        let core = sheet(name);
        assert_eq!(core.page_count(), 2, "{name}");
        assert_tables(&core, 11, &[(0, 22_060), (0, 28_232), (0, 34_112), (1, 0)], name);
        assert_line(&core, 12, (1, 26_080), name);
    }
    reset_tallies();
}

/// 앞 문단의 자리차지 그림이 다음 쪽으로 넘어가 그 쪽을 30,000 까지 채운다. 그 아래에도 안 드는 큰 글자처럼 표의 줄은 또 다음 쪽이다 — 넘어온 그림은 항목 목록에 없어 빈 단으로 보았고, 줄을 종이 밖에 두었다. 같은 문단의 글 앞 표는 줄을
/// 따라가지 않고 그림 아래에 남는다.
#[test]
fn a_row_that_does_not_fit_below_a_carried_picture_goes_on() {
    let core = sheet("after_picture");
    assert_tables(&core, 28, &[(0, 55_720), (2, 0)], "after_picture");
    assert_line(&core, 29, (2, 45_680), "after_picture");
    let core = sheet("front_after_picture");
    assert_tables(&core, 28, &[(1, 30_283), (2, 0)], "front_after_picture");
    assert_line(&core, 29, (2, 45_680), "front_after_picture");
    reset_tallies();
}

/// 넘어온 표 조각만 앞에 있는 문단은 단의 첫 문단이다. 떠 있는 표는 조각 아래에 남고 안 드는 글자처럼 표의 줄만 다음 쪽으로 간다.
#[test]
fn a_float_stays_below_the_carried_piece_when_its_row_goes_on() {
    let core = sheet("below_piece");
    assert_tables(&core, 24, &[(2, 23_252), (3, 0)], "below_piece");
    assert_line(&core, 25, (3, 40_080), "below_piece");
    reset_tallies();
}

/// 글자처럼 표 문단 바로 뒤의 '떠 있는 표 + 큰 글자처럼 표' 문단은 다음 쪽이다. 저장된 줄(새 쪽의 8,966)은 제 표에 밀린 자리인데 문단이 시작한 자리로 읽어, 앞 쪽에서 앞 표 위에 겹쳤다.
#[test]
fn a_row_pushed_by_its_own_float_does_not_pull_the_flow_up() {
    let core = sheet("after_inline");
    assert_tables(&core, 5, &[(1, 7_920)], "after_inline");
    assert_tables(&core, 6, &[(2, 283), (2, 8_966)], "after_inline");
    assert_line(&core, 7, (2, 54_646), "after_inline");
    reset_tallies();
}

/// 두 단 문서에서 다음 단을 기다리는 표는 쪽 나누기보다 먼저 이 쪽의 남은 단에 선다. 쪽부터 열면 둘째 단이 비고 한 쪽이 늘었다.
#[test]
fn a_waiting_table_takes_the_next_column_before_a_page_break() {
    let core = sheet("break_in_columns");
    assert_eq!(core.page_count(), 2);
    assert_tables(&core, 21, &[(0, 283)], "break_in_columns");
    assert!(drawn(&core).tables[&21][0][1] > 21_000, "둘째 단");
    assert_line(&core, 26, (1, 0), "break_in_columns");
    reset_tallies();
}

/// '다음 문단과 함께'인 글자처럼 표 문단은 제 표가 이 쪽에 들어도 다음 문단이 안 들면 다음 쪽이다. 저장된 쪽 원점을 낡은 것으로 보아 앞 쪽 아래에 두었다.
#[test]
fn a_table_paragraph_kept_with_the_next_opens_its_stored_page() {
    let core = sheet("kept_with_next");
    for (para, at) in [(30, (1, 57_420)), (31, (2, 0)), (33, (2, 12_902))] {
        assert_line(&core, para, at, "kept_with_next");
    }
    reset_tallies();
}

/// 앞 문단의 표가 글상자보다 크게 자란 것을 저장해 다시 연다. 두 앵커 줄 사이의 틈은 표가 민 것인데 글상자의 자리로 읽어, 뒤 글이 글상자 위에 놓였다.
#[test]
fn text_after_a_box_below_a_taller_table_stands_below_the_box() {
    let core = sheet("grown_above_box");
    for (para, top) in [(5, 23_882), (6, 25_862)] {
        assert_line(&core, para, (1, top), "grown_above_box");
    }
    reset_tallies();
}

/// 떠 있는 표를 빈 문단으로 끌어 놓고 글자처럼 바꾸면 그 줄은 앞 글에 바로 이어진다. 저장 자리에 남은, 떠난 표가 밀던 몫만큼 빈 줄이 섰다.
#[test]
fn a_table_dragged_to_a_blank_paragraph_and_made_inline_follows_the_text_above() {
    let mut core = sheet("drag_to_blank");
    let moved: serde_json::Value = serde_json::from_str(&core.move_table_offset_native(0, 3, 0, 0, 6_000).unwrap()).unwrap();
    assert_eq!((moved["ppi"].as_u64(), moved["ci"].as_u64()), (Some(6), Some(0)), "이 시험의 전제: 빈 문단에 놓였다");
    core.paginate_if_needed();
    core.set_table_properties_native(0, 6, 0, r#"{"treatAsChar":true}"#).unwrap();
    core.paginate_if_needed();
    for made in [&core, &opened(&core.export_hwpx_native().unwrap())] {
        assert_tables(made, 6, &[(1, 9_900)], "drag_to_blank");
        for (para, top) in [(5, 7_920), (7, 14_380), (8, 16_360)] {
            assert_line(made, para, (1, top), "drag_to_blank");
        }
    }
    reset_tallies();
}

/// 어울림 글상자 옆의 좁은 문단에 든 글자처럼 표에 열을 넣으면 줄이 하나 는다. 글상자 아래로 밀려 있던 떠 있는 표는 260 만 내려가는데, 뒤 문단의 저장 자리는 늘어난 줄만큼(1,980) 옮겨져 있어 그 자리를 따르면 1,720 아래였다.
#[test]
fn text_below_a_float_follows_the_float_when_a_table_beside_a_box_widens() {
    let mut core = sheet("beside_box");
    core.insert_table_column_native(0, 4, 0, 0, true).unwrap();
    core.paginate_if_needed();
    for made in [&core, &opened(&core.export_hwpx_native().unwrap())] {
        assert_line(made, 6, (1, 23_620), "beside_box");
        assert_line(made, 7, (1, 25_600), "beside_box");
    }
    reset_tallies();
}

/// 쪽 나무에 그려진 (문단, 부호). 글상자 안에 든 것은 제 상자의 문단 번호를 갖지 않는다.
fn shown(core: &DocumentCore) -> BTreeSet<(usize, usize)> {
    fn walk(node: &RenderNode, out: &mut BTreeSet<(usize, usize)>) {
        let at = match &node.node_type {
            RenderNodeType::Header | RenderNodeType::Footer => return,
            RenderNodeType::Table(own) => (own.para_index, own.control_index),
            RenderNodeType::Image(own) => (own.para_index, own.control_index),
            RenderNodeType::Rectangle(own) => (own.para_index, own.control_index),
            RenderNodeType::Ellipse(own) => (own.para_index, own.control_index),
            RenderNodeType::Path(own) => (own.para_index, own.control_index),
            RenderNodeType::Line(own) => (own.para_index, own.control_index),
            RenderNodeType::Group(own) => (own.para_index, own.control_index),
            RenderNodeType::Equation(own) => (own.para_index, own.control_index),
            RenderNodeType::RawSvg(own) => own.control_ref.as_ref().map_or((None, None), |own| (Some(own.para_index), Some(own.control_index))),
            RenderNodeType::FormObject(own) => (Some(own.para_index), Some(own.control_index)),
            _ => (None, None),
        };
        if let (Some(para), Some(control)) = at {
            out.insert((para, control));
        }
        node.children.iter().for_each(|child| walk(child, out));
    }
    let mut out = BTreeSet::new();
    for page in 0..core.pagination[0].pages.len() as u32 {
        walk(&core.build_page_render_tree(page).unwrap().root, &mut out);
    }
    out
}

/// 떠 있는 표가 든 문단마다, 그 문단의 표·그림·도형·수식·양식이 모두 그려진다. 한 종류라도 줄에 자리만 잡고 그리지 않으면 여기서 걸린다: 글자처럼 글상자·도형·차트는 쪽 항목이 없어 사라졌다(견본 `hy-001` 2쪽 맨 아래의 띠).
#[test]
fn every_object_beside_a_floating_table_is_drawn() {
    let root = env!("CARGO_MANIFEST_DIR");
    let floats = |table: &Table| !table.common.treat_as_char;
    let mut seen = [0usize; 2];
    for path in [
        "samples/hwpx/hy-001.hwpx", "tests/fixtures/free_tables/inline_boxes.hwpx", "tests/fixtures/free_tables/inline_others.hwpx", "tests/fixtures/free_tables/parted_row.hwpx",
        "tests/fixtures/free_tables/after_picture.hwpx", "tests/fixtures/free_tables/front_after_picture.hwpx", "tests/fixtures/free_tables/x1_mixed.hwpx", "tests/fixtures/free_tables/x2_sep.hwpx",
        "samples/hwpx/record-floats/x3_edge.hwpx", "samples/hwpx/record-floats/d02_mix.hwpx",
    ] {
        let bytes = std::fs::read(format!("{root}/{path}")).unwrap();
        let core = opened(&bytes);
        let shown = shown(&core);
        for (para, own) in core.document.sections[0].paragraphs.iter().enumerate() {
            if !own.controls.iter().any(|control| matches!(control, Control::Table(table) if floats(table))) {
                continue;
            }
            for (control, object) in own.controls.iter().enumerate() {
                if matches!(object, Control::Table(_) | Control::Picture(_) | Control::Shape(_) | Control::Equation(_) | Control::Form(_)) {
                    assert!(shown.contains(&(para, control)), "{path} 문단 {para} 부호 {control}");
                    seen[usize::from(!matches!(object, Control::Table(_)))] += 1;
                }
            }
        }
    }
    assert!(seen[0] > 200 && seen[1] > 20, "본 표와 다른 개체: {seen:?}");
    reset_tallies();
}
