//! [hwpx-cowork] 한/글 2022 편집·입력 기능 바인딩(2026-11-11) — 찾기 옵션, 캐럿 자리의 덧말·글자 겹침.
//!
//! 찾기 옵션의 규칙·한/글 실측 근거는 `document_core/queries/h2022_find.rs` 머리 주석에 있다.
//! `options_json`: `{"matchCase","wholeWord","wildcard","severalWords","ignoreSpace","jaso"}`(빠진 것은 끔).
use super::HwpDocument;
use crate::document_core::queries::h2022_find::{with_options, FindOptions};
use crate::document_core::{ComposeHost, DocumentCore};
use wasm_bindgen::prelude::*;

fn options(json: &str) -> Result<FindOptions, JsValue> {
    if json.trim().is_empty() {
        return Ok(FindOptions::default());
    }
    serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("찾기 옵션: {e}")))
}

#[wasm_bindgen]
impl HwpDocument {
    /// `searchText` 에 한/글 찾기 옵션을 더한 판. 결과 꼴은 `searchText` 와 같다.
    #[wasm_bindgen(js_name = searchTextEx)]
    #[allow(clippy::too_many_arguments)]
    pub fn search_text_ex(
        &self,
        query: &str,
        from_sec: u32,
        from_para: u32,
        from_char: u32,
        forward: bool,
        options_json: &str,
        include_cells: bool,
    ) -> Result<String, JsValue> {
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        with_options(o, || {
            self.core.search_text_native(
                query,
                from_sec as usize,
                from_para as usize,
                from_char as usize,
                forward,
                case_sensitive,
                include_cells,
            )
        })
        .map_err(|e| e.into())
    }

    /// `searchAllText` 의 옵션 판(모든 매치 배열).
    #[wasm_bindgen(js_name = searchAllTextEx)]
    pub fn search_all_text_ex(
        &self,
        query: &str,
        options_json: &str,
        include_cells: bool,
    ) -> Result<String, JsValue> {
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        with_options(o, || {
            self.core
                .search_all_text_native(query, case_sensitive, include_cells)
        })
        .map_err(|e| e.into())
    }

    /// `replaceAll` 의 옵션 판 → `{"ok":true,"count":n}`. 바꿀 말은 글자 그대로다(아무개 문자도 풀지 않는다).
    #[wasm_bindgen(js_name = replaceAllEx)]
    pub fn replace_all_ex(
        &mut self,
        query: &str,
        new_text: &str,
        options_json: &str,
    ) -> Result<String, JsValue> {
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        let core = &mut self.core;
        with_options(o, || core.replace_all_native(query, new_text, case_sensitive))
            .map_err(|e| e.into())
    }

    /// 본문 문단 글자 자리에 한/글 DATE 필드를 만들고 `text`를 담는다. 형식을 생략하면 기본 날짜 형식이다.
    /// → `{"ok":true,"fieldId","charOffset","length"}`
    #[wasm_bindgen(js_name = insertDateCode)]
    pub fn insert_date_code(
        &mut self,
        sec: u32,
        para: u32,
        char_offset: u32,
        text: &str,
        format: Option<String>,
    ) -> Result<String, JsValue> {
        self.core
            .insert_date_code_formatted_native(sec as usize, para as usize, char_offset as usize, text, format.as_deref())
            .map_err(|e| e.into())
    }

    #[wasm_bindgen(js_name = supportsDateCodeFormat)]
    pub fn supports_date_code_format(&self, format: &str) -> bool {
        self.core.supports_date_code_format_native(format)
    }

    /// 상호 참조 대상 표 목록 → `{"tables":[{"sec","para","ctrlIdx","id","number"}]}`
    #[wasm_bindgen(js_name = getCrossRefTargets)]
    pub fn get_cross_ref_targets(&self) -> Result<String, JsValue> {
        self.core.cross_ref_targets_native().map_err(|e| e.into())
    }

