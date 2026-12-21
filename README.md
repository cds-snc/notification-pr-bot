# PR-bot

Automatically creates production deployment PRs against a configurable target
repository.  Out of the box it is set up for
[notification-manifests](https://github.com/cds-snc/notification-manifests),
and it includes built-in defaults for
[notification-terraform](https://github.com/cds-snc/notification-terraform).

Set `target_repo` and the bot applies the matching defaults for title prefix,
template path, and image update config.

When targeting `notification-manifests`, generated release summaries include
both tracked component repos and direct `notification-manifests` commits since
the currently deployed `VERSION` ref (tag or commit SHA).

This repository provides the bot/action logic. Triggering when to run the bot
is configured in the consuming repository workflows.

## Release approval reminder

The [release reminder workflow](.github/workflows/release-reminder.yml) posts
open manifests and Terraform auto-PR summaries to `#notify-dev` at 9 a.m.
Toronto time, Monday through Thursday. It can also be run manually with
`workflow_dispatch`. If neither repository has an open auto-PR, it posts nothing.
GitHub may delay scheduled workflows, especially at the start of an hour.

Before enabling it, fill in [release-reminder-mapping.json](release-reminder-mapping.json):

- Set `oncallGroupId` to the Slack user group ID for `@notify-oncall`.
- Set each author value to their Slack member ID. Keys must match the commit
  author names shown in the PR bot's copy-ready summary; add aliases if needed.
  The names are examples from recent auto-PRs, not an exhaustive roster.

The workflow uses a GitHub Actions token to read the public repositories and
the Terraform-managed `NOTIFY_DEV_SLACK_WEBHOOK` repository secret to post.
The staging GitHub Terraform module must be applied to provision the secret
before the workflow can post. The webhook can return Slack's plain `ok` or a
proxy JSON response with `"ok": true`. Unmapped authors and an unset on-call
group are called out for manual mention; bot authors are excluded. If a
summary cannot be read or multiple auto-PRs exist, the message asks for a manual check.
Slack notifies mentioned users only if they belong to the channel.
Disable the existing Slack reminder separately to avoid duplicate posts.

Run the reminder tests with `node --test release-reminder.node-test.cjs`. The
workflow runs from the default branch, so it must be merged before the scheduled
run starts.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `TOKEN` | *(required)* | GitHub token with `repo` and `workflow` scopes |
| `TARGET_REPO` | `notification-manifests` | Target repo. Currently tuned for `notification-manifests` and `notification-terraform` |
| `TITLE_PREFIX` | target-specific | Optional override for PR title prefix |
| `PR_TEMPLATE_PATH` | target-specific | Optional override for PR template path |
| `PROJECTS` | target-specific | Optional JSON override for project image updates |
| `PROJECTS_LAMBDAS` | target-specific | Optional JSON override for Lambda image updates |

Advanced use: set `PROJECTS` / `PROJECTS_LAMBDAS` JSON only if you need to
override the built-in repo defaults.

## Development

Edit the [index.js](index.js) file as needed and then run the build command to
produce a single artifact in the `dist` folder.

Target-specific defaults for `notification-manifests` and
`notification-terraform` are defined in [repo-defaults.js](repo-defaults.js).

```shell
npm run build
```

## Local environment

[Create a GitHub API token](https://github.com/settings/tokens) with `repo`
and `workflow` scopes, then pass it along with any overrides you need:

```shell
TOKEN="${YOUR_TOKEN}" \
TARGET_REPO="notification-manifests" \
node index.js
```

Or export the variables for repeated runs:

```shell
export TOKEN="${YOUR_TOKEN}"
export TARGET_REPO="notification-terraform"
node index.js
```

Note: in production the auth token is fetched via
https://github.com/organizations/cds-snc/settings/installations/17812835
(CDS GitHub admin access required).
 