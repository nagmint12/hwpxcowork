//! [hwpx-cowork] 2026-12-26 글·줄바꿈·필드·각주·글자처럼 개체 여럿과 한 문단인 글자처럼 표, 글 앞·글 뒤 개체가 섞인 것(11단계 `lane::SHARED`, `rows_hold_tables`).
//!
//! 정답은 한/글 2022 기록이다: 시험지 다섯(지어낸 글, 91사례)과 그 표를 고친 문서 여섯(`runs/s11/mix/mkmix.mjs` 가 기록에서 만들었다). 저장 줄이 없는 것과 한/글이 다시 저장한
//! 것(`…_saved`), 산 화면과 저장해 다시 연 화면이 모두 그 자리여야 한다.
use super::*;
use std::collections::BTreeMap;

/// 쪽 나무는 0.1px(7.5HU)로 반올림된 값이다.
pub(super) const NEAR: i32 = 12;
/// 빈칸·정렬을 거친 가로 자리(묶음 빈칸 따위의 폭 차이까지).
const NEAR_X: i32 = 16;

fn sheet(name: &str) -> DocumentCore {
    let bytes = std::fs::read(format!("{}/tests/fixtures/shared_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut core = DocumentCore::from_bytes(&bytes).unwrap();
    core.paginate_if_needed();
    core
}

/// 본문에 그린 것 — 본문 왼쪽 위에서의 HU. 문단마다 표의 (쪽, x, y, 높이), 그림의 (쪽, x, y), 줄의 (쪽, y). 표와 그림은 자리 차례다(한/글 기록의 부호 번호는 문단의 부호 차례와
/// 다를 때가 있다).
#[derive(Default)]
pub(super) struct Drawn {
    pub(super) tables: BTreeMap<usize, Vec<[i32; 4]>>,
    pub(super) pictures: BTreeMap<usize, Vec<[i32; 3]>>,
    pub(super) lines: BTreeMap<usize, Vec<[i32; 2]>>,
}
pub(super) fn drawn(core: &DocumentCore) -> Drawn {
    fn walk(node: &serde_json::Value, page: i32, origin: (f64, f64), out: &mut Drawn) {
        let at = |key: &str| node["bbox"][key].as_f64().unwrap_or_default();
        let hu = |px: f64| (px * 75.0).round() as i32;
        let index = |key: &str| node[key].as_u64().unwrap_or(u64::MAX) as usize;
        let (x, y) = (hu(at("x") - origin.0), hu(at("y") - origin.1));
        match node["type"].as_str() {
            // 각주와 머리말의 줄도 제 문단 번호를 갖는다.
            Some("FootnoteArea" | "Header" | "Footer" | "MasterPage") => return,
            Some("Table") => {
                out.tables.entry(index("pi")).or_default().push([page, x, y, hu(at("h"))]);
                return;
            }
            Some("Image") => out.pictures.entry(index("pi")).or_default().push([page, x, y]),
            Some("TextLine") if node["captionOwner"].is_null() => out.lines.entry(index("pi")).or_default().push([page, y]),
            _ => {}
        }
        node["children"].as_array().into_iter().flatten().for_each(|child| walk(child, page, origin, out));
    }
    let mut out = Drawn::default();
    // 구역 0 의 쪽만 — 뒤 구역의 문단 번호는 겹친다.
    for (page, tree) in trees(core).iter().enumerate().take(core.pagination[0].pages.len()) {
        let body = core.pagination[0].pages[page].layout.body_area;
        walk(&serde_json::from_str(tree).unwrap(), page as i32, (body.x, body.y), &mut out);
    }
    out.pictures.values_mut().for_each(|own| own.sort_unstable());
    out.tables.values_mut().for_each(|own| own.sort_unstable());
    out
}

/// 한/글 기록(`answers`)의 자리와 다른 것. 견준 표·그림·줄의 수도.
fn misplaced(answers: &str, made: &Drawn) -> ([usize; 3], Vec<String>) {
    let numbers = |text: &str| -> Vec<i32> { text.split(',').map(|n| n.parse().unwrap()).collect() };
    let near = |got: &[i32], want: &[i32], across: usize| {
        let far = |at: usize| if at == across { NEAR_X } else { NEAR };
        got.len() == want.len() && got[0] == want[0] && got.iter().zip(want).enumerate().skip(1).all(|(at, (a, b))| (a - b).abs() <= far(at))
    };
    let (mut seen, mut wrong, mut case) = ([0; 3], Vec::new(), "");
    for line in answers.lines().filter(|line| !line.starts_with('#')) {
        let parts: Vec<&str> = line.split(' ').collect();
        let para = || parts[1].parse::<usize>().unwrap();
        match parts[0] {
            "C" => case = parts[1],
            kind => {
                let mut want: Vec<Vec<i32>> = parts[2..].iter().map(|text| numbers(text)).collect();
                let (at, across, got): (usize, usize, Vec<Vec<i32>>) = match kind {
                    "T" => (0, 1, made.tables.get(&para()).into_iter().flatten().map(|own| own.to_vec()).collect()),
                    "P" => (1, 1, made.pictures.get(&para()).into_iter().flatten().map(|own| own.to_vec()).collect()),
                    _ => (2, usize::MAX, made.lines.get(&para()).into_iter().flatten().map(|own| own.to_vec()).collect()),
                };
                if kind != "L" {
                    want.sort_unstable();
                }
                seen[at] += want.len();
                // 표 하나뿐인 문단에는 글줄 마디가 없다. 표의 자리가 그 줄의 자리다.
                if kind == "L" && got.is_empty() && made.tables.contains_key(&para()) {
                    continue;
                }
                if got.len() != want.len() || got.iter().zip(&want).any(|(got, want)| !near(got, want, across)) {
                    wrong.push(format!("{case}: 문단 {} {kind}(쪽, …) 한/글 {want:?}, 엔진 {got:?}", parts[1]));
                }
            }
        }
    }
    (seen, wrong)
}
fn answers(name: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/shared_tables/{name}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

/// 사례(표가 든 이어진 문단들)마다 본문 표들의 (문단, 부호).
fn cases(core: &DocumentCore, answers: &str) -> Vec<Vec<(usize, usize)>> {
    let mut out: Vec<Vec<(usize, usize)>> = Vec::new();
    for line in answers.lines() {
        let mut parts = line.split(' ');
        match (parts.next(), parts.next()) {
            (Some("C"), _) => out.push(Vec::new()),
            (Some("L"), Some(para)) => {
                let para: usize = para.parse().unwrap();
                let controls = core.document.sections[0].paragraphs[para].controls.iter().enumerate();
                out.last_mut().unwrap().extend(controls.filter(|(_, c)| matches!(c, Control::Table(_))).map(|(control, _)| (para, control)));
            }
            _ => {}
        }
    }
    out
}

type Step = fn(&mut DocumentCore, usize, usize);
/// 견줄 것: 정답 글, 고칠 표가 사례의 마지막 표인가, 손질.
type Edit = (&'static str, bool, Option<Step>);
const ENTERS: Step = |c, p, t| (0..3).for_each(|_| drop(c.split_paragraph_in_cell_native(0, p, t, 0, 0, 0, None).unwrap()));
const ROWS: Step = |c, p, t| (0..2).for_each(|_| drop(c.insert_table_row_native(0, p, t, 0, true).unwrap()));

/// 시험지 `source` 를 쪽 나눔이 밀린 채 고친 산 화면과 저장해 다시 연 화면의 표·그림·줄이 모두 한/글의 자리인가. 표는 모두 그려진다.
fn stands_as_in_hangul(source: &str, (name, last, step): Edit, count: [usize; 3]) {
    let answers = answers(name);
    let mut core = sheet(source);
    core.set_typeset_tail_deferral(true);
    settle(&mut core);
    for own in cases(&core, &answers).iter().rev() {
        let at = if last { own.last() } else { own.first() };
        if let (Some(step), Some(&(para, control))) = (step, at) {
            step(&mut core, para, control);
        }
    }
    settle(&mut core);
    let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    saved.paginate_if_needed();
    for (what, core) in [("산 화면", &core), ("저장본", &saved)] {
        let (seen, wrong) = misplaced(&answers, &drawn(core));
        assert_eq!(seen, count, "{source} {name}");
        assert!(wrong.is_empty(), "{source} {name} {what}: 다름 {}\n{}", wrong.len(), wrong.join("\n"));
        assert!(assert_joined(core, name) > 0);
    }
    reset_tallies();
}

/// 여는 것만으로도, 표를 늘린 뒤에도(첫 표의 칸 글·행, 한 줄의 다른 표보다 낮은 끝 표의 칸 글) 표·그림·줄이 모두 한/글의 자리다. 쪽 나눔이 밀린 채 고친다. 줄은 표가 자란 만큼이
/// 아니라 그 줄에 든 것 모두로 다시 짓는다 — 켜지 않으면 저장 줄이 있는 문서의 33사례 가운데 14, 행을 넣은 뒤에는 7만 맞는다. 글 앞 표(front-t) 하나만 옛 길이다.
#[test]
fn tables_among_letters_and_objects_stand_where_hangul_puts_them() {
    let edits: [Edit; 4] = [("mixed", false, None), ("mixed_first", false, Some(ENTERS)), ("mixed_last", true, Some(ENTERS)), ("mixed_rows", false, Some(ROWS))];
    for source in ["m1_mix", "m1_mix_saved"] {
        edits.into_iter().for_each(|edit| stands_as_in_hangul(source, edit, [52, 5, 310]));
    }
}

/// 떠 있는 표와 한 문단인 글 앞·글 뒤 그림. 그림은 줄도 표도 막지 않고, 본문 제한한 것은 제 줄이 표에 밀리기 전 자리에, 제한을 끈 것은 밀린 뒤 자리에 기댄다. 표가 나뉘면 그림은 첫
/// 조각의 쪽에 남고(split), 줄째 다음 쪽으로 물리면 함께 가고(line), 쪽 아래를 넘으면 다음 쪽 맨 위다(low). 옛 길은 27사례 가운데 13(저장 줄이 있으면 9)만 맞는다.
#[test]
fn layer_objects_beside_a_floating_table_stand_where_hangul_puts_them() {
    let edits: [(Edit, [usize; 3]); 3] =
        [(("layer", false, None), [32, 28, 461]), (("layer_first", false, Some(ENTERS)), [36, 28, 463]), (("layer_rows", false, Some(ROWS)), [36, 28, 465])];
    for source in ["m2_layer", "m2_layer_saved"] {
        edits.into_iter().for_each(|(edit, count)| stands_as_in_hangul(source, edit, count));
    }
    stands_as_in_hangul("m3_free_saved", ("free", false, None), [18, 17, 294]);
    stands_as_in_hangul("m3_free_saved", ("free_first", false, Some(ENTERS)), [21, 17, 294]);
}

/// 떠 있는 표와 글 앞·글 뒤 그림이 든 문단에 글자처럼 표를 하나 넣어도 문단째 한 줄 고리가 놓는다: 넣은 표는 한 번만 그려지고 글줄은 본문 안에 남는다. 떠 있는 표 + 글자처럼 표(10단계)와 떠 있는 표 + 글 앞·글 뒤 개체
/// (11단계)를 저마다 받고 셋이 함께 든 문단은 받지 않으면, 옛 길이 쪽 끝에서 그 표를 세 번 그리고 뒤 줄을 종이 밖까지 이었다. 한/글 기록과 견주는 것이 아니라 하나씩 그려지는가만 본다.
#[test]
fn an_inline_table_joins_a_floating_table_and_a_layer_object_in_one_paragraph() {
    fn walk(node: &serde_json::Value, bottom: f64, seen: &mut BTreeMap<(usize, usize), usize>, low: &mut Vec<usize>) {
        let index = |key: &str| node[key].as_u64().unwrap_or(u64::MAX) as usize;
        match node["type"].as_str() {
            Some("FootnoteArea" | "Header" | "Footer" | "MasterPage") => return,
            Some("Table") => {
                *seen.entry((index("pi"), index("ci"))).or_default() += 1;
                return;
            }
            Some("TextLine") if node["bbox"]["y"].as_f64().unwrap() + node["bbox"]["h"].as_f64().unwrap() > bottom + 1.0 => low.push(index("pi")),
            _ => {}
        }
        node["children"].as_array().into_iter().flatten().for_each(|child| walk(child, bottom, seen, low));
    }
    let floats = |control: &Control| matches!(control, Control::Table(table) if !table.common.treat_as_char);
    let mut core = sheet("m2_layer_saved");
    let hosts: Vec<usize> = (0..core.document.sections[0].paragraphs.len()).filter(|at| core.document.sections[0].paragraphs[*at].controls.iter().any(floats)).collect();
    assert_eq!(hosts.len(), 27);
    for para in &hosts {
        core.create_table_ex_native(0, *para, 0, 2, 2, true, Some(&[4_000, 4_000]), None).unwrap();
    }
    settle(&mut core);
    let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    saved.paginate_if_needed();
    for core in [&core, &saved] {
        let (mut seen, mut low) = (BTreeMap::new(), Vec::new());
        for (page, tree) in trees(core).iter().enumerate() {
            let body = core.pagination[0].pages[page].layout.body_area;
            walk(&serde_json::from_str(tree).unwrap(), body.y + body.height, &mut seen, &mut low);
        }
        assert!(low.is_empty(), "본문 아래의 줄: 문단 {low:?}");
        for para in &hosts {
            for (control, object) in core.document.sections[0].paragraphs[*para].controls.iter().enumerate() {
                match object {
                    Control::Table(table) if table.common.treat_as_char => assert_eq!(seen.get(&(*para, control)), Some(&1), "문단 {para} 부호 {control}"),
                    Control::Table(_) => assert!(seen.contains_key(&(*para, control)), "문단 {para} 부호 {control}"),
                    _ => {}
                }
            }
        }
    }
}

/// 앞 간격이 있는 문단의 그림(표에 밀린 줄에서 앞 간격을 뺀 자리), 둘째 줄에 기대는 그림과 쪽 끝의 그림. 저장 줄이 있는 문단의 둘째 줄에 기대는 떠 있는 표는 저장된 줄 자리(제 높이만큼 밀린
/// 뒤의 것)가 아니라 밀리기 전 자리에 선다.
#[test]
fn objects_on_later_rows_lean_on_the_row_before_the_table_pushes_it() {
    stands_as_in_hangul("m4_gap_saved", ("gap", false, None), [9, 11, 131]);
    stands_as_in_hangul("m5_only_saved", ("only", false, None), [7, 5, 47]);
}

/// 빈칸만 섞인 문단도 같은 줄 고리로 놓는다. 빈칸 줄은 앞 쪽 끝, 표 줄은 다음 쪽 첫 줄로 갈린 문단(end-kn·fn-pg·rows) 뒤의 글이 표 높이의 두 배로 내려가던 것 — 표가 앉은 줄 하나만 맞추는 길을
/// 따로 두었을 때는 39사례 가운데 34, 행을 넣은 뒤에는 25만 맞았다.
#[test]
fn blanks_and_their_table_split_by_the_page_end_stand_where_hangul_puts_them() {
    for edit in [("ends", false, None), ("ends_rows", false, Some(ROWS))] {
        stands_as_in_hangul("w1_ends_saved", edit, [41, 2, 378]);
    }
}

/// '다음 문단과 함께'인 표 문단은 제 줄이 쪽에 들어도 다음 문단이 안 들면 함께 넘어간다. 한/글이 저장한 줄에는 그 자리가 앞 간격(0 이 아님)으로 적혀 있다 — 여느 글 문단의 관문을 지나지 않는
/// 표 문단도 저장된 줄이 되돌아간 것을 보고 쪽을 연다. 못 보면 문단이 앞 쪽 끝에 남고 뒤 글이 그만큼 올라간다.
#[test]
fn a_table_paragraph_kept_with_the_next_opens_the_page_hangul_opened() {
    stands_as_in_hangul("n5_keep_saved", ("keep", false, None), [20, 1, 365]);
}

/// 배분·나눔 정렬 문단의 글자처럼 표: 남는 폭은 글자 뒤에만 나누고 표 뒤에는 주지 않는다. 보이는 글자가 없으면 벌리지 않는다 — 벌리면 표가 종이 밖(x 59,978)으로 나간다.
#[test]
fn tables_in_spread_lines_stand_where_hangul_puts_them() {
    stands_as_in_hangul("d1_dist", ("dist", false, None), [22, 0, 62]);
}

/// 쪽 맨 위에 넘어온 머리 문단 바로 뒤의 섞인 표 문단. 머리에 뒤 간격만 있으면(n*) 저장 자리에 맞추는 스냅이 흐름을 옮기지 않으면서 앞 줄의 꼬리(줄 간격)를 정산한 것으로 쳐서, 표 문단이
/// 그만큼(880) 올라갔다. 진행 자리는 늘 앞 문단의 끝이다.
#[test]
fn a_mixed_paragraph_starts_below_the_whole_line_before_it() {
    stands_as_in_hangul("t2_tail_saved", ("tail", false, None), [20, 0, 578]);
}

/// 저장된 쪽 나눔은 앞의 줄을 지워 자리가 생기면 까닭을 잃지만 파일에는 그대로 남는다. '다음 문단과 함께'로 넘어갔던 표 문단(사례 c)은 그때 앞 쪽으로 돌아온다. 저장 자리만 믿으면 다음 쪽에
/// 남아 켜기 전보다 나빠진다. 자리는 같은 줄을 지운 문서의 한/글 기록이다.
#[test]
fn a_lone_table_comes_back_when_a_line_above_it_is_deleted() {
    let mut core = sheet("n5_keep_saved");
    core.set_typeset_tail_deferral(true);
    settle(&mut core);
    // 지우기 전에는 다음 쪽 맨 위다.
    assert_eq!(drawn(&core).tables[&196][0][0], 12);
    let letters = core.document.sections[0].paragraphs[174].text.chars().count();
    core.delete_text_native(0, 174, 0, letters).unwrap();
    core.delete_paragraph_native(0, 174).unwrap();
    settle(&mut core);
    let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
    saved.paginate_if_needed();
    for core in [&core, &saved] {
        let made = drawn(core);
        for (para, want) in [(195, [11, 283, 52_263]), (196, [11, 283, 56_719])] {
            let got = made.tables[&para][0];
            assert!(got[0] == want[0] && (got[1] - want[1]).abs() <= NEAR_X && (got[2] - want[2]).abs() <= NEAR, "{para}: 한/글 {want:?} · 엔진 {got:?}");
        }
    }
    reset_tallies();
}
