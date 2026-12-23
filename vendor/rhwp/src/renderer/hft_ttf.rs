//! [hwpx-cowork] HFT placement metadata, painted with ordinary mapped TTFs.
//! No HFT outline/font/decoder is shipped or read. Generated differences only;
//! source normalised baseline and TTF ink bounds share an em coordinate frame.
use std::sync::OnceLock;
use serde::Deserialize;
use super::{font_metrics_local::LocalFontFace, hancom_fontdb::GlyphSelection};

#[derive(Deserialize)]
struct Data { programs: Vec<Program>, bindings: Vec<Binding> }
#[derive(Deserialize)]
struct Program {
    key: String, file: String, ttf: String, lang: usize,
    #[serde(default)]
    italic: bool,
    coverage: Vec<(u32,u32)>,
    // [hwpx-cowork] 2026-11-07: per glyph only cp, HFT advance (1e6 em) and
    // semantic display code. Size/baseline are font-level (`metrics`): one
    // uniform TTF scale and one baseline shift per program, never per glyph.
    differences: Vec<(u32,Option<i64>,Option<u32>)>,
    #[serde(default)]
    metrics: Option<(i64,i64)>,
}
#[derive(Deserialize)]
struct Binding { lang: usize, names: Vec<String>, ttf: String, programs: Vec<String>, fallbacks: Vec<String>, #[serde(default)] reason: String }
fn data() -> &'static Data {
    static DATA: OnceLock<Data> = OnceLock::new();
    DATA.get_or_init(|| serde_json::from_str(include_str!("hft_ttf_data.json"))
        .expect("generated HFT/TTF placement data"))
}
fn program(key:&str) -> Option<&'static Program> {
    if !key.starts_with("HFTMETRIC:") { return None; }
    data().programs.iter().find(|p|p.key==key)
}
fn covers(p:&Program,c:char)->bool {
    let cp=c as u32;
    p.coverage.binary_search_by(|&(a,b)|if cp<a {std::cmp::Ordering::Greater}
        else if cp>b {std::cmp::Ordering::Less} else {std::cmp::Ordering::Equal}).is_ok()
        || width_only(&p.key,c).is_some()
}
/// [hwpx-cowork] 2026-12-10 한/글 2022 실측(한양신명조 문서의 ‧▮▯◤◥ 552 HU): 폭만 정의된 코드도 그 HFT 의 글자다.
/// 자료 `hft_extra_data.json`(폭·범위만).
#[derive(Deserialize)]
struct Extra { programs: std::collections::HashMap<String, ExtraProgram>, #[serde(default)] named: std::collections::HashMap<String, ExtraProgram> }
#[derive(Deserialize)]
struct ExtraProgram { em: u32, extra: Vec<(u32,u32,i64)>, #[serde(default)] hangul: Option<ComposedHangul> }
/// [hwpx-cowork] 2026-12-11 한/글 2022 실측(중간한·공한·휴먼 안상수/샘/팸체 등 16 HFT, 한글 11,172자 전수):
/// 자모 조합 HFT 의 한글 폭 = 초·중·종성 무리 폭의 셈.
#[derive(Deserialize)]
struct ComposedHangul { groups: (usize,usize,usize), cho: Vec<u8>, jung: Vec<u8>, jong: Vec<u8>, widths: Vec<i64> }
impl ComposedHangul {
    fn width(&self, cp:u32) -> Option<i64> {
        let s=cp.checked_sub(0xAC00).filter(|s|*s<11172)? as usize;
        let (c,j,k)=(s/588,(s%588)/28,s%28);
        let (_,gj,gt)=self.groups;
        let i=(usize::from(*self.cho.get(c)?)*gj+usize::from(*self.jung.get(j)?))*gt+usize::from(*self.jong.get(k)?);
        self.widths.get(i).copied()
    }
}
fn extra() -> &'static Extra {
    static DATA: OnceLock<Extra> = OnceLock::new();
    DATA.get_or_init(|| serde_json::from_str(include_str!("hft_extra_data.json")).expect("generated HFT extra data"))
}
fn width_only(key:&str,c:char)->Option<f64> { program_width(extra().programs.get(key)?,c) }
fn program_width(program:&ExtraProgram,c:char)->Option<f64> {
    let cp=c as u32;
    if let Some(w)=program.hangul.as_ref().and_then(|h|h.width(cp)) { return Some(w as f64/1_000_000.0); }
    let runs=&program.extra;
    let i=runs.partition_point(|r|r.0<=cp);
    let &(a,b,w)=runs.get(i.checked_sub(1)?)?;
    (cp>=a&&cp<=b).then_some(w as f64/1_000_000.0)
}
/// [hwpx-cowork] 2026-12-10 한/글 2022 실측: HFT 프로그램의 설계 em(SPSMJ 1000·SPMJ 1200).
/// 이 HFT 글꼴에서 빠진 글자를 대체 TTF 로 잴 때 GDI 글꼴을 이 크기로 만든다(`hancom_fontdb::gdi_em_advance`).
/// [hwpx-cowork] 2026-12-11 한/글 2022 실측:
/// 원래 HFT 에 없는 글자를 다른 HFT(연결 대체·대체 길)로 잴 때 그 폭은 원래 HFT 설계 단위의 정수로 다시 반올림된다
/// (mul_div(w, em 원래, em 대체)). HY둥근고딕 영문(HYENGL em 12)에 없는 ¢ 는 483/1000 → 6/12 em = 552HU,
/// 한양견명조 영문(ENGMJ em 1200)의 ° 는 ENSMJ 409/1000 → 491/1200 = 452HU. em 을 모르면 그대로.
pub(crate) fn requantize(advance_em:f64,from_em:Option<u32>,to_em:Option<u32>)->f64 {
    let (Some(f),Some(t))=(from_em.filter(|e|*e>0),to_em.filter(|e|*e>0)) else {return advance_em;};
    if f==t {return advance_em;}
    let w=(advance_em*f64::from(f)).round() as i64;
    let v=(w*i64::from(t)*2+i64::from(f))/(2*i64::from(f));
    v as f64/f64::from(t)
}
pub(crate) fn design_em(key:&str)->Option<u32> { extra().programs.get(key).map(|p|p.em).filter(|e|*e>0) }
pub(crate) fn is_native(key:&str)->bool { key.starts_with("HFTMETRIC:") && program(key).is_some() }
/// [hwpx-cowork] 2026-11-16 원본 HFT 프로그램이 이 글자를 가지는가. 한/글 영문 HFT(예: ENSMJ.HFT,
/// 범위 33~126)에는 공백 글리프가 없다 — 그 자리를 표시용 TTF 의 공백으로 재면 안 된다.
pub(crate) fn program_covers(key:&str, c:char)->bool { program(key).is_some_and(|p|covers(p,c)) }
pub(crate) fn uses_extracted_policy(key:&str)->bool { is_native(key) }
/// [hwpx-cowork] 2026-12-10 HFT 프로그램 열쇠의 한/글 글꼴 이름(대체 길의 원천 — 예 '한양신명조').
pub(crate) fn face_name(key:&str)->Option<&'static str> {
    data().bindings.iter().find(|b|b.programs.iter().any(|p|p==key)).and_then(|b|b.names.first()).map(String::as_str)
}
/// [hwpx-cowork] 2026-12-11 한/글 2022 실측: 한/글 글꼴 설정의 한 HFT 묶음(예: 가는안상수체 · Ahn Narrow)은 이름이 달라도
/// 같은 글꼴이다(전수 시험지 한글 11,172자 폭이 모두 같음). 이 언어 슬롯에서 이 이름과 묶인 다른 이름들(차례대로).
/// 묶음은 슬롯마다 따로다 — 영문 이름은 대개 한글 슬롯에만 있고, 다른 슬롯에서는 한/글도 그 이름을 모른다(언어 기본).
pub(crate) fn find_face(key:&str)->Option<&'static LocalFontFace> {
    super::local_font_width::find_local_face(&program(key)?.ttf)
}
pub(crate) fn family_for_slot(name:&str,lang:usize)->Option<&'static str> {
    Some(&data().bindings.iter().find(|b|b.lang==lang&&b.names.iter().any(|n|n==name))?.ttf)
}
/// [hwpx-cowork] 2026-12-11 한/글 2022 실측(복숭아 — KS 밖 음절 8,822자 전부):
/// 대체 길의 HFT 이름(종류 H — 예 `복숭아,H=휴먼중간팸체,H`)이 HFT 프로그램 대신 같은 이름 설치 TTF 로 묶인 글꼴
/// (`reason: installed-same-name-TTF` — 문서가 직접 쓰면 TTF 로 잰다)이어도, 길에서는 그 HFT 글꼴의 글자·폭으로 잰다.
/// HFT 에 없는 글자(HMKSM.HFT 의 그리스·기호 — 같은 이름 TTF 에는 있다)는 길의 다음 글꼴로 간다(한양신명조 문서의 Α·δ = 바탕 폭).
/// 돌려주는 값 = (그 글자의 폭 em 비율, 그 HFT 설계 em) — 자료의 `named`. 그리기는 연결 TTF.
pub(crate) fn route_width(name:&str,lang:usize,c:char)->Option<(&'static str,f64,u32)> {
    let b=data().bindings.iter().find(|b|b.lang==lang&&b.names.iter().any(|n|n==name))
        .filter(|b|b.reason=="installed-same-name-TTF"&&b.programs.first().is_none_or(|k|k.is_empty())&&!b.ttf.is_empty())?;
    let program=extra().named.get(&format!("{lang}:{}",b.names.first()?))?;
    Some((b.ttf.as_str(),program_width(program,c)?,program.em))
}
pub(crate) fn metric_key_for_slot(name:&str,lang:usize)->Option<&'static str> {
    data().bindings.iter().find(|b|b.lang==lang&&b.names.iter().any(|n|n==name))?
        .programs.first().filter(|key|!key.is_empty()).map(String::as_str)
}
fn chosen(key:&str,c:char,bold:bool,italic:bool)->Option<(&'static Program,bool,bool)> {
    let base=program(key)?;
    let binding=data().bindings.iter().find(|b|b.programs.first().is_some_and(|p|p==key));
    let variant=usize::from(bold)+2*usize::from(italic);
    let explicit=binding.and_then(|b|b.programs.get(variant)).and_then(|k|program(k)).filter(|p|covers(p,c));
    let selected=explicit.or_else(||if italic {binding.and_then(|b|b.programs.get(2))
        .and_then(|k|program(k)).filter(|p|covers(p,c))} else {None}).unwrap_or(base);
    if covers(selected,c) {return Some((selected,bold&&explicit.is_none(),false));}
    // [hwpx-cowork] Preserve the source HFT fallback's spacing/placement, but
    // draw its natural TTF substitute. No fallback outline is distributed.
    for target in binding.into_iter().flat_map(|b|&b.fallbacks) {
        if let Some(p)=program(target).filter(|p|covers(p,c)) {return Some((p,bold,true));}
    }
    None
}

