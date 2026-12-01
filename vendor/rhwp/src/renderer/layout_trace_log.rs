//! [hwpx-cowork] 쪽 나눔 결정 기록 — `getLayoutDecisions()` 가 켤 때만 모은다(평소에는 비용 없음).
//!
//! 쪽 나눔 엔진(typeset)의 흐름 높이(current_height)를 바꾸는 자리·쪽을 넘기는 자리·항목을 쪽에 넣는 자리가 모두
//! `TypesetState` 의 몇몇 메서드를 지나므로, 그 메서드에서 `#[track_caller]` 로 **부른 코드 줄**과 값을 남긴다.
//! "문단 N 이 왜 다음 쪽으로 갔나 / 흐름이 어디서 얼마나 늘었나" 를 엔진 소스 줄 단위로 짚는다.

use std::cell::{Cell, RefCell};

#[derive(Debug, Clone, serde::Serialize)]
pub struct TraceEvent {
    /// 구역 번호
    pub sec: usize,
    /// 쪽(구역 안 0부터)
    pub page: usize,
    /// 지금 다루는 문단(알 때만)
    pub pi: Option<usize>,
    /// advance | align | reclaim | item | newPage | newColumn
    pub op: &'static str,
    /// 흐름 높이(px) — 바뀌기 전·뒤
    pub before: f64,
    pub after: f64,
    /// 항목 설명(op=item) 등
    pub detail: String,
    /// 부른 엔진 소스 자리 `파일:줄`
    pub at: String,
}

thread_local! {
    static LOG: RefCell<Option<Vec<TraceEvent>>> = const { RefCell::new(None) };
    static CTX: RefCell<(usize, Option<usize>)> = const { RefCell::new((0, None)) };
    static RENDER_PAGE: Cell<Option<(usize, usize)>> = const { Cell::new(None) };
}

/// 상한 — 아주 큰 문서에서 기록이 메모리를 잡아먹지 않게.
const MAX_EVENTS: usize = 200_000;

pub fn start() {
    LOG.with(|l| *l.borrow_mut() = Some(Vec::new()));
}

pub fn finish() -> Vec<TraceEvent> {
    RENDER_PAGE.with(|c| c.set(None));
    LOG.with(|l| l.borrow_mut().take().unwrap_or_default())
}

#[inline]
pub fn enabled() -> bool {
    LOG.with(|l| l.borrow().is_some())
}

/// [hwpx-cowork] 2026-11-26 R4P3: 지금까지 남긴 사건 수(다시 조판 사본이 기억한다).
pub fn len() -> usize {
    LOG.with(|l| l.borrow().as_ref().map_or(0, Vec::len))
}

/// [hwpx-cowork] 2026-11-26 R4P3: 다시 조판(재조판 신호)으로 되감은 뒤의 사건을 버린다 — 기록은 마지막 조판과 되감은 표지만 남긴다.
pub fn truncate(len: usize) {
    LOG.with(|l| {
        if let Some(log) = l.borrow_mut().as_mut() {
            log.truncate(len);
        }
    });
}

/// 지금 조판 중인 구역·문단 — typeset 의 문단 순회가 알려 준다.
pub fn set_context(sec: usize, pi: Option<usize>) {
    if enabled() {
        CTX.with(|c| *c.borrow_mut() = (sec, pi));
    }
}

pub fn record(
    page: usize,
    op: &'static str,
    before: f64,
    after: f64,
    detail: String,
    at: &std::panic::Location<'_>,
) {
    record_at(
        || {
            let (sec, pi) = CTX.with(|c| *c.borrow());
            (sec, page, pi)
        },
        op,
        before,
        after,
        detail,
        at,
    );
}

// [hwpx-cowork] 2026-11-27: Fallback events carry the stable site in detail.
#[inline]
#[track_caller]
pub fn fallback(site: &'static str, context: impl FnOnce() -> (usize, usize, usize)) {
    if enabled() {
        let (sec, page, pi) = context();
        record_at(
            || (sec, page, Some(pi)),
            "fallback",
            0.0,
            0.0,
            site.into(),
            std::panic::Location::caller(),
        );
    }
}

// [hwpx-cowork] 쪽·단 배치에서 편집 조각까지 실제로 들어간 차례. 기존 fallback 셈과 별도다.
#[track_caller]
pub(crate) fn table_stage(stage: &'static str, sec: usize, page: usize, para: usize) {
    if enabled() {
        record_at(|| (sec, page, Some(para)), "tableRoute", 0.0, 0.0, stage.into(), std::panic::Location::caller());
    }
}

/// [hwpx-cowork] 2026-11-27 줄 조각: 규칙이 기본값 밖의 입력으로 모델 안 된 갈래를 탈 때의 경보(결정 기록 `unmodeled`).
#[inline]
#[track_caller]
pub fn unmodeled(site: &'static str) {
    if enabled() {
        let (sec, pi) = CTX.with(|c| *c.borrow());
        record_at(|| (sec, 0, pi), "unmodeled", 0.0, 0.0, site.into(), std::panic::Location::caller());
    }
}

/// [hwpx-cowork] 2026-11-28 줄 메트릭: 지금 조판 문맥(`set_context` 의 구역·문단)으로 남기는 옛 경로 넘김 기록 — 쪽을 모르는 줄 짓기 안쪽용(쪽 0).
/// 조판 문단 문맥이 없거나(문단 번호 None — `fallback-count.mjs` 가 '잘못된 넘김'으로 멈춘다) 그리기 중이면(`set_render_page` —
/// 그 문맥의 문단 번호는 조판의 마지막 값이라 틀린 문단에 붙는다) 남기지 않는다. 그리기 쪽 넘김은 `render_fallback` 으로.
#[inline]
#[track_caller]
pub fn fallback_in_context(site: &'static str) {
    if enabled() && RENDER_PAGE.with(Cell::get).is_none() {
        let (sec, pi) = CTX.with(|c| *c.borrow());
        if pi.is_some() {
            record_at(|| (sec, 0, pi), "fallback", 0.0, 0.0, site.into(), std::panic::Location::caller());
        }
    }
}

pub fn set_render_page(page: Option<(usize, usize)>) {
    RENDER_PAGE.with(|c| c.set(page));
}

#[inline]
#[track_caller]
pub fn render_fallback(site: &'static str, pi: usize) {
    if let Some((sec, page)) = RENDER_PAGE.with(Cell::get) {
        fallback(site, || (sec, page, pi));
    }
}

fn record_at(
    context: impl FnOnce() -> (usize, usize, Option<usize>),
    op: &'static str,
    before: f64,
    after: f64,
    detail: String,
    at: &std::panic::Location<'_>,
) {
    LOG.with(|l| {
        let mut l = l.borrow_mut();
        let Some(log) = l.as_mut() else { return };
        if log.len() > MAX_EVENTS {
            return;
        }
        let (sec, page, pi) = context();
        if log.len() == MAX_EVENTS {
            // Keep the marker in the same rewindable log as ordinary events.
            log.push(TraceEvent {
                sec,
                page,
                pi,
                op: "traceLimit",
                before: 0.0,
                after: 0.0,
                detail: String::new(),
                at: String::new(),
            });
            return;
        }
        let file = at.file().replace('\\', "/");
        let file = file.split("/src/").last().unwrap_or(&file).to_string();
        log.push(TraceEvent {
            sec,
            page,
            pi,
            op,
            before,
            after,
            detail,
            at: format!("{}:{}", file, at.line()),
        });
    });
}
