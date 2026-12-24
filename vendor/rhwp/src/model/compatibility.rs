//! [hwpx-cowork]. 한/글 2022의 HWP5 문서 설정과 재저장 HWPX 요소 대응.
//! 원본 XML 및 바이너리 레코드는 각 포맷의 기존 보존 경로에 남긴다.
use super::document::RawRecord;
use crate::parser::tags;

const CHAR: &[&str] = &[
    "applyFontWeightToBold",
    "useInnerUnderline",
    "fixedUnderlineWidth",
    "doNotApplyStrikeoutWithUnderline",
    "",
    "useLowercaseStrikeout",
    "extendLineheightToOffset",
    "",
    "treatQuotationAsLatin",
    "doNotApplyDiacSymMarkOfNoneAndSix",
];

const PARA: &[&str] = &[
    "doNotAlignWhitespaceOnRight",
    "doNotAdjustWordInJustify",
    "baseCharUnitOnEAsian",
    "baseCharUnitOfIndentOnFirstChar",
    "adjustLineheightToFont",
    "adjustBaselineInFixedLinespacing",
    "applyPrevspacingBeneathObject",
    "applyNextspacingOfLastPara",
    "applyAtLeastToPercent100Pct",
    "doNotApplyAutoSpaceEAsianEng",
    "doNotApplyAutoSpaceEAsianNum",
    "adjustParaBorderfillToSpacing",
    "connectParaBorderfillOfEqualBorder",
    "adjustParaBorderOffsetWithBorder",
    "extendLineheightToParaBorderOffset",
    "applyParaBorderToOutside",
    "applyMinColumnWidthTo1mm",
    "applyTabPosBasedOnSegment",
    "breakTabOverLine",
    "adjustVertPosOfLine",
    "doNotApplyWhiteSpaceHeight",
    "doNotAlignLastPeriod",
    "doNotAlignLastForbidden",
    "adjustMarginFromAdjustLineheight",
];

const SECTION: &[&str] = &[
    "baseLineSpacingOnLineGrid",
    "applyCharSpacingToCharGrid",
    "doNotApplyGridInHeaderFooter",
    "applyExtendHeaderFooterEachSection",
    "doNotApplyHeaderFooterAtNoSpace",
    "doNotApplyColSeparatorAtNoGap",
    "doNotApplyLinegridAtNoLinespacing",
];

const OBJECT: &[&str] = &[
    "doNotApplyImageEffect",
    "doNotApplyShapeComment",
    "doNotAdjustEmptyAnchorLine",
    "overlapBothAllowOverlap",
    "doNotApplyVertOffsetOfForward",
    "extendVertLimitToPageMargins",
    "doNotHoldAnchorOfTable",
    "doNotFormattingAtBeneathAnchor",
    "adjustBaselineOfObjectToBottom",
];

const FIELD: &[&str] = &["doNotApplyExtensionCharCompose"];

const GROUPS: [&[&str]; 5] = [CHAR, PARA, SECTION, OBJECT, FIELD];

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DocumentCompatibility {
    pub target: u32,
    pub words: [u32; 5],
}

impl DocumentCompatibility {
    pub fn from_xml_target(value: Option<&str>) -> Self {
        let target = match value {
            None | Some("HWP201X") => 0,
            Some("HWP200X") => 1,
            Some("MS_WORD") => 2,
            Some("Hunmin") => 3,
            _ => 0,
        };
        Self {
            target,
            words: [0; 5],
        }
    }

