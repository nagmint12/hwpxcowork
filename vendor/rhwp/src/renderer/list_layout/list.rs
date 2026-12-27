//! [hwpx-cowork] 2026-12-23 칸 목록 조각 하나를 채우는 고리.
//!
//! 줄을 하나씩 지어 받고, 그 줄에 앵커가 있는 개체를 놓고, 한도를 넘으면 외톨이·문단 보호·다음 문단과 함께 규칙으로
//! 되감아 다음 조각의 시작을 낸다. 줄 짓기와 안쪽 표는 `ListEnv` 가 한다. 한/글이 지은 줄 높이만 넣고
//! 줄 y·사용 높이·안쪽 표를 모두 새로 짜 한/글과 견주었다. 경계마다의 규칙은 `tests/fake.rs`.
use super::stored::same_spans;
use super::types::*;

enum End {
    ListEnd,
    Cut(LineStart),
    Nothing,
}
enum ParaEnd {
    Done,
    Stop(End),
}
enum Settled {
    Keep,
    Rebuild,
    PushNext,
}
enum Taken {
    Next(LineStart),
    ParaEnd,
    Stop(End),
}
/// 한 줄을 정하는 되풀이의 자리(바퀴, 차수, 다시 짓기 전 줄 끝).
#[derive(Clone, Copy)]
struct Settle {
    outer: u8,
    order: u8,
    old_end: u32,
}
const FRESH: Settle = Settle {
    outer: 0,
    order: 0,
    old_end: u32::MAX,
};

struct Fill<'a> {
    env: &'a dyn ListEnv,
    host: ListHost,
    compat: Compat,
    piece: u16,
    first: LineStart,
    /// 단 묶음 기준 y, 흐름 y, 사용 높이, 밀림, 앵커째 넘김.
    base: Hu,
    flow: Hu,
    used: Hu,
    push: Push,
    hold: bool,
    lines: Vec<Line>,
    objects: Vec<ObjectRec>,
    next: Vec<Queued>,
    tried: Vec<(ObjKey, u16)>,
    need: Need,
}

/// 목록 조각 하나. 한도가 없으면 끝까지. 상태를 바꾸지 않는다.
pub(crate) fn layout_list(
    env: &dyn ListEnv,
    host: ListHost,
    carry: Option<&ListCarry>,
) -> Result<ListOut, Halt> {
    let (piece, start) = carry.map_or(
        (
            0,
            Some(LineStart {
                stored: true,
                ..Default::default()
            }),
        ),
        |c| (c.piece, c.start),
    );
    let mut f = Fill {
        env,
        host,
        compat: env.compat(),
        piece,
        first: start.unwrap_or_default(),
        base: 0,
        flow: 0,
        used: 0,
        push: Push::None,
        hold: false,
        lines: Vec::new(),
        objects: Vec::new(),
        next: Vec::new(),
        tried: carry.map_or_else(Vec::new, |c| c.tried.clone()),
        need: carry.is_none().then_some(0),
    };
    let end = f.fill_column(start, carry.map_or(&[][..], |c| &c.queue))?;
    let out = f.close(end);
    if let (Some(c), ListOut::More(_, next)) = (carry, &out) {
        let same = |a: &[Queued], b: &[Queued]| {
            a.len() == b.len()
                && a.iter()
                    .zip(b)
                    .all(|(a, b)| (a.key, a.piece) == (b.key, b.piece))
        };
        // 시작 자리가 그대로여도 앵커의 개체를 놓아 봤으면 나아간 것이다 — 다음 조각은 그 개체를 다시 놓지 않고 앵커 줄부터 놓는다.
        let tried = next.tried.iter().any(|(key, _)| !c.tried.iter().any(|(old, _)| old == key));
        if c.start.map(|s| (s.para, s.utf16)) == next.start.map(|s| (s.para, s.utf16))
            && same(&c.queue, &next.queue)
            && !tried
        {
            return Err(Halt::LIST_STALLED);
        }
    }
    Ok(out)
}

