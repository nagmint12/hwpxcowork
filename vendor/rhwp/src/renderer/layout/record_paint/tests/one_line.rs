//! [hwpx-cowork] 2026-12-25 '한 줄로 입력' 칸을 한/글 2022 와 견준다 — 시험지 `tests/fixtures/one_line_cells/`(지어낸 글, `u1_squeeze` 23사례 · `u9_tight` 15사례 ·
//! `u12_blanks` 32 · `u13_wide` 24 · `u14_ends` 20 · `u17_align` 30 · `x1_blanks` 17).
//!
//! 정답: 표 높이·줄 상자·그림 x 는 한/글 2022 기록(`runs/s11/cells/hw/json/u1_squeeze.json`·`runs/s11/one/hw/json/u9_tight.json`), 줄어든 줄이 줄 오른끝에서 끝나는
//! 것과 KEEP 이 SQUEEZE 와 같은 것은 쪽 그림(`hw/img/u1_squeeze`). `hangul.txt` 는 `runs/s11/one/mkone.mjs` 가 한/글 기록에서 만든다. 엔진 출력에서 뽑은 값은 없다.
use super::*;
use crate::document_core::DocumentCore;
use crate::renderer::list_layout::tallies;

/// 표 하나의 조각마다 (높이, 칸 안 글줄들, 그림의 왼끝). 자리는 HU 이고 가로는 칸 상자 왼끝에서 잰다.
struct Piece {
    height: Hu,
    lines: Vec<Line>,
    pictures: Vec<Hu>,
}
/// 글줄 하나 — 글자와 그 왼끝.
#[derive(Clone, PartialEq, Debug)]
struct Line {
    letters: Vec<(char, Hu)>,
}
impl Line {
    fn text(&self) -> String {
        self.letters.iter().map(|(c, _)| *c).collect()
    }
    /// 마지막 빈칸 아닌 글자의 왼끝.
    fn last(&self) -> Hu {
        self.letters.iter().rev().find(|(c, _)| *c != ' ').unwrap().1
    }
}

fn pieces(core: &DocumentCore) -> std::collections::BTreeMap<usize, Vec<Piece>> {
    fn collect(node: &RenderNode, left: f64, out: &mut Piece) {
        match &node.node_type {
            RenderNodeType::TextLine(_) => {
                let mut letters = Vec::new();
                for run in &node.children {
                    if let RenderNodeType::TextRun(text) = &run.node_type {
                        let at = text.replay_positions_for(&text.text).into_owned();
                        letters.extend(text.text.chars().zip(at).map(|(c, x)| (c, hu(run.bbox.x + x - left))));
                    }
                }
                if !letters.is_empty() {
                    out.lines.push(Line { letters });
                }
            }
            RenderNodeType::Image(_) => out.pictures.push(hu(node.bbox.x - left)),
            _ => {}
        }
        node.children.iter().for_each(|child| collect(child, left, out));
    }
    fn tables(node: &RenderNode, out: &mut std::collections::BTreeMap<usize, Vec<Piece>>) {
        if let RenderNodeType::Table(table) = &node.node_type {
            let mut piece = Piece { height: hu(node.bbox.height), lines: Vec::new(), pictures: Vec::new() };
            let cell = node.children.iter().find(|n| matches!(n.node_type, RenderNodeType::TableCell(_))).unwrap();
            collect(cell, cell.bbox.x, &mut piece);
            out.entry(table.para_index.unwrap()).or_default().push(piece);
            return;
        }
        node.children.iter().for_each(|child| tables(child, out));
    }
    let mut out = Default::default();
    for page in 0..core.page_count() {
        tables(&core.build_page_tree(page).unwrap().root, &mut out);
    }
    out
}

