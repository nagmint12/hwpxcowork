//! [hwpx-cowork] 2026-12-23 한도 없이 짠 칸 목록의 기억. 열쇠는 문단 내용의 지문이라 표를 옮기거나 다른 칸을 고쳐도 다시 짜지 않는다.
//!
//! 한도는 열쇠가 아니다 — 결과가 그대로 나오는 가장 작은 한도(`ListPiece::need`)가 결과에 있다. 개체·누름틀처럼 문단 밖 상태를 읽을 수
//! 있는 것이 든 칸은 기억하지 않는다(`FingerprintScope::ListLines`).
use super::*;
use crate::model::paragraph::Paragraph;
use crate::renderer::composer::cell_compose_memo::{paragraph_fingerprint, FingerprintScope};
use crate::renderer::layout_memo::{stamp, ContentMemo, MemoKey};
use std::sync::Arc;

pub(crate) type ListMemo = ContentMemo<Arc<ListPiece>>;

/// 다른 조판 기억의 상한(120,000개·16MB)으로는 큰 표에서 헛돈다: 한 차례에 다 못 담으면 통째로 비우므로 다음 차례에 하나도 못 찾는다. 재 본
/// 값(칸마다 글이 다른 4열 표, 처음 → 다시): 칸 48,000 × 60자(18MB)는 16MB 에서 4,978 → 4,968ms, 48MB 에서 4,948 → 57ms. 120,000칸 × 60자가
/// 44MB 다. 담긴 목록은 측정·쪽 기록과 같은 `Arc` 라 기억이 더 쓰는 것은 열쇠와 낡은 목록뿐이다.
const MAX_LISTS: usize = 240_000;
const MAX_LIST_BYTES: usize = 48 * 1024 * 1024;

/// 문서 하나의 칸 목록 기억.
pub(crate) fn list_memo() -> ListMemo {
    ListMemo::with_budget(MAX_LISTS, MAX_LIST_BYTES)
}

/// 다른 조판 기억의 `kind` 와 섞이지 않는다(기억마다 저장소가 따로다).
const KIND: u8 = 1;

/// 칸 목록의 열쇠. 기억하지 않는 문단이 하나라도 있으면 `None`.
pub(crate) fn list_key(
    cx: &ListCx<'_>,
    paragraphs: &[Paragraph],
    host: &ListHost,
    no_soft_wrap: bool,
) -> Option<MemoKey> {
    let prints: Vec<(u64, u64)> = paragraphs
        .iter()
        .map(|p| paragraph_fingerprint(p, FingerprintScope::ListLines))
        .collect::<Option<_>>()?;
    let firsts: Vec<u64> = prints.iter().map(|print| print.0).collect();
    let seconds: Vec<u64> = prints.iter().map(|print| print.1).collect();
    Some(MemoKey {
        kind: KIND,
        content: (stamp(&firsts), stamp(&seconds)),
        a: stamp(&(host.width, host.kind as u8, cx.line_grid)),
        b: cx.styles.section_tab_key(),
        c: u64::from(cx.styles.flow_options.stamp()) << 32
            | u64::from(cx.dpi.to_bits() as u32 ^ (cx.dpi.to_bits() >> 32) as u32),
        flags: u32::from(no_soft_wrap) | u32::from(cx.stored_lines) << 1,
    })
}

/// 한도 없이 짠 목록. 기억이 없거나 기억할 수 없는 칸이면 `None` — 부르는 쪽이 한도를 넣어 바로 짠다.
pub(super) fn whole_list(
    cx: &ListCx<'_>,
    paragraphs: &[Paragraph],
    host: &ListHost,
    no_soft_wrap: bool,
    make: impl FnOnce() -> Result<Arc<ListPiece>, Halt>,
) -> Result<Option<Arc<ListPiece>>, Halt> {
    let Some(memo) = cx.memo.filter(|memo| memo.enabled()) else {
        return Ok(None);
    };
    let Some(key) = list_key(cx, paragraphs, host, no_soft_wrap) else {
        memo.note_uncached();
        return Ok(None);
    };
    memo.get_or_compute(
        Some(key),
        |piece| Some(piece_bytes(piece)),
        |a, b| a == b,
        || format!("칸 목록 문단 {}개, 폭 {}", paragraphs.len(), host.width),
        make,
    )
    .map(Some)
}

fn piece_bytes(piece: &ListPiece) -> usize {
    use std::mem::{size_of, size_of_val};
    size_of::<ListPiece>()
        + size_of_val(piece.lines.as_slice())
        + size_of_val(piece.paras.as_slice())
}
