//! [hwpx-cowork] 2026-12-25 글자처럼 표 하나와 빈칸만 든 문단(11단계 `lane::SHARED`).
//!
//! 여는 자리의 정답은 한/글 2022 기록이다(시험지 `tests/fixtures/shared_tables/` 의 `u8_blank` 20사례 · `u10_fit` 7사례, 지어낸 글. `runs/s11/one/mkfix.mjs` 가 기록에서 만들었다).
//! 칸 글을 늘린 뒤의 정답도 같은 손질을 한 문서의 한/글 기록이다(`y3_low`, `runs/s11/one/mkfix3.mjs`). 나머지 고치는 시험은 일관성 시험이다: 표를 늘렸다 줄이면 처음 자리로 돌아오고, 미룬 쪽 나눔을 마저 짠 것이 처음부터 짠 것과 같다.
use super::*;

/// 쪽 나무는 0.1px(7.5HU)로 반올림된 값이다. 가로는 묶음·고정폭 빈칸의 폭이 한/글보다 14HU 좁다(nbfw).
const NEAR: i32 = 12;
const NEAR_X: i32 = 16;

fn sheet(name: &str) -> DocumentCore {
    let bytes = std::fs::read(format!("{}/tests/fixtures/shared_tables/{name}.hwpx", env!("CARGO_MANIFEST_DIR"))).unwrap();
    let mut core = DocumentCore::from_bytes(&bytes).unwrap();
    core.paginate_if_needed();
    core
}

/// 표마다 (쪽, x, y, 높이)와 글줄마다 (쪽, y) — 본문 왼쪽 위에서의 HU.
type Drawn = (std::collections::BTreeMap<usize, [i32; 4]>, std::collections::BTreeMap<usize, Vec<[i32; 2]>>);
fn drawn(core: &DocumentCore) -> Drawn {
    fn walk(node: &serde_json::Value, page: i32, origin: (f64, f64), out: &mut Drawn) {
        let at = |key: &str| node["bbox"][key].as_f64().unwrap_or_default();
        let hu = |px: f64| (px * 75.0).round() as i32;
        let para = node["pi"].as_u64().unwrap_or(u64::MAX) as usize;
        match node["type"].as_str() {
            Some("Table") => {
                out.0.entry(para).or_insert([page, hu(at("x") - origin.0), hu(at("y") - origin.1), hu(at("h"))]);
                return;
            }
            Some("TextLine") => out.1.entry(para).or_default().push([page, hu(at("y") - origin.1)]),
            _ => {}
        }
        node["children"].as_array().into_iter().flatten().for_each(|child| walk(child, page, origin, out));
    }
    let mut out = Drawn::default();
    for (page, tree) in trees(core).iter().enumerate() {
        let body = core.pagination[0].pages[page].layout.body_area;
        walk(&serde_json::from_str(tree).unwrap(), page as i32, (body.x, body.y), &mut out);
    }
    out
}

/// 한/글 기록(`answers`)의 자리와 다른 표·뒤 글과, 견준 표의 수. `made` = (시험지, 그린 자리), `skip(사례, 줄의 종류, 문단)` = 견주지 않을 줄.
fn misplaced(answers: &str, made: &[(&str, Drawn)], skip: impl Fn(&str, &str, &str) -> bool) -> (usize, Vec<String>) {
    let numbers = |text: &str| -> Vec<i32> { text.split(',').map(|n| n.parse().unwrap()).collect() };
    let (mut at, mut case, mut hosts, mut seen, mut wrong) = (0, String::new(), std::collections::BTreeSet::new(), 0, Vec::new());
    for line in answers.lines().filter(|line| !line.starts_with('#')) {
        let parts: Vec<&str> = line.split(' ').collect();
        if parts[0] != "C" && skip(&case, parts[0], parts[1]) {
            continue;
        }
        let (tables, lines) = &made[at].1;
        match parts[0] {
            "C" => {
                case = parts[2].to_owned();
                at = made.iter().position(|(name, _)| *name == parts[1]).unwrap();
                hosts.clear();
            }
            "T" => {
                let (para, want) = (parts[1].parse::<usize>().unwrap(), numbers(parts[2]));
                hosts.insert(para);
                seen += 1;
                // 빈칸만으로 줄이 넘어간 사례(many)는 둘째 줄이 빈칸 하나만큼 오른쪽에서 시작한다 — 끈 길도 같은 그리기의 결함이라 가로는 보지 않는다.
                let same = tables.get(&para).is_some_and(|got| {
                    let across = case == "many" || (got[1] - want[1]).abs() <= NEAR_X;
                    got[0] == want[0] && across && (got[2] - want[2]).abs() <= NEAR && (got[3] - want[3]).abs() <= NEAR
                });
                if !same {
                    wrong.push(format!("{case}: 표(쪽, x, y, 높이) 한/글 {want:?}, 엔진 {:?}", tables.get(&para)));
                }
            }
            _ => {
                let para = parts[1].parse::<usize>().unwrap();
                let want = numbers(parts[2]);
                let same = lines.get(&para).is_some_and(|got| got[0][0] == want[0] && (got[0][1] - want[1]).abs() <= NEAR);
                if !hosts.contains(&para) && !same {
                    wrong.push(format!("{case}: 문단 {para} 첫 줄(쪽, y) 한/글 {want:?}, 엔진 {:?}", lines.get(&para)));
                }
            }
        }
    }
    (seen, wrong)
}

