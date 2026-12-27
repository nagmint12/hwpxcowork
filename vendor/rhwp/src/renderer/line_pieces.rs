//! [hwpx-cowork] 2026-11-27 줄 조각·빈 앵커 — 저장 줄 대조·한 물리 줄의 조각·재시도·
//! 차지 상자 접촉·조각 편집을 모은 한 모듈.
//!
//! 좌표는 모두 `i32` HU 다. px 는 부르는 쪽에서만 바꾼다.
//! 차례 1(이 모듈의 첫 조각): 저장 줄 승인 + 조각 편집.
//! 빈 앵커 판정은 차례 2 에서 이 모듈에 더했다.

use crate::model::paragraph::LineSeg;

/// 한 물리 줄(FIRST..LAST 묶음)의 조각 범위들.
fn physical_rows(segs: &[LineSeg]) -> Option<Vec<std::ops::Range<usize>>> {
    let mut rows = Vec::new();
    let mut start = 0usize;
    while start < segs.len() {
        //
        if !segs[start].is_first_segment() {
            return None;
        }
        let last = segs[start..].iter().position(LineSeg::is_last_segment)?;
        rows.push(start..start + last + 1);
        start += last + 1;
    }
    Some(rows)
}

/// [hwpx-cowork] 2026-11-27 줄 조각: 저장 줄 승인 — 차수 뒤 줄 다시 나눔.
///
/// 규칙: 물리 줄마다 새로 정한 조각(`planned`)과 저장 줄 묶음(`stored`)의 **조각 수**와 조각마다의 **시작·폭**
/// (`horzpos`·`horzsize`, 허용 오차 없이 같음)이 모두 같으면 저장 줄의 글 나눔·메트릭을 그대로 쓰고, 그 줄의 세로 자리는
/// 새로 진행한 y(`planned` 의 그 물리 줄 vpos — 방금 확정한 진행 y)로 쓴다. 어느 하나라도
/// 다르면 저장 줄을 갱신하지 않는다(`None` — 부른 쪽은 새로 지은 줄을 쓴다). 저장 줄의 vpos 사다리(앞 문단 끝 + 간격)와 흐름 자리를
/// 견주지 않는다 — 한/글 2022 도 줄 자리를 저장 vpos 로 정하지 않는다.
/// 물리 줄 수가 다르면(글 나눔이 갈림) 같은 줄이 없으므로 `None`.
pub(crate) fn approve_stored_rows(stored: &[LineSeg], planned: &[LineSeg]) -> Option<Vec<LineSeg>> {
    let stored_rows = physical_rows(stored)?;
    let planned_rows = physical_rows(planned)?;
    if stored_rows.len() != planned_rows.len() {
        return None;
    }
    let mut out = Vec::with_capacity(stored.len());
    for (s, p) in stored_rows.iter().zip(&planned_rows) {
        let (s, p) = (&stored[s.clone()], &planned[p.clone()]);
        // 조각 수, 조각마다 시작·폭.
        if s.len() != p.len()
            || s.iter().zip(p).any(|(s, p)| {
                !stored_piece_matches(&(p.column_start..p.column_start.saturating_add(p.segment_width)), s, 0)
            })
        {
            return None;
        }
        // 같은 y 를 그 묶음의 모든 조각에 쓴다.
        let y = p[0].vertical_pos;
        out.extend(s.iter().map(|seg| {
            let mut seg = seg.standing();
            seg.vertical_pos = y;
            seg
        }));
    }
    Some(out)
}

/// [hwpx-cowork] 2026-11-29 K9d(n40 위): 깎이지 않은 틀(줄마다 배제 없음)의 저장 줄 승인 — 차수 뒤 줄 다시 나눔.
///
/// 저장 줄 승인은 물리 줄 n 마다 그 줄 y 의 조각 후보와 저장 줄 묶음 n 을 견준다(조각 수·시작·폭).
/// 글 나눔은 견주지 않는다 — 맞으면 저장 줄(글 나눔·메트릭)을 그대로 두고, 실패한 줄만 다시 짓는다. 배제가 없는 틀에서는 줄의
/// 후보가 y 와 무관하다(계획의 줄 n 조각, 계획 줄이 모자라면 마지막 줄의 조각 — 첫 줄 뒤 조각은 모두 같다). 그래서 우리 글 나눔(`fill_frame`)의
/// 줄 수가 저장 줄과 달라도(글자 폭 셈 차이로 한 줄이 둘이 됨 — mwmovzmt 2/87 차례 줄) 저장 줄마다 후보와 같으면 승인한다.
/// y = 진행 y: 첫 줄은 계획 첫 줄의 y, 다음 줄은 앞 줄 y + 저장 사다리의 줄 사이(승인된 줄의 메트릭으로 줄 간격만큼 전진한 값).
/// 저장 사다리가 문단 안에서 되돌아가면(쪽·단 바뀜) 줄 사이를 알 수 없으므로 승인하지 않는다(`None`).
pub(crate) fn approve_stored_rows_uncarved(stored: &[LineSeg], planned: &[LineSeg]) -> Option<Vec<LineSeg>> {
    let stored_rows = physical_rows(stored)?;
    let planned_rows = physical_rows(planned)?;
    let last = planned_rows.len().checked_sub(1)?;
    let mut out = Vec::with_capacity(stored.len());
    let y0 = planned[planned_rows[0].start].vertical_pos;
    let v0 = stored[stored_rows[0].start].vertical_pos;
    let mut prev_v = v0;
    let mut advance = 0;
    for (i, s) in stored_rows.iter().enumerate() {
        let p = &planned[planned_rows[i.min(last)].clone()];
        let s = &stored[s.clone()];
        // 조각 수, 조각마다 시작·폭.
        if s.len() != p.len()
            || s.iter().zip(p).any(|(s, p)| {
                !stored_piece_matches(&(p.column_start..p.column_start.saturating_add(p.segment_width)), s, 0)
            })
        {
            return None;
        }
        let v = s[0].vertical_pos;
        // [hwpx-cowork] 2026-12-25 앞 줄과 같은 자리의 다른 줄도 다음 쪽의 줄이다 — 각주가 가득 찬 쪽마다 한 줄씩 놓이면 줄마다 0 이다(한/글 2022 시험지 `c13_split` 문단 8: 0 · 0).
        // 승인하면 두 줄이 한 자리에 겹쳐 그려진다.
        if v < prev_v || i > 0 && v == prev_v && advance > 0 {
            return None;
        }
        prev_v = v;
        advance = s[0].line_height.saturating_add(s[0].line_spacing);
        // 같은 y 를 그 묶음의 모든 조각에 쓴다.
        let y = y0.saturating_add(v - v0);
        out.extend(s.iter().map(|seg| {
            let mut seg = seg.standing();
            seg.vertical_pos = y;
            seg
        }));
    }
    Some(out)
}