/// [hwpx-cowork] 2026-12-22 한/글 2022 실측:
/// 굵은 프로그램이 없는 HFT 의 굵게 전진 +5% 는 그 HFT 설계 단위의 **정수**로 반올림해 더한다 — em 1000 은 50, 1200 은 60,
/// 1024 는 51(양재 본목각M '가' 10pt 1048HU, 0.05em 그대로면 1052), em 12 는 1(HY둥근고딕 'P' 752HU, 종전 716).
fn synthetic_bold_em(em:Option<u32>)->f64 {
    em.filter(|e|*e>0).map_or(0.05,|e|f64::from((e*5+50)/100)/f64::from(e))
}
/// [hwpx-cowork] 2026-12-22 한/글 2022 실측(같은 자료 — 한양신명조·한양중고딕·한양견명조·한양견고딕 × 크기 34개 × 기울임):
/// 공백 글리프가 없는 영문 HFT 의 '글꼴에 어울리는 빈칸'은 보통이면 반각이지만(None), 굵게면 **굵게 덧폭만** 남는다
/// (글리프 폭 0 + 5% — 10pt 52HU). 0 이 아닌 폭이라 한/글의 '폭 0 → 반각' 갈래에 들지 않는다. 굵은 프로그램이 따로 있으면
/// 덧폭이 없어 반각이다. 한/글에서 낱말이 붙어 보이는 그대로가 맞다 — 반각으로 되돌리지 않는다.
pub(crate) fn missing_space_em(key:&str,bold:bool,italic:bool)->Option<f64> {
    if !bold || !is_native(key) || program_covers(key,' ') {return None;}
    let variant=1+2*usize::from(italic);
    let explicit=data().bindings.iter().find(|b|b.programs.first().is_some_and(|p|p==key))
        .and_then(|b|b.programs.get(variant)).is_some_and(|k|program(k).is_some());
    (!explicit).then(||synthetic_bold_em(design_em(key)))
}