    /// 본문 문단 글자 자리에 상호 참조(한/글 CROSSREF 필드)를 넣는다.
    /// 입력 `{"kind":"table"|"bookmark","targetSec","targetPara","targetCtrl","name","content":"page"|"number"|"updown","text"}`
    #[wasm_bindgen(js_name = insertCrossReference)]
    pub fn insert_cross_reference(
        &mut self,
        sec: u32,
        para: u32,
        char_offset: u32,
        json: &str,
    ) -> Result<String, JsValue> {
        self.core
            .insert_cross_reference_native(sec as usize, para as usize, char_offset as usize, json)
            .map_err(|e| e.into())
    }

    /// 캐럿 자리의 덧말·글자 겹침. 입력 `{"sec","para","cellPath"?,"charOffset"}`(cellPath 는
    /// `insertRubyByPath` 와 같은 경로 JSON) → `{"found":false}` | `{"found":true,"ctrlIdx",…getComposeControl 값}`.
    #[wasm_bindgen(js_name = getComposeControlAt)]
    pub fn get_compose_control_at_caret(&self, json: &str) -> Result<String, JsValue> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Input {
            sec: usize,
            para: usize,
            #[serde(default)]
            cell_path: Option<serde_json::Value>,
            char_offset: usize,
        }
        let input: Input = serde_json::from_str(json)
            .map_err(|e| JsValue::from_str(&format!("캐럿 자리: {e}")))?;
        let path = match &input.cell_path {
            Some(v) if v.as_array().is_some_and(|a| !a.is_empty()) => {
                DocumentCore::parse_cell_path(&v.to_string())?
            }
            _ => Vec::new(),
        };
        let host = if path.is_empty() {
            ComposeHost::Body {
                sec: input.sec,
                para: input.para,
            }
        } else {
            ComposeHost::Cell {
                sec: input.sec,
                parent_para: input.para,
                path: &path,
            }
        };
        self.core
            .compose_control_near(host, input.char_offset)
            .map_err(|e| e.into())
    }
}

/// [hwpx-cowork] 2026-12-03 편집기 찾기 자리(감사 D5) — `{"sec","para","cellPath"?,"charOffset"}`.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FindAt {
    sec: usize,
    para: usize,
    #[serde(default)]
    cell_path: Option<serde_json::Value>,
    char_offset: usize,
}

fn find_at(json: &str) -> Result<(FindAt, Vec<(usize, usize, usize)>), JsValue> {
    let at: FindAt =
        serde_json::from_str(json).map_err(|e| JsValue::from_str(&format!("찾기 자리: {e}")))?;
    let path = match &at.cell_path {
        Some(v) if v.as_array().is_some_and(|a| !a.is_empty()) => {
            DocumentCore::parse_cell_path(&v.to_string())?
        }
        _ => Vec::new(),
    };
    Ok((at, path))
}

#[wasm_bindgen]
impl HwpDocument {
    /// [hwpx-cowork] 2026-12-03 캐럿 자리(본문·표 칸·글상자·중첩 칸)에서 다음(앞) 매치.
    /// 범위는 본문·모든 깊이의 칸·글상자(수식 script 제외) — `replaceSearchHitEx`·`replaceAllTextEx` 와 같다.
    /// 결과 꼴은 `searchTextEx` 에 `cellPath`·`cellPathBoxes` 를 늘 더한 것.
    #[wasm_bindgen(js_name = searchTextFromEx)]
    pub fn search_text_from_ex(
        &self,
        query: &str,
        at_json: &str,
        forward: bool,
        options_json: &str,
    ) -> Result<String, JsValue> {
        let (at, path) = find_at(at_json)?;
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        with_options(o, || {
            self.core.search_text_from_native(
                query,
                at.sec,
                at.para,
                &path,
                at.char_offset,
                forward,
                case_sensitive,
            )
        })
        .map_err(|e| e.into())
    }

