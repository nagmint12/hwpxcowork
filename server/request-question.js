import { randomUUID } from 'node:crypto';
import { validEditUsage } from './edit-usage.js';
import { ServiceError } from './service.js';
import { quote, someOf } from '../engine/errors.js';

export const ASK_DESCRIPTION = '문서·지시로 중요한 선택이 불분명하면 요청자에게 질문과 보기 2~4개를 보내고 멈춘다. 직접 입력도 가능하다. 재배정되면 clarifications의 답을 따른다.';

export function askQuestion(request, { question, options }, attempt, askedBy) {
  if (typeof question !== 'string' || !question.trim() || question.trim().length > 500 ||
      !Array.isArray(options) || options.length < 2 || options.length > 4 ||
      options.some(v => typeof v !== 'string' || !v.trim() || v.trim().length > 160)) {
    // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 칸이 어떻게 틀렸는지
    const q = typeof question === 'string' ? question.trim() : null;
    const bad = Array.isArray(options) ? options.findIndex(v => typeof v !== 'string' || !v.trim() || v.trim().length > 160) : -1;
    const why = q == null ? `question 이 글이 아닙니다(받은 꼴: ${question === null ? 'null' : typeof question})` : !q ? 'question 이 비었습니다'
      : q.length > 500 ? `question 이 ${q.length}자입니다` : !Array.isArray(options) ? `options 가 배열이 아닙니다(받은 꼴: ${options === null ? 'null' : typeof options})`
      : options.length < 2 || options.length > 4 ? `options 가 ${options.length}개입니다`
      : typeof options[bad] !== 'string' ? `options[${bad}] 이 글이 아닙니다` : !options[bad].trim() ? `options[${bad}] 이 비었습니다` : `options[${bad}] 이 ${options[bad].trim().length}자입니다(${quote(options[bad])})`;
    throw new ServiceError('INVALID_QUESTION', `질문 한 개(500자 이내)와 보기 2~4개(각 160자 이내)가 필요합니다 — ${why}`);
  }
  const labels = options.map(v => v.trim());
  if (new Set(labels).size !== labels.length) throw new ServiceError('INVALID_QUESTION', `서로 다른 보기를 입력해 주세요 — ${someOf([...new Set(labels.filter((x, i) => labels.indexOf(x) !== i))], 4, x => quote(x))} 이 두 번 이상 있습니다`);
  const last = request.clarifications?.at(-1);
  if (request.status === 'awaiting_answer' && last?.attempt === attempt && last.question === question.trim() &&
      JSON.stringify(last.options) === JSON.stringify(labels)) return last;
  if (request.status !== 'working') throw new ServiceError('REQUEST_CLOSED', '현재 맡아 처리 중인 요청에만 질문할 수 있습니다', 409);
  const item = { id: randomUUID(), attempt, askedBy, agent: request.handledBy || null, question: question.trim(), options: labels, askedAt: new Date().toISOString() };
  (request.clarifications ||= []).push(item);
  request.status = 'awaiting_answer';
  return item;
}

export function questionReceipt(item) {
  return { status: 'awaiting_answer', question_id: item.id, message: '질문을 보냈습니다. 이번 실행을 멈추세요. 답변 후 같은 요청이 다시 배정됩니다.' };
}

// 질문 ID는 같은 탭의 중복 전송과 이전 질문을 띄운 탭의 늦은 응답을 구분한다.
export function recordAnswer(request, body, user) {
  if (request.by !== user.name) throw new ServiceError('FORBIDDEN', '이 요청을 보낸 사람만 답할 수 있습니다', 403);
  const item = request.clarifications?.find(q => q.id === body?.questionId);
  if (!item) throw new ServiceError('QUESTION_CHANGED', '현재 질문을 다시 확인해 주세요', 409);
  const choice = body.choice != null;
  const value = choice ? body.choice : body.text;
  if ((choice && (body.text != null || !item.options.includes(value))) || typeof value !== 'string' || !value.trim() || value.trim().length > 2000) {
    throw new ServiceError('INVALID_ANSWER', '보기 하나를 선택하거나 2,000자 이내로 직접 답해 주세요');
  }
  if (item.answer === value.trim()) return false;
  if (item.answer != null || request.status !== 'awaiting_answer' || request.clarifications.at(-1) !== item) {
    throw new ServiceError('QUESTION_CHANGED', '이 질문은 이미 처리되었습니다', 409);
  }
  item.answer = value.trim();
  item.answeredAt = new Date().toISOString();
  return true;
}

// 실행기가 끝나는 순간 이미 사용자가 답했을 수도 있다. 질문한 시도의 비용을 그 시도에 한 번만 기록한다.
export function saveQuestionUsage(r, attempt, by, result) {
  const q = r.clarifications?.find(item => item.attempt === attempt && item.askedBy === by);
  if (!q) throw new ServiceError('NOT_OWNER', '해당 질문을 보낸 실행만 사용량을 기록할 수 있습니다', 403);
  if (!validEditUsage(result?.usage)) throw new ServiceError('INVALID', '사용량 형식이 올바르지 않습니다');
  const past = r.usagePast ||= [];
  const entry = { attempt, status: 'awaiting_answer', agent: q.agent || null, model: String(result.model || '').slice(0, 200) || null, doneAt: q.askedAt, usage: { ...result.usage } };
  const index = past.findIndex(p => p.attempt === attempt);
  if (index < 0) past.push(entry);
  else past[index] = entry;
}

export function answeredQuestions(request) {
  return request.clarifications?.filter(q => q.answer != null).map(({ question, answer }) => ({ question, answer }));
}
