//! [hwpx-cowork] 2026-12-23 문서가 정한 금칙 글자(HWPX `hh:forbiddenWordList` 의 네 칸). 목록 조판의 줄 채움이 읽는다.
//!
//! 칸은 차례로 줄 머리·줄 꼬리의 부호, 줄 머리·줄 꼬리의 글자다. 값이 있는 칸은 기본값을 **대신**하고, 빈칸 하나로 적힌 칸은 없는 것이다.
//! 한 칸이라도 있으면 되물림이 두 번에서 그치지 않는다(한/글 2022 실측 `rv2_kinA`·`rv3_kinB`·`sg1`·`sg8`).
use super::{hangul_default_line_head_forbidden, hangul_default_line_tail_forbidden};
use crate::model::document::DocInfo;
use base64::Engine;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ForbiddenWords([Option<Box<[u16]>>; 4]);

impl ForbiddenWords {
    /// HWPX 머리의 꼬리 원문(`</hh:refList>` 뒤)에서 읽는다. HWP5 레코드(`HWPTAG_FORBIDDEN_CHAR`)의 꼴은 값이 든 보기가 없어 읽지 않는다.
    pub(crate) fn of(info: &DocInfo) -> Option<Self> {
        let tail = info.hwpx_head_tail.as_deref()?;
        let list = &tail[tail.find("<hh:forbiddenWordList")?..];
        let list = &list[..list.find("</hh:forbiddenWordList>")?];
        let mut words = list.split("<hh:forbiddenWord>").skip(1).map(|word| word.split('<').next().unwrap_or(""));
        let slots = [0, 1, 2, 3].map(|slot| slot_units(slot, words.next()?));
        slots.iter().any(Option::is_some).then_some(Self(slots))
    }

    fn has(&self, slot: usize, code: u32) -> Option<bool> {
        self.0[slot].as_deref().map(|units| u16::try_from(code).is_ok_and(|code| units.contains(&code)))
    }
    pub(super) fn head_controls(&self, code: u32) -> Option<bool> {
        self.has(0, code)
    }
    pub(super) fn tail_controls(&self, code: u32) -> Option<bool> {
        self.has(1, code)
    }
    pub(super) fn head(&self, code: u32) -> Option<bool> {
        self.has(2, code)
    }
    pub(super) fn tail(&self, code: u32) -> Option<bool> {
        self.has(3, code)
    }
}

/// 한 칸의 글자들(차례와 되풀이는 뜻이 없다). 기본값과 같으면 한/글도 그 칸을 비운다.
fn slot_units(slot: usize, word: &str) -> Option<Box<[u16]>> {
    let text: String = word.split_ascii_whitespace().collect();
    let bytes = base64::engine::general_purpose::STANDARD.decode(text).ok()?;
    let mut units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .take_while(|unit| *unit != 0)
        .collect();
    units.sort_unstable();
    units.dedup();
    let default = |pick: fn(char) -> bool| -> Vec<u16> {
        (0x21..=u16::MAX).filter(|unit| char::from_u32(u32::from(*unit)).is_some_and(pick)).collect()
    };
    let default = match slot {
        0 => vec![0x04, 0x11],
        1 => vec![0x03],
        2 => default(hangul_default_line_head_forbidden),
        _ => default(hangul_default_line_tail_forbidden),
    };
    (!units.is_empty() && units != [0x20] && units != default).then(|| units.into())
}

#[cfg(test)]
impl ForbiddenWords {
    /// 시험용: 네 칸의 글자들을 파일에 적힌 꼴로 만들어 읽는다.
    pub(super) fn read(words: [&str; 4]) -> Option<Self> {
        let word = |units: &str| {
            let bytes: Vec<u8> = units.encode_utf16().flat_map(u16::to_le_bytes).collect();
            format!("<hh:forbiddenWord>{}</hh:forbiddenWord>", base64::engine::general_purpose::STANDARD.encode(bytes))
        };
        let tail = format!(
            "<hh:forbiddenWordList itemCnt=\"4\">{}</hh:forbiddenWordList><hh:compatibleDocument/>",
            words.map(word).concat()
        );
        Self::of(&DocInfo { hwpx_head_tail: Some(tail), ..DocInfo::default() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(words: [&str; 4]) -> Option<ForbiddenWords> {
        ForbiddenWords::read(words)
    }

    // 빈칸 하나는 '없음'이고(한/글 `sg8_forbA` = 목록 없는 문서), 적힌 칸은 그 칸의 기본값만 대신한다.
    #[test]
    fn a_written_slot_replaces_only_its_default() {
        assert_eq!(read([" ", " ", " ", " "]), None);
        let words = read([" ", " ", "하", " "]).unwrap();
        assert_eq!((words.head(u32::from('하')), words.head(u32::from(']'))), (Some(true), Some(false)));
        assert_eq!((words.tail(u32::from('(')), words.head_controls(0x11), words.tail_controls(0x03)), (None, None, None));
    }

    #[test]
    fn a_slot_equal_to_the_default_is_no_slot() {
        let default: String = (0x21..=0xffff_u32)
            .rev()
            .filter_map(char::from_u32)
            .filter(|ch| hangul_default_line_tail_forbidden(*ch))
            .collect();
        assert_eq!(read(["\u{11}\u{4}", "\u{3}", " ", &default]), None);
        assert!(read([" ", " ", " ", "("]).is_some());
    }
}