    /// [hwpx-cowork] 2026-12-03 `searchTextFromEx` 가 준 매치(`at_json` = 그 매치의 sec·para·cellPath·charOffset) 하나만 바꾼다
    /// → `{"ok":true,"count":0|1}`.
    #[wasm_bindgen(js_name = replaceSearchHitEx)]
    pub fn replace_search_hit_ex(
        &mut self,
        query: &str,
        new_text: &str,
        at_json: &str,
        options_json: &str,
    ) -> Result<String, JsValue> {
        let (at, path) = find_at(at_json)?;
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        let core = &mut self.core;
        with_options(o, || {
            core.replace_search_hit_native(
                query,
                new_text,
                case_sensitive,
                at.sec,
                at.para,
                &path,
                at.char_offset,
            )
        })
        .map_err(|e| e.into())
    }

    /// [hwpx-cowork] 2026-12-03 편집기 [모두 바꾸기] — `searchTextFromEx` 와 같은 범위 → `{"ok":true,"count":n}`.
    #[wasm_bindgen(js_name = replaceAllTextEx)]
    pub fn replace_all_text_ex(
        &mut self,
        query: &str,
        new_text: &str,
        options_json: &str,
    ) -> Result<String, JsValue> {
        let o = options(options_json)?;
        let case_sensitive = o.match_case;
        let core = &mut self.core;
        with_options(o, || core.replace_all_text_native(query, new_text, case_sensitive))
            .map_err(|e| e.into())
    }
}

#[wasm_bindgen]
impl HwpDocument {
    /// [hwpx-cowork] 2026-12-03 표 칸·글상자 안 문단(경로)에 날짜/시간 코드를 넣는다(감사③).
    /// `cell_path_json` 은 `insertRubyByPath` 와 같은 경로 JSON, `parent_para` 는 그 표·글상자를 품은 본문 문단.
    #[wasm_bindgen(js_name = insertDateCodeByPath)]
    pub fn insert_date_code_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        cell_path_json: &str,
        char_offset: u32,
        text: &str,
        format: Option<String>,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(cell_path_json)?;
        self.core
            .insert_date_code_by_path_formatted_native(
                sec as usize,
                parent_para as usize,
                &path,
                char_offset as usize,
                text,
                format.as_deref(),
            )
            .map_err(|e| e.into())
    }

    /// [hwpx-cowork] 2026-12-03 날짜 코드·상호 참조 새로 고침(감사①·③). `now_json` = `{"year","month","day","hour","minute"}`(편집기 시계),
    /// `dry_run` 이면 바꿀 개수만 → `{"ok":true,"date":n,"crossRef":m}`
    #[wasm_bindgen(js_name = refreshFields)]
    pub fn refresh_fields(&mut self, now_json: &str, dry_run: bool) -> Result<String, JsValue> {
        self.core
            .refresh_fields_native(now_json, dry_run)
            .map_err(|e| e.into())
    }
}

/// [hwpx-cowork] 2026-12-03 한/글 메뉴 대조 편집 영역(감사 edit-view-insert.md·서식 찾기) — 엔진 값 확인.
/// 같은 확인을 WASM 으로는 루트 `tests/menu_parity_edit.test.mjs` 가 한다(빌드 뒤 RHWP_PKG 로).
#[cfg(test)]
mod menu_parity_edit_tests {
    use super::HwpDocument;
    use crate::document_core::queries::h2022_find::{with_options, FindOptions, FormatCond};
    use serde_json::Value;

    fn j(s: &str) -> Value {
        serde_json::from_str(s).unwrap()
    }