/// [hwpx-cowork] 2026-11-27 줄 조각: 저장 조각 하나가 새로 정한 조각과 같은가 — 차수 뒤 줄 다시 나눔의 조각마다 대조(`horzpos`·`horzsize`,
/// 허용 오차 없음). 저장 줄 승인의 한 규칙이라 본문 프레임의 저장 줄 받기(`LayoutFrame::try_admit_stored_rows_with_storage`)도
/// 이것을 쓴다. `origin_shift` 는 프레임이 원점을 보류했을 때의 첫 조각 이동량 — 원점이 확정이면 0 이다.
/// 글자 모양·커닝으로 줄 경계가 다른 것이나 단 폭 양자화(`ParagraphBox::body`)를 여기서 흡수하지 않는다.
pub(crate) fn stored_piece_matches(piece: &Range<i32>, stored: &LineSeg, origin_shift: i32) -> bool {
    let (Some(start), Some(end)) = (piece.start.checked_add(origin_shift), piece.end.checked_add(origin_shift)) else {
        return false;
    };
    start == stored.column_start
        && stored.column_start.checked_add(stored.segment_width).is_some_and(|stored_end| end == stored_end)
}

// ── 조각 B: 한 물리 줄의 가로 조각 — 목록 순회 · 차지 상자 접촉 · 조각 편집 ──

use crate::renderer::list_layout::{Blocker, Push, Wrap};
use crate::storage::Storage;
use std::ops::Range;

///
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TextFlow {
    BothSides,
    LeftOnly,
    RightOnly,
    LargestOnly,
}

/// 쪽 배치 목록의 기록 하나가 이 줄에 주는 입력(차지 상자는 줄 상자와 같은 축의 HU).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CarveRecord {
    /// 차지 상자 가로 [L, R) — 배치 자리 + 차지 폭.
    pub(crate) horizontal: Range<i32>,
    /// 차지 상자 진행축 [시작, 아래) — 배치 자리 + 차지 높이.
    pub(crate) vertical: Range<i32>,
    pub(crate) flow: TextFlow,
    /// [hwpx-cowork] 2026-12-23 자리차지 개체인가 — 가로로 조금이라도 걸리면 줄 전체를 막는다(좌우에 조각을 남기지 않음).
    /// 본문 입력(`FrameExclusion`)은 자리차지도 단 폭 배제로 바꿔 싣는다 — 새 길의 6종 표(`FrameExclusionPolicy::TopBottom`)만 참이다.
    pub(crate) top_bottom: bool,
    /// 다음 조각이 남은 개체(목록 조판의 `Blocker::more`).
    /// 본문 입력에서는 새 길의 6종 표만 켠다(`FrameExclusion::more`).
    pub(crate) placed_split_flag: bool,
    /// [hwpx-cowork] 2026-11-27 줄 조각(2-b): 이 기록의 개체가 지금 줄 문단의 빈 앵커 특례 개체인가 — 부르는 쪽이
    /// `empty_anchor_line_stays` 로 정하고(문단의 첫 물리 줄, 호출 진입 때 정해 같은 호출의 재시도에도 유지), 이 기록이 막아 최소 폭 미달이 되면 확정.
    pub(crate) empty_anchor: bool,
}

crate::storage::clone_copy!(TextFlow, Push);
crate::storage::clone_fields!(CarveRecord, {horizontal, vertical, flow, top_bottom, placed_split_flag, empty_anchor});

impl CarveRecord {
    /// [hwpx-cowork] 2026-12-23 목록 조판의 막는 개체 → 깎기 기록. 글 뒤·글 앞 개체는 줄을 막지 않으므로 `None`(한/글도 배치 목록에서
    /// 건너뛴다). `Blocker` 에는 글 흐름(양쪽·왼쪽·오른쪽·큰 쪽)이 없어 부르는 쪽이 개체를 보고 준다 — 자리차지에는 쓰이지 않는다.
    pub(crate) fn from_blocker(blocker: &Blocker, flow: TextFlow) -> Option<Self> {
        let top_bottom = match blocker.wrap {
            Wrap::Square => false,
            Wrap::TopBottom => true,
            Wrap::Behind | Wrap::Front => return None,
        };
        Some(Self {
            horizontal: blocker.x..blocker.x.saturating_add(blocker.w),
            vertical: blocker.y..blocker.y.saturating_add(blocker.h),
            flow,
            top_bottom,
            placed_split_flag: blocker.more,
            empty_anchor: false,
        })
    }
}

/// 상대 위치 분류(조각 [a,b) 대 차지 [L,R)). 명시 비교가 만드는 값은 0–5.
fn piece_class(piece: &Range<i32>, l: i32, r: i32) -> u8 {
    let (a, b) = (piece.start, piece.end);
    if a < l && r < b {
        5 // 내부 절단
    } else if b <= l {
        0 // 앞
    } else if r < b {
        if r > a {
            3 // 오른쪽이 남음
        } else {
            4 // 뒤
        }
    } else if a < l {
        1 // 왼쪽이 남음
    } else {
        2 // 전체 덮음
    }
}

