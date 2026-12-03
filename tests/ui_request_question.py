"""요청자 질문 폼의 실제 브라우저 입력과 답변 재개 확인. 모델 대신 MCP를 직접 호출한다."""
import json
import os
from pathlib import Path
import sys
import tempfile
import urllib.request

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "integrations" / "genoffice" / "tests"))
from ui_office_app import A, CHROME, rest, start_server


def tool(base, kind, name, args):
    path = "/mcp?v=3" if kind == "hwpx" else "/mcp/" + kind
    data = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": name, "arguments": args}}
    headers = {"Authorization": "Bearer " + A["token"], "X-Hwpx-Agent-Session": "question-ui",
               "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    req = urllib.request.Request(base + path, json.dumps(data).encode(), headers)
    with urllib.request.urlopen(req, timeout=30) as res:
        raw = res.read().decode()
    payload = json.loads(next((line[5:] for line in raw.splitlines() if line.startswith("data:")), raw))
    assert "error" not in payload, payload
    result = payload["result"]
    assert not result.get("isError"), result["content"]
    return json.loads(result["content"][0]["text"])


def document(base, kind):
    if kind == "hwpx":
        sample = ROOT / "tests" / "fixtures" / "tool_memo_tracked.hwpx"
        doc = rest(base, "/api/docs", "POST", sample.read_bytes(),
                   {"Content-Type": "application/octet-stream", "x-file-name": "clarification.hwpx"})
        return doc["id"], "/api/docs/" + doc["id"]
    doc = rest(base, "/api/office/new", "POST", {"kind": kind, "title": "확인 질문 시험", "space": "private"})
    return doc["id"], "/api/office/" + doc["id"]


def check_ui(ctx, base, kind, doc, path, tab):
    if tab == "chat":
        made = rest(base, path + "/chat/send", "POST", {"thread": "main", "text": "자료를 정리해 주세요", "mode": "ask", "route": "queue"})
    elif kind == "hwpx":
        made = rest(base, path + "/requests", "POST", {"instruction": "자료를 정리해 주세요", "kind": "instruct", "target": {"scope": "document"}, "route": "queue"})
    else:
        made = rest(base, path + "/requests", "POST", {"text": "자료를 정리해 주세요", "mode": "edit"})
    rid = made.get("request", made)["rid"]
    ids = {"doc_id": doc, "request_id": rid, "expected_attempt": 1}
    tool(base, kind, "task", ids)
    question = f"요청 {rid}에서 어떤 결과물이 필요하세요?"
    options = ["요약문", "비교표"]
    if tab == "chat":
        tool(base, kind, "ask", {**ids, "question": question, "options": options})

    page = ctx.new_page()
    try:
        page.goto(f"{base}/#/doc/{doc}")
        selector = f'.tabs [data-tab="{tab}"]' if kind == "hwpx" else f'[data-testid=gof-tab-{"work" if tab == "ai" else "chat"}]'
        tab_button = page.locator(selector).first
        tab_button.wait_for(timeout=30000)
        tab_button.click()
        if tab == "ai":
            tool(base, kind, "ask", {**ids, "question": question, "options": options})
        pane = page.locator('.tab-ai:visible' if tab == "ai" else '[data-testid="chat-tab"]:visible')
        form = pane.locator(".request-question form:visible").filter(has=page.get_by_text(question, exact=True)).first
        for _ in range(4):
            tab_button.click()
            try:
                form.wait_for(timeout=3500)
                break
            except Exception:
                if form.is_visible():
                    break
        expect(form).to_be_visible()
        send = form.get_by_role("button", name="답변 보내기")
        expect(send).to_be_disabled()
        if tab == "ai":
            answer = options[1]
            form.get_by_role("radio", name=answer).check()
        else:
            answer = "외부 심사위원용 비교표"
            form.get_by_role("radio", name="직접 입력").check()
            expect(send).to_be_disabled()
            form.get_by_role("textbox", name="직접 입력한 답변").fill(answer)
        with page.expect_response(lambda res: res.url.endswith(f"/requests/{rid}/answer") and res.request.method == "POST") as pending:
            send.click()
        assert pending.value.ok, pending.value.status
        expect(form).to_have_count(0, timeout=10000)
        brief = tool(base, kind, "task", {**ids, "expected_attempt": 2})
        assert brief["request_id"] == rid and brief["clarifications"][-1] == {"question": question, "answer": answer}, brief
        tool(base, kind, "finish", {**ids, "expected_attempt": 2, "no_changes_reason": "요청자가 결과물의 형식을 확인했습니다"})
        print(f"PASS {kind} {tab} 요청 #{rid}, 답변 제출 후 재개", flush=True)
    finally:
        page.close()


def main():
    with tempfile.TemporaryDirectory(prefix="hwpx-ask-ui-") as tmp:
        server, base = start_server(tmp, office=True)
        try:
            with sync_playwright() as playwright:
                binary = os.environ.get("CHROMIUM_PATH") or (CHROME if Path(CHROME).is_file() else None)
                browser = playwright.chromium.launch(executable_path=binary)
                ctx = browser.new_context(viewport={"width": 1500, "height": 950})
                ctx.add_init_script("localStorage.setItem('hwpx.token'," + json.dumps(A["token"]) + "); localStorage.setItem('hwpx-cowork.teaserSeen','1')")
                for kind in ["hwpx", "docx"]:
                    doc, path = document(base, kind)
                    for tab in ["ai", "chat"]:
                        check_ui(ctx, base, kind, doc, path, tab)
                browser.close()
        finally:
            server.kill()
            server.wait(10)


if __name__ == "__main__":
    main()