pub(crate) struct Placement {
    pub family: &'static str, pub character: char, pub advance: f64,
    /// Place the TTF advance box inside the HFT advance — centred, except paired
    /// punctuation (`box_align`).
    pub dx: f64,
    /// Font-level baseline shift (em, positive = down) and uniform TTF scale.
    pub dy: f64, pub scale: f64,
    /// [hwpx-cowork] 2026-12-10 HFT 칸에 둔 TTF 상자 폭(em, `scale × TTF 전진`) — Canvas 가 실제로 그린 글리프 폭과 견준다.
    pub box_em: Option<f64>,
    /// [hwpx-cowork] 2026-12-19 그 상자를 칸 안 어디에 맞췄는가(0 = 시작, 0.5 = 가운데, 1 = 끝 — `box_align`).
    pub align: f64,
}

/// [hwpx-cowork] 2026-12-19 한/글 2022 쪽 그림(숨은 한/글 CreatePageImage — artifacts/conduct-20261219/E4-font/sheets/marks-hg·
/// marks-cmp-a.png, 명조·한양신명조·한양중고딕 HFT 문단 '가“가”가‘가’가…'): HFT 의 여는 따옴표·괄호는 잉크가 제 칸 안 오른쪽,
/// 닫는 것은 왼쪽에 있어 앞뒤 글자에 붙되 겹치지 않는다. 대응 TTF(HY신명조·HY중고딕·HY견명조 — 여는 부호 잉크 0.64~0.94em,
/// 닫는 부호 0.06~0.36em, 전진 1em)의 상자는 HFT 칸(따옴표 0.6em 안팎)보다 넓어, 가운데에 두면 여는 부호 잉크가 칸을 넘어
/// 뒤 글자 위에, 닫는 부호 잉크가 앞 글자 위에 그려졌다. 짝 부호의 상자는 여는 것을 칸 끝에, 닫는 것을 칸 시작에 맞춘다 —
/// 상자(전진폭)만 옮기고 글리프마다 잉크로 맞추지 않는다(2026-11-07 규칙 그대로, 그 밖의 글자는 가운데).
pub(crate) fn box_align(c:char)->f64 {
    match c {
        '\u{2018}'|'\u{201C}'|'\u{300C}'|'\u{300E}'|'\u{3008}'|'\u{300A}'|'\u{3010}'|'\u{3014}'|'('=>1.0,
        '\u{2019}'|'\u{201D}'|'\u{300D}'|'\u{300F}'|'\u{3009}'|'\u{300B}'|'\u{3011}'|'\u{3015}'|')'=>0.0,
        _=>0.5,
    }
}
/// A single decision is consumed by width calculation and the render-tree
/// projection upstream of SVG, Canvas, CanvasKit JSON, HTML/PDF and Skia.
pub(crate) fn placement(key:&str,c:char,bold:bool,italic:bool)->Option<Placement> {
    let (p,synthetic_bold,fallback)=chosen(key,c,bold,italic)?;
    let delta=p.differences.binary_search_by_key(&(c as u32),|r|r.0).ok().map(|i|&p.differences[i]);
    let character=delta.and_then(|d|d.2).and_then(char::from_u32).unwrap_or(c);
    let ttf=super::hancom_fontdb::select_glyph(&p.ttf,character,bold,italic,p.lang);
    let family=ttf.as_ref().map_or(p.ttf.as_str(),|s|if s.requested_family {p.ttf.as_str()} else {s.paint_family});
    // Unchanged advances are omitted from data, and must be read from the
    // same TTF metric design used by the generator, not a requested style
    // synthesized because the source HFT program was absent.
    let ttf_advance=super::hancom_fontdb::select_glyph(&p.ttf,character,false,p.italic,p.lang).map(|s|s.advance_em);
    let source_advance=delta.and_then(|d|d.1).map(|v|v as f64/1_000_000.0).or_else(||width_only(&p.key,c)).or(ttf_advance)?;
    // [hwpx-cowork] 2022 PDF synthetic bold: advance +.05em (HFT 설계 단위 정수 — `synthetic_bold_em`); the outline is
    // emboldened by the backend's ordinary bold, not by per-glyph geometry.
    // [hwpx-cowork] 2026-12-11 연결 대체(다른 HFT 프로그램)의 폭은 원래 HFT 설계 단위 정수로 다시 반올림(`requantize`).
    // [hwpx-cowork] 2026-12-22 굵게 덧폭도 그 글자를 가진 프로그램의 단위로 더한 뒤 함께 바꾼다 — HCI Poppy(em 512) 굵게의 '·'(ENSMJ em 1000 의 384)는
    // (384+50)/1000 → 222/512 = 12pt 520HU(한/글 2022 실측 — 9~20pt 여섯 크기 모두), 따로 바꿔 더하면 223/512 = 524.
    let own=|w:f64| if fallback {requantize(w,design_em(&p.key),design_em(key))} else {w};
    let advance=own(source_advance+if synthetic_bold {synthetic_bold_em(design_em(&p.key))} else {0.0});
    let source_advance=own(source_advance);
    let (scale,dy)=p.metrics.map_or((1.0,0.0),|(s,d)|(s as f64/1_000_000.0,d as f64/1_000_000.0));
    // [hwpx-cowork] 2026-11-07: no per-glyph ink fitting. The TTF glyph keeps
    // its own side bearings; its scaled advance box is centred in the HFT
    // advance, so U+2024 -> U+00B7 sits in the middle of HFT's 1em cell.
    // [hwpx-cowork] 2026-12-19 짝 부호는 칸 끝·시작에 맞춘다(`box_align` — 한/글 2022 쪽 그림).
    let align=box_align(c);
    let dx=ttf_advance.map_or(0.0,|t|(source_advance-scale*t)*align);
    Some(Placement {family,character,advance,dx,dy,scale,box_em:ttf_advance.map(|t|scale*t),align})
}
pub(crate) fn select_glyph(key:&str,c:char,bold:bool,italic:bool)->Option<GlyphSelection> {
    let p=placement(key,c,bold,italic)?;
    let metric_face=super::local_font_width::find_local_face(p.family).or_else(||find_face(key))?;
    Some(GlyphSelection {paint_family:p.family,metric_face,advance_em:p.advance,requested_family:false})
}