/// [hwpx-cowork] 조각 편집 — 차지 [L,R) 와 글 흐름 모드로 조각을 고치고 결과 깃발(bool)을
/// 낸다. 조각은 왼쪽에서 오른쪽 차례이고, 모드에 따라 그 자리에서 끝나 그 뒤 조각은 보지 않는다.
pub(crate) fn edit_pieces<S: Storage>(
    pieces: &mut Vec<Range<i32>>,
    l: i32,
    r: i32,
    flow: TextFlow,
    storage: &S,
) -> Result<bool, S::Error> {
    let mut acc = false;
    let mut i = 0usize;
    while i < pieces.len() {
        let class = piece_class(&pieces[i], l, r);
        match (flow, class) {
            // 앞 조각 — 다음으로.
            (TextFlow::BothSides | TextFlow::LeftOnly | TextFlow::LargestOnly, 0) => {}
            // 오른쪽 가림 → 끝 L, 덮음 → 끝 a(폭 0). 다음 조각 검사.
            (TextFlow::BothSides | TextFlow::LargestOnly, 1) => {
                pieces[i].end = l;
                acc = true;
            }
            (TextFlow::BothSides | TextFlow::LargestOnly, 2) => {
                pieces[i].end = pieces[i].start;
                acc = true;
            }
            // 왼쪽 가림 → 시작 R, 바로 참. 오른쪽만은 내부 절단도 같다.
            (TextFlow::BothSides | TextFlow::LargestOnly, 3) | (TextFlow::RightOnly, 3 | 5) => {
                pieces[i].start = r;
                return Ok(true);
            }
            // 개체 뒤 조각 → 바로 누적값(그 조각과 뒤 조각은 그대로).
            (TextFlow::BothSides | TextFlow::RightOnly | TextFlow::LargestOnly, 4) => return Ok(acc),
            // 양쪽 내부 → [a,L) 와 [R,b) 로 나눔, 참. (할당 실패는 Storage 오류로 올라간다.)
            (TextFlow::BothSides, 5) => {
                storage.reserve(pieces, 1)?;
                let right = r..pieces[i].end;
                pieces[i].end = l;
                pieces.insert(i + 1, right);
                return Ok(true);
            }
            // 큰 쪽 내부 — 왼쪽 폭 ≥ 오른쪽 폭이고 왼쪽 폭 ≠ 1440 이면 왼쪽, 아니면 오른쪽. 참.
            (TextFlow::LargestOnly, 5) => {
                let left_width = l - pieces[i].start;
                let right_width = pieces[i].end - r;
                if left_width >= right_width && left_width != 1440 {
                    pieces[i].end = l;
                } else {
                    pieces[i].start = r;
                }
                return Ok(true);
            }
            // 왼쪽만 — 오른쪽 가림·내부면 끝 L, 이 조각까지만 남김. 참.
            (TextFlow::LeftOnly, 1 | 5) => {
                pieces[i].end = l;
                pieces.truncate(i + 1);
                return Ok(true);
            }
            // 왼쪽만 — 덮음·왼쪽 가림·뒤면 이 조각 앞까지만 남김(첫 조각이면 0개). 참.
            (TextFlow::LeftOnly, _) => {
                pieces.truncate(i);
                return Ok(true);
            }
            // 오른쪽만 — 앞·오른쪽 가림·덮음은 폭 0(시작 자리)으로 두고 다음으로.
            (TextFlow::RightOnly, _) => {
                pieces[i].end = pieces[i].start;
                acc = true;
            }
            // 큰 쪽·양쪽의 나머지 분류는 위에서 모두 받는다.
            (TextFlow::BothSides | TextFlow::LargestOnly, _) => unreachable!("wrap_piece_carve 분류 {class}"),
        }
        i += 1;
    }
    // 조각을 다 보면 양쪽·큰 쪽은 누적값, 왼쪽만은 거짓, 오른쪽만은 참.
    Ok(match flow {
        TextFlow::LeftOnly => false,
        TextFlow::RightOnly => true,
        TextFlow::BothSides | TextFlow::LargestOnly => acc,
    })
}

/// 한 시도의 결과 — 조각, 개체가 제안한 다음 y(모은 y, 없으면 `None` = −1), 최소 폭 이상 조각 유무, 밀림 상태.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LineTry {
    pub(crate) pieces: Vec<Range<i32>>,
    pub(crate) next_y: Option<i32>,
    pub(crate) adequate: bool,
    /// [hwpx-cowork] 2026-12-23 밀림 상태: 개체가 조각을 고쳤으면 `Down`(1), 이 줄부터 다음 조각이면 `Next`(2).
    /// 손대지 않았으면 `None` — 부르는 쪽이 앞 상태를 그대로 둔다.
    pub(crate) push: Option<Push>,
    /// [hwpx-cowork] 2026-11-27: 빈 앵커 특례로 줄 상자 왼쪽 폭 0 조각 하나를 확정했는가(그 줄은 개체 아래로 밀리지 않음).
    pub(crate) empty_anchor: bool,
}

/// [hwpx-cowork] 2026-11-27 줄 조각: 줄 상자 `line_box`, 줄 [top, bottom) 에 대해 기록을 배치 순서로 훑어 조각을 낸다
/// — 줄 자리 깎기의 한 시도. 각 기록은 가로로 줄 상자와 겹치고(반열린 구간) 진행축으로 줄과 겹칠 때
///
/// 모은 y 는 더 이른 값. 고친 뒤 최소 폭 이상 조각이 하나도 없으면 순회를 멈춘다. 끝으로 조각이 둘 이상이면 최소 폭
/// 미만 조각을 지운다(하나만 남으면 좁아도 둔다). 격자는 0 으로 둔다 — 가로·세로 격자는 줄 메트릭에서 다룬다.
pub(crate) fn carve_line<'r, S: Storage>(
    line_box: Range<i32>,
    top: i32,
    bottom: i32,
    minimum_width: i32,
    records: impl IntoIterator<Item = &'r CarveRecord>,
    storage: &S,
) -> Result<LineTry, S::Error> {
    let mut pieces = storage.vec(1)?;
    pieces.push(line_box.clone());
    let minimum_width = minimum_width.max(0);
    let mut next_y: Option<i32> = None;
    let mut adequate = line_box.end - line_box.start >= minimum_width;
    let mut push = None;
    for record in records {
        let (l, r) = (record.horizontal.start, record.horizontal.end);
        let (v0, v1) = (record.vertical.start, record.vertical.end);
        // 가로로 줄 상자와 겹치는가(개체 x < 줄 오른쪽, 개체 오른쪽 > 줄 왼쪽).
        if !(l < line_box.end && r > line_box.start) {
            continue;
        }
        // [hwpx-cowork] 2026-12-23: 다음 조각이 남은 개체 — 자리차지이고 줄 아래끝보다 위에서 시작하거나, 이 조각이 줄 위끝까지
        // 이미 끝났으면 이 줄부터 다음 조각이다(상태 2, 폭 0 조각 하나). 겹침보다 먼저 본다. 상태 2 면 다음 y 후보를
        // 모으지 않는다. 한/글 2022 실측 `q02 g–i`·`q03 a-CELL`: 안쪽 표가 '더 있음'인 조각에는 뒤 글이 없다.
        if record.placed_split_flag && ((record.top_bottom && v0 < bottom) || v1 <= top) {
            pieces.clear();
            pieces.push(line_box.start..line_box.start);
            push = Some(Push::Next);
        } else {
            // 차지 치수 0 이면 제외. 진행축 반열린 겹침.
            if l == r || v0 == v1 || !(v0 < bottom && top < v1) {
                continue;
            }
            let changed = if record.top_bottom {
                pieces.clear();
                pieces.push(line_box.start..line_box.start);
                true
            } else {
                edit_pieces(&mut pieces, l, r, record.flow, storage)?
            };
            if changed {
                // 개체 아래가 다음 y 후보 — 더 이른 값.
                next_y = Some(next_y.map_or(v1, |y| y.min(v1)));
                push = Some(Push::Down);
            }
        }
        adequate = pieces.iter().any(|piece| piece.end - piece.start >= minimum_width);
        // [hwpx-cowork] 2026-11-27: 이 기록을 깎은 뒤 최소 폭 이상 조각이 없고 그 기록의 개체가 이 문단의
        // 빈 앵커 특례 개체면(부르는 쪽이 첫 물리 줄에서 호출 진입 때 표지를 켜고 재시도에도 유지), 조각 하나를 줄 상자 왼쪽 폭 0 으로 확정한다(
        // 한 조각, 양끝 = 줄 상자 왼쪽). 목록의 남은 기록과 폭 비교를 보지 않고, 다음 y 는 그때까지 모은 값 그대로.
        // 한/글 2022 실측(앵커 1980 폭 0)·`n3emptyanchorws`·`n2spacing` 본문.
        // [hwpx-cowork] 2026-12-23 이 특례는 상태 2 도 이긴다 — 더 이어질 조각에 걸려도 빈 앵커 줄은 폭 0 으로 이 조각에 남고 상태는 1 로
        // 낮아진다. 한/글 2022 실측 `q03 a-CELL`·`j`: 빈 앵커 줄은 폭 0 으로 이 조각에서 소비된다.
        if !adequate && record.empty_anchor {
            pieces.clear();
            pieces.push(line_box.start..line_box.start);
            return Ok(LineTry { pieces, next_y, adequate: true, push: push.map(|_| Push::Down), empty_anchor: true });
        }
        if !adequate || push == Some(Push::Next) {
            break;
        }
    }
    // 조각이 둘 이상이면 최소 폭 미만을 지운다.
    let mut index = 0;
    while pieces.len() > 1 && index < pieces.len() {
        if pieces[index].end - pieces[index].start < minimum_width {
            pieces.remove(index);
        } else {
            index += 1;
        }
    }
    Ok(LineTry { pieces, next_y, adequate, push, empty_anchor: false })
}

