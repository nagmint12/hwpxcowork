//! [hwpx-cowork] 2026-11-28 단 K3c: `composer/line_breaking.rs` 의 `mod fill_cursor_tests { … }` 를 옮긴 곳
//! (모듈 자리 그대로 `composer::line_breaking::fill_cursor_tests` — 안쪽 들여쓰기만 한 단 뺌).

use super::*;

fn collect_one_interval_at_a_time(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    default_tab_width: f64,
    korean_break_unit: u8,
    condense_min_space: u8,
    initial_start_idx: usize,
    initial_is_first_line: bool,
) -> Vec<LineBreakResult> {
    let mut cursor = FillCursor::new(initial_start_idx, initial_is_first_line);
    let mut results = Vec::new();
    while let Some(result) = fill_one_interval(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        TabFill::default_only(default_tab_width),
        korean_break_unit,
        condense_min_space,
        &[],
        &mut cursor,
        None,
    ) {
        results.push(result.line);
    }
    results
}

fn assert_cursor_matches_frozen_scalar(
    tokens: &[BreakToken],
    text_chars: &[char],
    available_width_px: f64,
    indent_px: f64,
    default_tab_width: f64,
    korean_break_unit: u8,
    condense_min_space: u8,
    initial_start_idx: usize,
    initial_is_first_line: bool,
) -> Vec<LineBreakResult> {
    let frozen = fill_lines_before_cursor(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        default_tab_width,
        korean_break_unit,
        condense_min_space,
        initial_start_idx,
        initial_is_first_line,
    );
    let scalar = fill_lines(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        TabFill::default_only(default_tab_width),
        korean_break_unit,
        condense_min_space,
        &[],
        initial_start_idx,
        initial_is_first_line,
        true,
        None,
    );
    let resumed = collect_one_interval_at_a_time(
        tokens,
        text_chars,
        available_width_px,
        indent_px,
        default_tab_width,
        korean_break_unit,
        condense_min_space,
        initial_start_idx,
        initial_is_first_line,
    );

    assert_eq!(scalar, frozen);
    assert_eq!(resumed, frozen);
    frozen
}

fn assert_overflowing_object_space_moves_with_its_visible_object() {
    let chars = ['a', ' ', 'b'];
    let text = |start_idx, end_idx| BreakToken::Text {
        start_idx,
        end_idx,
        base_width: 10.0,
        width: 10.0,
        max_font_size: 12.0,
        base_char_widths: vec![10.0],
        char_widths: vec![10.0],
    };
    let tokens = [
        text(0, 1),
        BreakToken::Space {
            idx: 1,
            width: 20.0,
            condense_base: 20.0,
            max_font_size: 12.0,
            inline_width: 20.0,
        },
        text(2, 3),
    ];
    let lines = collect_one_interval_at_a_time(&tokens, &chars, 25.0, 0.0, 48.0, 0, 0, 0, true);
    assert_eq!(
        lines
            .iter()
            .map(|l| (l.start_idx, l.end_idx))
            .collect::<Vec<_>>(),
        vec![(0, 1), (1, 2), (2, 3)]
    );

    // [#7840] 반례: 개체(12)는 상자(25)에 들고 넘치는 것은 뒤 공백(8)뿐이다. 공백은
    // 줄 끝에 걸고 개체는 이 줄에 남는다.
    let tokens = [
        text(0, 1),
        BreakToken::Space {
            idx: 1,
            width: 20.0,
            condense_base: 8.0,
            max_font_size: 12.0,
            inline_width: 12.0,
        },
        text(2, 3),
    ];
    let lines = collect_one_interval_at_a_time(&tokens, &chars, 25.0, 0.0, 48.0, 0, 0, 0, true);
    assert_eq!(
        lines
            .iter()
            .map(|l| (l.start_idx, l.end_idx))
            .collect::<Vec<_>>(),
        vec![(0, 2), (2, 3)]
    );
}