/// [hwpx-cowork] 2026-12-17 사용자 지시: 한컴 HFT 글꼴은 한/글 밖에는 없는 것이 정상이다. 투영한 TTF(HCI Poppy →
/// 'Palatino Linotype', 휴먼명조 → '휴먼명조' 등)가 그리는 기기에 없으면 '없는 글꼴'이 아니라 같은 계열 Noto(명조 →
/// Noto Serif KR, 고딕 → Noto Sans KR)로 그린다. 선언된 대체 글꼴(쉼표 목록)로 붙이므로 체인은
/// `투영 TTF → 그 설치 별칭 → Noto → 한컴 글리프 대체 → generic` 이 되고 SVG·Canvas·Native 가 같은 차례를 쓴다.
/// 자리·폭은 이 투영 전에 HFT 실측으로 정해졌고(`layout_positions`) paint 만 바뀐다. 고정폭 계열은 그대로 둔다.
pub(crate) fn hft_paint_family(family:&str)->String {
    let generic=super::font_fallback::generic_fallback(family);
    let noto=if generic.ends_with(",serif") {"Noto Serif KR"} else if generic.ends_with(",sans-serif") {"Noto Sans KR"} else {return family.to_string()};
    if family.trim()==noto {family.to_string()} else {format!("{family},{noto}")}
}