// ── 조각 C: 빈 앵커 줄 ──

/// 빈 앵커 판정이 보는 줄의 담는 목록 종류. 표 칸 목록(`tbl `)만 호환 비트와 무관하게
/// 특례를 받는다. 본문·머리말·꼬리말·각주·글상자·캡션은 `Other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AnchorList {
    TableCell,
    Other,
}

/// 부호 11(확장 개체 — 그림·도형·표·수식·양식)인가.
fn object_code(control: &crate::model::control::Control) -> bool {
    crate::renderer::page_placement_list::control_common(control).is_some()
}

pub(crate) fn empty_anchor_line_stays(
    para: &crate::model::paragraph::Paragraph,
    blocking: Option<usize>,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    list: AnchorList,
) -> bool {
    // [hwpx-cowork] 2026-12-27 줄이 파일의 것이든 우리가 지은 것이든 한 판정이다. 파일에 적힌 폭(0 이면 제자리)은 저장할 때의 배치가 정한 값이라 묻지 않는다: 앞의 표를 지워
    // 그림이 이 쪽에 들면 한/글은 줄을 폭 0 으로 다시 짓는다(한/글 2022 시험지 `n12_story` 장11 지움). 첫 줄 들여쓰기가 있는 문단의 줄은 그림 아래로 간다(공개 문서 117개의
    // 저장 줄: 오프셋이 줄 안에 드는 그림의 앵커 38곳이 들여쓰기 0·내어쓰기면 제자리 31, 들여쓰기면 아래 7).
    let indented = styles.para_styles.get(usize::from(para.para_shape_id)).is_some_and(|style| style.indent > 0.0);
    !indented && record_anchor_line_stays(para, blocking, styles, list)
}

/// [hwpx-cowork] 2026-12-24 새 길(표 기록)의 빈 앵커 줄 판정. `empty_anchor_line_stays` 와 다른 것은 부호를 보는 법뿐이다:
/// - 필드는 **끝**(부호 4)이 이 문단에 있을 때만 막는다. 앞 문단에서 연 필드의 끝(`orphan_field_ends`)도 막고(공개 `issue8060` 문단 127: 줄이 표 아래),
///   시작만 있는 필드는 막지 않는다.
/// - 제목 차례 표시와 폭이 있는 부호(각주·미주·자동 번호·덧말)도 막는다. 글자겹침은 덧말과 같은 부호라 함께 둔다(따로 재지 않음).
///
/// 한/글 2022 실측(지어낸 시험지 `r1_anchor` 67사례)이고, 공개 117문서의 문단 1,961 가운데 이 규칙과 어긋난 것은 0 이다. 책갈피·쪽 번호 위치·새 번호·
/// 감추기·찾아보기·숨은 설명은 막지 않는다. 옛 길은 저장 줄과 맞춰 온 앞 판정을 그대로 쓴다.
pub(crate) fn record_anchor_line_stays(
    para: &crate::model::paragraph::Paragraph,
    blocking: Option<usize>,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    list: AnchorList,
) -> bool {
    use crate::model::control::Control;
    let allowed = |index: usize, control: &Control| match control {
        Control::Field(_) | Control::Hyperlink(_) => para.field_ranges.iter().all(|range| range.control_idx != index),
        Control::Footnote(_) | Control::Endnote(_) | Control::AutoNumber(_) | Control::Ruby(_) | Control::CharOverlap(_) => false,
        _ => true,
    };
    para.orphan_field_ends.is_empty() && para.title_marks.is_empty() && anchor_line_stays(para, blocking, styles, list, allowed)
}

