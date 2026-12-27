//! [hwpx-cowork] 2026-12-25 6종 표가 든 시험지 마흔 장을 한/글 2022 가 놓은 자리와 견준다(`tests/fixtures/free_tables/`, 지어낸 글).
//!
//! 처음 177사례: 단 끝의 앵커, 겹침, 둘째 줄의 앵커, 옆 폭 1,436·1,440·1,776, 나뉜 어울림, 두 단, 앞 글 침범과 같은 쪽 다시 조판, 쪽 대기열, 단을 넘는 긴 문단,
//! 다음 단에서 조각이 기다릴 때의 글자처럼 표(`t6_wait`), 표를 키워 저장한 파일(`t7_grown` — `t1_side` 를 저장 줄이 있게 저장하고 표마다 첫 칸을 키웠다),
//! 위 간격이 있는 표 문단의 첫 줄이 다음 단으로 가는 것(`t9_before` — 문단째 넘으면 위 간격을 다시 주고, 나뉜 표에 밀린 줄이면 주지 않는다),
//! 열 쪽을 넘는 대기열과 조각이 기다리는데 오는 쪽 나누기(`t10_queue`),
//! 앞 표가 자라 쪽 끝의 글자처럼 표가 안 들게 되는 것(`t11_tail` → 칸에 Enter 셋을 넣어 저장한 `t12_tail`),
//! 그리고 독립 검토의 시험지 다섯(한/글이 다시 저장해 저장 줄이 있는 판): 쪽·종이 기준(`o4_page`), 저절로 넘어간 쪽 위의 표(`p1_natural`), 두 단에 섞어 흘린 문서(`d8_col2n`),
//! 여러 쪽에 나뉜 어울림(`o3_split`), 같은 자리의 개체가 쪽마다 있는 문서(`q4_twin`). 본문 글이 저마다 한 번씩만 그려지는지도 본다.
//! 넷째 고침의 다섯(모두 한/글이 다시 저장한 판): 앵커가 쪽의 3/4 아래로 밀려난 저장본에서 표가 이 쪽에 있었는지를 저장 줄로 가리는 것(`saved_lines.rs`) — 넓은 어울림·큰 표·종이
//! 기준(`y4_wide`), 표 위끝에 걸린 글자처럼 표·그림·큰 글자 줄(`n1_near`), 번호·여백 문단 옆, 앵커가 긴 문단 가운데, 앞 쪽에서 이어진 표 아래, 앵커와 함께 두는 표(`v1_here`),
//! 한 쪽의 늦은 표 둘(`v3_two`). 쪽 위 표가 있는 쪽의 문단 보호·다음 문단과 함께(`n4_keep`).
//! 어울림 표 옆 문단에 글자처럼 놓인 그림·도형(`n7_beside`·`v4_objs`).
//! 다섯째 고침의 여섯: 글과 글자처럼 표·사각형·그림이 한 문단에 든 꼴이 넘어온 조각 아래(`z1_after`), 어울림 옆(`z2_beside`), 쪽 끝에 걸친 나뉜 어울림 옆(`z3_cross`)에 올 때와, 남은 조각에
//! 밀린 줄·단의 첫 문단에서의 문단 보호와 외톨이줄(`z4_push`·`z6_kl`), 글 없이 글자처럼 개체가 여럿이거나 빈칸만 섞인 꼴(`z10_bare`). `z2_beside`·`z3_cross` 는 한/글이 다시 저장한 판이다.
//! 여섯째 고침의 셋(한/글이 다시 저장한 판): 넘어온 조각 아래에 300~5,061 이 남은 쪽의 빈 문단 하나·둘·넷과 앵커에 글이 있는 표(`t1_room`), 그 이웃과 넘어온 어울림 옆의 떠 있는 그림
//! 문단(`s5_near`), 표와 그림을 섞어 흘린 문서(`s3_flow`).
//! 6~9단계와 합치며 둘(한/글이 다시 저장한 판): '빈 줄 감추기'를 켠 구역에서 넘어온 조각 아래의 빈 줄(`u4_hide`), 단마다 각주가 있는 세 단(`y2_cols` — c3-10 부터 넷만).
//! 여덟째 고침의 여섯(`k3_twice`·`k5_parahold` 말고는 한/글이 다시 저장한 판): 글자처럼 표·그림이 안 들어가 앞 줄만 앞 쪽에 남는 문단이 어울림·나뉜 어울림·제한 끈 표(`k1_cross`)나 쪽 위·쪽 아래·다음 쪽 위의 쪽 기준
//! 표(`k2_cross`)와 한 쪽에 있을 때 — 한/글은 그 앞 줄의 높이에도 개체의 높이를 적는다. 줄바꿈 바로 뒤의 좁은 표가 제 줄에 앉는지도 여기서 본다. 넘어온 조각이 다음 쪽까지 채워 뒤 문단이 셋째 쪽에서 시작할 때의
//! 앞 간격(`k3_twice`), '앵커와 함께'인 쪽 기준 자리차지가 앵커 줄에 걸릴 때(`k4_hold`)와 같은 물음의 문단 기준 제한 끈 표(`k5_parahold`), '빈 줄 감추기'를 켠 구역에서 쪽을 채운 표 아래의 빈 줄(`k6_hide`). 이 여섯은 `review/s10/fix8/mkfix.mjs` 가 썼고, 채움 줄은 끝의 아홉 문단만 적었다.
//! 아홉째 고침의 둘(한/글이 다시 저장한 판): 떠 있는 표와 글자처럼 표가 한 문단에 섞인 여덟 꼴 가운데 일곱 × 앞에 나뉜 제한 끈 표·어울림·쪽 위 표·보통 표가 있는 여덟 자리(`x1_mixed`), 그 간격·세로 오프셋(`x2_sep`).
//! 정답은 한/글 기록이고 엔진 출력에서 뽑지 않았다(`runs/s10/impl/mkfix.mjs`, 뒤의 둘은 `runs/x/mkfix.mjs`). 두 단 시험지의 줄 x 는 한/글 기록이 단을 말하지 않아 보지 않는다.
use super::*;
use std::collections::BTreeMap;