/// [hwpx-cowork] Project after source layout positions are final. Keep source
/// text and char offsets, use display_text for semantic glyph substitutions,
/// and map TTF ink height/baseline without changing model size or line layout.
pub(crate) fn project_tree(tree:&mut super::render_tree::PageRenderTree) {
    use super::render_tree::{RenderNode,RenderNodeType};
    fn visit(node:&mut RenderNode,frame:&mut super::render_tree::PageLayoutContext) {
        let mut children=Vec::new();
        for mut child in std::mem::take(&mut node.children) {
            visit(&mut child,frame);
            let RenderNodeType::TextRun(run)=&child.node_type else {children.push(child);continue;};
            let Some(key)=run.style.metric_font_family.as_deref().filter(|s|is_native(s)) else {children.push(child);continue;};
            let display=run.display_or_text();
            // Expanded old-Hangul/overlap shaping is one logical cluster. Its
            // existing positions remain intact and it uses its mapped TTF.
            if run.char_overlap.is_some() || run.text.chars().count()!=display.chars().count() {
                let positions=run.replay_positions_for(display).into_owned();
                let mut owned=child.clone();
                if let RenderNodeType::TextRun(r)=&mut owned.node_type {
                    r.layout_positions=Some(positions);r.style.metric_font_family=None;r.style.font_metric_trusted=true;r.style.kerning=false;
                }
                children.push(owned);continue;
            }
            let source:Vec<char>=run.text.chars().collect();
            let positions=run.replay_positions_for(display).into_owned();
            let clusters=super::layout::split_into_clusters(display);
            // [hwpx-cowork] 2026-11-10 G1: 글자 없는 run(빈 줄·빈 칸 문단의 캐럿·문단 끝 표시 앵커)은
            // 투영할 글리프가 없다. 아래 조각 루프는 조각마다 run 을 새로 만들므로 조각이 0개면
            // run 자체가 트리에서 사라져, HFT 글꼴 빈 문단에서 커서(`cursor_rect_in_cell_via_page_tree`)·
            // 문단 끝 표시가 그 줄을 못 찾았다(거대 칸 표본 cell2 cp0 — 프로브 경로는 투영 전 트리라 찾음).
            // 원본 조판이 놓은 그대로 둔다.
            if clusters.is_empty() {children.push(child);continue;}
            // [hwpx-cowork] 2026-11-10 실문서A 목차 점선 겹침: 이 투영은 run 을 글자 조각으로 나누는데
            // 조각마다 run 의 탭 리더를 그대로 복제해, 각 조각 원점에서 같은 리더가 어긋나게 여러 번
            // 그려졌다(한양견고딕 목차 줄 점 288·180개가 한 줄에 겹침, 오른쪽 여백 밖까지). 리더는 그것을
            // 소유한 탭 글자의 조각에만 둔다 — TAC 조각 분할의 «탭을 소유한 조각에서 다시 계산» 과 같은 규칙.
            // 소유 조각 = 리더 시작 이하에서 시작하는 마지막 탭 조각(리더 시작 = 탭 시작 + 앞 여백).
            let leader_owner:Vec<Option<usize>>=run.style.tab_leaders.iter().map(|l|clusters.iter()
                .filter(|(i,c)|source.get(*i..i+c.chars().count()).is_some_and(|s|s.contains(&'\t'))
                    &&positions[*i]<=l.start_x+1e-6)
                .map(|(i,_)|*i).last()).collect();
            for (i,cluster) in &clusters {
                let count=cluster.chars().count();let end=i+count;
                let choice=if count==1 {placement(key,cluster.chars().next().unwrap(),run.style.bold,run.style.italic)}else{None};
                let mut projected=child.clone();
                projected.bbox.x+=positions[*i];projected.bbox.width=positions[end]-positions[*i];
                // [hwpx-cowork] 2022 PDF: 10pt -> Tf83 * .12pt = 9.96pt;
                // 12pt -> Tf100, Tz97 leaves vertical size unchanged. Quantize
                // source size to the observed 1/600-inch device frame once.
                let nominal=if run.style.font_size>0.0 {run.style.font_size}else{12.0};
                let source_size=(nominal/0.16).round()*0.16;
                let draw_size=run.style.script_draw_metrics(source_size,0.0).0;
                if let Some(ref p)=choice {projected.bbox.x+=p.dx*draw_size*run.style.ratio;}
                // Node IDs remain deterministic and unique within the page.
                projected.id=frame.next_id();
                if *i>0 {projected.children.clear();}
                if let RenderNodeType::TextRun(r)=&mut projected.node_type {
                    r.text=source[*i..end].iter().collect();r.display_text=Some(choice.as_ref().map_or_else(||cluster.clone(),|p|p.character.to_string()));
                    r.char_start=run.char_start.map(|s|s+i);r.is_para_end=run.is_para_end&&end==source.len();
                    r.is_line_break_end=run.is_line_break_end&&end==source.len();
                    r.layout_positions=Some(positions[*i..=end].iter().map(|x|x-positions[*i]).collect());
                    r.style.metric_font_family=None;r.style.font_metric_trusted=true;r.style.kerning=false;
                    // 리더는 소유 조각에만, 조각 원점 기준 좌표로(조각 x 이동량만큼 빼서 절대 위치 보존).
                    let shift=projected.bbox.x-child.bbox.x;
                    r.style.tab_leaders=run.style.tab_leaders.iter().zip(&leader_owner)
                        .filter(|(_,owner)|**owner==Some(*i))
                        .map(|(l,_)|{let mut l=l.clone();l.start_x-=shift;l.end_x-=shift;l}).collect();
                    r.style.tab_leader_glyph=if r.style.tab_leaders.iter().any(|l|l.fill_type==3)
                        {leader_glyph(run,key,draw_size,source_size)}else{None};
                    r.style.ascii_punct_latin=None;r.style.hft_fullwidth_dot=false;r.style.hft_hangul_face=false;
                    if let Some(p)=choice {
                        r.style.font_family=hft_paint_family(p.family);r.baseline+=p.dy*draw_size;
                        // One uniform font-level scale; width follows the same
                        // scale (no per-glyph x/y compensation or ink retarget).
                        r.style.paint_font_geometry=Some((source_size*p.scale,run.style.ratio));
                        r.style.paint_ink_bounds=None;
                        r.style.paint_box_width=p.box_em.map(|b|(b*draw_size,p.align));
                    }
                }
                children.push(projected);
            }
        }
        node.children=children;
    }
    visit(&mut tree.root,&mut tree.frame);
}