fn anchor_line_stays(
    para: &crate::model::paragraph::Paragraph,
    blocking: Option<usize>,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    list: AnchorList,
    allowed: impl Fn(usize, &crate::model::control::Control) -> bool,
) -> bool {
    let Some(blocking) = blocking else { return false };
    let Some(common) = para.controls.get(blocking).and_then(crate::renderer::page_placement_list::control_common) else {
        return false;
    };
    // 문단머리(개요·번호·글머리표)가 있으면 후보가 아니다.
    if styles
        .para_styles
        .get(para.para_shape_id as usize)
        .is_some_and(|style| style.head_type != crate::model::style::HeadType::None)
    {
        return false;
    }
    //
    if common.vert_rel_to != crate::model::shape::VertRelTo::Para || (common.flow_with_text && common.allow_overlap) {
        return false;
    }
    // 글자 단위(32 이상)·탭·줄바꿈은 묶음 밖. 개체 자리 표시(U+FFFC)만 부호 자리로 본다.
    if para.text.chars().any(|c| c != OBJECT_PLACEHOLDER) {
        return false;
    }
    for (index, control) in para.controls.iter().enumerate() {
        if !allowed(index, control) {
            return false;
        }
        if index == blocking {
            continue;
        }
        // 다른 부호 11 개체 → 제외.
        if object_code(control) {
            return false;
        }
        // 부호 11 아닌 허용 부호 — 제외하지 않고 경보만 남긴다.
        crate::renderer::layout_trace_log::unmodeled("line.carve.slot_exception");
    }
    //
    !styles.flow_options.keep_empty_anchor_line || list == AnchorList::TableCell
}

/// 문단 글에 남는 개체 자리 표시(U+FFFC).
const OBJECT_PLACEHOLDER: char = '\u{FFFC}';

// [hwpx-cowork] 2026-11-28 줄 조각 K9a(구조 정리 2단계 ⓟ — 기록만, 읽는 곳 없음 K9a): 줄 기록 꼴.
// 줄 짓기가 물리 줄마다 쓰는 기록을 HU `i32` 로 둔다(px 는 그리기 끝에서만). 한 물리 줄 = 조각 n 개
// (같은 줄 값, 첫 조각 FIRST·끝 조각 LAST — 줄 메트릭 vertsize). 네 줄 짓기 길(틀 채움·떠 있는 개체 틀·저장 줄 받기·스칼라
// 다시 짓기 — `build_line::*`)과 계획 길은 모두 `LineSeg` 를 내므로 같은 꼴로 [`LineRecord::project`] 한 곳에서 만든다.
// 1단계 값: `box_height` = `total_h` = 지금 `line_height`(두 칸을 가르는 것은 3단계), 줄 메트릭 몫 `glyph_h`·`grid_top_pad`·
// `over_top`·`over_bottom` 은 0 으로 두고 K9b 에서 줄 메트릭이 채운다. `LineSeg` 는 그대로(이 기록은 같은 값의 투영).

/// 줄 기록 한 조각(기록 시작 · 폭 · 깃발). HU, 단 상대.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Piece {
    /// 조각 시작(단 왼쪽 기준, HU) — `LineSeg.column_start`·HWPX `horzpos`.
    pub(crate) start: i32,
    /// 조각 폭(HU) — `LineSeg.segment_width`·HWPX `horzsize`.
    pub(crate) width: i32,
    ///
    pub(crate) flags: u32,
    /// 조각의 글자 시작(UTF-16, 문단 기준) — `LineSeg.text_start`(조각마다 다르다).
    pub(crate) text_start: u32,
}

/// 물리 줄 하나의 줄 기록.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LineRecord {
    /// 글자 시작(첫 조각, UTF-16) — `textpos`.
    pub(crate) text_start: u32,
    /// 줄 y(HU, 쪽 흐름 기준) — `vertpos`.
    pub(crate) y: i32,
    /// 줄 상자 높이(HU) — `vertsize`. 1단계 = `line_height`.
    pub(crate) box_height: i32,
    /// 전체 H(HU, 줄 전진 몫) — `textheight`. 1단계 = `line_height`.
    pub(crate) total_h: i32,
    /// 기준선(HU) — `baseline`.
    pub(crate) baseline: i32,
    /// 간격(HU, 격자면 격자 걸음) — `spacing`.
    pub(crate) spacing: i32,
    /// 글자 H(HU) — 저장 칸 없음. K9b(줄 메트릭).
    pub(crate) glyph_h: i32,
    /// 줄 위 덧붙임 grid_top_pad(HU, 격자 몫) — 저장 칸 없음. K9b(줄 메트릭).
    pub(crate) grid_top_pad: i32,
    /// 위 돌출(HU) — 저장 칸 없음. K9b(줄 메트릭).
    pub(crate) over_top: i32,
    /// 아래 돌출(HU) — 저장 칸 없음. K9b(줄 메트릭).
    pub(crate) over_bottom: i32,
    /// 줄 깃발(첫 조각의 깃발에서 조각 경계 FIRST·LAST 를 뺀 것 — 쪽·단 첫 줄 등 줄 속성).
    pub(crate) flags: u32,
    /// 조각(왼쪽부터). 빈 앵커 특례 줄은 폭 0 조각 하나.
    pub(crate) pieces: Vec<Piece>,
}