pub(super) const PLACES: u16 = FLOATS | 1 << 6;
/// 쪽 나무는 0.1px(7.5HU)로 반올림된 값이다.
const NEAR: i32 = 12;

type Spot = (i32, i32, i32, i32);
#[derive(Debug, Default, PartialEq)]
pub(super) struct Sheet {
    /// (문단, 몇째 표) → 조각마다 (쪽, x, y, 높이).
    pub(super) tables: BTreeMap<(usize, usize), Vec<Spot>>,
    /// 문단 → 줄마다 (쪽, y, x).
    pub(super) lines: BTreeMap<usize, Vec<(i32, i32, i32)>>,
    /// 문단 → 그려진 글(빈칸 뺌).
    text: BTreeMap<usize, String>,
}

pub(super) fn drawn(core: &DocumentCore) -> Sheet {
    fn walk(node: &serde_json::Value, page: i32, origin: (f64, f64), inside: bool, out: &mut Sheet, seen: &mut BTreeMap<usize, Vec<usize>>) {
        let kind = node["type"].as_str().unwrap_or_default();
        if matches!(kind, "FootnoteArea" | "Header" | "Footer" | "MasterPage") {
            return;
        }
        let at = |key: &str| node["bbox"][key].as_f64().unwrap_or_default();
        let hu = |px: f64| (px * 75.0).round() as i32;
        let para = node["pi"].as_u64().unwrap_or(u64::MAX) as usize;
        if kind == "Table" {
            let controls = seen.entry(para).or_default();
            let control = node["ci"].as_u64().unwrap_or_default() as usize;
            if !controls.contains(&control) {
                controls.push(control);
            }
            out.tables.entry((para, control)).or_default().push((page, hu(at("x") - origin.0), hu(at("y") - origin.1), hu(at("h"))));
            return;
        }
        if kind == "TextLine" && !inside {
            out.lines.entry(para).or_default().push((page, hu(at("y") - origin.1), hu(at("x") - origin.0)));
            let runs = node["children"].as_array().into_iter().flatten().filter(|run| run["type"] == "TextRun");
            let text: String = runs.filter_map(|run| run["text"].as_str()).flat_map(str::chars).filter(|c| !c.is_whitespace()).collect();
            out.text.entry(para).or_default().push_str(&text);
            // 옛 길의 그리기는 표만 든 줄에서 표를 글줄 마디 안에 단다.
            for table in node["children"].as_array().into_iter().flatten().filter(|child| child["type"] == "Table") {
                walk(table, page, origin, inside, out, seen);
            }
            return;
        }
        for child in node["children"].as_array().into_iter().flatten() {
            walk(child, page, origin, inside, out, seen);
        }
    }
    let (mut out, mut seen) = (Sheet::default(), BTreeMap::new());
    for page in 0..core.page_count() {
        let tree: serde_json::Value = serde_json::from_str(&core.build_page_render_tree(page).unwrap().root.to_json()).unwrap();
        let body = core.pagination[0].pages[page as usize].layout.body_area;
        walk(&tree, page as i32, (body.x, body.y), false, &mut out, &mut seen);
    }
    // 부호 번호 → 문단 안에서 몇째 표.
    let tables = std::mem::take(&mut out.tables);
    for ((para, control), spots) in tables {
        let mut controls = seen[&para].clone();
        controls.sort_unstable();
        let nth = controls.iter().position(|c| *c == control).unwrap();
        out.tables.insert((para, nth), spots);
    }
    out
}

