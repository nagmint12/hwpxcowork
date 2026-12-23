//! [hwpx-cowork] 한/글 2022 편집·입력 — 날짜/시간 코드와 상호 참조 넣기(필드 + 필드 안 글).
//!
//! 날짜 코드(입력 > 날짜/시간 > 날짜/시간 코드, Ctrl+K,C · `InsertFieldDateTime`) — 한/글 2022 COM 실측(2026-11-11, 빈 문서에
//! `InsertFieldDateTime` 후 HWPX 저장): `<hp:fieldBegin type="DATE" editable="0" dirty="0" …><hp:parameters cnt="4" name="">`
//! `<hp:integerParam name="Prop">8</hp:integerParam><hp:stringParam name="Command">:1년 2월 3일</hp:stringParam>`
//! `<hp:stringParam name="DateNation">KOR</hp:stringParam><hp:stringParam name="DateFormat">YYYY년 M월 D일</hp:stringParam>`
//! `</hp:parameters></hp:fieldBegin>` + 필드 안 글 `2026년 11월 11일` + `fieldEnd`.
//!
//! 상호 참조(입력 > 상호 참조 · `InsertCrossReference`) — 한/글 2022 COM 실측(2026-11-12, 상호 참조 창을 UI Automation 으로 눌러 넣고
//! HWPX 저장): `<hp:fieldBegin type="CROSSREF" editable="0" dirty="0" …><hp:parameters cnt="8" name="">`
//! `Fiexde=1 · Prop=0 · Command="?#<표 id>;<대상 종류 차례>;<참조 내용 차례>;0;0;" · RefPath="?#<표 id>;" · RefType=TARGET_TABLE ·`
//! `RefContentType=OBJECT_TYPE_PAGE|OBJECT_TYPE_NUMBER|OBJECT_TYPE_UPDOWNPOS · RefHyperLink=false · RefOpenType=HWPHYPERLINK_JUMP_CURRENTTAB`
//! + 필드 안 표시 글(쪽 번호 `1`·표 번호 `1`·`위`). 대상 종류 차례는 창의 목록 차례(표 0·그림 1·수식 2·각주 3·미주 4·개요 5·책갈피 6),
//! 참조 내용 차례는 표에서 쪽 번호 0·번호 1·캡션 내용 2·위/아래 3. `#<id>` 는 그 표의 `hp:tbl@id`. 책갈피는 `?<이름>;6;…`·TARGET_BOOKMARK.

use crate::document_core::layout_coordinator::LayoutChange;
use crate::document_core::queries::field_query::insert_field_in_para;
use crate::document_core::DocumentCore;
use crate::error::HwpError;
use crate::model::control::{Control, Field, FieldType};
use crate::parser::tags;

const DEFAULT_DATE_CODE_FORMAT: &str = "YYYY년 M월 D일";

/// [hwpx-cowork] 한/글 2022 InputDateStyle 저장본의 Command와 DateFormat. 편집기의 입력 형식을 두 값으로 바꾼다.
fn date_code_encoding(format: &str) -> Option<(&'static str, &'static str)> {
    Some(match format {
        DEFAULT_DATE_CODE_FORMAT => (":1년 2월 3일", "YYYY년 M월 D일"),
        "YYYY년 M월 D일 dddd" => (":1년 2월 3일 6요일", "YYYY년 M월 D일 E요일"),
        "YYYY년 M월 D일 (ddd)" => (":1년 2월 3일 (6)", "YYYY년 M월 D일 (E)"),
        "YYYY. M. D." => (":1. 2. 3.", "YYYY. M. D."),
        "YYYY-MM-DD" => (":1-02-03", "YYYY-MM-DD"),
        "YYYY/MM/DD" => (":1/02/03", "YYYY/MM/DD"),
        "YY. M. D." => (":0!. 2. 3.", "0YY. M. D."),
        "M월 D일" => (":2월 3일", "M월 D일"),
        "M월 D일 dddd" => (":2월 3일 6요일", "M월 D일 E요일"),
        "A h시 m분" => (":7 4시 5분", "a h시 m분"),
        "HH:mm" => (":0$:05", "hh:mm"),
        "YYYY년 M월 D일 A h시 m분" => (":1년 2월 3일 7 4시 5분", "YYYY년 M월 D일 a h시 m분"),
        "YYYY-MM-DD HH:mm" => (":1-02-03 0$:05", "YYYY-MM-DD hh:mm"),
        _ => return None,
    })
}