impl Fill<'_> {
    /// 단 하나를 채운다. 이어받은 개체를 첫 줄보다 먼저 놓는다(늘 강제).
    fn fill_column(&mut self, start: Option<LineStart>, queue: &[Queued]) -> Result<End, Halt> {
        for q in queue {
            let facts = self.env.facts(q.key.para);
            let Some(obj) = facts.objects.iter().find(|o| o.key == q.key) else {
                continue;
            };
            self.place(obj, q.piece, q.table.as_ref(), true)?;
        }
        let Some(mut at) = start else {
            return Ok(End::ListEnd);
        };
        loop {
            if let ParaEnd::Stop(end) = self.fill_paragraph(at)? {
                return Ok(end);
            }
            at = LineStart {
                para: at.para + 1,
                stored: true,
                ..Default::default()
            };
            if at.para >= self.env.paras() {
                return Ok(End::ListEnd);
            }
            if let Some(gap) = self.env.facts(at.para).new_band {
                if !self.open_band(gap, at) {
                    return Ok(End::Cut(at));
                }
            }
        }
    }

    /// 단 정의가 다시 나온 문단에서 단 묶음을 닫고 같은 조각에 새 묶음을 연다. 새 묶음의 기준 y = 앞 묶음의 아래끝 + 간격이고
    /// 흐름 y·밀림·'단 첫 자리'를 새로 센다. 한도가 있으면 넘길 개체가 없고 기준 y 가 한도 안일 때만이다. 아니면 이 문단부터 다음 조각.
    fn open_band(&mut self, gap: Hu, at: LineStart) -> bool {
        self.raise_used();
        let y = self.base + self.used + gap;
        if self.host.limit.is_some() && !(self.next.is_empty() && self.host.accepts(y)) {
            self.need = None;
            return false;
        }
        (self.base, self.flow, self.used) = (y, 0, 0);
        (self.push, self.hold, self.first) = (Push::None, false, at);
        true
    }

    fn fill_paragraph(&mut self, mut at: LineStart) -> Result<ParaEnd, Halt> {
        let facts = self.env.facts(at.para);
        let (mut settle, mut untouched) = (FRESH, false);
        loop {
            // 살아 있는 저장 줄. 하나라도 틀리면 그 줄부터 뒤 저장 줄은 버린다.
            if let Some(stored) = facts.stored.get(at.line as usize).filter(|_| at.stored) {
                let mut line = stored.clone();
                match self.settle_line(&facts, &mut line, &mut settle)? {
                    Settled::Rebuild => {
                        (at.stored, untouched) = (false, true);
                        continue;
                    }
                    Settled::PushNext => return Ok(ParaEnd::Stop(End::Cut(at))),
                    Settled::Keep => settle = FRESH,
                }
                match self.take_line(&facts, line, at)? {
                    Taken::Next(next) => at = next,
                    Taken::ParaEnd => return Ok(ParaEnd::Done),
                    Taken::Stop(end) => return Ok(ParaEnd::Stop(end)),
                }
                continue;
            }
            at.stored = false;
            let (y, blockers, env) = (self.line_top(&facts, at.line), self.blockers(), self.env);
            let mut stop: Option<Result<ParaEnd, Halt>> = None;
            let end = env.build(at, y, &blockers, &mut |mut line| {
                let before = blockers.len();
                untouched = false;
                self.adopt_top(&facts, &line);
                match self.settle_line(&facts, &mut line, &mut settle) {
                    Err(halt) => {
                        stop = Some(Err(halt));
                        return RowStep::Stop;
                    }
                    Ok(Settled::PushNext) => {
                        stop = Some(Ok(ParaEnd::Stop(End::Cut(at))));
                        return RowStep::Stop;
                    }
                    Ok(Settled::Rebuild) => return RowStep::Redo,
                    Ok(Settled::Keep) => settle = FRESH,
                }
                match self.take_line(&facts, line, at) {
                    Err(halt) => stop = Some(Err(halt)),
                    Ok(Taken::Stop(end)) => stop = Some(Ok(ParaEnd::Stop(end))),
                    Ok(Taken::ParaEnd) => stop = Some(Ok(ParaEnd::Done)),
                    // 이 줄이 새 개체를 놓았으면 줄 층이 쥔 막는 개체 목록이 낡았다 — 다음 줄부터 다시 연다.
                    Ok(Taken::Next(next)) => {
                        at = next;
                        return if self.blockers().len() != before {
                            RowStep::Redo
                        } else {
                            RowStep::Next {
                                y: self.base + self.flow,
                            }
                        };
                    }
                }
                RowStep::Stop
            })?;
            if let Some(result) = stop {
                return result;
            }
            match end {
                BuildEnd::Redo => {}
                // 되감지 않고 그 줄에서 자른다(상태 2 면 줄 첫 자리를 다음 시작으로 적고 곧바로 마감한다).
                // 이 줄을 아직 하나도 짓지 않았으면 저장 줄이 그대로 살아 있다.
                BuildEnd::Pushed => {
                    at.stored = untouched;
                    return Ok(ParaEnd::Stop(End::Cut(at)));
                }
                BuildEnd::Finished | BuildEnd::Stopped => return Err(Halt::BUILD_END),
            }
        }
    }

    /// 앞 간격은 문단의 0번째 줄에만(칸 첫 문단도).
    fn line_top(&self, facts: &ParaFacts, line: u32) -> Hu {
        let y = self.base + self.flow;
        let y = if facts.y_grid > 0 {
            (y + facts.y_grid - 1).div_euclid(facts.y_grid) * facts.y_grid
        } else {
            y
        };
        y + if line == 0 { facts.before } else { 0 }
    }

    /// 줄 층이 개체를 피해 내려 지은 자리를 흐름 y 로 받는다. 한/글은 깎을 때마다 정한 줄 위끝에서 앞 간격을 뺀 값을 흐름 y 에
    /// 적으므로, 뒤이은 견줌은 내려간 자리에서 다시 깎는다. 옛 흐름 y 에서 깎으면 넓은 줄이 개체 위에 겹쳐 놓인다.
    fn adopt_top(&mut self, facts: &ParaFacts, line: &Line) {
        self.flow = line.y - self.base - if line.line == 0 { facts.before } else { 0 };
    }

    /// 차수 0·1 놓기 → 다시 깎기 → 달라졌으면 다시 짓기, 최대 두 바퀴.
    fn settle_line(
        &mut self,
        facts: &ParaFacts,
        line: &mut Line,
        s: &mut Settle,
    ) -> Result<Settled, Halt> {
        // 다시 지은 줄이 돌아왔다.
        if s.old_end != u32::MAX {
            if line.end < s.old_end || s.order == 1 {
                *s = Settle {
                    outer: s.outer + 1,
                    order: 0,
                    old_end: u32::MAX,
                };
            } else {
                s.order = 1;
                s.old_end = u32::MAX;
            }
        }
        loop {
            if s.outer < 2 {
                self.place_anchored(facts, line, s.order)?;
            }
            let c = self.env.carve(
                line.para,
                line.line,
                self.line_top(facts, line.line),
                line.box_h,
                &self.blockers(),
            )?;
            if let Some(push) = c.push {
                self.push = push;
            }
            if self.push == Push::Next {
                return Ok(Settled::PushNext);
            }
            // 저장된 y 는 읽지 않고 늘 덮는다.
            line.y = c.y;
            self.adopt_top(facts, line);
            let same = same_spans(&c.spans, &line.spans);
            if !same && s.outer < 2 {
                s.old_end = line.end;
                return Ok(Settled::Rebuild);
            }
            if s.order != 0 || s.outer >= 2 {
                return Ok(Settled::Keep);
            }
            s.order = 1;
        }
    }

    /// 수용 → 차수 2 → 흐름 전진.
    fn take_line(
        &mut self,
        facts: &ParaFacts,
        mut line: Line,
        at: LineStart,
    ) -> Result<Taken, Halt> {
        line.first_seg = at.seg;
        let before = if line.line == 0 { facts.before } else { 0 };
        let top = self.base + self.flow;
        let end = top + before + line.body;
        if self.hold || !self.host.accepts(end) {
            let clear = top == 0 && self.push == Push::None;
            if clear && self.host.may_reject {
                return Ok(Taken::Stop(End::Nothing));
            }
            if !clear {
                return Ok(Taken::Stop(End::Cut(self.rewind(&line, at))));
            }
        }
        self.need = self.need.map(|n| n.max(end));
        self.place_anchored(facts, &line, 2)?;
        self.flow += before + line.body;
        let tail = line.pitch - line.body + if line.last { facts.after } else { 0 };
        self.used = self.flow + if self.compat.keep_tail { tail } else { 0 };
        self.flow += tail;
        let (last, next) = (
            line.last,
            LineStart {
                line: at.line + 1,
                utf16: line.end,
                seg: at.seg + line.spans.len() as u32,
                ..at
            },
        );
        self.lines.push(line);
        Ok(if last {
            Taken::ParaEnd
        } else {
            Taken::Next(next)
        })
    }

    // ── 개체 놓기 ──
    /// 이 줄 범위에 앵커가 있는 개체 가운데 차수가 맞는 것. 차수 1 은 처음 한 번만.
    fn place_anchored(&mut self, facts: &ParaFacts, line: &Line, order: u8) -> Result<(), Halt> {
        for obj in facts.objects.iter().filter(|o| {
            (line.utf16..line.end).contains(&o.utf16) || (line.last && o.utf16 >= line.end)
        }) {
            if (if obj.inline { 2 } else { 1 }) != order {
                continue;
            }
            if obj.inline {
                let y = line.y + line.top_extra + line.baseline - obj.ascent;
                self.objects.push(ObjectRec {
                    key: obj.key,
                    piece: 0,
                    inline: true,
                    wrap: obj.wrap,
                    more: false,
                    x: 0,
                    y,
                    w: obj.size.0,
                    h: obj.size.1,
                    table: self.env.inline_table(obj.key),
                });
            } else if !self.tried.iter().any(|(key, _)| *key == obj.key) {
                self.tried.push((obj.key, self.piece));
                self.place(obj, 0, None, false)?;
            }
        }
        Ok(())
    }

    /// 크기·자리 → 겹침 → 목록에 끼움 또는 다음 조각 대기열.
    fn place(
        &mut self,
        obj: &ObjFacts,
        piece: u32,
        carry: Option<&TableCarry>,
        resume: bool,
    ) -> Result<(), Halt> {
        let (mut w, mut h) = obj.size;
        let (mut table, mut next) = (None, None);
        if obj.is_table {
            let (budget, used) = self.table_budget(obj, piece, resume);
            match self.env.table(obj.key, carry, budget, resume)? {
                TableOut::NoFit => {
                    if self.compat.push_anchor {
                        self.push = Push::Next;
                    }
                    self.defer(obj, piece, carry);
                    return Ok(());
                }
                TableOut::Placed {
                    w: tw,
                    h: th,
                    table: t,
                    next: n,
                    need,
                } => {
                    (w, h, table, next) = (tw, th, Some(t), n);
                    if obj.can_split {
                        self.need = match (self.need, need) {
                            (Some(a), Some(b)) => Some(a.max(b + 1 + used)),
                            _ => None,
                        };
                    }
                }
            }
        }
        let mut y = self.base + self.flow;
        if !resume && piece == 0 {
            y = match obj.v_frame {
                None => y + obj.v_off,
                Some(HAlign::Left) => obj.v_off,
                Some(HAlign::Center) => obj.v_off - h / 2,
                Some(HAlign::Right) => -obj.v_off - h,
            };
            if !self.fits(y, h) {
                if obj.hold_anchor && obj.wrap == Wrap::TopBottom {
                    self.hold = true;
                }
                if self.compat.push_anchor {
                    self.push = Push::Next;
                }
                self.defer(obj, piece, carry);
                return Ok(());
            }
        } else if resume
            && piece == 0
            && obj.hold_anchor
            && obj.wrap == Wrap::TopBottom
            && self
                .tried
                .iter()
                .any(|(key, k)| *key == obj.key && *k < self.piece)
        {
            // 앞 조각에서 표만 못 놓은 '개체와 앵커 함께'는 제 오프셋을 지킨다(한/글 q18).
            y += obj.v_off;
        }
        let x = match obj.h_align {
            HAlign::Left => obj.h_from + obj.h_off,
            // 두 끝을 더해 나눈다(왼 끝이 홀수면 남는 폭의 절반과 1HU 다르다).
            HAlign::Center => (obj.h_from - w + obj.h_to) / 2 + obj.h_off,
            HAlign::Right => obj.h_to - obj.h_off - w,
        };
        if piece == 0 && matches!(obj.wrap, Wrap::Square | Wrap::TopBottom) {
            while let Some(b) = self
                .objects
                .iter()
                .find(|b| self.collides(b, obj, x, y, w, h))
            {
                y = (b.y + b.h).max(b.y + 4);
                if !self.fits(y, h) {
                    self.defer(obj, piece, carry);
                    return Ok(());
                }
            }
        }
        if !resume {
            self.need = self.need.map(|n| n.max(y + h - 1));
        }
        self.objects.push(ObjectRec {
            key: obj.key,
            piece,
            inline: false,
            wrap: obj.wrap,
            more: next.is_some(),
            x,
            y,
            w,
            h,
            table,
        });
        if next.is_some() {
            self.next.push(Queued {
                key: obj.key,
                piece: piece + 1,
                table: next,
            });
        }
        Ok(())
    }
    /// 개체 들어감. 줄보다 1HU 더 들어간다. 나눌 수 없는 표·그림도 같은 검사다.
    fn fits(&self, y: Hu, h: Hu) -> bool {
        self.host.object_limit().is_none() || self.host.accepts(y + h - 1)
    }
    fn collides(&self, b: &ObjectRec, obj: &ObjFacts, x: Hu, y: Hu, w: Hu, h: Hu) -> bool {
        if b.inline || b.key >= obj.key || matches!(b.wrap, Wrap::Behind | Wrap::Front) {
            return false;
        }
        let other = self
            .env
            .facts(b.key.para)
            .objects
            .iter()
            .any(|o| o.key == b.key && o.allow_overlap);
        let free = if self.compat.both_overlap {
            other && obj.allow_overlap
        } else {
            other || obj.allow_overlap
        };
        !free && b.x < x + w && x < b.x + b.w && b.y < y + h && y < b.y + b.h
    }
    fn defer(&mut self, obj: &ObjFacts, piece: u32, carry: Option<&TableCarry>) {
        self.need = None;
        self.next.push(Queued {
            key: obj.key,
            piece,
            table: carry.cloned(),
        });
    }

    /// 안쪽 표에 주는 A 와 거기서 뺀 흐름 몫. 바깥 여백·캡션은 `ListEnv::table`이 뺀다.
    fn table_budget(&self, obj: &ObjFacts, piece: u32, resume: bool) -> (Option<Hu>, Hu) {
        let resumed = if self.compat.budget_by_piece {
            piece != 0
        } else {
            resume
        };
        let used = if !resumed {
            obj.v_off + self.flow + self.base
        } else if self.base > 0 {
            self.flow + self.base
        } else {
            0
        };
        (
            self.host
                .object_limit()
                .filter(|_| obj.can_split)
                .map(|l| (l - 1 - used).max(0)),
            used,
        )
    }
    fn blockers(&self) -> Vec<Blocker> {
        self.objects
            .iter()
            .filter(|o| !o.inline && matches!(o.wrap, Wrap::Square | Wrap::TopBottom))
            .map(|o| Blocker {
                key: o.key,
                x: o.x,
                y: o.y,
                w: o.w,
                h: o.h,
                wrap: o.wrap,
                more: o.more,
            })
            .collect()
    }

    // ── 되감기 ──
    /// 넘친 줄에서 다시 시작할 자리를 고르고 그 뒤를 거둔다.
    fn rewind(&mut self, fail: &Line, at: LineStart) -> LineStart {
        self.need = None;
        let (para0, line0) = (self.first.para, self.first.line);
        // 단 첫 자리면 거두지 않는다(이어 놓은 표를 지키는 조건).
        if (fail.para, fail.line) != (para0, line0) {
            let keep_tables = self.compat.free_table_anchor;
            self.withdraw(|key, o| {
                key.para == fail.para
                    && (fail.utf16..fail.end).contains(&o.utf16)
                    && !(keep_tables && o.is_table)
            });
        }
        let facts = self.env.facts(fail.para);
        let (mut para, mut line) = (fail.para, fail.line);
        // 문단의 줄 수: 이 줄까지 + 뒤가 남았으면 하나. 외톨이 규칙이 묻는 것은 '셋째 줄부터이면서 넷 이상인가'와 '끝 줄인가'뿐이라
        // 저장 줄이 뒤에 몇 개 더 있는지는 답을 바꾸지 않고, 둘째 줄이면 늘 넷보다 작다.
        let count = fail.line + 1 + u32::from(!fail.last);
        if para != para0 && facts.keep_lines {
            line = 0;
        }
        let mut chain = para != para0;
        if facts.widow && line != 0 {
            if count >= 4 {
                if count <= line + 1 && (para != para0 || line0 < line - 1) {
                    line -= 1;
                }
            } else if para != para0 {
                line = 0;
            } else {
                chain = false;
            }
        }
        if chain && line == 0 && self.env.facts(para - 1).keep_next {
            let mut p = para;
            loop {
                p -= 1;
                // 사슬이 단 첫 문단에 닿으면 원래 자리.
                if p == para0 {
                    p = para;
                    break;
                }
                if !self.env.facts(p - 1).keep_next {
                    break;
                }
            }
            para = p;
        }
        if (para, line) == (fail.para, fail.line) {
            at
        } else {
            self.cut_back(para, line)
        }
    }
    /// (문단, 줄) 앞까지 남기고 사용 높이를 마지막 남은 줄에서 다시 잡는다.
    fn cut_back(&mut self, para: u32, line: u32) -> LineStart {
        let keep = self
            .lines
            .iter()
            .position(|l| (l.para, l.line) >= (para, line))
            .unwrap_or(self.lines.len());
        let (from, seg) = self
            .lines
            .get(keep)
            .map_or((0, 0), |l| (l.utf16, l.first_seg));
        let stored = self
            .env
            .facts(para)
            .stored
            .get(line as usize)
            .is_some_and(|s| {
                self.lines
                    .get(keep)
                    .is_some_and(|l| (l.utf16, l.end) == (s.utf16, s.end))
            });
        self.lines.truncate(keep);
        if let Some(l) = self.lines.last() {
            let after = if l.last {
                self.env.facts(l.para).after
            } else {
                0
            };
            self.used = l.y - self.base
                + if self.compat.keep_tail {
                    l.pitch + after
                } else {
                    l.top_extra + l.body
                };
        }
        // 한/글은 개체를 거두기 전에 사용 높이를 올린다 — 이 조각에 놓았다가 문단과 함께 넘어간 자리차지 개체의 자리도 남는다
        // (이 차례는 한/글 실측으로 확인하지 못했다 — 시험지에 이 꼴이 없다).
        self.raise_used();
        self.withdraw(|key, o| key.para > para || (key.para == para && o.utf16 >= from));
        LineStart {
            para,
            line,
            utf16: from,
            seg,
            stored,
        }
    }
    /// 단과 가로로 겹치는 자리차지 개체의 아래끝까지 사용 높이를 올린다.
    fn raise_used(&mut self) {
        let bottom = self
            .objects
            .iter()
            .filter(|o| !o.inline && o.wrap == Wrap::TopBottom)
            .filter(|o| o.x < self.host.width && o.x + o.w > 0)
            .fold(0, |b, o| b.max(o.y + o.h));
        self.used = self.used.max(bottom - self.base);
    }
    /// 목록과 다음 대기열에서 떼고, 이 조각에서 단 '놓아 봄' 표지를 되돌린다.
    fn withdraw(&mut self, hit: impl Fn(ObjKey, &ObjFacts) -> bool) {
        let env = self.env;
        let gone = |key: ObjKey| {
            env.facts(key.para)
                .objects
                .iter()
                .any(|o| o.key == key && hit(key, o))
        };
        self.objects.retain(|o| !gone(o.key));
        self.next.retain(|q| !gone(q.key));
        let k = self.piece;
        self.tried.retain(|(key, at)| *at < k || !gone(*key));
    }

    // ── 마감 ──
    /// 조각을 닫고 반환을 정한다. 개체 아래끝에는 글 뒤·앞도 든다.
    fn close(self, end: End) -> ListOut {
        let start = match end {
            End::Nothing => return ListOut::Nothing,
            End::ListEnd => None,
            End::Cut(at) => Some(at),
        };
        let objects = self
            .objects
            .iter()
            .filter(|o| !o.inline)
            .fold(0, |b, o| b.max(o.y + o.h));
        let done = start.is_none() && self.next.is_empty();
        let (mut paras, mut lines) = (Vec::<ParaRec>::new(), Vec::new());
        for l in &self.lines {
            let from = lines.len() as u32;
            lines.extend(l.spans.iter().map(|s| LineRec {
                utf16: s.utf16,
                y: l.y,
                box_h: l.box_h,
                text_h: l.text_h,
                baseline: l.baseline,
                spacing: l.spacing,
                body: l.body,
                top_extra: l.top_extra,
                x: s.x,
                w: s.w,
                tag: s.tag,
            }));
            match paras.last_mut().filter(|p| p.para == l.para) {
                Some(p) => {
                    p.lines.end = lines.len() as u32;
                    (p.end, p.more) = (l.end, !l.last);
                }
                None => paras.push(ParaRec {
                    para: l.para,
                    first_seg: l.first_seg,
                    end: l.end,
                    more: !l.last,
                    lines: from..lines.len() as u32,
                }),
            }
        }
        let out = ListPiece {
            piece: self.piece,
            paras,
            lines,
            objects: self.objects,
            used: (self.base + self.used).max(objects),
            need: self.need.filter(|_| done),
        };
        if done {
            return ListOut::Done(out);
        }
        // 이미 지나간 앵커의 표지는 다음 조각이 읽을 일이 없다.
        let next = self.next;
        let tried = self
            .tried
            .into_iter()
            .filter(|(key, _)| {
                start.is_some_and(|s| key.para >= s.para) || next.iter().any(|q| q.key == *key)
            })
            .collect();
        ListOut::More(
            out,
            ListCarry {
                piece: self.piece + 1,
                start,
                queue: next,
                tried,
                built: BuiltLines::default(),
            },
        )
    }
}
