//! [hwpx-cowork] 2026-12-26 고친 자리 뒤의 단 띠를 한/글 2022(12.0.0.3146)와 견준다. 자료(`samples/hwpx/record-floats/band_*`)는 한/글이 저장한 직접 지은 문서이고, `*.lines.txt` = 같은 손질을 미리
//! 한 문서를 한/글이 저장한 줄 자리 — 문단, 그 문단이 든 띠의 첫 문단(`-` 는 띠 밖), 줄마다 `쪽:자리`. 자리는 띠의 첫 줄에서 잰 HU 이고, 띠의 첫 줄과 다른 쪽에 있으면 단 위끝에서 잰다.
use super::edited_seats_tests::{lines_of, material, opened};
use crate::document_core::DocumentCore;

fn open(name: &str) -> DocumentCore {
    opened(&std::fs::read(material(&format!("{name}.hwpx"))).unwrap())
}

fn again(core: &DocumentCore) -> DocumentCore {
    opened(&core.export_hwpx_native().unwrap())
}

fn assert_bands(core: &DocumentCore, name: &str) {
    let record = std::fs::read_to_string(material(&format!("{name}.lines.txt"))).unwrap();
    for (when, core) in [("화면", core), ("다시 연 문서", &again(core))] {
        let first = lines_of(core, 0, 1)[0].0;
        let mut wrong = Vec::new();
        for row in record.lines() {
            let mut parts = row.split(' ');
            let (para, band) = (parts.next().unwrap().parse::<usize>().unwrap(), parts.next().unwrap().parse::<usize>().ok());
            let wanted: Vec<(usize, i32)> = parts.map(|line| line.split_once(':').unwrap()).map(|(page, top)| (page.parse().unwrap(), top.parse().unwrap())).collect();
            let origin = band.map(|band| lines_of(core, 0, band)[0]);
            let relative = |(page, top): (usize, i32)| (page - first, top - origin.filter(|(at, _)| *at == page).map_or(0, |(_, top)| top));
            let found: Vec<(usize, i32)> = lines_of(core, 0, para).into_iter().map(relative).collect();
            if found.len() != wanted.len() || found.iter().zip(&wanted).any(|(a, b)| a.0 != b.0 || (a.1 - b.1).abs() > 45) {
                wrong.push(format!("문단 {para}: {found:?} ↔ 한/글 {wanted:?}"));
            }
        }
        assert!(wrong.is_empty(), "{name} {when}: 다름 {} — {:?}", wrong.len(), &wrong[..wrong.len().min(3)]);
    }
}

/// 띠 앞에 Enter 하나: 첫 단에 40,000 짜리 떠 있는 표가 든 띠는 저장된 단 그대로 한 줄 내려가고, 띠 뒤 글의 첫 줄만 이 쪽에 남는다. 쪽 나눔이 띠의 끝을 마지막 단으로 세면 띠 뒤 글이 종이 밖에 섰고,
/// 옛 단 경계를 버리면 첫 단에 한 줄이 더 들어가 한 쪽이 늘었다.
#[test]
fn a_band_with_a_table_moves_down_with_its_columns() {
    let mut core = open("band_table");
    let columns = |core: &DocumentCore, shift: usize| (10 + shift..14 + shift).map(|para| lines_of(core, 0, para)).collect::<Vec<_>>();
    let before = columns(&core, 0);
    core.split_paragraph_native(0, 2, 0, None).unwrap();
    core.paginate_if_needed();
    for core in [&core, &again(&core)] {
        let after = columns(core, 1);
        let step = after[0][0].1 - before[0][0].1;
        assert!((step - 1_980).abs() <= 45, "띠의 위끝 {step}");
        for (old, new) in before.iter().zip(&after) {
            assert!(old.len() == new.len() && old.iter().zip(new).all(|(a, b)| a.0 == b.0 && (b.1 - a.1 - step).abs() <= 45), "{old:?} → {new:?}");
        }
        // 한/글 2022: 띠 뒤 첫 문단은 같은 쪽, 외톨이줄 없는 다음 문단은 다음 쪽 0.
        let (next, rest) = (lines_of(core, 0, 15), lines_of(core, 0, 16));
        let end = after.iter().flatten().map(|line| line.1 + 1_100).max().unwrap().max(after[1][0].1 + 1_100);
        assert!(next[0].0 == after[0][0].0 && next[0].1 >= end && next[0].1 + 1_100 <= 65_762, "띠 뒤 {next:?}, 띠의 끝 {end}");
        assert!(rest[0].0 == next[0].0 + 1 && rest[0].1.abs() <= 45, "그다음 {rest:?}");
    }
}

/// 띠 앞의 글을 고치면 고치지 않은 띠의 단 경계는 그대로다.
#[test]
fn an_untouched_band_keeps_its_columns_when_it_moves() {
    let mut core = open("band_moved");
    core.split_paragraph_native(0, 2, 0, None).unwrap();
    core.paginate_if_needed();
    assert_bands(&core, "band_moved_enter");
}

/// 띠 안에서 Enter: 한/글은 단을 다시 고르게 맞춘다. 옛 경계를 두면 고친 단만 길어지고, 채우기만 하면 모두 첫 단에 쌓인다.
#[test]
fn an_edited_band_is_balanced_again() {
    let mut core = open("band_text");
    core.split_paragraph_native(0, 9, 0, None).unwrap();
    core.paginate_if_needed();
    assert_bands(&core, "band_text_enter");
}