fn make_date_field(field_id: u32, format: Option<&str>) -> Result<Field, HwpError> {
    let (command, date_format) = date_code_encoding(format.unwrap_or(DEFAULT_DATE_CODE_FORMAT))
        .ok_or_else(|| HwpError::InvalidField("날짜/시간 코드로 저장할 수 없는 형식입니다".into()))?;
    let parameters = format!(
        concat!(
            r#"<hp:parameters cnt="4" name="">"#,
            r#"<hp:integerParam name="Prop">8</hp:integerParam>"#,
            r#"<hp:stringParam name="Command">{}</hp:stringParam>"#,
            r#"<hp:stringParam name="DateNation">KOR</hp:stringParam>"#,
            r#"<hp:stringParam name="DateFormat">{}</hp:stringParam>"#,
            r#"</hp:parameters>"#,
        ),
        xml_escape(command), xml_escape(date_format),
    );
    Ok(Field {
        field_type: FieldType::Date,
        command: command.to_string(),
        field_id,
        ctrl_id: tags::FIELD_DATE,
        raw_parameters_xml: Some(parameters),
        ..Default::default()
    })
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CrossRefInput {
    /// "table" | "bookmark"
    kind: String,
    /// 표: 그 표가 놓인 본문 문단·컨트롤 번호
    #[serde(default)]
    target_sec: usize,
    #[serde(default)]
    target_para: usize,
    #[serde(default)]
    target_ctrl: usize,
    /// 책갈피 이름
    #[serde(default)]
    name: String,
    /// "page" | "number" | "updown"
    content: String,
    /// 필드 안 표시 글(편집기가 셈)
    text: String,
    /// [hwpx-cowork] 2026-12-03 표가 칸·글상자 안이면 그 표를 품은 문단까지의 경로(본문이면 비움 — 감사)
    #[serde(default)]
    target_path: Vec<PathEntryInput>,
    /// [hwpx-cowork] 2026-12-03 넣을 자리가 표 칸·글상자 안이면 그 문단 경로(`para` = 그 표·글상자를 품은 본문 문단)
    #[serde(default)]
    host_path: Vec<PathEntryInput>,
}

/// [hwpx-cowork] 2026-12-03 경로 한 단(`insertRubyByPath` 등과 같은 꼴)
#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
struct PathEntryInput {
    control_index: usize,
    cell_index: usize,
    cell_para_index: usize,
}

impl DocumentCore {
    /// 본문 문단 글자 자리에 필드를 넣고 그 안에 `text` 를 담는다(값 채움 표시는 남기지 않는다 — 한/글 저장 dirty="0").
    fn insert_text_field(
        &mut self,
        sec: usize,
        para: usize,
        char_offset: usize,
        field: Field,
        text: &str,
    ) -> Result<usize, HwpError> {
        if text.is_empty() {
            return Err(HwpError::InvalidField("필드 안 글이 비었습니다".into()));
        }
        let start = {
            let section = self
                .document
                .sections
                .get_mut(sec)
                .ok_or_else(|| HwpError::InvalidField("구역 인덱스 초과".into()))?;
            section.raw_stream = None;
            let paragraph = section
                .paragraphs
                .get_mut(para)
                .ok_or_else(|| HwpError::InvalidField("문단 인덱스 초과".into()))?;
            let (start, ctrl_idx) = insert_field_in_para(paragraph, char_offset, field)?;
            let range_idx = paragraph
                .field_ranges
                .iter()
                .position(|r| r.control_idx == ctrl_idx)
                .ok_or_else(|| HwpError::InvalidField("필드 범위를 찾지 못했습니다".into()))?;
            Self::replace_field_text_model(paragraph, range_idx, text)?;
            if let Some(Control::Field(f)) = paragraph.controls.get_mut(ctrl_idx) {
                f.properties &= !(1 << 15);
            }
            start
        };
        self.reflow_paragraph(sec, para);
        self.recompose_changed(sec, LayoutChange::From(para));
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        Ok(start)
    }

    /// 본문 문단 글자 자리에 날짜 코드(DATE 필드)를 넣고 그 안에 `text`(편집기가 만든 오늘 날짜 글)를 담는다.
    /// → `{"ok":true,"fieldId":n,"charOffset":시작,"length":글자 수}`
    pub fn insert_date_code_native(
        &mut self,
        sec: usize,
        para: usize,
        char_offset: usize,
        text: &str,
    ) -> Result<String, HwpError> {
        self.insert_date_code_formatted_native(sec, para, char_offset, text, None)
    }

    pub(crate) fn supports_date_code_format_native(&self, format: &str) -> bool {
        date_code_encoding(format).is_some()
    }

    pub(crate) fn insert_date_code_formatted_native(
        &mut self,
        sec: usize,
        para: usize,
        char_offset: usize,
        text: &str,
        format: Option<&str>,
    ) -> Result<String, HwpError> {
        let field_id = self.next_click_here_field_id();
        let field = make_date_field(field_id, format)?;
        let start = self.insert_text_field(sec, para, char_offset, field, text)?;
        Ok(format!(
            "{{\"ok\":true,\"fieldId\":{field_id},\"charOffset\":{start},\"length\":{}}}",
            text.chars().count()
        ))
    }

    /// 상호 참조 대상 표 — 문서 차례(본문 표, 그 칸·글상자 안 표까지 — 감사②).
    /// `number`·`numberText` = 그 표 캡션의 표 번호(한/글 캡션 자동 번호 셈 — 캡션이 없으면 null, 감사①: 종전에는
    /// 문서 안 본문 표의 차례를 셌다). `cellPath` = 표가 칸·글상자 안이면 그 표를 품은 문단까지의 경로(본문이면 []).
    /// → `{"tables":[{"sec","para","cellPath","ctrlIdx","id","number","numberText"}]}`
    pub fn cross_ref_targets_native(&self) -> Result<String, HwpError> {
        let mut out = Vec::new();
        for t in collect_tables(self) {
            let path: Vec<String> = t
                .path
                .iter()
                .map(|(c, i, p)| format!("{{\"controlIndex\":{c},\"cellIndex\":{i},\"cellParaIndex\":{p}}}"))
                .collect();
            let (number, text) = match &t.number {
                Some((n, s)) => (n.to_string(), format!("\"{}\"", crate::document_core::helpers::json_escape(s))),
                None => ("null".to_string(), "null".to_string()),
            };
            out.push(format!(
                "{{\"sec\":{},\"para\":{},\"cellPath\":[{}],\"ctrlIdx\":{},\"id\":{},\"number\":{number},\"numberText\":{text}}}",
                t.sec,
                t.para,
                path.join(","),
                t.ctrl,
                t.id
            ));
        }
        Ok(format!("{{\"tables\":[{}]}}", out.join(",")))
    }

    /// 표 instance id 가 0 이면(편집기에서 새로 만든 표 등) 문서에서 겹치지 않는 번호를 준다 → 그 표의 id.
    /// [hwpx-cowork] 2026-12-03 칸·글상자 안 표도(`path` = 그 표를 품은 문단까지), 겹침 검사도 모든 깊이의 표로.
    fn ensure_table_id(
        &mut self,
        sec: usize,
        para: usize,
        path: &[(usize, usize, usize)],
        ctrl: usize,
    ) -> Result<u32, HwpError> {
        let max = collect_tables(self).iter().map(|t| t.id).max().unwrap_or(0);
        let section = self
            .document
            .sections
            .get_mut(sec)
            .ok_or_else(|| HwpError::InvalidField("상호 참조 대상 표를 찾지 못했습니다".into()))?;
        let host = if path.is_empty() {
            section.paragraphs.get_mut(para)
        } else {
            Self::resolve_cell_paragraph_mut(section, para, path).ok()
        };
        let table = match host.and_then(|p| p.controls.get_mut(ctrl)) {
            Some(Control::Table(t)) => t,
            _ => return Err(HwpError::InvalidField("상호 참조 대상 표를 찾지 못했습니다".into())),
        };
        let assigned = table.common.instance_id == 0;
        if assigned {
            table.common.instance_id = max.saturating_add(1).max(1);
        }
        let id = table.common.instance_id;
        if assigned {
            self.document.sections[sec].raw_stream = None;
        }
        Ok(id)
    }

    /// 본문 문단 글자 자리에 상호 참조(CROSSREF 필드)를 넣고 그 안에 표시 글을 담는다. 입력은 모듈 머리 주석·[`CrossRefInput`].
    /// → `{"ok":true,"fieldId","charOffset","length","command"}`
    pub fn insert_cross_reference_native(
        &mut self,
        sec: usize,
        para: usize,
        char_offset: usize,
        json: &str,
    ) -> Result<String, HwpError> {
        let input: CrossRefInput = serde_json::from_str(json)
            .map_err(|e| HwpError::InvalidField(format!("상호 참조 값: {e}")))?;
        let (path, type_idx, ref_type) = match input.kind.as_str() {
            "table" => {
                let target_path: Vec<(usize, usize, usize)> = input
                    .target_path
                    .iter()
                    .map(|e| (e.control_index, e.cell_index, e.cell_para_index))
                    .collect();
                let id = self.ensure_table_id(input.target_sec, input.target_para, &target_path, input.target_ctrl)?;
                (format!("#{id}"), 0, "TARGET_TABLE")
            }
            "bookmark" if !input.name.is_empty() => (input.name.clone(), 6, "TARGET_BOOKMARK"),
            _ => return Err(HwpError::InvalidField("상호 참조 대상은 표·책갈피만 넣습니다".into())),
        };
        let (content_idx, content_type) = match (input.kind.as_str(), input.content.as_str()) {
            (_, "page") => (0, "OBJECT_TYPE_PAGE"),
            ("table", "number") => (1, "OBJECT_TYPE_NUMBER"),
            ("table", "updown") => (3, "OBJECT_TYPE_UPDOWNPOS"),
            _ => return Err(HwpError::InvalidField("참조 내용이 올바르지 않습니다".into())),
        };
        let command = format!("?{path};{type_idx};{content_idx};0;0;");
        let params = format!(
            concat!(
                r#"<hp:parameters cnt="8" name="">"#,
                r#"<hp:booleanParam name="Fiexde">1</hp:booleanParam>"#,
                r#"<hp:integerParam name="Prop">0</hp:integerParam>"#,
                r#"<hp:stringParam name="Command">{cmd}</hp:stringParam>"#,
                r#"<hp:stringParam name="RefPath">?{path};</hp:stringParam>"#,
                r#"<hp:stringParam name="RefType">{rt}</hp:stringParam>"#,
                r#"<hp:stringParam name="RefContentType">{ct}</hp:stringParam>"#,
                r#"<hp:booleanParam name="RefHyperLink">false</hp:booleanParam>"#,
                r#"<hp:stringParam name="RefOpenType">HWPHYPERLINK_JUMP_CURRENTTAB</hp:stringParam>"#,
                r#"</hp:parameters>"#,
            ),
            cmd = xml_escape(&command),
            path = xml_escape(&path),
            rt = ref_type,
            ct = content_type,
        );
        let field_id = self.next_click_here_field_id();
        let field = Field {
            field_type: FieldType::CrossRef,
            command: command.clone(),
            properties: 0,
            field_id,
            ctrl_id: tags::FIELD_CROSSREF,
            raw_parameters_xml: Some(params),
            ..Default::default()
        };
        let host_path: Vec<(usize, usize, usize)> = input
            .host_path
            .iter()
            .map(|e| (e.control_index, e.cell_index, e.cell_para_index))
            .collect();
        let start = if host_path.is_empty() {
            self.insert_text_field(sec, para, char_offset, field, &input.text)?
        } else {
            self.insert_text_field_by_path(sec, para, &host_path, char_offset, field, &input.text)?
        };
        Ok(serde_json::json!({
            "ok": true,
            "fieldId": field_id,
            "charOffset": start,
            "length": input.text.chars().count(),
            "command": command,
        })
        .to_string())
    }
}

// ─── [hwpx-cowork] 2026-12-03 한/글 메뉴 대조 감사 ─────────────────────────────────────────────
// 날짜/시간 코드: ③ 표 칸·글상자 안에도 넣는다(`insert_date_code_by_path_native`). ① 열 때 오늘 날짜로 — 한/글 2022 COM 왕복
// (원장 ledger_edit.md 4절: 편집기가 넣은 날짜 코드 `2026년 11월 11일` 을 한/글이 연 날 `2026년 11월 12일` 로 고쳐 저장)이 근거.
// ② 고른 형식: 한/글 2022 InputDateStyle 실측의 Command와 DateFormat을 저장하고 같은 형식으로 새로 고친다.
// 상호 참조: 한/글은 열 때 상호 참조 글을 다시 셈해 필드 안 글을 통째로 바꾼다(COM 왕복 2026-11-12 — tests/h2022_edit.test.mjs 주석).
// 새로 고침(`refresh_fields_native`)은 날짜 코드·상호 참조의 안 글을 모델에서 바꾸는 편집이다 — 편집기는 열 때 바로 바꾸지 않고
// 사람에게 알려 고르게 한다(열자마자 바뀐 글이 내 고침으로 서버에 올라가지 않게 — `auto_numbers.rs resolve_crossref_displays` 와 같은 까닭).

/// 상호 참조 대상 표 하나
pub(crate) struct TableSpot {
    pub sec: usize,
    /// 본문 문단(칸·글상자 안 표면 그 바깥 표·글상자를 품은 본문 문단)
    pub para: usize,
    /// 표를 품은 문단까지의 경로(본문이면 비움)
    pub path: Vec<(usize, usize, usize)>,
    pub ctrl: usize,
    pub id: u32,
    /// 캡션 표 번호(값, 표시 글) — 캡션 자동 번호가 없으면 None
    pub number: Option<(u16, String)>,
}

fn caption_table_number(caption: &Option<crate::model::shape::Caption>) -> Option<(u16, String)> {
    use crate::model::control::AutoNumberType;
    caption
        .as_ref()?
        .paragraphs
        .iter()
        .flat_map(|p| p.controls.iter())
        .find_map(|c| match c {
            Control::AutoNumber(an) if an.number_type == AutoNumberType::Table => Some((
                an.assigned_number,
                crate::renderer::format_number(
                    an.assigned_number,
                    crate::renderer::NumberFormat::from_hwp_format(an.format),
                ),
            )),
            _ => None,
        })
}

/// 문서 차례로 모든 표(본문·칸·글상자 안, 깊이 8까지)
pub(crate) fn collect_tables(core: &DocumentCore) -> Vec<TableSpot> {
    use crate::model::paragraph::Paragraph;
    #[allow(clippy::too_many_arguments)]
    fn walk_para(
        para: &Paragraph,
        sec: usize,
        body: usize,
        prefix: &mut Vec<(usize, usize, usize)>,
        out: &mut Vec<TableSpot>,
    ) {
        if prefix.len() >= 8 {
            return;
        }
        for (ci, control) in para.controls.iter().enumerate() {
            match control {
                Control::Table(t) => {
                    out.push(TableSpot {
                        sec,
                        para: body,
                        path: prefix.clone(),
                        ctrl: ci,
                        id: t.common.instance_id,
                        number: caption_table_number(&t.caption),
                    });
                    for (cell_idx, cell) in t.cells.iter().enumerate() {
                        for (k, p) in cell.paragraphs.iter().enumerate() {
                            prefix.push((ci, cell_idx, k));
                            walk_para(p, sec, body, prefix, out);
                            prefix.pop();
                        }
                    }
                }
                Control::Shape(shape) => {
                    if let Some(tb) = crate::document_core::helpers::get_textbox_from_shape(shape) {
                        for (k, p) in tb.paragraphs.iter().enumerate() {
                            prefix.push((ci, 0, k));
                            walk_para(p, sec, body, prefix, out);
                            prefix.pop();
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    for (s, section) in core.document.sections.iter().enumerate() {
        for (pi, para) in section.paragraphs.iter().enumerate() {
            let mut prefix = Vec::new();
            walk_para(para, s, pi, &mut prefix, &mut out);
        }
    }
    out
}

/// 오늘 날짜(편집기 시계 — WASM 에는 믿을 시계가 없다)
#[derive(serde::Deserialize, Clone, Copy)]
pub(crate) struct DateNow {
    pub year: i32,
    pub month: u32,
    pub day: u32,
    pub hour: Option<u32>,
    pub minute: Option<u32>,
}

/// [hwpx-cowork] 한/글 2022가 정상적으로 갱신한 DateFormat 표기를 사용한다.
pub(crate) fn date_text_for_format(format: &str, now: DateNow) -> Option<String> {
    use chrono::Datelike;
    let date = chrono::NaiveDate::from_ymd_opt(now.year, now.month, now.day)?;
    let weekdays = ["일", "월", "화", "수", "목", "금", "토"];
    let weekday = weekdays[date.weekday().num_days_from_sunday() as usize];
    let hour = now.hour.filter(|h| *h < 24);
    let minute = now.minute.filter(|m| *m < 60);
    let mut out = String::new();
    let mut rest = format;
    while let Some(c) = rest.chars().next() {
        let (value, len) = if rest.starts_with("YYYY") {
            (now.year.to_string(), 4)
        } else if rest.starts_with("0YY") {
            (format!("{:02}", now.year.rem_euclid(100)), 3)
        } else if rest.starts_with("MM") {
            (format!("{:02}", now.month), 2)
        } else if rest.starts_with("DD") {
            (format!("{:02}", now.day), 2)
        } else if rest.starts_with("hh") {
            (format!("{:02}", hour?), 2)
        } else if rest.starts_with("mm") {
            (format!("{:02}", minute?), 2)
        } else if c.is_ascii_alphabetic() {
            let value = match c {
                'M' => now.month.to_string(),
                'D' => now.day.to_string(),
                'E' => weekday.to_string(),
                'a' => if hour? < 12 { "오전" } else { "오후" }.to_string(),
                'h' => ((hour? + 11) % 12 + 1).to_string(),
                'm' => minute?.to_string(),
                _ => return None,
            };
            (value, 1)
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
            continue;
        };
        out.push_str(&value);
        rest = &rest[len..];
    }
    Some(out)
}

/// 필드 파라미터 XML 에서 이름이 `name` 인 값(글자 그대로 — XML 엔터티는 풂)
fn param_value(xml: &str, name: &str) -> Option<String> {
    let key = format!("name=\"{name}\">");
    let start = xml.find(&key)? + key.len();
    let end = xml[start..].find('<')? + start;
    Some(
        xml[start..end]
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&"),
    )
}

impl DocumentCore {
    /// 표 칸·글상자 안 문단(경로) 글자 자리에 필드를 넣고 그 안에 `text` 를 담는다(값 채움 표시 없음).
    fn insert_text_field_by_path(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
        field: Field,
        text: &str,
    ) -> Result<usize, HwpError> {
        if text.is_empty() {
            return Err(HwpError::InvalidField("필드 안 글이 비었습니다".into()));
        }
        let inner = path
            .last()
            .map(|e| e.2)
            .ok_or_else(|| HwpError::InvalidField("칸 경로가 비었습니다".into()))?;
        let start = {
            let section = self
                .document
                .sections
                .get_mut(sec)
                .ok_or_else(|| HwpError::InvalidField("구역 인덱스 초과".into()))?;
            section.raw_stream = None;
            let paragraph = Self::resolve_cell_paragraph_mut(section, parent_para, path)?;
            let (start, ctrl_idx) = insert_field_in_para(paragraph, char_offset, field)?;
            let range_idx = paragraph
                .field_ranges
                .iter()
                .position(|r| r.control_idx == ctrl_idx)
                .ok_or_else(|| HwpError::InvalidField("필드 범위를 찾지 못했습니다".into()))?;
            Self::replace_field_text_model(paragraph, range_idx, text)?;
            if let Some(Control::Field(f)) = paragraph.controls.get_mut(ctrl_idx) {
                f.properties &= !(1 << 15);
            }
            start
        };
        self.reflow_cell_paragraph_by_path(sec, parent_para, path, inner);
        let mut container = path.to_vec();
        if let Some(last) = container.last_mut() {
            last.2 = 0;
        }
        self.recalculate_cell_paragraph_vpos_by_path(sec, parent_para, &container, inner, None);
        self.recompose_changed(sec, LayoutChange::From(parent_para));
        self.paginate_if_needed();
        self.invalidate_page_tree_cache();
        Ok(start)
    }

    /// 표 칸·글상자 안 문단에 날짜 코드(한/글 기본 형식)를 넣는다 → `insert_date_code_native` 와 같은 꼴.
    pub fn insert_date_code_by_path_native(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
        text: &str,
    ) -> Result<String, HwpError> {
        self.insert_date_code_by_path_formatted_native(sec, parent_para, path, char_offset, text, None)
    }

    pub(crate) fn insert_date_code_by_path_formatted_native(
        &mut self,
        sec: usize,
        parent_para: usize,
        path: &[(usize, usize, usize)],
        char_offset: usize,
        text: &str,
        format: Option<&str>,
    ) -> Result<String, HwpError> {
        let field_id = self.next_click_here_field_id();
        let field = make_date_field(field_id, format)?;
        let start =
            self.insert_text_field_by_path(sec, parent_para, path, char_offset, field, text)?;
        Ok(format!(
            "{{\"ok\":true,\"fieldId\":{field_id},\"charOffset\":{start},\"length\":{}}}",
            text.chars().count()
        ))
    }

    /// 날짜 코드·상호 참조 새로 고침. `dry_run` 이면 바꿀 개수만 센다.
    /// - 날짜 코드: 파라미터 Prop 에 8(열 때 새로 고침 — 한/글 실측 값)이 있고 DateFormat 이 확인된 기호로만 된 것.
    /// - 상호 참조: 표(쪽 번호 · 캡션 표 번호 · 위/아래)와 책갈피(쪽 번호). 대상을 못 찾거나 캡션 번호가 없으면 그대로 둔다.
    /// → `{"ok":true,"date":n,"crossRef":m}`(바꾼 — dry_run 이면 바꿀 — 필드 수)
    pub fn refresh_fields_native(&mut self, now_json: &str, dry_run: bool) -> Result<String, HwpError> {
        use crate::document_core::queries::field_query::FieldLocation;
        let now: DateNow = serde_json::from_str(now_json)
            .map_err(|e| HwpError::InvalidField(format!("오늘 날짜: {e}")))?;
        let fields = self.collect_all_fields();
        let tables = collect_tables(self);
        let bookmarks: Vec<serde_json::Value> = self
            .get_bookmarks_native()
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let page_number_of = |core: &DocumentCore, sec: usize, para: usize| -> Option<String> {
            let page = *core.find_pages_for_paragraph(sec, para).ok()?.first()?;
            let (content, _, _) = core.find_page(page as u32).ok()?;
            Some(content.page_number.to_string())
        };
        let mut plan: Vec<(FieldLocation, usize, String, bool)> = Vec::new();
        for fi in &fields {
            if fi.field.ctrl_id == 0 {
                continue;
            }
            let new_text = match fi.field.field_type {
                FieldType::Date => {
                    let xml = fi.field.raw_parameters_xml.as_deref().unwrap_or("");
                    let prop: u32 = param_value(xml, "Prop")
                        .and_then(|v| v.trim().parse().ok())
                        .unwrap_or(0);
                    if prop & 8 == 0 {
                        continue;
                    }
                    param_value(xml, "DateFormat").and_then(|f| date_text_for_format(&f, now))
                }
                FieldType::CrossRef => {
                    let rest = fi.field.command.strip_prefix('?').unwrap_or("");
                    let parts: Vec<&str> = rest.split(';').collect();
                    let anchor = (fi.location.section_index, fi.location.para_index);
                    match (parts.first(), parts.get(1), parts.get(2)) {
                        (Some(target), Some(&"0"), Some(content)) if target.starts_with('#') => {
                            let id: u32 = target[1..].trim().parse().unwrap_or(0);
                            match tables.iter().find(|t| id != 0 && t.id == id) {
                                Some(t) => match *content {
                                    "0" => page_number_of(self, t.sec, t.para),
                                    "1" => t.number.as_ref().map(|(_, s)| s.clone()),
                                    "3" => Some(
                                        if (t.sec, t.para) < anchor { "위" } else { "아래" }.to_string(),
                                    ),
                                    _ => None,
                                },
                                None => None,
                            }
                        }
                        (Some(name), Some(&"6"), Some(&"0")) => bookmarks
                            .iter()
                            .find(|b| b["name"].as_str() == Some(*name))
                            .and_then(|b| {
                                page_number_of(
                                    self,
                                    b["sec"].as_u64()? as usize,
                                    b["para"].as_u64()? as usize,
                                )
                            }),
                        _ => None,
                    }
                }
                _ => continue,
            };
            if let Some(t) = new_text {
                if !t.is_empty() && t != fi.value {
                    plan.push((
                        fi.location.clone(),
                        fi.field_range_index,
                        t,
                        fi.field.field_type == FieldType::Date,
                    ));
                }
            }
        }
        let date = plan.iter().filter(|p| p.3).count();
        let cross = plan.len() - date;
        if !dry_run && !plan.is_empty() {
            let mut sections = Vec::new();
            // 같은 문단 안 여러 필드의 범위가 서로를 밀지 않게 뒤에서부터
            for (loc, fri, text, _) in plan.iter().rev() {
                self.refresh_field_text_at(loc, *fri, text, true)?;
                sections.push((loc.section_index, loc.para_index));
            }
            for (s, first_para) in super::super::layout_coordinator::first_change_per_section(sections) {
                if let Some(sec) = self.document.sections.get_mut(s) {
                    sec.raw_stream = None;
                }
                self.recompose_changed(s, LayoutChange::From(first_para));
            }
            self.paginate_if_needed();
            self.invalidate_page_tree_cache();
        }
        Ok(format!("{{\"ok\":true,\"date\":{date},\"crossRef\":{cross}}}"))
    }
}

#[cfg(test)]
mod menu_parity_date_tests {
    use super::{date_text_for_format, DateNow};

    /// [hwpx-cowork] 한/글 2022 InputDateStyle이 내보낸 날짜/시간 형식의 갱신을 확인한다.
    #[test]
    fn date_format_tokens_only_verified() {
        let now = |y, m, d| DateNow { year: y, month: m, day: d, hour: Some(1), minute: Some(37) };
        assert_eq!(date_text_for_format("YYYY년 M월 D일", now(2026, 12, 3)).as_deref(), Some("2026년 12월 3일"));
        assert_eq!(date_text_for_format("YYYY. M. D.", now(2026, 1, 9)).as_deref(), Some("2026. 1. 9."));
        assert_eq!(date_text_for_format("YYYY-MM-DD", now(2026, 1, 9)).as_deref(), Some("2026-01-09"));
        assert_eq!(date_text_for_format("YYYY년 M월 D일 E요일", now(2026, 12, 4)).as_deref(), Some("2026년 12월 4일 금요일"));
        assert_eq!(date_text_for_format("hh:mm", now(2026, 12, 4)).as_deref(), Some("01:37"));
        assert_eq!(date_text_for_format("HH:mm", now(2026, 1, 9)), None);
    }
}
