const fs = require("node:fs");
const path = require("node:path");

const REPOSITORIES = ["notification-manifests", "notification-terraform"];
const OWNER = "cds-snc";

function escapeSlack(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function validateMapping(mapping) {
  if (!mapping || typeof mapping !== "object" || !mapping.authors ||
      typeof mapping.authors !== "object" || Array.isArray(mapping.authors)) {
    throw new Error("The release reminder mapping must contain an authors object");
  }
  if (mapping.oncallGroupId !== null &&
      (typeof mapping.oncallGroupId !== "string" || !/^S[A-Z0-9]+$/.test(mapping.oncallGroupId))) {
    throw new Error("oncallGroupId must be null or a Slack user group ID");
  }
  for (const [author, id] of Object.entries(mapping.authors)) {
    if (id !== null && (typeof id !== "string" || !/^[UW][A-Z0-9]+$/.test(id))) {
      throw new Error(`Invalid Slack member ID for ${author}`);
    }
  }
}

async function getReleasePullRequests(repo, token, fetchImpl = fetch) {
  const prs = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${OWNER}/${repo}/pulls?state=open&per_page=100&page=${page}`;
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub returned ${response.status} while listing ${repo} pull requests`);
    }
    const pageResults = await response.json();
    if (!Array.isArray(pageResults)) {
      throw new Error(`Unexpected GitHub response for ${repo}`);
    }
    prs.push(...pageResults.filter((pr) => pr.title.startsWith("[AUTO-PR]")));
    if (pageResults.length < 100) return prs;
  }
}

function formatSummary(pr, repo, mapping, mentioned, unmapped, warnings) {
  const match = (pr.body || "").match(/<details>\s*<summary>Copy Rendered Summary<\/summary>([\s\S]*?)<\/details>/i);
  if (!match) {
    warnings.push(`${repo} #${pr.number}: copy-ready summary missing; check the PR manually.`);
    return "";
  }

  return match[1].trim().split(/\r?\n/).map((line) => {
    if (!line.startsWith("- ")) return escapeSlack(line);

    const entry = line.match(/^- \[([^\]]+)\]\((https:\/\/github\.com\/cds-snc\/[^)\s]+)\) - (.+) — (.+)$/);
    if (!entry) {
      warnings.push(`${repo} #${pr.number}: an entry could not be parsed; check its author manually.`);
      return escapeSlack(line);
    }

    const [, label, url, title, rawAuthor] = entry;
    const author = repo === "notification-terraform"
      ? rawAuthor.replace(/ \[[^\]]+\]$/, "")
      : rawAuthor;
    if (!/\[bot\]$/i.test(author)) {
      const slackId = Object.prototype.hasOwnProperty.call(mapping.authors, author)
        ? mapping.authors[author]
        : null;
      if (slackId) mentioned.add(slackId);
      else unmapped.add(author);
    }
    const safeUrl = escapeSlack(url.replace(/\|/g, "%7C"));
    return `- <${safeUrl}|${escapeSlack(label)}> - ${escapeSlack(title)} — ${escapeSlack(rawAuthor)}`;
  }).join("\n");
}

function buildMessage(releases, mapping) {
  validateMapping(mapping);
  const mentioned = new Set();
  const unmapped = new Set();
  const warnings = [];
  const summaries = [];

  for (const { repo, prs } of releases) {
    if (prs.length > 1) warnings.push(`${repo}: multiple open auto-PRs; confirm which one to release.`);
    for (const pr of prs) {
      const summary = formatSummary(pr, repo, mapping, mentioned, unmapped, warnings);
      summaries.push(`*<${escapeSlack(pr.html_url)}|${escapeSlack(repo)} #${pr.number}>*\n${summary}`);
    }
  }
  if (!summaries.length) return null;

  const oncall = mapping.oncallGroupId
    ? `<!subteam^${mapping.oncallGroupId}>`
    : "@notify-oncall (mention manually; group ID not configured)";
  const authors = mentioned.size ? [...mentioned].map((id) => `<@${id}>`).join(" ") : "None mapped";
  const parts = [
    `${oncall} — production release approval`,
    `Contributors: ${authors}\nPlease review your changes and react with :+1: to approve the release.`,
    ...summaries,
  ];
  if (unmapped.size) {
    parts.push(`*Mention manually (Slack ID not mapped):* ${[...unmapped].map(escapeSlack).join(", ")}`);
  }
  if (warnings.length) parts.push(`*Attention:* ${warnings.map(escapeSlack).join(" ")}`);
  return parts.join("\n\n");
}

async function run({ token, webhook, mapping, fetchImpl = fetch }) {
  if (!token) throw new Error("GITHUB_TOKEN is required");
  if (!webhook) throw new Error("SLACK_NOTIFY_WEBHOOK is required");
  validateMapping(mapping);
  const releases = await Promise.all(REPOSITORIES.map(async (repo) => ({
    repo,
    prs: await getReleasePullRequests(repo, token, fetchImpl),
  })));
  const text = buildMessage(releases, mapping);
  if (!text) {
    console.log("No open auto-PRs; skipping release reminder.");
    return;
  }
  const response = await fetchImpl(webhook, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    redirect: "manual",
  });
  if (!response.ok) {
    const redirect = response.status >= 300 && response.status < 400 ? " (redirect not followed)" : "";
    throw new Error(`Slack webhook returned HTTP ${response.status}${redirect}`);
  }
  const responseBody = (await response.text()).trim();
  if (responseBody !== "ok") {
    const responseType = !responseBody ? "empty"
      : /^</.test(responseBody) ? "HTML or XML"
        : /^[{[]/.test(responseBody) ? "JSON-like" : "text";
    throw new Error(`Slack webhook returned HTTP ${response.status} with an unexpected ${responseType} response`);
  }
  console.log("Release reminder posted to Slack.");
}

if (require.main === module) {
  Promise.resolve().then(() => {
    const mapping = JSON.parse(fs.readFileSync(path.join(__dirname, "release-reminder-mapping.json"), "utf8"));
    return run({
      token: process.env.GITHUB_TOKEN,
      webhook: process.env.SLACK_NOTIFY_WEBHOOK,
      mapping,
    });
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildMessage, getReleasePullRequests, run };
