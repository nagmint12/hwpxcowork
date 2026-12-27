//! [hwpx-cowork] 2026-12-26 연결된 글상자(11단계 `lane::LISTS`, `list_layout/linked.rs`).
//!
//! 정답은 한/글 2022 가 다시 저장한 줄이다. 글은 모두 첫 상자의 목록에 있고, 줄 자리가 되돌아간 데부터가 다음 상자의 몫이다. 모두 지은 글이다:
//! - `linked_lines_saved`(열 쌍: 넘어간 첫 문단이 표·글자처럼 표, 80% 간격, 한 문단이 두 상자에 걸침, 왼 여백, 안 넘침, 폭이 같은 두 상자, 다른 문단의 상자, 셋이 이어짐, 빈 상자가 끼어 있음)
//! - `linked_rules_saved`(스무 쌍: 마지막 상자가 자람·크기 고정·세로 정렬·한 상자보다 큰 표·딱 맞는 높이·외톨이줄·내어쓰기·간격·한 줄도 안 드는 상자·다른 쪽의 상자 …)
//! - `linked_entered` 첫째 파일의 상자마다 첫 문단 앞에 Enter 를 친 것, `lost_links_saved` 첫째 파일의 번호를 모두 0 으로 지운 것.
use super::boxes::{contents, sheet};
use super::*;
use crate::model::shape::{BoxLink, RectangleShape};
use crate::model::table::VerticalAlign;
use crate::renderer::list_layout::{body_text_boxes, Spot};
use crate::renderer::render_tree::{RenderNode, RenderNodeType};
use std::collections::BTreeMap;

const NEAR: i32 = 16;

fn settle_to(core: &mut DocumentCore) {
    core.set_typeset_tail_deferral(true);
    settle(core);
}

/// 상자마다 놓인 줄 — (첫 상자의 문단, 상자 위끝에서 잰 y).
type Lines = BTreeMap<Spot, Vec<(usize, i32)>>;

/// 파일에 적힌 줄을 상자마다 나눈 것.
fn answers(core: &DocumentCore) -> Lines {
    let boxes: Vec<_> = body_text_boxes(&core.document.sections[0].paragraphs).collect();
    let link = |rect: &RectangleShape| rect.drawing.text_box.as_ref().unwrap().list_link().unwrap_or_default();
    let mut out: Lines = boxes.iter().map(|(at, _)| (*at, Vec::new())).collect();
    for (at, rect) in &boxes {
        let text = rect.drawing.text_box.as_ref().unwrap();
        if link(rect) != BoxLink::default() && boxes.iter().any(|(_, other)| link(other).next == link(rect).id) {
            continue;
        }
        let rows = text.paragraphs.iter().enumerate().flat_map(|(index, p)| p.line_segs.iter().zip(p.tops_in_file()).map(move |(seg, top)| (index, top, seg.line_height)));
        let (mut parts, mut above) = (vec![Vec::new()], -1);
        for row in rows {
            if link(rect).next != 0 && row.1 <= above {
                parts.push(Vec::new());
            }
            above = row.1;
            parts.last_mut().unwrap().push(row);
        }
        let mut here = Some((*at, *rect));
        for part in parts {
            let (spot, rect) = here.expect("줄이 되돌아간 수만큼 이어진 상자가 있다");
            let text = rect.drawing.text_box.as_ref().unwrap();
            let (top, bottom) = (i32::from(text.margin_top), i32::from(text.margin_bottom));
            let used = part.iter().map(|row| row.1 + row.2).max().unwrap_or(0);
            let free = (rect.common.height as i32 - top - bottom - used).max(0);
            let down = top + match text.vertical_align {
                VerticalAlign::Center => free / 2,
                VerticalAlign::Bottom => free,
                _ => 0,
            };
            out.insert(spot, part.iter().map(|row| (row.0, row.1 + down)).collect());
            here = boxes.iter().find(|(_, other)| link(rect).next != 0 && link(other).id == link(rect).next).copied();
        }
    }
    out
}