/// 너비가 다른 단(20,000 과 11,768)은 너비로 무게를 둔 평균으로 맞춘다: 열두 줄이 일곱 · 다섯.
#[test]
fn columns_of_different_widths_are_balanced_by_their_widths() {
    let mut core = open("band_widths");
    core.split_paragraph_native(0, 9, 0, None).unwrap();
    core.paginate_if_needed();
    assert_bands(&core, "band_widths_enter");
}

/// 여러 줄로 자란 문단은 단을 넘어 나뉜다. 단의 한도를 문단 안의 줄에도 지킨다.
#[test]
fn a_paragraph_grown_in_a_band_is_split_between_the_columns() {
    let mut core = open("band_three");
    let end = core.document.sections[0].paragraphs[9].text.chars().count();
    core.insert_text_native(0, 9, end, &"덧붙인 글입니다 ".repeat(8)).unwrap();
    core.paginate_if_needed();
    assert_bands(&core, "band_three_typed");
}

/// 다시 맞추는 단에서도 외톨이줄 보호와 문단 보호를 지킨다.
#[test]
fn a_balanced_band_respects_paragraph_protection() {
    let mut core = open("band_protected");
    core.split_paragraph_native(0, 18, 0, None).unwrap();
    core.paginate_if_needed();
    assert_bands(&core, "band_protected_enter");
}

/// 문단마다 첫 글줄의 쪽을 한/글 기록(`*.pages.txt`, 0 부터)과 견준다. 글줄이 없는 문단(글자처럼 표)은 보지 않는다.
fn assert_pages(core: &DocumentCore, name: &str) {
    let record = std::fs::read_to_string(material(&format!("{name}.pages.txt"))).unwrap();
    for (when, core) in [("화면", core), ("다시 연 문서", &again(core))] {
        let pages = record.split_whitespace().map(|page| page.parse::<usize>().unwrap()).enumerate();
        let wrong: Vec<String> = pages
            .filter_map(|(para, page)| {
                let found = lines_of(core, 0, para).first()?.0;
                (found != page).then(|| format!("문단 {para}: {found} ↔ 한/글 {page}"))
            })
            .collect();
        assert!(wrong.is_empty(), "{name} {when}: 다름 {} — {:?}", wrong.len(), &wrong[..wrong.len().min(4)]);
    }
}

/// 새 쪽에도 함께 안 드는 제목('다음 문단과 함께')과 64,800 짜리 글자처럼 표: 제목부터 다음 쪽으로 가고 표는 그다음 쪽이다.
#[test]
fn a_heading_leaves_the_page_even_if_no_page_holds_it_with_its_table() {
    let mut core = open("keep_full");
    for para in 26..31 {
        core.apply_para_format_native(0, para, r#"{"spacingBefore":1500}"#).unwrap();
    }
    core.merge_paragraph_in_cell_native(0, 25, 0, 0, 1).unwrap();
    core.merge_paragraph_in_cell_native(0, 25, 0, 0, 1).unwrap();
    core.paginate_if_needed();
    assert_pages(&core, "keep_full_spaced");
}

/// 자란 표 뒤의 쪽들이 문단 보호나 '앞에서 쪽 나눔'으로 자리를 남기고 끝난 것을 저장본에도 그대로 적는다. 이어 적으면 다시 열 때 쪽이 하나 준다.
#[test]
fn pages_that_end_early_are_saved_as_they_are_drawn() {
    let mut core = open("keep_mix");
    for _ in 0..6 {
        core.split_paragraph_in_cell_native(0, 34, 0, 0, 0, 0, None).unwrap();
    }
    core.paginate_if_needed();
    assert_pages(&core, "keep_mix_cell_lines");
}

/// 두 단 문서의 글자처럼 표에 행 셋을 넣어 저장한 파일에서 그 행을 지우면 표가 든 줄도 처음 높이로 줄어 앞 단으로 돌아온다(한/글 2022: 4쪽, 문단 21 은 첫 쪽).
#[test]
fn the_row_of_an_inline_table_in_columns_shrinks_with_it() {
    let mut core = open("exam_social_insert");
    let (pages, height) = (core.page_count(), core.document.sections[0].paragraphs[21].line_segs[0].line_height);
    let rows = |core: &DocumentCore| match &core.document.sections[0].paragraphs[21].controls[0] {
        crate::model::control::Control::Table(table) => table.row_count,
        other => panic!("표가 아니다: {other:?}"),
    };
    for _ in 0..3 {
        let last = rows(&core) - 1;
        core.insert_table_row_native(0, 21, 0, last, true).unwrap();
    }
    core.paginate_if_needed();
    let mut core = again(&core);
    assert!(core.page_count() > pages, "이 시험의 전제: 행 셋이 쪽을 늘린다");
    for _ in 0..3 {
        let last = rows(&core) - 1;
        core.delete_table_row_native(0, 21, 0, last).unwrap();
    }
    core.paginate_if_needed();
    assert_eq!((core.page_count(), core.document.sections[0].paragraphs[21].line_segs[0].line_height), (pages, height));
    assert_eq!(again(&core).page_count(), pages);
}
