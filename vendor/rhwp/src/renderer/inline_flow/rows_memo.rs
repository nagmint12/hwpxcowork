//! [hwpx-cowork] 2026-12-28 막는 개체가 없는 본문 문단의 줄 기억.
//!
//! 줄 고리는 쪽을 나눌 때마다 문단의 줄을 처음부터 다시 나눈다. 1,002쪽 문서에서 글자 하나를 고친 뒤의 뒤쪽 배치 2.66초 가운데 2.26초가 바뀌지 않은 문단 9,496개의 줄이었다
//! (긴 문서의 편집 지연을 재며 찾았다). 표 칸의 기억(`list_layout::memo`)과 같은 장치를 본문에 둔다.
//!
//! 줄은 문단 위끝을 0 으로 두고 지으므로 막는 개체가 없으면 쪽의 어디에 서든 같다. 그 줄이 읽는 것은 다음이 모두다.
//! - 문단: 글·글자 모양 구간·탭·표지·번호 글·저장 줄(가로 자리와 메트릭)·파일 줄 수 — 지문(`FingerprintScope::BodyRows`). 세로 좌표는 읽지 않는다.
//! - 문단 모양·글자 모양의 푼 값과 측정값: 번호가 지문에 있고, 값이 바뀌면 문서가 통째로 비운다(`DocumentCore::invalidate_layout_memos`·`layout_environment_stamp`).
//! - 단 폭(줄 상자 = 단 폭 − 문단 여백), 줄 격자, dpi, 호환 선택(`flow_options`), 구역 탭 폭, 저장 줄을 받는가, 목록용 글자 모양인가, 실제 글꼴 측정 문맥이 걸렸는가.
//!
//! 기억하지 않는 것: 개체·누름틀·동적 글·각주/미주가 든 문단(지문이 거절한다), 이 문단 위끝보다 아래까지 내려오는 개체가 단에 있는 문단, 문단 가운데부터 다시 짓는 줄(`record_rows::rebuild_from`).
use super::*;
use crate::renderer::composer::cell_compose_memo::{paragraph_fingerprint, FingerprintScope};
use crate::renderer::layout_memo::{stamp, ContentMemo, MemoKey};
use std::sync::Arc;

/// 값은 지은 줄. 줄을 지을 수 없던 문단은 넣지 않는다.
pub(crate) type BodyRowsMemo = ContentMemo<Option<Arc<BuiltRows>>>;

const KIND: u8 = 5;

/// 줄 하나를 짓는 데 드는 입력.
pub(super) struct Ask<'a> {
    pub para: &'a Paragraph,
    pub styles: &'a ResolvedStyleSet,
    pub column_width: f64,
    pub line_grid: i32,
    pub dpi: f64,
    /// 첫 줄이 설 수 있는 가장 위(쪽 절대 px).
    pub top: f64,
    pub exclusions: &'a [FrameExclusion],
    pub anchor: Option<usize>,
    pub rows_use: RowsUse<'a>,
}

fn key(ask: &Ask<'_>) -> Option<MemoKey> {
    let RowsUse::Record { stored, tables: [] } = ask.rows_use else { return None };
    if ask.anchor.is_some() || !ask.column_width.is_finite() {
        return None;
    }
    // 이미 지나간 개체(아래끝이 문단 위끝 이상)는 줄에 닿지 않는다(`line_pieces::carve_line`). 다음 조각이 남은 개체는 지나간 뒤에도 줄을 넘기고, 앞 간격을 개체 아래에
    // 더하는 호환 문단은 개체가 있기만 해도 한 번 더 피해 보므로 뺀다.
    let top = px_to_hwpunit(ask.top, ask.dpi);
    let passed = |e: &FrameExclusion| !e.more && e.vertical.end <= top;
    if !ask.exclusions.is_empty() && (ask.styles.flow_options.prev_spacing_beneath || !ask.exclusions.iter().all(passed)) {
        return None;
    }
    let styles = ask.styles;
    Some(MemoKey {
        kind: KIND,
        content: paragraph_fingerprint(ask.para, FingerprintScope::BodyRows)?,
        a: ask.column_width.to_bits(),
        b: styles.section_tab_key(),
        c: stamp(&(ask.dpi.to_bits(), styles.flow_options.stamp(), ask.line_grid)),
        flags: u32::from(stored)
            | u32::from(styles.list_char_styles.is_some()) << 1
            | u32::from(styles.kerning_measurement_context.is_some()) << 2
            | u32::from(styles.horizontal_shaping_context.is_some()) << 3,
    })
}

/// 기억한 줄, 없으면 `build` 로 지은 줄. 함께 돌려주는 값은 앞 간격을 개체 아래에 더한 첫 줄의 위끝이다(기억하는 문단에는 없다).
pub(super) fn built_rows<E>(
    memo: Option<&BodyRowsMemo>,
    ask: &Ask<'_>,
    build: impl FnOnce() -> Result<Option<(Arc<BuiltRows>, Option<f64>)>, E>,
) -> Result<Option<(Arc<BuiltRows>, Option<f64>)>, E> {
    let Some(memo) = memo.filter(|memo| memo.enabled()) else {
        return build();
    };
    let Some(key) = key(ask) else {
        memo.note_uncached();
        return build();
    };
    let found = memo.get_or_compute(
        Some(key),
        |built| built.as_deref().map(bytes),
        |a, b| a == b,
        || format!("본문 줄 {:?}", ask.para.text.chars().take(24).collect::<String>()),
        || build().map(|made| made.map(|(built, _)| built)),
    )?;
    Ok(found.map(|built| (built, None)))
}

fn bytes(built: &BuiltRows) -> usize {
    use std::mem::{size_of, size_of_val};
    size_of::<(MemoKey, BuiltRows)>()
        + size_of_val(built.rows.as_slice())
        + size_of_val(built.line_top_extra.as_slice())
        + size_of_val(built.line_body.as_slice())
}