/// [hwpx-cowork] 2026-11-10 점선 리더의 점 = 같은 run 의 `·`(U+00B7) 글자 대체 결정.
/// `·` 는 영문 슬롯 글자다(`style_resolver`·`stored_lines_runs` — 한/글 PDF 대조). 영문 슬롯 HFT 의
/// 대체 사슬(예: 한양견고딕 ENGGT 에 없음 → 한양중고딕 ENJGT)과 대응 TTF·전진·칸 가운데 맞춤·글꼴 단위
/// 배율/기준선을 본문 글자와 똑같이 쓴다. 근거: 실문서A 목차 한/글 2022 PDF 의 점 Type3 글리프 =
/// ENJGT U+00B7(전진 381, 잉크 149~233 × 310~392 /1000). 영문 슬롯 HFT 를 모르면 None(종전 원 근사).
fn leader_glyph(run:&super::render_tree::TextRunNode,key:&str,draw_size:f64,source_size:f64)->Option<super::LeaderGlyph> {
    let (latin,ratio)=match run.style.ascii_punct_latin.as_deref() {
        Some(l)=>(l.metric_font_family.as_deref().filter(|k|is_native(k))?,if l.ratio>0.0 {l.ratio}else{run.style.ratio}),
        None=>(Some(key).filter(|k|program(k).is_some_and(|p|p.lang==1))?,run.style.ratio),
    };
    let p=placement(latin,'\u{00B7}',run.style.bold,run.style.italic)?;
    Some(super::LeaderGlyph {family:p.family,character:p.character,cell:p.advance*draw_size*ratio,
        dx:p.dx*draw_size*ratio,dy:p.dy*draw_size,paint_size:source_size*p.scale})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hft_projection_paints_with_same_class_noto_when_the_ttf_is_missing() {
        assert_eq!(hft_paint_family("Palatino Linotype"),"Palatino Linotype,Noto Serif KR");
        assert_eq!(hft_paint_family("휴먼명조"),"휴먼명조,Noto Serif KR");
        assert_eq!(hft_paint_family("HY중고딕"),"HY중고딕,Noto Sans KR");
        assert_eq!(hft_paint_family("굴림체"),"굴림체");
        let chain=super::super::render_font_family_chain("Palatino Linotype,Noto Serif KR");
        assert!(chain.starts_with("'Palatino Linotype','Noto Serif KR',"),"{chain}");
        let canvas=super::super::canvas_font_family_chain("Palatino Linotype,Noto Serif KR");
        assert!(canvas.starts_with("\"Palatino Linotype\", \"Noto Serif KR\","),"{canvas}");
    }
    #[test]
    fn mapped_ttf_preserves_hft_advance_and_uses_middle_dot() {
        let key=metric_key_for_slot("한양중고딕",5).unwrap();
        let p=placement(key,'\u{2024}',false,false).unwrap();
        assert_eq!(p.character,'\u{00b7}');assert_eq!(p.advance,1.0);
        assert!(!p.family.contains("Cowork HFT"));
        let bold=placement(key,'\u{2024}',true,false).unwrap();assert!((bold.advance-1.05).abs()<1e-9);
        assert!(!uses_extracted_policy("HY중고딕"));
    }
    #[test]
    fn missing_symbol_keeps_source_fallback_spacing_without_an_outline_font() {
        for name in ["한양중고딕","한양신명조"] {
            let key=metric_key_for_slot(name,5).unwrap();
            for c in ['\u{2022}','\u{25cb}','\u{25a1}','\u{203b}','\u{2192}'] {
                let selected=placement(key,c,false,false).unwrap();
                assert_eq!(selected.advance,1.0,"{name} {c}");
                assert!(!selected.family.contains("HFT"));
            }
        }
    }
    // [hwpx-cowork] 2026-12-22 한/글 2022 실측(artifacts/fontspace-bold-20261222): 굵게 덧폭은 설계 단위 정수, 공백 없는 HFT 의 굵은 글꼴 공백은 덧폭만.
    #[test]
    fn bold_font_space_of_an_hft_without_a_space_keeps_only_the_bold_advance() {
        let hu=|em:Option<f64>,size:i64| crate::renderer::local_font_width::hancom_advance_hu(em,size,100,0);
        for name in ["한양신명조","한양중고딕","한양견명조","한양견고딕"] {
            let key=metric_key_for_slot(name,1).unwrap();
            for italic in [false,true] {
                assert!(missing_space_em(key,false,italic).is_none(),"{name} 보통은 반각");
                let em=missing_space_em(key,true,italic);
                assert_eq!([500,700,900,1000,1200].map(|z|hu(em,z)),[24,36,44,52,60],"{name}");
            }
        }
        // 공백을 가진 HFT 는 그 폭 + 덧폭(명조 0.5 → 0.55em).
        assert!(missing_space_em(metric_key_for_slot("명조",1).unwrap(),true,false).is_none());
        let adv=|name:&str,c:char,bold:bool| hu(placement(metric_key_for_slot(name,1).unwrap(),c,bold,false).map(|p|p.advance),1000);
        assert_eq!((adv("명조",' ',false),adv("명조",' ',true)),(500,552));
        // em 12 의 덧폭은 1/12, em 1024 는 51/1024.
        assert_eq!((adv("HY둥근고딕",' ',true),adv("HY둥근고딕",'P',true)),(416,752));
        assert_eq!(adv("양재 소슬",'P',true),544);
        // 다른 프로그램에서 빌린 글자는 그 단위로 덧폭을 더한 뒤 바꾼다.
        let dot=|z:i64| hu(placement(metric_key_for_slot("HCI Poppy",1).unwrap(),'·',true,false).map(|p|p.advance),z);
        assert_eq!([900,1000,1200,1300,1500,2000].map(dot),[392,432,520,564,652,868]);
    }
    // [hwpx-cowork] 2026-12-11 한/글 2022 실측(11pt = 1100HU): 이 HFT 들도 폭 자료로 잰다.
    #[test]
    fn undecoded_hft_programs_use_their_width_tables() {
        let hu=|name:&str,lang:usize,c:char| (placement(metric_key_for_slot(name,lang).unwrap(),c,false,false).unwrap().advance*1100.0/4.0).round()*4.0;
        // 중간한: 가 796·각 796·힣 784.
        assert_eq!([hu("중간한",0,'가'),hu("중간한",0,'각'),hu("중간한",0,'힣')],[796.0,796.0,784.0]);
        // 중간공한(KHANM): 가 816·힣 832.
        assert_eq!([hu("중간공한",0,'가'),hu("중간공한",0,'힣')],[816.0,832.0]);
        // 시스템: 한글 968.
        assert_eq!(hu("시스템",0,'가'),968.0);
    }
    #[test]
    fn source_upward_arrow_does_not_become_a_downward_ttf_arrow() {
        let key=metric_key_for_slot("한양중고딕",5).unwrap();
        let p=placement(key,'\u{21df}',false,false).unwrap();
        assert_eq!(p.character,'\u{21de}');assert_eq!(p.advance,1.0);
    }
    #[test]
    fn one_font_uses_one_scale_and_baseline_for_every_glyph() {
        // [hwpx-cowork] 2026-11-07 user report: per-glyph ink fitting gave each
        // character of one font a different size/position (HGGGT y-scale .857-.977).
        let key=metric_key_for_slot("한양견고딕",0).unwrap();
        let first=placement(key,'가',false,false).unwrap();
        for c in ['제','한','글','뵐','힝'] {
            let p=placement(key,c,false,false).unwrap();
            assert_eq!((p.scale,p.dy),(first.scale,first.dy),"{c}");
        }
        // Body size still follows HFT: HGGGT '제' Type3 height .880em vs
        // H2GTRE 960/1024em, so the font-level scale is about .94.
        assert!(first.scale>0.9&&first.scale<0.97,"{}",first.scale);
        // Composite Korean was absent from the old decoder, not the font.
        let smj=metric_key_for_slot("한양신명조",0).unwrap();
        assert!(placement(smj,'제',false,false).is_some());
    }
    #[test]
    fn hft_paint_geometry_preserves_model_size_and_generic_ttf_policy() {
        let mut style=super::super::TextStyle{font_size:40.0/3.0,ratio:0.97,..Default::default()};
        let ordinary=style.glyph_draw_params(style.font_size);
        // [hwpx-cowork] Independent TTF 100/97% PDF keeps Tf/vertical CTM.
        assert_eq!(ordinary,(style.font_size,0.97));
        let original_size=style.font_size;
        style.paint_font_geometry=Some((12.0,1.05));
        assert_eq!(style.glyph_draw_params(style.font_size),(12.0,1.05));
        assert_eq!(style.font_size,original_size);
        assert!((style.glyph_draw_params(style.font_size*0.7).0-8.4).abs()<1e-9);
    }
    #[test]
    fn charshape_italic_shares_normal_body_size_and_middle_dot_is_centred() {
        // [hwpx-cowork] Four-family 2022 Type3 control keeps the normal glyph
        // with Tm shear .333, so the synthesized italic shares its body size.
        let key=metric_key_for_slot("한양중고딕",1).unwrap();
        let (n,i)=(placement(key,'A',false,false).unwrap(),placement(key,'A',false,true).unwrap());
        assert_eq!((n.scale,n.dy),(i.scale,i.dy));
        let dot=placement(metric_key_for_slot("한양중고딕",5).unwrap(),'\u{2024}',false,false).unwrap();
        let ttf=data().programs.iter().find(|p|p.key==metric_key_for_slot("한양중고딕",5).unwrap()).unwrap().ttf.as_str();
        let t=super::super::hancom_fontdb::select_glyph(ttf,'\u{00b7}',false,false,5).unwrap().advance_em;
        assert!((dot.dx-(1.0-dot.scale*t)/2.0).abs()<1e-9);
        assert!(dot.dx>=-1e-9,"middle dot stays inside the 1em HFT cell");
        // [hwpx-cowork] 2026-12-10: Canvas 가 다른 글꼴로 그릴 때 다시 가운데에 두도록 가운데에 둔 TTF 상자 폭을 함께 준다.
        assert_eq!(dot.box_em,Some(dot.scale*t));
        assert!((dot.advance-2.0*dot.dx-dot.box_em.unwrap()).abs()<1e-9,"box is centred in the HFT advance");
    }
}
