const test = require("node:test");
const assert = require("node:assert/strict");
const { buildMessage, getReleasePullRequests, run } = require("./release-reminder");

const mapping = {
  oncallGroupId: "S123",
  authors: { "Alice Example": "U123", "Bob Example": null },
};

function pr(number, lines) {
  return {
    number,
    title: `[AUTO-PR] ${number}`,
    html_url: `https://github.com/cds-snc/repo/pull/${number}`,
    body: `<details>\n<summary>Copy Rendered Summary</summary>\n\n${lines}\n</details>`,
  };
}

test("formats the reminder and mentions commit authors alongside their changes", () => {
  const manifests = pr(1, [
    "NOTIFICATION-API",
    "- [#10](https://github.com/cds-snc/notification-api/pull/10) - Fix <widget> & things — Alice Example",
    "- [commit](https://github.com/cds-snc/notification-api/commit/abc) - Rebuild — notify-pr-bot[bot]",
    "- [#11](https://github.com/cds-snc/notification-api/pull/11) - Change — Bob Example",
  ].join("\n"));
  const terraform = pr(2,
    "NOTIFICATION-TERRAFORM\n- [#12](https://github.com/cds-snc/notification-terraform/pull/12) - Update — Alice Example [github]");
  const result = buildMessage([
    { repo: "notification-manifests", prs: [manifests] },
    { repo: "notification-terraform", prs: [terraform] },
  ], mapping);

  assert.match(result, /^Reminder: <!subteam\^S123> Shall we <https:\/\/docs\.google\.com\/document\/d\/[^|]+\|release> Notify today\?/);
  assert.match(result, /NOTIFICATION-API/);
  assert.match(result, /NOTIFICATION-TERRAFORM/);
  assert.match(result, /<https:\/\/github.com\/cds-snc\/notification-api\/pull\/10\|#10>/);
  assert.match(result, /Fix &lt;widget&gt; &amp; things — <@U123>/);
  assert.match(result, /Update — <@U123> \[github\]/);
  assert.match(result, /Rebuild — notify-pr-bot\[bot\]/);
  assert.match(result, /react with :\+1:/);
  assert.match(result, /Release PRs: <https:\/\/github.com\/cds-snc\/repo\/pull\/1\|notification-manifests #1>/);
  assert.match(result, /Mention manually \(Slack ID not mapped\):\* Bob Example/);
  assert.doesNotMatch(result, /not mapped\):\*.*notify-pr-bot/);
});

test("handles no PRs, missing mappings, missing summaries and multiple PRs explicitly", () => {
  assert.equal(buildMessage([{ repo: "notification-manifests", prs: [] }], mapping), null);
  const result = buildMessage([{
    repo: "notification-manifests",
    prs: [
      pr(1, "NOTIFICATION-API\n- [#1](https://github.com/cds-snc/notification-api/pull/1) - Change — New Author"),
      { ...pr(2, ""), body: "No summary" },
    ],
  }], { oncallGroupId: null, authors: {} });
  assert.match(result, /@notify-oncall \(mention manually/);
  assert.match(result, /New Author/);
  assert.match(result, /multiple open auto-PRs/);
  assert.match(result, /copy-ready summary missing/);
  assert.throws(() => buildMessage([], { oncallGroupId: "bad", authors: {} }), /user group ID/);
});

test("lists all pages and selects only open auto-PRs by prefix", async () => {
  const requests = [];
  const firstPage = Array.from({ length: 100 }, (_, i) => ({ title: `Other ${i}` }));
  const results = await getReleasePullRequests("notification-manifests", "token", async (url, options) => {
    requests.push({ url, options });
    return {
      ok: true,
      json: async () => requests.length === 1 ? firstPage : [pr(123, "summary"), { title: "Not [AUTO-PR]" }],
    };
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.headers.Authorization, "Bearer token");
  assert.deepEqual(results.map((item) => item.number), [123]);
});

test("posts only when an auto-PR exists and surfaces GitHub and Slack failures", async () => {
  const calls = [];
  let includePR = false;
  let slackStatus = 200;
  let slackBody = "ok";
  let githubStatus = 200;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.startsWith("https://api.github.com/")) {
      return {
        ok: githubStatus === 200,
        status: githubStatus,
        json: async () => includePR && url.includes("notification-terraform")
          ? [pr(1, "NOTIFICATION-TERRAFORM\n- [#1](https://github.com/cds-snc/notification-terraform/pull/1) - Change — Alice Example [github]")]
          : [],
      };
    }
    return { ok: slackStatus === 200, status: slackStatus, text: async () => slackBody };
  };
  const options = { token: "token", webhook: "https://example.test/webhook", mapping, fetchImpl };
  await run(options);
  assert.equal(calls.length, 2);
  includePR = true;
  await run(options);
  const slackCall = calls.find((call) => call.url === options.webhook);
  assert.match(JSON.parse(slackCall.options.body).text, /<@U123>/);
  assert.equal(slackCall.options.redirect, "manual");
  slackBody = "  ok\n";
  await run(options);
  slackBody = '{"ok":true}';
  await run(options);
  slackBody = "<html>private response</html>";
  await assert.rejects(run(options), {
    message: "unrecognized webhook type returned HTTP 200 with an unexpected HTML or XML response",
  });
  slackBody = '{"ok":false,"error":"not_authed","secret":"private value"}';
  await assert.rejects(run(options), {
    message: "unrecognized webhook type returned HTTP 200 with an unexpected JSON (ok=false, error=not_authed) response",
  });
  slackBody = '{"ok":false,"error":"private value","body":"private value"}';
  await assert.rejects(run(options), {
    message: "unrecognized webhook type returned HTTP 200 with an unexpected JSON (ok=false, unrecognized error) response",
  });
  slackStatus = 302;
  await assert.rejects(run(options), /HTTP 302 \(redirect not followed\)/);
  slackStatus = 500;
  slackBody = '{"ok":true}';
  await assert.rejects(run(options), /Slack webhook returned HTTP 500/);
  githubStatus = 403;
  await assert.rejects(run(options), /GitHub returned 403/);
});