/// 한 물리 줄의 조각은 하나로 센다.
fn rows(lines: &[(i32, i32, i32)]) -> Vec<(i32, i32)> {
    let mut out: Vec<(i32, i32)> = Vec::new();
    for (page, y, _) in lines {
        if out.last().is_none_or(|last| last.0 != *page || (last.1 - y).abs() > NEAR) {
            out.push((*page, *y));
        }
    }
    out
}

fn numbers<const N: usize>(text: &str) -> [i32; N] {
    let mut parts = text.split(',').map(|part| part.parse().unwrap_or(i32::MIN));
    std::array::from_fn(|_| parts.next().unwrap())
}

#[test]
fn free_tables_and_the_text_beside_them_stand_where_hangul_puts_them() {
    stand_where_hangul_puts_them();
}

fn stand_where_hangul_puts_them() {
    let dir = format!("{}/tests/fixtures/free_tables", env!("CARGO_MANIFEST_DIR"));
    let answers = std::fs::read_to_string(format!("{dir}/hangul.txt")).unwrap();
    let mut open: Option<(String, Sheet, Vec<String>)> = None;
    let (mut case, mut base, mut cases) = (String::new(), 0, 0);
    let mut wrong: Vec<String> = Vec::new();
    for line in answers.lines().filter(|line| !line.starts_with('#')) {
        let parts: Vec<&str> = line.split(' ').collect();
        if parts[0] == "C" {
            if open.as_ref().is_none_or(|sheet| sheet.0 != parts[1]) {
                let mut core = DocumentCore::from_bytes(&std::fs::read(format!("{dir}/{}.hwpx", parts[1])).unwrap()).unwrap();
                core.paginate_if_needed();
                let bare = |c: &char| *c > '\u{1F}' && *c != '\u{FFFC}' && !c.is_whitespace();
                let texts = core.document.sections[0].paragraphs.iter().map(|para| para.text.chars().filter(bare).collect()).collect();
                open = Some((parts[1].to_owned(), drawn(&core), texts));
            }
            let sheet = &open.as_ref().unwrap().1;
            case = format!("{} {}", parts[1], parts[2]);
            base = sheet.lines.get(&parts[3].parse().unwrap()).map_or(0, |lines| lines[0].0);
            cases += 1;
            continue;
        }
        let (name, sheet, texts) = open.as_ref().unwrap();
        let para: usize = parts[1].parse().unwrap();
        if parts[0] == "T" {
            let want: Vec<[i32; 4]> = parts[3..].iter().map(|text| numbers(text)).collect();
            let got = sheet.tables.get(&(para, parts[2].parse().unwrap())).cloned().unwrap_or_default();
            let same = want.len() == got.len()
                && want.iter().zip(&got).all(|(w, g)| {
                    w[0] == g.0 - base && (w[1] - g.1).abs() <= NEAR && (w[2] - g.2).abs() <= NEAR && (w[3] - g.3).abs() <= NEAR
                });
            if !same {
                wrong.push(format!("{case}: 문단 {para} 표 — 한/글 {want:?}, 엔진 {got:?}(쪽 − {base})"));
            }
            continue;
        }
        // 글자처럼 표가 든 줄은 글줄 마디가 없다 — 표 자리로 이미 보았다.
        let Some(got) = sheet.lines.get(&para) else {
            if !sheet.tables.contains_key(&(para, 0)) {
                wrong.push(format!("{case}: 문단 {para} 줄이 없다"));
            }
            continue;
        };
        if sheet.text.get(&para).is_some_and(|text| *text != texts[para]) {
            wrong.push(format!("{case}: 문단 {para} 의 글이 한 번씩 그려지지 않는다 — {} 자 ↔ {} 자", sheet.text[&para].chars().count(), texts[para].chars().count()));
        }
        let want: Vec<[i32; 3]> = parts[2..].iter().map(|text| numbers(text)).collect();
        let lines: Vec<(i32, i32, i32)> = want.iter().map(|w| (w[0] + base, w[1], w[2])).collect();
        let (mut hangul, engine) = (rows(&lines), rows(got));
        let near = |a: &(i32, i32), page: i32, y: i32| a.0 == page && (a.1 - y).abs() <= NEAR;
        // 이 문단의 표가 그 줄 위끝에 앉아 있으면 그 왼끝.
        let table_left = |row: &(i32, i32)| sheet.tables.range((para, 0)..(para + 1, 0)).flat_map(|(_, spots)| spots).find(|spot| near(row, spot.0, spot.2)).map(|spot| spot.1);
        if hangul.len() > engine.len() {
            // 글줄과 표만 든 줄이 함께 있는 문단(줄바꿈 뒤의 표): 표만 든 줄은 그 자리에 이 문단의 표가 앉아 있을 때만 뺀다.
            let seated = |row: &(i32, i32)| table_left(row).is_some();
            hangul.retain(|row| engine.iter().any(|own| near(row, own.0, own.1)) || !seated(row));
        }
        let same = hangul.len() == engine.len() && hangul.iter().zip(&engine).all(|(a, b)| a.0 == b.0 && (a.1 - b.1).abs() <= NEAR);
        // 두 단 시험지가 아니면 줄 왼끝도(폭 0 인 줄은 빼고). 들여쓰거나 내어쓴 줄의 글 상자는 그만큼(시험지의 문단 모양) 안에서 시작한다.
        let indent = if case.ends_with("-num") { 1_500 } else if !case.ends_with("-ind") { 0 } else if name == "v1_here" { 2_000 } else { 1_000 };
        let left = name.starts_with("t2") || name.starts_with("t4") || name.starts_with("d8") || name.starts_with("y2") || case.contains(" col-") || lines.len() != got.len()
            // 표로 시작하는 줄의 글 마디는 표 뒤에서 시작한다 — 표의 왼끝으로 본다.
            || lines.iter().zip(got).all(|(a, b)| a.2 == i32::MIN || (a.2 - b.2).abs() <= NEAR + indent || table_left(&(a.0, a.1)).is_some_and(|left| (a.2 - left).abs() <= NEAR));
        if !same || !left {
            wrong.push(format!("{case}: 문단 {para} 줄 — 한/글 {lines:?}, 엔진 {got:?}"));
        }
    }
    assert_eq!(cases, 1323);
    assert!(wrong.is_empty(), "다름 {}\n{}", wrong.len(), wrong.iter().take(20).cloned().collect::<Vec<_>>().join("\n"));
}