    /// 본문 '본문 사과' / 글상자 '상자 사과' / 표 칸 '칸 사과 칸 사과' / 둘째 칸 안 표 '안쪽 사과'
    fn sample() -> (HwpDocument, usize, Vec<(usize, usize, usize)>, Vec<(usize, usize, usize)>) {
        let mut d = HwpDocument::create_empty();
        d.insert_text_native(0, 0, 0, "본문 사과").unwrap();
        d.split_paragraph_native(0, 0, 5, None).unwrap();
        let t = j(&d.create_table_native(0, 1, 0, 1, 2).unwrap());
        let (tp, tc) = (t["paraIdx"].as_u64().unwrap() as usize, t["controlIdx"].as_u64().unwrap() as usize);
        d.insert_text_in_cell_native(0, tp, tc, 0, 0, 0, "칸 사과 칸 사과").unwrap();
        let n = j(&d
            .create_table_in_cell_by_path_native(0, tp, &[(tc, 1, 0)], 0, 1, 1, None, None, true)
            .unwrap());
        let nested: Vec<(usize, usize, usize)> = n["cellPath"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                (
                    e["controlIndex"].as_u64().unwrap() as usize,
                    e["cellIndex"].as_u64().unwrap() as usize,
                    e["cellParaIndex"].as_u64().unwrap() as usize,
                )
            })
            .collect();
        d.insert_text_in_cell_by_path(0, tp, &nested, 0, "안쪽 사과").unwrap();
        let s = j(&d
            .create_shape_control_native(0, 0, 0, 8000, 3000, 0, 0, false, "Square", "textbox", false, false, &[])
            .unwrap());
        let sp = s["paraIdx"].as_u64().unwrap() as usize;
        let sc = s["controlIdx"].as_u64().unwrap() as usize;
        let tb = vec![(sc, 0, 0)];
        d.insert_text_in_cell_by_path(0, sp, &tb, 0, "상자 사과").unwrap();
        (d, tp, nested, tb)
    }

    #[test]
    fn find_and_replace_all_share_scope() {
        let (mut d, _, _, _) = sample();
        let mut seen = Vec::new();
        let (mut para, mut path, mut ch) = (0usize, Vec::new(), 0usize);
        for _ in 0..10 {
            let h = j(&d.search_text_from_native("사과", 0, para, &path, ch, true, false).unwrap());
            assert_eq!(h["found"], true);
            assert_eq!(h["totalMatchCount"], 5);
            let key = format!("{}|{}|{}", h["para"], h["cellPath"], h["charOffset"]);
            if seen.contains(&key) {
                break;
            }
            seen.push(key);
            para = h["para"].as_u64().unwrap() as usize;
            path = h["cellPath"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|e| {
                            (
                                e["controlIndex"].as_u64().unwrap() as usize,
                                e["cellIndex"].as_u64().unwrap() as usize,
                                e["cellParaIndex"].as_u64().unwrap() as usize,
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            ch = (h["charOffset"].as_u64().unwrap() + h["length"].as_u64().unwrap()) as usize;
        }
        assert_eq!(seen.len(), 5, "{seen:?}");
        let r = j(&d.replace_all_text_native("사과", "배", false).unwrap());
        assert_eq!(r["count"], 5);
    }

    #[test]
    fn find_from_cell_caret_moves_to_next_match_in_same_cell() {
        let (d, tp, _, _) = sample();
        let h = j(&d.search_text_from_native("사과", 0, tp, &[(0, 0, 0)], 4, true, false).unwrap());
        assert_eq!(h["para"], tp);
        assert_eq!(h["charOffset"], 7);
        assert!(h["cellContext"].is_object());
        // 글상자 매치는 cellContext 를 싣지 않고 cellPathBoxes 로 글상자임을 알린다
        let b = j(&d.search_text_from_native("상자", 0, 0, &[], 0, true, false).unwrap());
        assert!(b["cellContext"].is_null());
        assert_eq!(b["cellPathBoxes"], serde_json::json!([true]));
    }

    #[test]
    fn replace_hit_in_nested_cell_without_length_limit() {
        let (mut d, tp, nested, _) = sample();
        let r = j(&d
            .replace_search_hit_native("사과", "아주 긴 바꿀 말입니다", false, 0, tp, &nested, 3)
            .unwrap());
        assert_eq!(r["count"], 1);
        assert_eq!(
            d.get_text_in_cell_by_path(0, tp, &nested, 0, 50).unwrap(),
            "안쪽 아주 긴 바꿀 말입니다"
        );
        let again = j(&d.replace_search_hit_native("사과", "X", false, 0, tp, &nested, 3).unwrap());
        assert_eq!(again["count"], 0);
    }

    #[test]
    fn format_find_bold() {
        let mut d = HwpDocument::create_empty();
        // 빈 문서(createEmpty)에서는 applyCharFormat 이 모양 0 을 통째로 바꾼다 — 한/글 빈 문서 틀로 시작한다
        d.create_blank_document_native().unwrap();
        d.insert_text_native(0, 0, 0, "사과 사과 배").unwrap();
        d.apply_char_format_native(0, 0, 3, 5, r#"{"bold":true}"#).unwrap();
        let opts = || FindOptions {
            format: Some(FormatCond { bold: Some(true), ..Default::default() }),
            ..Default::default()
        };
        let h = j(&with_options(opts(), || d.search_text_from_native("사과", 0, 0, &[], 0, true, false)).unwrap());
        assert_eq!(h["charOffset"], 3);
        assert_eq!(h["totalMatchCount"], 1);
        let run = j(&with_options(opts(), || d.search_text_from_native("", 0, 0, &[], 0, true, false)).unwrap());
        assert_eq!((run["charOffset"].as_u64(), run["length"].as_u64()), (Some(3), Some(2)));
    }

    #[test]
    fn date_code_in_cell_and_refresh() {
        let (mut d, tp, _, _) = sample();
        let r = j(&d.insert_date_code_by_path_native(0, tp, &[(0, 0, 0)], 0, "2026년 11월 11일").unwrap());
        assert_eq!(r["ok"], true);
        let now = r#"{"year":2026,"month":12,"day":3}"#;
        assert_eq!(j(&d.refresh_fields_native(now, true).unwrap())["date"], 1);
        assert_eq!(j(&d.refresh_fields_native(now, false).unwrap())["date"], 1);
        assert!(d.get_text_in_cell_by_path(0, tp, &[(0, 0, 0)], 0, 30).unwrap().starts_with("2026년 12월 3일"));
        assert_eq!(j(&d.refresh_fields_native(now, true).unwrap())["date"], 0);
    }

    #[test]
    fn cross_ref_targets_nested_and_caption_number() {
        let (mut d, tp, _, _) = sample();
        d.set_table_properties_native(0, tp, 0, r#"{"hasCaption":true}"#).unwrap();
        let t = j(&d.cross_ref_targets_native().unwrap());
        let tables = t["tables"].as_array().unwrap();
        assert_eq!(tables.len(), 2, "{t}");
        let outer = tables.iter().find(|x| x["cellPath"].as_array().unwrap().is_empty()).unwrap();
        let inner = tables.iter().find(|x| x["cellPath"].as_array().unwrap().len() == 1).unwrap();
        assert_eq!(outer["numberText"], "1");
        assert!(inner["number"].is_null());
        // 일부러 틀린 표시 글 '9' → 새로 고침이 캡션 번호 '1' 로
        let end = d.get_paragraph_length_native(0, 0).unwrap();
        let input = format!(
            r#"{{"kind":"table","targetSec":0,"targetPara":{},"targetCtrl":{},"content":"number","text":"9"}}"#,
            outer["para"], outer["ctrlIdx"]
        );
        assert_eq!(j(&d.insert_cross_reference_native(0, 0, end, &input).unwrap())["ok"], true);
        let r = j(&d.refresh_fields_native(r#"{"year":2026,"month":12,"day":3}"#, false).unwrap());
        assert_eq!(r["crossRef"], 1);
        let len = d.get_paragraph_length_native(0, 0).unwrap();
        assert!(d.get_text_range_native(0, 0, 0, len).unwrap().ends_with('1'));
    }
}