fn sheet(name: &str) -> DocumentCore {
    let bytes = std::fs::read(format!("{}/tests/fixtures/one_line_cells/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut core = DocumentCore::from_bytes(&bytes).unwrap();
    core.paginate_if_needed();
    core
}

/// 화면 반 px(HU). 묶음 빈칸의 폭이 한/글보다 14HU 좁아 그 둘이 든 사례가 34 어긋난다.
const HALF_PX: Hu = 38;

/// 줄어든 줄에서 글자처럼 그림이 놓인 x — 빈칸과 글자가 저마다 얼마씩 줄었는지가 여기 드러난다.
#[test]
fn a_tight_line_shrinks_its_blanks_first_and_then_overlaps_its_letters() {
    let made = pieces(&sheet("u9_tight"));
    // 사례마다 표 문단은 셋째마다(이름 · 표 · 끝 문장).
    let hangul: [&[Hu]; 15] = [
        &[1_318], &[6_006], &[3_048], &[4_952], &[2_008], &[3_520], &[3_645], &[532], &[532], &[1_189], &[675], &[-19], &[3_520], &[532, 996], &[4_930],
    ];
    let mut wrong = Vec::new();
    for (index, want) in hangul.iter().enumerate() {
        let found: Vec<Hu> = made[&(2 + 3 * index)][0].pictures.iter().map(|x| x - 510).collect();
        if found.len() != want.len() || found.iter().zip(*want).any(|(a, b)| (a - b).abs() > HALF_PX) {
            wrong.push(format!("사례 {index}: 그림 x 한/글 {want:?}, 엔진 {found:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// 글자 사이가 없는 줄(빈칸이 넘침을 다 진다), 전각 빈칸, 줄 끝에 오는 것들, 문단 정렬 여섯 — 그림이 놓인 x 를 한/글 2022 기록(`hangul.txt`)과 견준다.
#[test]
fn blanks_take_the_whole_overflow_when_no_letters_can_be_squeezed() {
    // 줄이는 식이 아니라 그 글 자체의 폭이 한/글과 다른 사례(여느 줄에서도 같다). 줄 끝에 놓이는 마지막 그림만 견준다.
    const LAST_ONLY: [&str; 9] = [
        "ext", "zw", // 확장 한자 536 ↔ 996, 폭 없는 글자 535 ↔ 0
        "fn0", // 그림 둘 사이 각주 번호를 앞 그림보다 먼저 놓는다
        "cx2", // 글자 겹침 1,050 ↔ 1,100
        "num0", "num2", "bul0", "bul2", // 문단 번호 1,508 ↔ 1,373, 글머리표 1,103 ↔ 1,002
        "an0", // 자동 번호 한 자리 610 ↔ 632
    ];
    // 같은 까닭으로 한쪽에서는 드는 줄, 그리고 그림 옆의 글자 겹침(그림 옆에서는 겹치지 않은 두 글자 폭으로 놓는다 — 여느 줄에서도 같다).
    const SKIPPED: [&str; 7] = ["extf", "nums", "numg", "bulf", "buls", "cx0", "cx1"];
    let records = std::fs::read_to_string(format!("{}/tests/fixtures/one_line_cells/hangul.txt", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let (mut wrong, mut compared, mut open) = (Vec::new(), 0, None);
    for line in records.lines().filter(|line| !line.starts_with('#')) {
        let mut words = line.split(' ');
        let (name, para, case) = (words.next().unwrap(), words.next().unwrap().parse::<usize>().unwrap(), words.next().unwrap());
        let want: Vec<Hu> = words.map(|x| x.parse().unwrap()).collect();
        if open.as_ref().is_none_or(|(own, _)| own != name) {
            open = Some((name.to_owned(), pieces(&sheet(name))));
        }
        let mut found: Vec<Hu> = open.as_ref().unwrap().1[&para][0].pictures.iter().map(|x| x - 510).collect();
        found.sort_unstable();
        if SKIPPED.contains(&case) {
            continue;
        }
        let from = if LAST_ONLY.contains(&case) { want.len() - 1 } else { 0 };
        compared += 1;
        if found.len() != want.len() || found.iter().zip(&want).skip(from).any(|(a, b)| (a - b).abs() > HALF_PX) {
            wrong.push(format!("{name} {case}: 그림 x 한/글 {want:?}, 엔진 {found:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert_eq!(compared, 111);
}

/// 빈칸 스물다섯 뒤의 글자 하나는 줄 오른끝에 닿아 칸 안에 보인다(한/글 2022 쪽 그림 `x1`). 전에는 빈칸을 20% 만 줄여 칸 밖(잘리는 곳)으로 나갔다.
#[test]
fn one_letter_after_many_blanks_stays_inside_the_cell() {
    let made = pieces(&sheet("x1_blanks"));
    // 사례 sp1 · sp1r(오른쪽 정렬) · sp1k(KEEP). 같은 글자가 그림 500 뒤에 오는 sp1p 에서 한/글의 그림이 7,458 이므로 글자는 7,958 에서 시작한다.
    for para in [2, 5, 11] {
        let last = made[&para][0].lines[0].last();
        assert!((last - 510 - 7_958).abs() <= HALF_PX, "문단 {para}: 글자 x {}", last - 510);
    }
}

/// [hwpx-cowork] 2026-12-26 글에 글자로 든 U+00A0·U+2007 은 묶음·고정폭 빈칸 부호가 아니라 여느 글자라 넘침을 함께 나눠 진다. 전에는 제 폭을 지키는 것으로 보아 넘침을 글자 하나가 다
/// 졌고, 그 글자가 칸 밖(잘리는 곳)에 놓여 안 보였다. 한/글 2022: 그림 x 는 기록, 글자는 쪽 그림(시험지 `z4_nb`·`z5_nb`)에서 그림 바로 앞에 보인다.
#[test]
fn no_break_spaces_typed_as_letters_share_the_overflow() {
    // (시험지, 표 문단, 사례, 한/글의 그림 x). 칸 폭 12,000, 여백 510.
    let cases: [(&str, usize, &str, Option<Hu>); 6] = [
        ("z4_nb", 2, "빈칸 12 + U+00A0 12 + 원 + 그림", Some(10_488)),
        ("z4_nb", 17, "U+00A0 12 + 빈칸 12 + 원 + 그림", Some(10_488)),
        ("z4_nb", 35, "U+2007", Some(10_486)),
        ("z5_nb", 2, "U+00A0 24 + 원 + U+00A0", None),
        ("z5_nb", 11, "U+00A0 여럿 + 1,234천원 + U+00A0", None),
        ("z5_nb", 23, "KEEP", Some(10_488)),
    ];
    let sheets = ["z4_nb", "z5_nb"].map(|name| (name, pieces(&sheet(name))));
    for (name, para, case, picture) in cases {
        let made = &sheets.iter().find(|(own, _)| *own == name).unwrap().1[&para][0];
        let letters: Vec<Hu> = made.lines[0].letters.iter().filter(|(c, _)| !matches!(c, ' ' | '\u{A0}' | '\u{2007}')).map(|(_, x)| *x - 510).collect();
        assert!(letters.windows(2).all(|pair| pair[0] < pair[1]), "{case}: 글자 차례 {letters:?}");
        let (last, found) = (letters[letters.len() - 1], made.pictures.first().map(|x| x - 510));
        // 마지막 글자(폭 966)가 줄 폭 10,980 안에 있고, 그림이 있으면 그 앞이다.
        assert!(last > 0 && last + 966 <= 10_980 + HALF_PX && found.is_none_or(|x| last < x), "{case}: 글자 x {last}, 그림 {found:?}");
        if let Some(want) = picture {
            assert!(found.is_some_and(|x| (x - want).abs() <= HALF_PX), "{case}: 그림 x 한/글 {want}, 엔진 {found:?}");
        }
    }
}

#[test]
fn one_line_cells_are_drawn_as_hangul_draws_them() {
    const S: &str = "가나다라 마바사아 자차카타 파하 ";
    let core = sheet("u1_squeeze");
    let made = pieces(&core);
    let (long, half) = (S.repeat(3), S.repeat(2));
    let broken = ["짧은 글".to_owned(), long.clone(), "끝 글".into()];
    // (표 높이, 줄마다 (글, 줄이 넘쳤으면 그 오른끝), 그림 왼끝). 칸 왼 여백 510, 줄 폭 8,980.
    type Want = (Hu, Vec<(String, Option<Hu>)>, Option<Hu>);
    let end = Some(9_490);
    let cases: [Want; 11] = [
        (2_000, vec![(long.clone(), end)], None),
        (2_000, vec![(long.clone(), end)], None),
        (5_342, vec![(broken[0].clone(), None), (broken[1].clone(), end), (broken[2].clone(), None)], None),
        (2_000, vec![("짧은 글".into(), None)], None),
        (2_000, vec![(format!("{S}{}", " ".repeat(10)), end)], None),
        (2_782, vec![(format!("앞 글{half}"), end)], Some(510 + 532)),
        (5_342, vec![("첫 문단".into(), None), (long.clone(), end), ("셋째".into(), None)], None),
        (2_000, vec![("가나다라\t마바사아 자차카타 파하 가나다라".into(), end)], None),
        // 왼 500·오른 300 여백과 들여쓰기 1,000.
        (2_000, vec![(long.clone(), Some(510 + 500 + 8_180))], None),
        (2_782, vec![("앞뒤 글".into(), end)], Some(510 - 2_235)),
        (4_282, vec![(half.clone(), end), ("둘째 문단".into(), None)], Some(510)),
    ];
    // 넘치지 않은 줄의 글자 걸음(한글·빈칸).
    let short = &made[&(2 + 3 * 3)][0].lines[0].letters;
    let (letter, space) = (short[1].1 - short[0].1, short[3].1 - short[2].1);
    // 마지막 글자는 자간(−3%)도 빠진 제 폭이다. 빈칸은 제 폭의 20% 까지만 준다.
    let (last, blank) = (letter * 100 / 97, space * 4 / 5);
    let mut wrong = Vec::new();
    for (index, (height, lines, picture)) in cases.iter().enumerate() {
        let of = |at: usize| &made[&(2 + 3 * at)][0];
        let (one, keep) = (of(index), of(index + cases.len()));
        // KEEP 은 SQUEEZE 와 똑같이 그려진다.
        if one.lines != keep.lines || one.pictures != keep.pictures || one.height != keep.height {
            wrong.push(format!("사례 {index}: KEEP 이 SQUEEZE 와 다르다"));
        }
        if (one.height - height).abs() > 10 {
            wrong.push(format!("사례 {index}: 표 높이 한/글 {height}, 엔진 {}", one.height));
        }
        let texts: Vec<String> = one.lines.iter().map(Line::text).collect();
        if texts != lines.iter().map(|(text, _)| text.clone()).collect::<Vec<_>>() {
            wrong.push(format!("사례 {index}: 글줄 {texts:?}"));
            continue;
        }
        for (line, (_, end)) in one.lines.iter().zip(lines) {
            if let Some(end) = end {
                if (line.last() + last - end).abs() > 15 {
                    wrong.push(format!("사례 {index}: 줄 끝 한/글 {end}, 엔진 {}", line.last() + last));
                }
                let steps = line.letters.windows(2).filter(|pair| pair[0].0 == ' ' && pair[1].0 != ' ');
                if steps.clone().any(|pair| (pair[1].1 - pair[0].1 - blank).abs() > 15) {
                    wrong.push(format!("사례 {index}: 빈칸 {blank} 이 아니다 {:?}", steps.map(|pair| pair[1].1 - pair[0].1).collect::<Vec<_>>()));
                }
            }
        }
        match (picture, one.pictures.as_slice()) {
            (None, []) => {}
            (Some(want), [x]) if (want - x).abs() <= 15 => {}
            (want, found) => wrong.push(format!("사례 {index}: 그림 왼끝 한/글 {want:?}, 엔진 {found:?}")),
        }
    }
    // 쪽 끝에서 나뉘는 칸: 첫 조각 네 줄, 나머지는 다음 쪽(강제 줄바꿈 셋 가운데 긴 줄만 줄어든다).
    let split = &made[&96];
    assert_eq!(split.iter().map(|piece| piece.lines.len()).collect::<Vec<_>>(), [4, 8]);
    for (piece, height) in split.iter().zip([7_322, 15_242]) {
        assert!((piece.height - height).abs() <= 10, "나뉜 조각 높이 한/글 {height}, 엔진 {}", piece.height);
    }
    let tight = split[1].lines.iter().find(|line| line.text() == half).unwrap();
    assert!((tight.last() + last - 9_490).abs() <= 15, "나뉜 칸의 줄 끝 {}", tight.last() + last);
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert!(tallies().iter().all(|(_, n)| *n == 0), "{:?}", tallies());
}