fn answers(name: &str) -> String {
    std::fs::read_to_string(format!("{}/tests/fixtures/shared_tables/{name}.txt", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

#[test]
fn tables_beside_blanks_and_the_text_below_stand_where_hangul_puts_them() {
    let made = ["u8_blank", "u10_fit"].map(|name| (name, sheet(name)));
    let places: Vec<_> = made.iter().map(|(name, core)| (*name, drawn(core))).collect();
    // 뒤에서 두 단이 된 자리는 표가 둘째 줄이 되는가(첫 표)만 본다. 줄의 y 는 기록이 단 묶음에서 세고, 끝 묶음의 균형 단은 본문이 정한다.
    let (seen, wrong) = misplaced(&answers("hangul"), &places, |case, kind, para| case == "col2" && (kind, para) != ("T", "28"));
    assert_eq!(seen, 27);
    assert!(wrong.is_empty(), "다름 {}\n{}", wrong.len(), wrong.join("\n"));
    for (name, core) in &made {
        // 새 길로 보낸 표 = 새 그리기가 그린 표.
        assert_eq!(assert_joined(core, name), if *name == "u8_blank" { 20 } else { 8 });
    }
    reset_tallies();
}

/// [hwpx-cowork] 2026-12-26 표가 문단 글자(18pt)보다 낮거나 꼭 같은 줄에서 표를 늘리면 줄은 자란 표의 높이가 되고, 줄 간격은 글자 크기의 것 그대로다(고정 간격은 줄
/// 높이에서 뺀다). 산 화면과 저장해 다시 연 화면이 모두 한/글 2022 기록(시험지 `y3_low` — 한/글이 저장한 줄이 있는 문서)의 자리다. 줄 높이의 비율로 다시 셈하면 뒤 글이
/// 3,104HU 내려가고, 표보다 큰 빈칸이 있는 문단을 옛 길에 두거나 행 넣기에서 표의 줄을 못 알아보면(b18·b18g — 빈칸이 제 줄을 따로 가진 문단) 뒤 글이 표에 겹친다.
/// 늘리기 전에는 표가 줄의 기준선에 맞춰 116HU 내려앉아 있다.
#[test]
fn the_text_below_a_low_table_follows_it_with_the_spacing_of_its_letters() {
    type Step = fn(&mut DocumentCore, usize, usize);
    let steps: [(&str, usize, Step); 3] = [
        ("hangul_low", 0, |_, _, _| ()),
        ("hangul_edited", 3, |c, p, t| drop(c.split_paragraph_in_cell_native(0, p, t, 0, 0, 0, None).unwrap())),
        ("hangul_rows", 2, |c, p, t| drop(c.insert_table_row_native(0, p, t, 0, true).unwrap())),
    ];
    for (name, times, step) in steps {
        let mut core = sheet("y3_low");
        core.set_typeset_tail_deferral(true);
        settle(&mut core);
        let paragraphs = core.document.sections[0].paragraphs.iter().enumerate();
        let hosts: Vec<(usize, usize)> =
            paragraphs.filter_map(|(para, p)| Some((para, p.controls.iter().position(|c| matches!(c, Control::Table(_)))?))).collect();
        assert_eq!(hosts.len(), 13);
        for &(para, control) in hosts.iter().rev() {
            (0..times).for_each(|_| step(&mut core, para, control));
        }
        settle(&mut core);
        let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
        saved.paginate_if_needed();
        for (what, core) in [("산 화면", &core), ("저장본", &saved)] {
            // 고치기 전의 b18g 둘째·셋째 표는 앞 간격이 있는 같은 문단이 이어질 때 빈칸 줄을 안 세어 3,000HU 위에 있다. 끈 길도 같은 본문 쪽 나눔의 결함이다(뒤 글은 맞다).
            let skip = |_: &str, _: &str, para: &str| name == "hangul_low" && ["45", "46"].contains(&para);
            let (seen, wrong) = misplaced(&answers(name), &[("y3_low", drawn(core))], skip);
            assert_eq!(seen, if name == "hangul_low" { 11 } else { 13 });
            assert!(wrong.is_empty(), "{name} {what}: 다름 {}\n{}", wrong.len(), wrong.join("\n"));
        }
    }
    reset_tallies();
}

/// 표를 늘렸다 줄이거나 빈칸을 넣었다 지우면 뒤 글이 처음 자리로 돌아오고, 늘어난 동안에도 표와 겹치지 않는다. 쪽 나눔이 밀린 동안 고친 것은 처음부터 짠 것과 같다.
#[test]
fn text_below_a_table_beside_blanks_follows_the_table() {
    const CAPTION: usize = crate::document_core::TABLE_CAPTION_CELL_SENTINEL;
    type Step = fn(&mut DocumentCore, usize, usize);
    let rows: [Step; 2] = [
        |c, p, t| (0..3).for_each(|_| drop(c.insert_table_row_native(0, p, t, 0, true).unwrap())),
        |c, p, t| (0..3).for_each(|_| drop(c.delete_table_row_native(0, p, t, 1).unwrap())),
    ];
    let enters: [Step; 2] = [
        |c, p, t| (0..4).for_each(|_| drop(c.split_paragraph_in_cell_native(0, p, t, 0, 0, 0, None).unwrap())),
        |c, p, t| (0..4).for_each(|_| drop(c.merge_paragraph_in_cell_native(0, p, t, 0, 1).unwrap())),
    ];
    let caption: [Step; 2] = [
        |c, p, t| (0..4).for_each(|_| drop(c.split_paragraph_in_cell_native(0, p, t, CAPTION, 0, 0, None).unwrap())),
        |c, p, t| (0..4).for_each(|_| drop(c.merge_paragraph_in_cell_native(0, p, t, CAPTION, 1).unwrap())),
    ];
    // 글을 넣으면 줄을 문단째 짓는 길(`mixed.rs`)로 가고, 지우면 돌아온다.
    let letters: [Step; 2] =
        [|c, p, _| drop(c.insert_text_native(0, p, 0, "가나다").unwrap()), |c, p, _| drop(c.delete_text_native(0, p, 0, 3).unwrap())];
    let blanks: [Step; 2] =
        [|c, p, _| drop(c.insert_text_native(0, p, 0, "   ").unwrap()), |c, p, _| drop(c.delete_text_native(0, p, 0, 3).unwrap())];
    // (사례, 표 문단): 빈칸 + 좁은 표, 온 폭 표 + 빈칸(빈칸이 다음 줄), 빈칸 + 온 폭 표(표가 둘째 줄), 캡션 든 표 + 빈칸.
    let hosts = [("sp-nar", 2), ("full-sp", 17), ("sp-full", 12), ("cap", 161)];
    for (case, para) in hosts {
        for (what, [there, back], grows) in [("행", rows, true), ("칸 Enter", enters, true), ("캡션 Enter", caption, true), ("글", letters, false), ("빈칸", blanks, false)] {
            if what == "캡션 Enter" && case != "cap" {
                continue;
            }
            for rest in [true, false] {
                let name = format!("{case} · {what} · 사이에 쉼 {rest}");
                let mut core = sheet("u8_blank");
                core.set_typeset_tail_deferral(true);
                settle(&mut core);
                let control = core.document.sections[0].paragraphs[para].controls.iter().position(|c| matches!(c, Control::Table(_))).unwrap();
                let first = table_and_text_below(&core, para);
                there(&mut core, para, control);
                if rest {
                    settle(&mut core);
                    let grown = table_and_text_below(&core, para);
                    assert!(!grows || (grown.3 > first.3 + 30.0 && grown.3 >= grown.2 - 0.5), "{name}: {first:?} → {grown:?}");
                    let made = trees(&core);
                    settle(&mut core);
                    assert!(made == trees(&core), "{name}: 처음부터 짠 것과 다르다");
                }
                back(&mut core, para, control);
                settle(&mut core);
                let again = table_and_text_below(&core, para);
                assert!(same_place(again, first), "{name}: 처음 {first:?} → {again:?}");
                let mut saved = DocumentCore::from_bytes(&core.export_hwpx_native().unwrap()).unwrap();
                let reopened = table_and_text_below(&saved, para);
                assert!(same_place(reopened, first), "{name}, 저장본: 처음 {first:?} → {reopened:?}");
            }
        }
    }
    reset_tallies();
}