    pub fn xml_target(self) -> Option<&'static str> {
        ["HWP201X", "HWP200X", "MS_WORD", "Hunmin"]
            .get(self.target as usize)
            .copied()
    }

    // [hwpx-cowork]. 2022 재저장 원문 네 묶음. HWP201X에서 따로 적은 옵션은
    // 보존하되 표시에는 대상 기본값을 사용한다(, compathun 대조).
    fn preset(self) -> Option<[u32; 5]> {
        match self.target {
            0 => Some([0; 5]),
            1 => Some([0x20c, 0x700, 0x30, 0x13, 1]),
            2 => Some([0x1e3, 0xcff8ff, 0x4f, 0x1ec, 0]),
            3 => Some([0, 0x310001, 0, 0x24, 0]),
            _ => None,
        }
    }

    pub fn use_target_defaults(&mut self) {
        self.words = self.preset().unwrap_or(self.words);
    }

    // [hwpx-cowork]. MS_WORD의 글자 비트 7은 한/글 2022의 HWP5에서는
    // 켜져 있으나 재저장 XML에는 대응 요소가 없다. 이름 있는 비트만 XML에서 읽는다.
    pub fn retain_unrepresented_defaults(&mut self) {
        if let Some(defaults) = self.preset() {
            for ((word, names), default) in self.words.iter_mut().zip(GROUPS).zip(defaults) {
                let named = names.iter().enumerate().fold(0, |mask, (bit, name)| {
                    if name.is_empty() { mask } else { mask | (1 << bit) }
                });
                *word |= default & !named;
            }
        }
    }

    pub fn add_xml_option(&mut self, name: &[u8]) {
        for (word, names) in self.words.iter_mut().zip(GROUPS) {
            if let Some(bit) = names
                .iter()
                .position(|known| !known.is_empty() && known.as_bytes() == name)
            {
                *word |= 1 << bit;
                return;
            }
        }
    }

    pub fn xml_options(self) -> impl Iterator<Item = &'static str> {
        self.words
            .into_iter()
            .zip(GROUPS)
            .flat_map(|(word, names)| {
                names.iter().enumerate().filter_map(move |(bit, &name)| {
                    (!name.is_empty() && word & (1 << bit) != 0).then_some(name)
                })
            })
    }

    pub fn read_record(&mut self, tag: u16, data: &[u8]) {
        match tag {
            tags::HWPTAG_COMPATIBLE_DOCUMENT if data.len() >= 4 => {
                self.target = u32::from_le_bytes(data[..4].try_into().unwrap());
            }
            tags::HWPTAG_LAYOUT_COMPATIBILITY if data.len() >= 20 => {
                for (word, bytes) in self.words.iter_mut().zip(data.chunks_exact(4)) {
                    *word = u32::from_le_bytes(bytes.try_into().unwrap());
                }
            }
            _ => {}
        }
    }

    pub fn records(self) -> [RawRecord; 2] {
        [
            RawRecord {
                tag_id: tags::HWPTAG_COMPATIBLE_DOCUMENT,
                level: 0,
                data: self.target.to_le_bytes().to_vec(),
            },
            RawRecord {
                tag_id: tags::HWPTAG_LAYOUT_COMPATIBILITY,
                level: 1,
                data: self.words.into_iter().flat_map(u32::to_le_bytes).collect(),
            },
        ]
    }

    pub(crate) fn flow_options(self) -> FlowOptions {
        let [_, para, section, object, _] = self.preset().unwrap_or(self.words);
        FlowOptions {
            require_both_overlap: object & (1 << 3) != 0,
            keep_empty_anchor_line: object & (1 << 2) != 0,
            min_column_1mm: para & (1 << 16) != 0,
            prev_spacing_beneath: para & (1 << 6) != 0,
            bottom_object_baseline: object & (1 << 8) != 0,
            last_para_spacing: para & (1 << 7) != 0,
            //
            // 이 비트일 때만 구역 머리말·꼬리말 내용 높이가 머리말·꼬리말 여백을 넘친 만큼 본문을 민다
            //
            // 쪽 단위 대신 구역 단위 머리말을 쓴다.
            extend_header_footer: section & (1 << 3) != 0,
            // [hwpx-cowork] X2: line grid supply excludes head/foot owners for section bit 2.
            no_grid_in_header_footer: section & (1 << 2) != 0,
            //
            // 개체의 음수 세로 오프셋을 0 으로 두지 않는다.
            extend_vert_limit: object & (1 << 5) != 0,
            //
            // baseLineSpacingOnLineGrid(격자 칸 = 격자 × 비율), 구역 비트 6 doNotApplyLinegridAtNoLinespacing, 문단 비트 19
            //
            // 한/글 2022 값 probe_objects_r6cvpos·r6cvposg(`typeset::paragraph::grid::line_cell`).
            base_line_spacing_on_line_grid: section & 1 != 0,
            no_linegrid_at_no_linespacing: section & (1 << 6) != 0,
            adjust_vert_pos_of_line: para & (1 << 19) != 0,
            //
            // 글자 항목을 글꼴 메트릭(위·아래 + CJK 15% 또는 라틴 여유)으로 잰다. MS_WORD 묶음에 있다.
            adjust_lineheight_to_font: para & (1 << 4) != 0,
            //
            //
            // 들어 있다(MS_WORD 호환 묶음). 한/글 2022 값 probe_objects_line_kinsokuh(KNOWN 15칸) —
            do_not_align_last_period: para & (1 << 21) != 0,
            // [hwpx-cowork] 2026-12-23 목록 조판(`list_layout::Compat`)이 읽는 네 비트 — 본문 길은 아직 읽지 않는다.
            // 개체 비트 4 doNotApplyVertOffsetOfForward · 6 doNotHoldAnchorOfTable · 7 doNotFormattingAtBeneathAnchor,
            // 문단 비트 14 extendLineheightToParaBorderOffset. MS_WORD 묶음에는 6·7·14 가 있고 4 는 없다.
            budget_by_piece: object & (1 << 4) != 0,
            free_table_anchor: object & (1 << 6) != 0,
            push_anchor: object & (1 << 7) != 0,
            border_offset_in_line_height: para & (1 << 14) != 0,
            // [hwpx-cowork] 2026-12-23 목록 조판의 줄 채움(`composer::line_list`)이 읽는 문단 비트 넷 — 0 doNotAlignWhitespaceOnRight
            // (넘친 공백도 쌓음), 18 breakTabOverLine(탭은 그 예외), 20 doNotApplyWhiteSpaceHeight(공백은 줄 높이에 안 듦),
            // 22 doNotAlignLastForbidden(넘친 줄 머리 금칙 글자를 그 줄에 둠).
            hang_spaces: para & 1 != 0,
            break_tab_over_line: para & (1 << 18) != 0,
            ignore_space_height: para & (1 << 20) != 0,
            do_not_align_last_forbidden: para & (1 << 22) != 0,
            // 23 adjustMarginFromAdjustLineheight — 줄이 담는 범위를 단 폭이 아니라 문단 여백 안 폭으로 센다.
            range_by_margins: para & (1 << 23) != 0,
            // 8 applyAtLeastToPercent100Pct — '최소' 줄 간격을 100% 로 센다(HWP200X·MS_WORD 묶음. 한/글 2022 실측 `rv6_al2007`).
            at_least_as_percent: para & (1 << 8) != 0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct FlowOptions {
    pub require_both_overlap: bool,
    pub keep_empty_anchor_line: bool,
    pub min_column_1mm: bool,
    pub prev_spacing_beneath: bool,
    pub bottom_object_baseline: bool,
    pub last_para_spacing: bool,
    pub extend_header_footer: bool,
    pub no_grid_in_header_footer: bool,
    pub extend_vert_limit: bool,
    pub base_line_spacing_on_line_grid: bool,
    pub no_linegrid_at_no_linespacing: bool,
    pub adjust_vert_pos_of_line: bool,
    pub adjust_lineheight_to_font: bool,
    pub do_not_align_last_period: bool,
    pub budget_by_piece: bool,
    pub free_table_anchor: bool,
    pub push_anchor: bool,
    pub border_offset_in_line_height: bool,
    pub hang_spaces: bool,
    pub break_tab_over_line: bool,
    pub ignore_space_height: bool,
    pub do_not_align_last_forbidden: bool,
    pub range_by_margins: bool,
    pub at_least_as_percent: bool,
}

impl FlowOptions {
    // [hwpx-cowork]. 일반 글로 끝나는 칸에서 마지막 줄 간격과 문단 아래 간격을
    // 모두 보유한다. 한/글 2022 단독 비트 7: +880 또는 +(880+5000)HU.
    pub fn keep_cell_tail(self, para: &super::paragraph::Paragraph) -> bool {
        self.last_para_spacing && para.controls.is_empty() && !para.text.trim().is_empty()
    }

    // [hwpx-cowork] 2026-11-26 R6C: 조판 기억 환경 표지(`LayoutCompatibilityProfile::memo_stamp`) — 세 비트를 더해 u16.
    // [hwpx-cowork] 2026-11-27 N6 S4-2: u32 로 넓힘. 비트 배치(새 필드는 정해진 자리에):
    // 0–11 기존(아래 차례), 12 adjust_lineheight_to_font(N6), 13–15 N6 예약(PARA bit22·23, SECTION bit1),
    // 16 비어 있음(N6 몫), 17–20 N4(17 = do_not_align_last_period PARA bit21 — N6 도 이 필드를 읽는다),
    // 18–27 목록 조판(2026-12-23 — 18·19·20·25·26·27 문단 비트 0·18·20·22·23·8, 21–24 개체 비트 4·6·7 과 문단 비트 14), 28–31 비어 있음. `memo_stamp` 가 << 16 으로 u64 에 싣는다.
    pub fn stamp(self) -> u32 {
        let Self {
            require_both_overlap,
            keep_empty_anchor_line,
            min_column_1mm,
            prev_spacing_beneath,
            bottom_object_baseline,
            last_para_spacing,
            extend_header_footer,
            no_grid_in_header_footer,
            extend_vert_limit,
            base_line_spacing_on_line_grid,
            no_linegrid_at_no_linespacing,
            adjust_vert_pos_of_line,
            adjust_lineheight_to_font,
            do_not_align_last_period,
            budget_by_piece,
            free_table_anchor,
            push_anchor,
            border_offset_in_line_height,
            hang_spaces,
            break_tab_over_line,
            ignore_space_height,
            do_not_align_last_forbidden,
            range_by_margins,
            at_least_as_percent,
        } = self;
        u32::from(require_both_overlap)
            | u32::from(keep_empty_anchor_line) << 1
            | u32::from(min_column_1mm) << 2
            | u32::from(prev_spacing_beneath) << 3
            | u32::from(bottom_object_baseline) << 4
            | u32::from(last_para_spacing) << 5
            | u32::from(extend_header_footer) << 6
            | u32::from(extend_vert_limit) << 7
            | u32::from(base_line_spacing_on_line_grid) << 8
            | u32::from(no_linegrid_at_no_linespacing) << 9
            | u32::from(adjust_vert_pos_of_line) << 10
            | u32::from(no_grid_in_header_footer) << 11
            | u32::from(adjust_lineheight_to_font) << 12
            // [hwpx-cowork] 2026-11-27: 예약 17–20 의 첫 자리(문단 bit21 doNotAlignLastPeriod).
            | u32::from(do_not_align_last_period) << 17
            | u32::from(budget_by_piece) << 21
            | u32::from(free_table_anchor) << 22
            | u32::from(push_anchor) << 23
            | u32::from(border_offset_in_line_height) << 24
            | u32::from(hang_spaces) << 18
            | u32::from(break_tab_over_line) << 19
            | u32::from(ignore_space_height) << 20
            | u32::from(do_not_align_last_forbidden) << 25
            | u32::from(range_by_margins) << 26
            | u32::from(at_least_as_percent) << 27
    }
}

crate::storage::clone_copy!(FlowOptions);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hancom_option_names_and_native_words_roundtrip() {
        // [hwpx-cowork]. 한/글 2022 사용자 정의 HWP에서 각각 하나만 켜서 재저장했다.
        let mut native = DocumentCompatibility {
            target: 4,
            words: [0; 5],
        };
        for name in [
            "useLowercaseStrikeout",
            "adjustMarginFromAdjustLineheight",
            "applyExtendHeaderFooterEachSection",
            "overlapBothAllowOverlap",
            "doNotApplyExtensionCharCompose",
        ] {
            native.add_xml_option(name.as_bytes());
        }
        assert_eq!(native.words, [32, 1 << 23, 8, 8, 1]);
        let mut read = DocumentCompatibility::default();
        for record in native.records() {
            read.read_record(record.tag_id, &record.data);
        }
        assert_eq!(read, native);
        assert_eq!(read.xml_options().count(), 5);
    }

    #[test]
    fn declared_flags_and_active_preset_stay_distinct() {
        // [hwpx-cowork]. HWP201X+훈민 비트 6개를 한/글은 HWP201X 빈 설정으로 조판했다.
        let mut value = DocumentCompatibility::from_xml_target(Some("HWP201X"));
        value.add_xml_option(b"doNotAdjustEmptyAnchorLine");
        assert_eq!(
            value.xml_options().collect::<Vec<_>>(),
            ["doNotAdjustEmptyAnchorLine"]
        );
        assert!(!value.flow_options().keep_empty_anchor_line);
        let mut word = DocumentCompatibility::from_xml_target(Some("MS_WORD"));
        word.use_target_defaults();
        assert_eq!(word.words, [483, 13629695, 79, 492, 0]);
        assert_eq!(word.xml_options().count(), 35);
        assert!(word.flow_options().require_both_overlap);
        // [hwpx-cowork] R4B2: MS_WORD 묶음은 구역 비트 3(머리말·꼬리말 늘림)을 켠다 — 한/글 2022 compatlimitw 실측(본문 6711HU 밀림).
        assert!(word.flow_options().extend_header_footer);
        assert!(!value.flow_options().extend_header_footer);
    }

    // [hwpx-cowork] 2026-12-23 목록 조판의 네 비트: 한 비트가 제 필드와 제 표지 자리만 켠다.
    #[test]
    fn list_layout_bits_reach_their_own_field_and_stamp() {
        type Read = fn(&FlowOptions) -> bool;
        let cases: [(&str, u32, Read); 4] = [
            ("doNotApplyVertOffsetOfForward", 21, |f| f.budget_by_piece),
            ("doNotHoldAnchorOfTable", 22, |f| f.free_table_anchor),
            ("doNotFormattingAtBeneathAnchor", 23, |f| f.push_anchor),
            ("extendLineheightToParaBorderOffset", 24, |f| f.border_offset_in_line_height),
        ];
        for (name, bit, _) in cases {
            let mut document = DocumentCompatibility { target: 4, words: [0; 5] };
            document.add_xml_option(name.as_bytes());
            let flow = document.flow_options();
            assert_eq!(flow.stamp(), 1 << bit, "{name}");
            for (other, _, read) in cases {
                assert_eq!(read(&flow), other == name, "{name} → {other}");
            }
        }
        let mut word = DocumentCompatibility::from_xml_target(Some("MS_WORD"));
        word.use_target_defaults();
        assert_eq!((word.flow_options().stamp() >> 21) & 0xf, 0b1110);
    }
}