impl LineRecord {
    /// 줄 짓기 길이 낸 `LineSeg` 들을 물리 줄 기록으로 묶는다(1단계 투영 — 값 그대로). 새 물리 줄은 FIRST 깃발이 선 조각,
    /// 또는 y 가 앞 줄과 다른 조각에서 시작한다(FIRST·LAST 를 적지 않은 저장 줄도 같은 y 의 조각은 한 줄).
    #[allow(dead_code)]
    pub(crate) fn project(rows: &[LineSeg]) -> Vec<LineRecord> {
        let mut records: Vec<LineRecord> = Vec::new();
        for seg in rows {
            let piece = Piece {
                start: seg.column_start,
                width: seg.segment_width,
                flags: seg.tag,
                text_start: seg.text_start,
            };
            let starts_line = seg.tag & LineSeg::TAG_FIRST_SEGMENT != 0;
            match records.last_mut() {
                Some(line) if !starts_line && line.y == seg.vertical_pos => line.pieces.push(piece),
                _ => records.push(LineRecord {
                    text_start: seg.text_start,
                    y: seg.vertical_pos,
                    box_height: seg.line_height,
                    total_h: seg.line_height,
                    baseline: seg.baseline_distance,
                    spacing: seg.line_spacing,
                    glyph_h: 0,
                    grid_top_pad: 0,
                    over_top: 0,
                    over_bottom: 0,
                    flags: seg.tag & !LineSeg::TAG_SINGLE_SEGMENT_LINE,
                    pieces: vec![piece],
                }),
            }
        }
        records
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(text: u32, vpos: i32, cs: i32, sw: i32, tag: u32) -> LineSeg {
        LineSeg { text_start: text, vertical_pos: vpos, line_height: 1100, text_height: 1100, baseline_distance: 935, line_spacing: 880, column_start: cs, segment_width: sw, tag, ..Default::default() }
    }
    const F: u32 = LineSeg::TAG_FIRST_SEGMENT;
    const L: u32 = LineSeg::TAG_LAST_SEGMENT;


    fn edit(flow: TextFlow, start: &[(i32, i32)], l: i32, r: i32) -> (Vec<(i32, i32)>, bool) {
        let mut p: Vec<Range<i32>> = start.iter().map(|(a, b)| *a..*b).collect();
        let changed = edit_pieces(&mut p, l, r, flow, &crate::storage::Unbounded).unwrap();
        (p.iter().map(|r| (r.start, r.end)).collect(), changed)
    }

    #[test]
    fn edit_pieces_matches_the_hangul_s2_rows() {
        use TextFlow::*;
        // split-in-first: [0,42520) − [26000,31000).
        assert_eq!(edit(BothSides, &[(0, 42520)], 26000, 31000), (vec![(0, 26000), (31000, 42520)], true));
        // split-in-last: 앞 조각은 그대로, 둘째 조각 안을 가른다.
        assert_eq!(
            edit(BothSides, &[(0, 9000), (14000, 42520)], 26000, 31000),
            (vec![(0, 9000), (14000, 26000), (31000, 42520)], true)
        );
        // both_sides-left / both_sides-right / side-282.
        assert_eq!(edit(BothSides, &[(1199, 41321)], 0, 12000), (vec![(12000, 41321)], true));
        assert_eq!(edit(BothSides, &[(1199, 41321)], 28000, 42520), (vec![(1199, 28000)], true));
        assert_eq!(edit(BothSides, &[(1199, 41321)], 0, 42238), (vec![(1199, 1199)], true));
        // left_only-middle, left_only-left(0개).
        assert_eq!(edit(LeftOnly, &[(1199, 41321)], 13000, 29520), (vec![(1199, 13000)], true));
        assert_eq!(edit(LeftOnly, &[(1199, 41321)], 0, 12000), (vec![], true));
        // right_only-right(폭 0), right_only-left.
        assert_eq!(edit(RightOnly, &[(1199, 41321)], 28000, 42520), (vec![(1199, 1199)], true));
        assert_eq!(edit(RightOnly, &[(1199, 41321)], 0, 12000), (vec![(12000, 41321)], true));
        // right_only-middle: 내부 절단은 시작 R.
        assert_eq!(edit(RightOnly, &[(0, 42520)], 13000, 29520), (vec![(29520, 42520)], true));
        // 큰 쪽, 동률 11801 은 왼쪽, 왼쪽 1440 동률은 오른쪽.
        assert_eq!(edit(LargestOnly, &[(1199, 41321)], 28000, 42520), (vec![(1199, 28000)], true));
        assert_eq!(edit(LargestOnly, &[(1199, 41321)], 0, 12000), (vec![(12000, 41321)], true));
        assert_eq!(edit(LargestOnly, &[(1199, 41321)], 13000, 29520), (vec![(1199, 13000)], true));
        assert_eq!(edit(LargestOnly, &[(39640, 42520)], 41080, 41080), (vec![(41080, 42520)], true));
        assert_eq!(edit(LargestOnly, &[(0, 4320)], 1440, 2880), (vec![(2880, 4320)], true));
        // 왼쪽만은 만나지 않으면 거짓, 오른쪽만은 다 보면 참(앞 조각도 폭 0), 양쪽은 누적값.
        assert_eq!(edit(LeftOnly, &[(0, 9000)], 26000, 31000), (vec![(0, 9000)], false));
        assert_eq!(
            edit(RightOnly, &[(0, 9000), (14000, 20000)], 26000, 31000),
            (vec![(0, 0), (14000, 14000)], true)
        );
        assert_eq!(edit(BothSides, &[(0, 9000)], 26000, 31000), (vec![(0, 9000)], false));
        // 개체 뒤 조각에서 즉시 누적값 — 뒤 조각은 보지 않는다.
        assert_eq!(
            edit(BothSides, &[(14000, 20000), (22000, 30000)], 0, 9000),
            (vec![(14000, 20000), (22000, 30000)], false)
        );
    }

    #[test]
    fn carve_line_skips_touching_records_and_takes_the_earlier_bottom() {
        let rec = |h: (i32, i32), v: (i32, i32)| CarveRecord {
            horizontal: h.0..h.1,
            vertical: v.0..v.1,
            flow: TextFlow::BothSides,
            top_bottom: false,
            placed_split_flag: false,
            empty_anchor: false,
        };
        let u = &crate::storage::Unbounded;
        // split-in-first + later-bottom-second: 아래끝 7980·4980 → 4980.
        let records = [rec((26000, 31000), (1980, 7980)), rec((9000, 14000), (1980, 4980))];
        let got = carve_line(0..42520, 1980, 3080, 1440, &records, u).unwrap();
        assert_eq!(got.pieces, vec![0..9000, 14000..26000, 31000..42520]);
        assert_eq!(got.next_y, Some(4980));
        // 개체 아래 = 줄 위(끝점만 닿음)면 제외.
        let got = carve_line(0..42520, 4980, 6080, 1440, &[rec((9000, 14000), (1980, 4980))], u).unwrap();
        assert_eq!((got.pieces, got.next_y), (vec![0..42520], None));
        // 개체 시작 = 줄 오른쪽이면 제외.
        let got = carve_line(1199..41321, 2701, 3801, 1440, &[rec((41321, 54519), (2701, 8701))], u).unwrap();
        assert_eq!((got.pieces, got.next_y), (vec![1199..41321], None));
        // 조각이 둘 이상이면 1440 미만은 지운다 — 왼쪽 1000 은 지우고 1440 은 둔다.
        let got = carve_line(0..42520, 0, 1100, 1440, &[rec((1000, 30000), (0, 5000))], u).unwrap();
        assert_eq!(got.pieces, vec![30000..42520]);
        let got = carve_line(0..42520, 0, 1100, 1440, &[rec((1440, 30000), (0, 5000))], u).unwrap();
        assert_eq!(got.pieces, vec![0..1440, 30000..42520]);
    }

    // [hwpx-cowork] 2026-12-23 밀림 상태. 줄은 [2000, 3100).
    #[test]
    fn push_state_follows_1bc740() {
        let u = &crate::storage::Unbounded;
        let rec = |v: (i32, i32), wrap: Wrap, more: bool| {
            let key = crate::renderer::list_layout::ObjKey { para: 0, control: 0 };
            let blocker = Blocker { key, x: 9_000, y: v.0, w: 5_000, h: v.1 - v.0, wrap, more };
            CarveRecord::from_blocker(&blocker, TextFlow::BothSides)
        };
        let run = |records: &[CarveRecord]| {
            let got = carve_line(0..42_520, 2_000, 3_100, 1_440, records, u).unwrap();
            (got.pieces, got.next_y, got.push)
        };
        let whole = vec![0..42_520];
        let (square, band) = (Wrap::Square, Wrap::TopBottom);
        // 글 뒤·앞은 줄을 막지 않는다.
        assert!(rec((0, 9_000), Wrap::Behind, true).is_none() && rec((0, 9_000), Wrap::Front, true).is_none());
        // 다 놓인 개체: 어울림은 옆을 남기고, 자리차지는 줄 전체를 막는다. 둘 다 상태 1.
        assert_eq!(
            run(&[rec((2_500, 9_000), square, false).unwrap()]),
            (vec![0..9_000, 14_000..42_520], Some(9_000), Some(Push::Down))
        );
        assert_eq!(run(&[rec((2_500, 9_000), band, false).unwrap()]), (vec![0..0], Some(9_000), Some(Push::Down)));
        // 끝점만 닿으면 손대지 않는다.
        for v in [(3_100, 9_000), (0, 2_000)] {
            assert_eq!(run(&[rec(v, band, false).unwrap()]), (whole.clone(), None, None));
        }
        // 더 있는 자리차지: 줄 아래끝보다 위에서 시작하면 상태 2 — 이미 위에서 끝난 조각도. 줄 아래에서 시작하면 상관없다.
        for v in [(2_500, 9_000), (0, 1_000), (3_099, 9_000)] {
            assert_eq!(run(&[rec(v, band, true).unwrap()]), (vec![0..0], None, Some(Push::Next)), "{v:?}");
        }
        assert_eq!(run(&[rec((3_100, 9_000), band, true).unwrap()]), (whole, None, None));
        // 더 있는 어울림: 조각이 끝난 뒤(줄 위끝 이하)에만 상태 2, 걸쳐 있는 동안은 옆에 글이 선다.
        assert_eq!(run(&[rec((0, 2_000), square, true).unwrap()]).2, Some(Push::Next));
        assert_eq!(run(&[rec((0, 2_001), square, true).unwrap()]).2, Some(Push::Down));
        // 빈 앵커 특례가 상태 2 를 이긴다. 앞 기록이 모은 다음 y 는 남는다.
        let own = CarveRecord { empty_anchor: true, ..rec((2_500, 9_000), band, true).unwrap() };
        let side = rec((0, 5_000), square, false).unwrap();
        let got = carve_line(0..42_520, 2_000, 3_100, 1_440, &[side, own], u).unwrap();
        assert!(got.empty_anchor && got.adequate);
        assert_eq!((got.pieces, got.next_y, got.push), (vec![0..0], Some(5_000), Some(Push::Down)));
    }

    #[test]
    fn same_pieces_keep_stored_split_at_planned_y() {
        // 세 조각 한 물리 줄( split-in-first 꼴) — 저장 글 나눔(25·39)은 남고 y 는 새 진행 y.
        let stored = [seg(0, 1980, 0, 9000, F), seg(25, 1980, 14000, 12000, 0), seg(39, 1980, 31000, 11520, L)];
        let planned = [seg(0, 2000, 0, 9000, F), seg(24, 2000, 14000, 12000, 0), seg(40, 2000, 31000, 11520, L)];
        let got = approve_stored_rows(&stored, &planned).unwrap();
        assert_eq!(got.iter().map(|s| (s.text_start, s.vertical_pos)).collect::<Vec<_>>(), vec![(0, 2000), (25, 2000), (39, 2000)]);
    }

    // [hwpx-cowork] 2026-11-29 K9d: 깎이지 않은 틀은 글 나눔 줄 수가 달라도 저장 줄마다 조각이 같으면 승인 — y 는 첫 줄 진행 y + 저장 줄 사이.
    #[test]
    fn uncarved_frame_keeps_stored_rows_when_planned_break_differs() {
        let stored = [seg(0, 14680, 0, 36848, F | L)];
        let planned = [seg(0, 14700, 0, 36848, F | L), seg(30, 16680, 0, 36848, F | L)];
        let got = approve_stored_rows_uncarved(&stored, &planned).unwrap();
        assert_eq!(got.iter().map(|s| (s.text_start, s.vertical_pos)).collect::<Vec<_>>(), vec![(0, 14700)]);
        let stored = [seg(0, 100, 0, 36848, F | L), seg(20, 2080, 0, 36848, F | L), seg(41, 4060, 0, 36848, F | L)];
        let got = approve_stored_rows_uncarved(&stored, &planned).unwrap();
        assert_eq!(got.iter().map(|s| s.vertical_pos).collect::<Vec<_>>(), vec![14700, 16680, 18660]);
        // 조각이 다르면(폭 1HU) 승인하지 않음 · 저장 사다리가 문단 안에서 되돌아가면 승인하지 않음.
        assert!(approve_stored_rows_uncarved(&[seg(0, 0, 0, 36847, F | L)], &planned).is_none());
        assert!(approve_stored_rows_uncarved(&[seg(0, 5000, 0, 36848, F | L), seg(9, 0, 0, 36848, F | L)], &planned).is_none());
    }

    #[test]
    fn piece_count_or_one_hu_difference_rejects() {
        let stored = [seg(0, 0, 0, 42520, F | L)];
        // 조각 수 다름.
        assert!(approve_stored_rows(&stored, &[seg(0, 0, 0, 26000, F), seg(30, 0, 31000, 11520, L)]).is_none());
        // 폭 1HU 다름 — 허용 오차 없음.
        assert!(approve_stored_rows(&stored, &[seg(0, 0, 0, 42519, F | L)]).is_none());
        // 시작만 다름(left-lane-below-minimum 꼴).
        assert!(approve_stored_rows(&stored, &[seg(0, 0, 20000, 42520, F | L)]).is_none());
    }

    // [hwpx-cowork] 2026-11-27 줄 조각–·: 빈 앵커 줄 특례의 조건마다 타는·안 타는 쪽.
    #[test]
    fn empty_anchor_line_stays_follows_carve_branches() {
        use crate::model::control::{Bookmark, Control, Field};
        use crate::model::image::Picture;
        use crate::model::paragraph::Paragraph;
        use crate::model::shape::{TextWrap, VertRelTo};
        use crate::renderer::style_resolver::ResolvedStyleSet;

        let picture = |rel: VertRelTo| {
            let mut picture = Picture::default();
            picture.common.text_wrap = TextWrap::TopAndBottom;
            picture.common.vert_rel_to = rel;
            picture.common.flow_with_text = true;
            Control::Picture(Box::new(picture))
        };
        let para = |text: &str, controls: Vec<Control>| Paragraph { text: text.into(), controls, ..Default::default() };
        let styles = ResolvedStyleSet::default();
        let mut keep = ResolvedStyleSet::default();
        keep.flow_options.keep_empty_anchor_line = true;
        let body = AnchorList::Other;
        let cell = AnchorList::TableCell;

        // 그림만 든 빈 앵커 → 특례.
        assert!(empty_anchor_line_stays(&para("", vec![picture(VertRelTo::Para)]), Some(0), &styles, body));
        // 막는 개체가 다른 문단의 것 → 아님.
        assert!(!empty_anchor_line_stays(&para("", vec![]), None, &styles, body));
        // 쪽 기준 개체, 본문과 함께 + 겹침 허용.
        assert!(!empty_anchor_line_stays(&para("", vec![picture(VertRelTo::Page)]), Some(0), &styles, body));
        let mut overlap = para("", vec![picture(VertRelTo::Para)]);
        if let Control::Picture(p) = &mut overlap.controls[0] {
            p.common.allow_overlap = true;
        }
        assert!(!empty_anchor_line_stays(&overlap, Some(0), &styles, body));
        // 글자·공백·탭은 묶음 밖.
        for text in ["가", " ", "\t"] {
            assert!(!empty_anchor_line_stays(&para(text, vec![picture(VertRelTo::Para)]), Some(0), &styles, body));
        }
        // 다른 부호 11 개체 → 아님. 부호 11 아닌 허용 부호(책갈피 22)는 특례 유지(기본값).
        assert!(!empty_anchor_line_stays(
            &para("", vec![picture(VertRelTo::Para), picture(VertRelTo::Para)]), Some(0), &styles, body));
        assert!(empty_anchor_line_stays(
            &para("", vec![picture(VertRelTo::Para), Control::Bookmark(Bookmark::default())]), Some(0), &styles, body));
        // 누름틀(시작 3 + 끝 4) — 끝 부호 4 가 묶음 밖. 끝이 뒤 문단에 있는 시작 부호만으로는 막히지 않는다(한/글 2022 시험지 `r1_anchor` fbegin).
        let mut field = para("", vec![Control::Field(Field::default()), picture(VertRelTo::Para)]);
        assert!(empty_anchor_line_stays(&field, Some(1), &styles, body));
        field.field_ranges = vec![crate::model::paragraph::FieldRange { control_idx: 0, ..Default::default() }];
        assert!(!empty_anchor_line_stays(&field, Some(1), &styles, body));
        // doNotAdjustEmptyAnchorLine 이면 본문은 아님, 표 칸은 특례.
        assert!(!empty_anchor_line_stays(&para("", vec![picture(VertRelTo::Para)]), Some(0), &keep, body));
        assert!(empty_anchor_line_stays(&para("", vec![picture(VertRelTo::Para)]), Some(0), &keep, cell));
    }

    /// 새 길의 판정은 부호를 단위로 본다: 이 문단에서 **닫히는** 필드와 폭이 있는 부호만 막는다. 기대값은 한/글 2022 시험지 `r1_anchor` 의 줄 자리다.
    #[test]
    fn the_anchor_line_of_a_record_table_looks_at_the_codes_of_its_own_paragraph() {
        use crate::model::control::{Bookmark, Control, Field};
        use crate::model::footnote::Footnote;
        use crate::model::paragraph::{FieldRange, OrphanFieldEnd, Paragraph, TitleMark};
        use crate::model::shape::{TextWrap, VertRelTo};
        use crate::renderer::style_resolver::ResolvedStyleSet;
        let float = || {
            let mut table = crate::model::table::Table::default();
            table.common.text_wrap = TextWrap::TopAndBottom;
            table.common.vert_rel_to = VertRelTo::Para;
            table.common.flow_with_text = true;
            Control::Table(Box::new(table))
        };
        let host = |others: Vec<Control>| Paragraph { controls: std::iter::once(float()).chain(others).collect(), ..Default::default() };
        let styles = ResolvedStyleSet::default();
        let stays = |p: &Paragraph| record_anchor_line_stays(p, Some(0), &styles, AnchorList::Other);
        let field = || Control::Field(Field::default());
        assert!(stays(&host(vec![])));
        assert!(stays(&host(vec![Control::Bookmark(Bookmark::default())])), "code-bookmark");
        assert!(stays(&host(vec![field()])), "fbegin: 끝이 뒤 문단에 있는 필드의 시작");
        let closed = Paragraph { field_ranges: vec![FieldRange { control_idx: 1, ..Default::default() }], ..host(vec![field()]) };
        assert!(!stays(&closed), "이 문단에서 닫히는 필드");
        let ends = Paragraph { orphan_field_ends: vec![OrphanFieldEnd::default()], ..host(vec![]) };
        assert!(!stays(&ends), "fend: 앞 문단에서 연 필드의 끝");
        let titled = Paragraph { title_marks: vec![TitleMark::default()], ..host(vec![]) };
        assert!(!stays(&titled), "t-title");
        assert!(!stays(&host(vec![Control::Footnote(Box::new(Footnote::default()))])), "code-footnote");
    }

    // [hwpx-cowork] 2026-11-28 N3 K9a: 줄 기록 투영 — 같은 y 의 두 조각은 한 물리 줄, 1단계 값은 LineSeg 그대로.
    #[test]
    fn line_record_projects_pieces_per_physical_row() {
        let rows = [seg(0, 0, 0, 26000, F), seg(30, 0, 31000, 11520, L), seg(52, 1980, 0, 42520, F | L), seg(80, 3960, 0, 42520, 0)];
        let records = LineRecord::project(&rows);
        assert_eq!(records.len(), 3);
        assert_eq!(records[0].pieces.iter().map(|p| (p.start, p.width, p.text_start)).collect::<Vec<_>>(), vec![(0, 26000, 0), (31000, 11520, 30)]);
        assert_eq!((records[0].y, records[0].box_height, records[0].total_h, records[0].baseline, records[0].spacing), (0, 1100, 1100, 935, 880));
        assert_eq!((records[1].text_start, records[1].y, records[1].flags), (52, 1980, 0));
        assert_eq!((records[2].text_start, records[2].pieces.len()), (80, 1));
        assert_eq!((records[0].glyph_h, records[0].grid_top_pad, records[0].over_top, records[0].over_bottom), (0, 0, 0, 0));
    }
}
