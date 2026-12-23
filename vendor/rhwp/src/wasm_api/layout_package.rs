//! [hwpx-cowork] 2026-12-22 별도 작업자(Worker)와 주고받는 조판 묶음의 창구(`document_core::layout_package`).
use super::HwpDocument;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl HwpDocument {
    /// 이 문서를 작업자의 사본으로 쓴다. 화면에 보이는 문서에는 켜지 않는다.
    #[wasm_bindgen(js_name = setLayoutWorkerMode)]
    pub fn set_layout_worker_mode(&mut self, enabled: bool) {
        self.core.set_layout_export(enabled);
    }

    /// 화면 쪽: 작업자에게 맡길 구역 번호. 비어 있으면 스스로 짠다.
    #[wasm_bindgen(js_name = layoutWorkRequest)]
    pub fn layout_work_request(&self) -> Vec<u32> {
        self.core.layout_work_request().into_iter().map(|index| index as u32).collect()
    }

    /// 작업자: 맡은 구역을 `budgetMs` 동안 짠다. `pending` · `ready` · `unsupported`.
    #[wasm_bindgen(js_name = prepareLayoutPackage)]
    pub fn prepare_layout_package(&mut self, sections: &[u32], budget_ms: f64) -> String {
        use crate::document_core::PrepareState;
        let sections: Vec<usize> = sections.iter().map(|&index| index as usize).collect();
        match self.core.prepare_layout_package(&sections, budget_ms.max(0.0)) {
            PrepareState::Pending => "pending",
            PrepareState::Ready => "ready",
            PrepareState::Unsupported => "unsupported",
        }
        .into()
    }

    /// 작업자: 다 짠 구역의 묶음.
    #[wasm_bindgen(js_name = takeLayoutPackage)]
    pub fn take_layout_package(&self, sections: &[u32]) -> Option<Vec<u8>> {
        let sections: Vec<usize> = sections.iter().map(|&index| index as usize).collect();
        self.core.take_layout_package(&sections)
    }

    /// 화면 쪽: 묶음을 걸어 둔다. 다음 `stepTypesetTail` 들이 확인하며 받는다.
    #[wasm_bindgen(js_name = offerLayoutPackage)]
    pub fn offer_layout_package(&mut self, package: Vec<u8>) -> bool {
        self.core.offer_layout_package(package)
    }

    /// 화면 쪽: 걸어 둔 묶음을 버린다(그 사이 문서가 바뀌었다).
    #[wasm_bindgen(js_name = dropLayoutPackage)]
    pub fn drop_layout_package(&mut self) {
        self.core.drop_layout_package();
    }

    /// 받은 구역 수와 지문이 달라 버린 횟수.
    #[wasm_bindgen(js_name = layoutPackageStats)]
    pub fn layout_package_stats(&self) -> String {
        let control = &self.core.typeset_resume;
        format!(
            "{{\"sections\":{},\"rejected\":{},\"expired\":{}}}",
            control.package_sections.get(), control.package_rejected.get(), control.package_expired.get()
        )
    }
}
