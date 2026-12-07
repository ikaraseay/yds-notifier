"""Offline regressions for the user-controlled URL boundary and change detection."""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from .probe import Blocked, SiteProbe, request_page
from .runner import DEFAULT_MONITOR_PROMPT, build_change, infer_taxonomy, run, scan, skill_candidate


def main():
    client = SimpleNamespace(cfg=SimpleNamespace(usable=False))
    probe = lambda **kwargs: SiteProbe(delay=0, retry_waits=(), **kwargs)

    with patch("socket.getaddrinfo", return_value=[(2, 1, 6, "", ("127.0.0.1", 80))]), patch("socket.create_connection") as connect:
        try:
            request_page("http://source.test/")
        except Blocked:
            connect.assert_not_called()
        else:
            raise AssertionError("private address was accepted")

    url = "https://source.test/news"
    with patch("socket.getaddrinfo", return_value=[(2, 1, 6, "", ("93.184.216.34", 80))]), \
            patch("socket.create_connection"), patch("http.client.HTTPConnection") as http:
        response = MagicMock(status=404)
        http.return_value.getresponse.return_value.__enter__.return_value = response
        request_page("http://source.test/news")
        ua = http.return_value.request.call_args.kwargs["headers"]["User-Agent"]
        assert ua.startswith("Mozilla/5.0 ") and " Chrome/" in ua and ua.endswith(" Safari/537.36")

    with patch("backend.groups.probe.request_page", return_value=(200, "", "text/plain", b"User-agent: *\nDisallow: /news")) as http:
        sources, changes, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]}, probe(), client)
        assert sources[0]["status"] == "blocked" and not changes
        assert [item.args[0] for item in http.call_args_list] == ["https://source.test/robots.txt"]

    with patch("backend.groups.probe.request_page", return_value=(200, "", "text/plain", b"User-agent: MeoNotifier\nDisallow: /news")) as http:
        sources, _, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]}, probe(), client)
        assert sources[0]["status"] == "blocked" and http.call_count == 1

    with patch("backend.groups.probe.request_page", side_effect=[(404, "", "", b""), (302, "/authserver/login", "", b"")]) as http:
        sources, changes, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]}, probe(), client)
        assert sources[0]["status"] == "blocked" and "需要登录" in sources[0]["detail"] and not changes
        assert http.call_count == 2

    with patch("backend.groups.probe.request_page", side_effect=[
        (200, "", "text/plain", b""),
        (404, "", "", b""),
        (200, "", "text/html", "<html><body>公告正文</body></html>".encode()),
        (404, "", "", b""),
    ]) as http:
        sources, _, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]},
                             SiteProbe(delay=0, retry_waits=(0,)), client)
        assert sources[0]["status"] == "ready" and http.call_count == 4

    with patch("backend.groups.probe.request_page", side_effect=[
        (200, "", "text/plain", b""),
        (404, "", "", b""),
        (404, "", "", b""),
        (404, "", "", b""),
    ]) as http:
        sources, _, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]},
                             SiteProbe(delay=0, retry_waits=(5, 5), retry_budget=0), client)
        assert sources[0]["status"] == "error" and "HTTP 404" in sources[0]["detail"] and http.call_count == 2

    def fixture(address):
        if address.endswith("/robots.txt") or address.endswith("/llms.txt"):
            return 404, "", "", b""
        if address == url:
            return 200, "", "text/html", b'<link rel="alternate" type="application/rss+xml" href="/feed">'
        assert address == "https://source.test/feed"
        return 200, "", "application/rss+xml", feed

    feed = b"<rss><channel><item><title>First</title></item></channel></rss>"
    with patch("backend.groups.probe.request_page", side_effect=fixture):
        sources, changes, _ = scan({"enabled": True, "sources": [{"url": url, "prompt": ""}]}, probe(), client)
        assert sources[0]["status"] == "ready" and sources[0]["prompt"] == DEFAULT_MONITOR_PROMPT and not changes
        config = {"enabled": True, "sources": sources}
        _, changes, _ = scan(config, probe(), client)
        assert not changes
        feed = b"<rss><channel><item><title>Second</title></item></channel></rss>"
        _, changes, _ = scan(config, probe(), client)
        assert len(changes) == 1 and changes[0]["url"] == url
    old = [{"url": url, "prompt": "奖学金", "sample": "历史公告"}]
    new = [{**old[0], "sample": "奖学金申请延期至 11 月 20 日"}]
    changes = [{"url": url, "summary": "奖学金延期"}]
    skill = {"guidance": "概括实质变化"}
    assert skill_candidate(client, skill, old, new, changes) == {}
    client.cfg.usable = True
    taxonomy_sources = [
        {"status": "blocked", "sample": "无关旧内容"},
        {"status": "ready", "sample": "请在籍研究生提交奖学金申请材料。"},
        {"status": "ready", "sample": "指导教师请在系统中完成材料审核。"},
    ]
    suggested_taxonomy = {
        "roles": [
            {"label": "研究生", "sample": 0, "quote": "在籍研究生"},
            {"label": "指导教师", "sample": 1, "quote": "指导教师"},
        ],
        "types": [{"label": "奖学金申请", "sample": 0, "quote": "奖学金申请材料"}],
    }
    with patch("backend.groups.runner.ask", return_value=suggested_taxonomy) as ai:
        assert infer_taxonomy(client, taxonomy_sources, {}) == {
            "roles": ["研究生", "指导教师"], "types": ["奖学金申请"],
        }
        assert ai.call_args.kwargs["samples"] == [source["sample"] for source in taxonomy_sources[1:]]
    with patch("backend.groups.runner.ask", return_value={
        **suggested_taxonomy, "types": [{"label": "招生", "sample": 1, "quote": "正文未提及招生"}],
    }):
        assert infer_taxonomy(client, taxonomy_sources, {}) is None
    current = taxonomy_sources[1]["sample"]
    probe = SimpleNamespace(sample=lambda _: (current, ""))
    config = {"enabled": True, "sources": [{**old[0], "baseline": "old"}]}
    inference = {**suggested_taxonomy, "roles": suggested_taxonomy["roles"][:1]}
    detection = {"relevant": True, "summary": "开放奖学金申请"}
    with patch("backend.groups.runner.ask", side_effect=[
        detection, inference, {"roles": ["研究生", "未定义标签"], "types": ["奖学金申请"]},
    ]):
        sources, classified, generated = scan(config, probe, client, auto_taxonomy=True)
        assert generated == {"roles": ["研究生"], "types": ["奖学金申请"]}
        assert classified[0]["roles"] == ["研究生"] and classified[0]["types"] == ["奖学金申请"]
        assert sources[0]["sample"] == current
    with patch("backend.groups.runner.ask", side_effect=[detection, {}]):
        sources, classified, generated = scan(config, probe, client, auto_taxonomy=True)
        assert generated is None and not classified
        assert sources[0]["baseline"] == "old" and sources[0]["sample"] == old[0]["sample"]
    title = "关于开展本年度研究生科研项目申报的通知"
    href = "/notice.htm"
    excerpt = f"新闻栏目\n{title} {href}"
    detail = "请在2027年1月8日前提交材料，2027年1月12日答辩。\n申请表 /forms/apply.pdf\n校外表单 https://other.test/form.pdf"
    probe = SimpleNamespace(sample=MagicMock(return_value=(detail, "")))
    verdict = {"title": title, "href": href, "summary": "开放申报", "changeKind": "changed"}
    metadata = {"action": "提交申请材料", "aiUrgency": "high", "aiEvents": [
        {"kind": "deadline", "label": "申报截止", "evidence": "2027年1月8日"},
        {"kind": "event", "label": "答辩", "evidence": "2027年1月12日"},
        {"kind": "deadline", "label": "杜撰日期", "evidence": "2027年1月30日"},
    ]}
    with patch("backend.groups.runner.ask", return_value=metadata):
        change, evidence = build_change(client, probe, url, excerpt, verdict, "")
        probe.sample.assert_called_once_with("https://source.test/notice.htm")
        assert change["detailUrl"].endswith(href) and change["title"] == title and evidence == detail
        assert change["action"] == "提交申请材料" and change["changeKind"] == "changed"
        assert [(event["date"], event["kind"]) for event in change["aiEvents"]] == [("2027-01-08", "deadline"), ("2027-01-12", "event")]
        assert change["attachments"] == [{"name": "申请表", "url": "https://source.test/forms/apply.pdf"}]
    probe.sample.side_effect = Blocked("需要登录")
    change, _ = build_change(client, probe, url, excerpt, verdict, "")
    assert "detailUrl" not in change and "aiEvents" not in change
    candidate = {"candidate": "标出原文给出的新截止日"}
    improved = {"relevant": True, "summary": "奖学金申请延期至 11 月 20 日"}
    quiet = {"relevant": False}
    with patch("backend.groups.runner.ask", side_effect=[
        candidate, quiet,
    ]) as ai:
        assert skill_candidate(client, skill, old, new, changes) == {"evaluated": True}
        assert ai.call_count == 2
    with patch("backend.groups.runner.ask", side_effect=[candidate, improved, quiet, improved]) as ai:
        assert skill_candidate(client, skill, old, new, changes) == {"evaluated": True}
        assert ai.call_args.kwargs["current"].split() == ai.call_args.kwargs["previous"].split()
    with patch("backend.groups.runner.ask", side_effect=[
        candidate, improved, quiet, quiet, {"improved": True, "evidence": "补充原文的新截止日"},
    ]) as ai:
        assert skill_candidate(client, skill, old, new, changes) == {
            "evaluated": True, **candidate, "evidence": "补充原文的新截止日",
        }
        compared = ai.call_args.kwargs["examples"][0]
        assert compared["baseline"] == changes[0]["summary"] and compared["proposed"] == improved["summary"]
    # A normal deployment already has a shared machine credential; no second secret is required.
    from dataclasses import replace
    from .runner import settings
    with patch("backend.groups.runner.settings", replace(settings, subscribe_api_token="shared-token", workers_dev_url="https://notify.example.org")), \
            patch.dict("os.environ", {"GROUP_RUNNER_TOKEN": ""}), \
            patch("backend.groups.runner.requests.Session") as session, \
            patch("backend.groups.runner.AiClient"):
        session.return_value.__enter__.return_value.headers = {}
        session.return_value.__enter__.return_value.get.return_value.status_code = 200
        session.return_value.__enter__.return_value.get.return_value.json.return_value = {"groups": []}
        session.return_value.__enter__.return_value.post.return_value.status_code = 200
        session.return_value.__enter__.return_value.post.return_value.json.return_value = {"sent": 0}
        run()
        assert session.return_value.__enter__.return_value.headers["Authorization"] == "Bearer shared-token"
        with patch.dict("os.environ", {"GROUP_RUNNER_TOKEN": "dedicated-token"}):
            run()
            assert session.return_value.__enter__.return_value.headers["Authorization"] == "Bearer dedicated-token"
        generated = {"roles": ["研究生", "指导教师"], "types": ["奖学金申请"]}
        with patch("backend.groups.runner.scan", return_value=(taxonomy_sources, [], generated)) as mocked_scan:
            connection = session.return_value.__enter__.return_value
            connection.get.return_value.json.return_value = {"groups": [
                {"id": "custom", "revision": 1, "draft": '{"taxonomyPending":true}', "published": None, "visibility": "private"},
            ]}
            connection.post.reset_mock()
            run()
            report = connection.post.call_args_list[0].kwargs["json"]
            assert report["taxonomy"] == generated
            assert mocked_scan.call_args.kwargs["auto_taxonomy"] is True
    print("通知组抓取自测通过")


if __name__ == "__main__":
    main()