/// 그린 줄. 줄 번호는 첫 상자의 문단이다.
fn painted(core: &DocumentCore) -> Lines {
    fn walk(node: &RenderNode, out: &mut Lines) {
        if let RenderNodeType::Rectangle(rect) = &node.node_type {
            if let Some(text) = node.children.iter().find(|child| matches!(child.node_type, RenderNodeType::TextBox)) {
                let lines = text.children.iter().filter_map(|child| match &child.node_type {
                    RenderNodeType::TextLine(line) => Some((line.para_index?, ((child.bbox.y - node.bbox.y) * 75.0).round() as i32)),
                    _ => None,
                });
                let old = out.insert((rect.para_index.unwrap(), rect.control_index.unwrap()), lines.collect());
                assert!(old.is_none(), "한 상자를 두 번 그렸다");
                return;
            }
        }
        node.children.iter().for_each(|child| walk(child, out));
    }
    let mut out = Lines::new();
    for page in 0..core.page_count() {
        walk(&core.build_page_render_tree(page).unwrap().root, &mut out);
    }
    out
}

fn compare(what: &str, answers: &Lines, core: &DocumentCore) {
    let made = painted(core);
    let mut wrong = Vec::new();
    for (at, lines) in answers {
        let own = made.get(at).cloned().unwrap_or_default();
        let same = own.len() == lines.len() && own.iter().zip(lines).all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() <= NEAR);
        // 아무것도 안 온 상자에는 제 빈 문단의 줄 하나가 있다.
        if !same && !(lines.is_empty() && own.len() <= 1) {
            wrong.push(format!("{at:?} 한/글 {lines:?} · 엔진 {own:?}"));
        }
    }
    assert!(wrong.is_empty(), "{what}\n{}", wrong.join("\n"));
}
fn reopen(core: &DocumentCore) -> [(&'static str, DocumentCore); 2] {
    [("HWPX", core.export_hwpx_native().unwrap()), ("HWP", core.export_hwp_with_adapter().unwrap())].map(|(what, bytes)| {
        let mut own = DocumentCore::from_bytes(&bytes).unwrap();
        settle_to(&mut own);
        (what, own)
    })
}
fn texts(core: &mut DocumentCore) -> impl Iterator<Item = &mut crate::model::shape::TextBox> {
    let controls = core.document.sections[0].paragraphs.iter_mut().flat_map(|p| &mut p.controls);
    controls.filter_map(|control| match control {
        Control::Shape(shape) => shape.drawing_mut()?.text_box.as_mut(),
        _ => None,
    })
}
fn path(control: usize, para: usize) -> String {
    format!(r#"[{{"controlIndex":{control},"cellIndex":0,"cellParaIndex":{para}}}]"#)
}

/// 연결된 글상자의 글은 한/글이 끊은 데서 다음 상자로 간다 — 문단 가운데서도, 폭이 같은 상자로도, 셋째 상자나 다른 쪽의 상자로도. 예전에는 '줄 폭이 다른 문단의 첫 줄'이 되돌아간
/// 것만 알아서, 한 문단이 두 상자에 걸친 파일을 열기만 해도 첫 상자 아래의 글이 잘렸다(글 378자 가운데 235자).
#[test]
fn text_flows_through_linked_text_boxes_where_hangul_breaks_it() {
    for name in ["linked_lines_saved", "linked_rules_saved"] {
        let mut core = sheet(name);
        let hangul = answers(&core);
        compare(&format!("{name} 연 화면"), &hangul, &core);
        for (what, own) in reopen(&core) {
            compare(&format!("{name} {what}"), &hangul, &own);
        }
        // 저장 줄 없이 스스로 끊어도 같은 자리다.
        texts(&mut core).flat_map(|text| &mut text.paragraphs).for_each(|p| p.replace_line_segs(Vec::new()));
        settle_to(&mut core);
        compare(&format!("{name} 줄을 지운 것"), &hangul, &core);
    }
    reset_tallies();
}

/// 마지막 상자만 자란다. 한/글 2022 가 `linked_rules_saved` 에 적은 지금 높이(`curSz`) — 0 이면 적힌 높이 그대로다.
#[test]
fn only_the_last_linked_text_box_grows() {
    let core = sheet("linked_rules_saved");
    let heights: Vec<_> = body_text_boxes(&core.document.sections[0].paragraphs).map(|(_, rect)| rect.common.height as i32).collect();
    // 넘친 마지막 상자 4,000 → 15,526, 크기 고정이면 4,000, 앞 상자는 넘겨도 8,000.
    assert_eq!(heights[..4], [8000, 15526, 8000, 4000]);
    let grown: Vec<_> = heights.iter().filter(|height| ![4000, 1200, 6000, 7605, 7606, 8000, 9000, 20000].contains(height)).copied().collect();
    let near = |own: &[i32], hangul: &[i32]| own.len() == hangul.len() && own.iter().zip(hangul).all(|(a, b)| (a - b).abs() <= 2);
    assert!(near(&grown, &[15526, 23405, 21466, 7826]), "{heights:?}");
    reset_tallies();
}

/// 앞 상자의 글이 늘면 뒤 상자의 글이 밀려 내려간다. 정답은 고친 글을 한/글이 다시 저장한 `linked_entered`.
#[test]
fn typing_in_a_linked_text_box_moves_the_rest_along() {
    let hangul = answers(&sheet("linked_entered"));
    let mut core = sheet("linked_lines_saved");
    let hosts: Vec<_> = body_text_boxes(&core.document.sections[0].paragraphs)
        .filter(|(_, rect)| rect.drawing.text_box.as_ref().unwrap().paragraphs.len() > 1)
        .map(|(at, _)| at)
        .collect();
    assert_eq!(hosts.len(), 10);
    for (para, control) in hosts.into_iter().rev() {
        core.split_paragraph_in_cell_by_path(0, para, &[(control, 0, 0)], 0, None).unwrap();
    }
    compare("쪽 나눔을 미룬 채", &hangul, &core);
    settle(&mut core);
    compare("산 화면", &hangul, &core);
    for (what, own) in reopen(&core) {
        compare(what, &hangul, &own);
    }
    reset_tallies();
}

/// 번호를 잃은 파일(지금까지의 저장기가 번호를 늘 0 으로 적었다)에는 넘어갔던 글의 줄이 다음 상자의 폭과 자리로 남아 있다. 한/글은 모두 첫 상자에 새로 짓고 상자를 늘린다.
/// 되돌아간 줄을 '넘어간 글'로 보고 늘리지 않으면 뒷글이 상자 아래에서 잘린다(공개 문서 BookReview 를 운영이 저장한 파일: 379자).
#[test]
fn a_file_that_lost_its_links_shows_all_the_text_in_the_first_box() {
    let saved = sheet("lost_links_saved");
    let hangul = answers(&saved);
    let mut core = sheet("linked_lines_saved");
    // 여는 동안 이어 둔 연결(`live_link`)도 지운다 — 번호가 없는 파일에는 처음부터 없다.
    texts(&mut core).for_each(|text| (text.hwpx_link, text.live_link) = (Some(BoxLink::default()), BoxLink::default()));
    settle_to(&mut core);
    compare("연 화면", &hangul, &core);
    let heights = |core: &DocumentCore| -> Vec<u32> { body_text_boxes(&core.document.sections[0].paragraphs).map(|(_, rect)| rect.common.height).collect() };
    let (own, right) = (heights(&core), heights(&saved));
    assert!(own.iter().zip(&right).all(|(a, b)| a.abs_diff(*b) <= 2), "{own:?} {right:?}");
    for (what, own) in reopen(&core) {
        compare(what, &hangul, &own);
    }
    reset_tallies();
}

/// 넘어온 글도 첫 상자의 문단이다: 캐럿은 그려진 상자에 서고, 거기를 누르면 그 문단의 그 글자가 잡힌다. 받는 상자가 다른 쪽에 있어도 같다.
#[test]
fn carets_follow_the_text_into_the_next_box() {
    let json = |text: String| -> serde_json::Value { serde_json::from_str(&text).unwrap() };
    for (name, spot, para, offset, page_apart) in [("linked_lines_saved", (11, 0), 0, 300, 0), ("linked_rules_saved", (0, 0), 2, 40, 1)] {
        let core = sheet(name);
        // 둘째 것은 받는 상자가 다음 쪽에 있는 마지막 쌍이다.
        let spot = if page_apart == 0 { spot } else {
            let boxes: Vec<_> = body_text_boxes(&core.document.sections[0].paragraphs).collect();
            boxes[boxes.len() - 2].0
        };
        let caret = |offset| json(core.get_cursor_rect_by_path_native(0, spot.0, &path(spot.1, para), offset).unwrap());
        let (first, second) = (json(core.get_cursor_rect_by_path_native(0, spot.0, &path(spot.1, 0), 0).unwrap()), caret(offset));
        assert_eq!(second["pageIndex"].as_u64().unwrap(), first["pageIndex"].as_u64().unwrap() + page_apart, "{name}");
        // 두 상자는 종이에서 28,000HU 떨어져 있거나 다른 쪽에 있다.
        if page_apart == 0 {
            assert!(second["y"].as_f64().unwrap() > first["y"].as_f64().unwrap() + 370.0, "{name} {first} {second}");
        }
        let (x, y) = (second["x"].as_f64().unwrap() + 0.5, second["y"].as_f64().unwrap() + second["height"].as_f64().unwrap() / 2.0);
        let hit = json(core.hit_test_native(second["pageIndex"].as_u64().unwrap() as u32, x, y).unwrap());
        let at: Vec<_> = ["parentParaIndex", "controlIndex", "cellParaIndex", "charOffset"].iter().map(|key| hit[*key].as_u64().unwrap() as usize).collect();
        assert_eq!(at, [spot.0, spot.1, para, offset], "{name} {hit}");
    }
    reset_tallies();
}

/// 글이 거기까지 오지 않은 빈 상자에 글을 치면 그 상자의 글이다. 한/글은 이어진 상자의 제 글을 감추므로 연결을 끊어야 화면에도 파일에도 두 글이 다 남는다.
#[test]
fn text_typed_in_an_empty_linked_box_is_kept() {
    let mut core = sheet("linked_lines_saved");
    let boxes: Vec<_> = body_text_boxes(&core.document.sections[0].paragraphs).map(|(at, rect)| (at, rect.drawing.text_box.as_ref().unwrap().live_link)).collect();
    // 여섯째 쌍은 넘치지 않는다.
    let (source, target) = (boxes[10], boxes[11]);
    assert!(source.1.next == target.1.id && target.1.id != 0);
    let all = |core: &DocumentCore| contents(core).into_iter().filter(|own| own.0 == 6).map(|own| (own.1, own.2)).collect::<Vec<_>>();
    let before = all(&core);
    assert_eq!((before[0].1, before[1].0.trim()), (1, ""));
    core.insert_text_in_cell_native(0, target.0 .0, target.0 .1, 0, 0, 0, "받는 상자에 친 글").unwrap();
    settle(&mut core);
    let look = |core: &DocumentCore, what: &str| {
        let own = all(core);
        assert_eq!((&own[0], own[1].0.as_str()), (&before[0], "받는 상자에 친 글"), "{what}");
    };
    look(&core, "산 화면");
    for (what, own) in reopen(&core) {
        look(&own, what);
        let link = |at: usize| body_text_boxes(&own.document.sections[0].paragraphs).nth(at).unwrap().1.drawing.text_box.as_ref().unwrap().live_link;
        assert_eq!((link(10), link(11)), (BoxLink::default(), BoxLink::default()), "{what}");
        assert!(link(8).next != 0, "{what}: 다른 쌍은 그대로 이어진다");
    }
    reset_tallies();
}
