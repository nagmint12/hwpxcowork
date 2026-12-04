//! [hwpx-cowork] 2026-12-03 한/글 2022 입력 메뉴 대조 — 표 칸·글상자(중첩 포함) 캐럿 자리에 넣기.
//!
//! 편집기의 '넣을 자리' 함수(`rhwp-studio/src/engine/insert-target.ts`)가 칸·글상자 캐럿이면 이 경로판을 부른다.
//! 종전에는 본문 API 에 칸 안 문단 번호를 넘겨 같은 번호의 본문 문단에 들어갔다(감사 edit-view-insert).
//! `path_json` 은 다른 …ByPath API 와 같은 `[{controlIndex, cellIndex, cellParaIndex}, …]`(본문 부모 문단 기준).
use super::HwpDocument;
use crate::document_core::DocumentCore;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl HwpDocument {
    /// 칸·글상자 경로 자리에 책갈피를 넣는다. 결과 꼴은 `addBookmark` 와 같다(`{"ok":true}`·`{"ok":false,"error":…}`).
    #[wasm_bindgen(js_name = addBookmarkByPath)]
    pub fn add_bookmark_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        char_offset: u32,
        name: &str,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .add_bookmark_by_path_native(
                sec as usize,
                parent_para as usize,
                &path,
                char_offset as usize,
                name,
            )
            .map_err(|e| e.into())
    }

    /// 칸·글상자 경로 문단의 책갈피 지우기(`getBookmarks` 의 `path`·`ctrlIdx`).
    #[wasm_bindgen(js_name = deleteBookmarkByPath)]
    pub fn delete_bookmark_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        ctrl_idx: u32,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .delete_bookmark_by_path_native(sec as usize, parent_para as usize, &path, ctrl_idx as usize)
            .map_err(|e| e.into())
    }

    /// 칸·글상자 경로 문단의 책갈피 이름 바꾸기.
    #[wasm_bindgen(js_name = renameBookmarkByPath)]
    pub fn rename_bookmark_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        ctrl_idx: u32,
        new_name: &str,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .rename_bookmark_by_path_native(
                sec as usize,
                parent_para as usize,
                &path,
                ctrl_idx as usize,
                new_name,
            )
            .map_err(|e| e.into())
    }

    /// 칸·글상자 경로 자리에 글자처럼 수식을 넣는다. 결과 `{"ok":true,"paraIdx":<본문 부모 문단>,"controlIdx":<칸 문단 안 번호>}`.
    #[wasm_bindgen(js_name = insertEquationByPath)]
    #[allow(clippy::too_many_arguments)]
    pub fn insert_equation_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        char_offset: u32,
        script: &str,
        font_size: u32,
        color: u32,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .insert_equation_by_path_native(
                sec as usize,
                parent_para as usize,
                &path,
                char_offset as usize,
                script,
                font_size,
                color,
            )
            .map_err(|e| e.into())
    }

    /// 칸·글상자 경로 문단의 `control_idx` 번 수식 속성(꼴은 `getEquationProperties` 와 같다).
    #[wasm_bindgen(js_name = getEquationPropertiesByPath)]
    pub fn get_equation_properties_by_path(
        &self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        control_idx: u32,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .get_equation_properties_by_path_native(
                sec as usize,
                parent_para as usize,
                &path,
                control_idx as usize,
            )
            .map_err(|e| e.into())
    }

    /// 칸·글상자 경로 문단의 `control_idx` 번 수식 속성 바꾸기(꼴은 `setEquationProperties` 와 같다).
    #[wasm_bindgen(js_name = setEquationPropertiesByPath)]
    pub fn set_equation_properties_by_path(
        &mut self,
        sec: u32,
        parent_para: u32,
        path_json: &str,
        control_idx: u32,
        props_json: &str,
    ) -> Result<String, JsValue> {
        let path = DocumentCore::parse_cell_path(path_json)?;
        self.core
            .set_equation_properties_by_path_native(
                sec as usize,
                parent_para as usize,
                &path,
                control_idx as usize,
                props_json,
            )
            .map_err(|e| e.into())
    }
}
