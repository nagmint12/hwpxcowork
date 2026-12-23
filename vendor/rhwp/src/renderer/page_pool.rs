//! [hwpx-cowork] 2026-12-22 조판 묶음(`document_core::layout_package`)의 쪽 창고.
//!
//! 구역 조판의 체크포인트는 그때까지 닫힌 쪽을 모두 품는다. 체크포인트 16개와 최종 결과를 그대로 담으면 앞쪽이 열몇 번
//! 되풀이된다. 쪽을 바이트로 바꿔 같은 것은 한 번만 두고 번호로 가리킨다. 쪽 목록 필드에
//! `#[serde(with = "crate::renderer::page_pool")]` 를 붙이면 된다.
//!
//! 창고는 묶는 동안과 푸는 동안에만 있다. 없을 때 직렬화하면 오류다.
use super::pagination::PageContent;
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize, Serializer};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub(crate) struct Span {
    pub(crate) start: u32,
    pub(crate) len: u32,
}

#[derive(Default)]
struct Collect {
    blobs: Vec<Rc<[u8]>>,
    index: HashMap<Rc<[u8]>, u32>,
}

thread_local! {
    static COLLECT: RefCell<Option<Collect>> = const { RefCell::new(None) };
    static READ: RefCell<Option<Arc<PageBlobs>>> = const { RefCell::new(None) };
}

/// 묶는 동안의 창고. 사라지면 비운다.
pub(crate) struct CollectScope(());

impl Drop for CollectScope {
    fn drop(&mut self) {
        COLLECT.with(|slot| *slot.borrow_mut() = None);
    }
}

pub(crate) fn collect() -> CollectScope {
    COLLECT.with(|slot| *slot.borrow_mut() = Some(Collect::default()));
    CollectScope(())
}

/// 쪽을 창고에 넣고 번호를 돌려준다.
pub(crate) fn intern(page: &PageContent) -> Option<u32> {
    let bytes: Rc<[u8]> = bincode::serialize(page).ok()?.into();
    COLLECT.with(|slot| {
        let mut slot = slot.borrow_mut();
        let pool = slot.as_mut()?;
        if let Some(&at) = pool.index.get(&bytes) {
            return Some(at);
        }
        let at = pool.blobs.len() as u32;
        pool.blobs.push(Rc::clone(&bytes));
        pool.index.insert(bytes, at);
        Some(at)
    })
}

pub(crate) fn take_blobs() -> Vec<Rc<[u8]>> {
    COLLECT.with(|slot| slot.borrow_mut().as_mut().map(|pool| std::mem::take(&mut pool.blobs)).unwrap_or_default())
}

/// 받은 묶음의 바이트. 체크포인트가 쓰일 때까지 함께 산다.
pub(crate) struct PageBlobs {
    bytes: Vec<u8>,
    base: usize,
    pages: Vec<Span>,
}

impl PageBlobs {
    pub(crate) fn new(bytes: Vec<u8>, base: usize, pages: Vec<Span>) -> Self {
        Self { bytes, base, pages }
    }

    fn slice(&self, span: Span) -> Option<&[u8]> {
        let start = self.base.checked_add(span.start as usize)?;
        self.bytes.get(start..start.checked_add(span.len as usize)?)
    }

    pub(crate) fn page(&self, index: u32) -> Option<PageContent> {
        bincode::deserialize(self.slice(*self.pages.get(index as usize)?)?).ok()
    }

    /// 쪽 목록이 들지 않은 값.
    pub(crate) fn read<T: DeserializeOwned>(&self, span: Span) -> Option<T> {
        bincode::deserialize(self.slice(span)?).ok()
    }

    /// 쪽 목록을 번호로 품은 값.
    pub(crate) fn read_with_pages<T: DeserializeOwned>(self: &Arc<Self>, span: Span) -> Option<T> {
        READ.with(|slot| *slot.borrow_mut() = Some(Arc::clone(self)));
        let value = self.read(span);
        READ.with(|slot| *slot.borrow_mut() = None);
        value
    }
}

pub(crate) fn serialize<S: Serializer>(pages: &[PageContent], serializer: S) -> Result<S::Ok, S::Error> {
    let ids: Option<Vec<u32>> = pages.iter().map(intern).collect();
    ids.ok_or_else(|| serde::ser::Error::custom("쪽 창고가 없다"))?.serialize(serializer)
}

pub(crate) fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<PageContent>, D::Error> {
    let ids = Vec::<u32>::deserialize(deserializer)?;
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let blobs = READ.with(|slot| slot.borrow().clone()).ok_or_else(|| serde::de::Error::custom("쪽 창고가 없다"))?;
    ids.into_iter()
        .map(|id| blobs.page(id).ok_or_else(|| serde::de::Error::custom("없는 쪽")))
        .collect()
}

/// 비어 있을 때만 묶을 수 있는 필드. 값이 있으면 직렬화가 실패하고, 부르는 쪽은 그 사본을 묶지 않는다.
pub(crate) mod absent {
    pub(crate) trait Absent: Default {
        fn is_absent(&self) -> bool;
    }

    impl<T> Absent for Option<T> {
        fn is_absent(&self) -> bool {
            self.is_none()
        }
    }

    impl<T> Absent for Vec<T> {
        fn is_absent(&self) -> bool {
            self.is_empty()
        }
    }

    pub(crate) fn serialize<T: Absent, S: serde::Serializer>(value: &T, serializer: S) -> Result<S::Ok, S::Error> {
        if value.is_absent() {
            serializer.serialize_unit()
        } else {
            Err(serde::ser::Error::custom("묶을 수 없는 값"))
        }
    }

    pub(crate) fn deserialize<'de, T: Absent, D: serde::Deserializer<'de>>(deserializer: D) -> Result<T, D::Error> {
        <() as serde::Deserialize>::deserialize(deserializer).map(|()| T::default())
    }
}
