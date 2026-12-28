//! 원본 수식 속성과 선언 프레임의 런타임 출처.

use crate::model::shape::CommonObjAttr;

/// 파일 속성과 분리된 선언 프레임의 출처와 현재 소비 세대.
#[derive(Debug, Clone)]
pub struct DeclaredEquationFrameSource {
    pub(crate) signature: [u8; 32],
    pub(crate) legacy_layout: bool,
}

/// 수식 ('eqed' 컨트롤, HWP 스펙 표 105)
#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct Equation {
    /// 개체 공통 속성 (위치, 크기, 배치)
    pub common: CommonObjAttr,
    /// [#2727] HWPTAG_EQEDIT 속성 (HWP5 spec 표 105 attribute, UINT32).
    ///
    /// bit 0 = 수식이 차지하는 범위 (0 = 글자 단위, 1 = 줄 단위) — HWPX
    /// `hp:equation@lineMode` (`CHAR` / `LINE`) 와 대응한다. 나머지 비트는 의미
    /// 미상이므로 UINT32 전체를 원본 그대로 보존해 왕복시킨다. 기본값 0 은
    /// OWPML `lineMode` 기본값 `CHAR` 와 일치한다.
    pub attr: u32,
    /// 수식 스크립트 ("1 over 2" 등)
    pub script: String,
    /// 글자 크기 (HWPUNIT)
    pub font_size: u32,
    /// 글자 색 (0x00BBGGRR)
    pub color: u32,
    /// 기준선 오프셋
    pub baseline: i16,
    /// 미지의 UINT16 필드 (HWP5 spec errata) — hwplib `ForEQEdit.readUInt2()` 정합.
    /// HWP5 spec 표 105 에 누락되어 있으나 한컴 실제 저장본에 baseline 과 version_info
    /// 사이에 UINT16 zero 가 위치. Task #1061 발견.
    pub unknown: u16,
    /// EQEDIT 속성 (UINT32, HWPTAG_EQEDIT 첫 필드).
    /// bit 0: lineMode (0=글자 단위/CHAR, 1=줄 단위/LINE).
    /// 종전엔 파싱 후 버려지고 저장 시 0으로 고정되어 lineMode 유실. Issue #2727.
    pub eqedit: u32,
    /// 버전 정보
    pub version_info: String,
    /// 수식 글꼴명
    pub font_name: String,
    /// 라운드트립용 원본 ctrl_data
    pub raw_ctrl_data: Vec<u8>,
    /// [#4495] raw_ctrl_data 출처 봉인 — 봉인 시점 `common` 의 다이제스트.
    /// 계약은 Table::raw_ctrl_seal 과 동일 (`model::raw_provenance` 참조).
    #[serde(skip)]
    pub raw_ctrl_seal: Option<[u8; 32]>,
    /// 미계산 본문에서 가져온 선언 수식 프레임의 런타임 출처.
    /// 파일 속성이 아니며, 관련 수식 값이 바뀌면 렌더러가 재사용하지 않는다.
    #[serde(skip)]
    pub unpositioned_host_frame_seal: Option<DeclaredEquationFrameSource>,
    /// 구형 저장 수식의 선언 프레임 출처. 새 IR에는 자동으로 부여하지 않는다.
    #[serde(skip)]
    pub legacy_source_frame_seal: Option<[u8; 32]>,
    /// [hwpx-cowork] 수식 캡션(`<hp:equation>` 안 `<hp:caption>`) — 종전에는 읽지 않아 편집기에서 저장하면 캡션이 사라졌다.
    /// 한/글 '수식 차례'가 이 캡션 글을 모은다. (그리기는 아직 하지 않는다 — 보존·차례·번호 셈만)
    pub caption: Option<crate::model::shape::Caption>,
}

impl Equation {
    /// 색·호스트 이동과 분리된 수식 내용 및 선언 프레임의 서명.
    pub(crate) fn declared_frame_signature(&self) -> [u8; 32] {
        crate::model::raw_provenance::record_digest(&(
            &self.script,
            &self.font_name,
            &self.version_info,
            self.font_size,
            self.attr,
            self.eqedit,
            self.common.width,
            self.common.height,
            self.baseline,
            self.common.size_protect,
            self.common.treat_as_char,
        ))
    }

    /// [hwpx-cowork] 2026-12-28 줄 단위 수식(`lineMode="LINE"`, 너비 기준은 늘 단) — 적힌 너비와 상관없이 단 폭을 통째로 차지해 제 줄을 갖고, 수식은 그 가운데에 놓인다(한/글 2022 시험지 `x11_rel`
    /// 줄_* 11꼴: 너비 2,000·5,875·20,000, 앞뒤 글, 문단 여백·들여쓰기·정렬, 표 칸). 글자 단위 수식의 너비는 기준이 무엇으로 적혔든 길이다(글자_단·글자_쪽).
    pub fn takes_whole_line(&self) -> bool {
        self.common.treat_as_char
            && (self.attr | self.eqedit) & super::EQUATION_LINE_MODE_BIT != 0
            && self.common.width_criterion == crate::model::shape::SizeCriterion::Column
    }

    /// 파서가 읽기를 마친 구형 개체만 선언 프레임의 소유자로 봉인한다.
    pub(crate) fn retain_legacy_source_frame(&mut self) {
        self.legacy_source_frame_seal = (self.version_info.is_empty()
            && self.font_name.eq_ignore_ascii_case("HYhwpEQ")
            && self.common.treat_as_char
            && self.attr & super::EQUATION_LINE_MODE_BIT == 0
            && self.eqedit & super::EQUATION_LINE_MODE_BIT == 0
            && self.font_size > 0
            && self.common.width > 0
            && self.common.width <= i32::MAX as u32
            && self.common.height >= self.font_size
            && self.common.height <= i32::MAX as u32
            && (1..=100).contains(&self.baseline)
            && !self.script.trim().is_empty())
        .then(|| self.declared_frame_signature());
    }

    /// 내용·크기·범위가 편집된 개체에는 이전 저장 상자를 적용하지 않는다.
    pub(crate) fn retains_legacy_source_frame(&self) -> bool {
        self.legacy_source_frame_seal
            .is_some_and(|signature| signature == self.declared_frame_signature())
    }

    /// 표시 세대는 파일 속성이다. 내용·크기 편집이나 JSON 왕복으로 사라지는
    /// 런타임 캐시 출처를 조건으로 사용하지 않는다. 새 편집 수식은 Version 60이다.
    pub(crate) fn uses_legacy_display(&self) -> bool {
        self.version_info.is_empty() && self.font_name.eq_ignore_ascii_case("HYhwpEQ")
    }
}