/// [hwpx-cowork] 2026-11-27: 글자 단위 채움의 꼬리 넘침 — 지어낸 재현본(폭 10px 글자, 조각 25px).
/// `ab.` 의 `.` 는 앞 x 20 ≤ 25 이고 넘침 허용 글자라 doNotAlignLastPeriod 이면 한 줄, 꺼지면 둘째 줄.
/// `ab=` 의 `=` 는 허용 글자가 아니라 비트와 상관없이 둘째 줄.
#[test]
fn last_period_hangs_only_with_do_not_align_last_period() {
    let fill = |text: &str, hang: bool| {
        let text_chars = text.chars().collect::<Vec<_>>();
        let tokens = vec![BreakToken::Text {
            start_idx: 0,
            end_idx: text_chars.len(),
            base_width: 30.0,
            width: 30.0,
            max_font_size: 12.0,
            base_char_widths: vec![10.0; text_chars.len()],
            char_widths: vec![10.0; text_chars.len()],
        }];
        let mut tabs = TabFill::default_only(48.0);
        tabs.hang_last_period = hang;
        let mut cursor = FillCursor::new(0, true);
        cursor.allow_metric_tolerance = false;
        let mut results = Vec::new();
        while let Some(result) = fill_one_interval(
            &tokens, &text_chars, 25.0, 0.0, tabs, 0, 0, &[], &mut cursor, None,
        ) {
            results.push((result.line.start_idx, result.line.end_idx));
        }
        results
    };
    assert_eq!(fill("ab.", true), vec![(0, 3)]);
    assert_eq!(fill("ab.", false), vec![(0, 2), (2, 3)]);
    assert_eq!(fill("ab=", true), vec![(0, 2), (2, 3)]);
    assert!(hangs_as_last_period(',') && hangs_as_last_period('?') && hangs_as_last_period('!'));
    assert!(!hangs_as_last_period('。'));
}

#[test]
fn cursor_resumes_a_long_text_token_at_each_interval() {
    let text_chars = "abcdefghij".chars().collect::<Vec<_>>();
    let tokens = vec![BreakToken::Text {
        start_idx: 0,
        end_idx: text_chars.len(),
        base_width: 100.0,
        width: 100.0,
        max_font_size: 12.0,
        base_char_widths: vec![10.0; text_chars.len()],
        char_widths: vec![10.0; text_chars.len()],
    }];

    let results = assert_cursor_matches_frozen_scalar(
        &tokens,
        &text_chars,
        25.0,
        0.0,
        48.0,
        0,
        0,
        0,
        true,
    );

    assert_eq!(
        results
            .iter()
            .map(|result| (result.start_idx, result.end_idx, result.has_line_break))
            .collect::<Vec<_>>(),
        vec![
            (0, 2, false),
            (2, 4, false),
            (4, 6, false),
            (6, 8, false),
            (8, 10, false),
        ]
    );
}

#[test]
fn cursor_preserves_scalar_space_tab_and_forced_break_results() {
    // Exercise both ownership cases in the existing space-boundary contract:
    // an overflowing blank can hang, but a visible inline object cannot.
    assert_overflowing_object_space_moves_with_its_visible_object();
    let text_chars = "ab c\td\nxy".chars().collect::<Vec<_>>();
    let tokens = vec![
        BreakToken::Text {
            start_idx: 0,
            end_idx: 2,
            base_width: 20.0,
            width: 20.0,
            max_font_size: 12.0,
            base_char_widths: vec![10.0, 10.0],
            char_widths: vec![10.0, 10.0],
        },
        BreakToken::Space {
            idx: 2,
            width: 5.0,
            condense_base: 5.0,
            max_font_size: 12.0,
            inline_width: 0.0,
        },
        BreakToken::Text {
            start_idx: 3,
            end_idx: 4,
            base_width: 10.0,
            width: 10.0,
            max_font_size: 12.0,
            base_char_widths: vec![10.0],
            char_widths: vec![10.0],
        },
        BreakToken::Tab {
            idx: 4,
            max_font_size: 12.0,
            auto_left_target: None,
        },
        BreakToken::Text {
            start_idx: 5,
            end_idx: 6,
            base_width: 10.0,
            width: 10.0,
            max_font_size: 12.0,
            base_char_widths: vec![10.0],
            char_widths: vec![10.0],
        },
        BreakToken::LineBreak { idx: 6 },
        BreakToken::Text {
            start_idx: 7,
            end_idx: 9,
            base_width: 20.0,
            width: 20.0,
            max_font_size: 12.0,
            base_char_widths: vec![10.0, 10.0],
            char_widths: vec![10.0, 10.0],
        },
    ];

    let actual =
        collect_one_interval_at_a_time(&tokens, &text_chars, 24.0, 0.0, 48.0, 0, 0, 0, true);
    assert_eq!(
        actual
            .iter()
            .map(|l| (l.start_idx, l.end_idx, l.has_line_break))
            .collect::<Vec<_>>(),
        vec![
            (0, 3, false),
            (3, 4, false),
            (4, 5, false),
            (5, 7, true),
            (7, 9, false)
        ]
    );
    let before = fill_lines_before_cursor(&tokens, &text_chars, 24.0, 0.0, 48.0, 0, 0, 0, true);
    assert_ne!(
        actual, before,
        "the frozen filler deferred the overflowing space"
    );
}
