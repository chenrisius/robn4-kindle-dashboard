# robn4-dashboard-cron

The clock for the Kindle dashboard.

## Why this exists

The render itself runs fine on GitHub Actions. What never worked was GitHub's
*scheduler*. Measured on this repo:

| Trigger | Fired |
|---|---|
| `push` | 7 of 7 |
| `workflow_dispatch` | 4 of 4 |
| `schedule` | **1 of ~46** |

Measured over 11.6 hours. One slot in forty-six is a 2% delivery rate, and the
one that landed was three minutes off its cron time — while everything that
wasn't the scheduler ran in seconds. GitHub documents `schedule` as best-effort
and makes no delivery guarantee on any plan, so this is within spec; it is just
useless for a dashboard, where the schedule *is* the product. An hourly digest
could live with 2%. A 15-minute dashboard cannot.

So the clock moved to Cloudflare, which does deliver cron triggers. Rendering
and hosting stay on GitHub. This Worker's only job is to say "now".

```
Cloudflare cron (every 15 min)
      -> POST /actions/workflows/render.yml/dispatches
            -> GitHub Actions renders the PNG
                  -> deploys to Pages
                        -> Kindle picks it up
```

## Setup

### 1. Install wrangler

```bash
cd cron && npm install
```

### 2. Sign in to Cloudflare

```bash
cd cron && npx wrangler login
```

Opens a browser; approve the account that already hosts your two Workers.

### 3. Create the GitHub token

This is the one credential in the whole project, so keep it as small as it can
possibly be. In GitHub → Settings → Developer settings →
**Fine-grained personal access tokens** → Generate new token:

| Field | Value |
|---|---|
| Resource owner | `chenrisius` |
| Repository access | **Only select repositories** → `robn4-kindle-dashboard` |
| Repository permissions | **Actions: Read and write** — and nothing else |
| Expiration | **No expiration** — see *Expiry* below |

Do not pick *Public Repositories (read-only)* at the Repository access step.
It grants read-only regardless of what you then set under Permissions, and the
failure surfaces only at the first cron tick, as
`403 Resource not accessible by personal access token`.

`Metadata: Read-only` is added automatically and cannot be removed. That is the
whole grant: it can start a workflow in one repository and do nothing else. Not
a classic token — a classic `repo` token would have write access to every
repository you own.

### 4. Store it as a secret

```bash
cd cron && npm run secret
```

Use the npm script, not `wrangler secret put` typed by hand. It hardcodes the
name, so there is nothing to mistype — and the first attempt at this stored the
**token as the secret name**, which is worse than it sounds: secret *names* are
not secret. They appear in `wrangler secret list`, in deploy output and in the
Cloudflare dashboard. That token had to be revoked and replaced.

Wait for `Enter a secret value:` and paste it *there*. The input is hidden, the
value goes straight to Cloudflare's secret store, and nothing lands in this
repo, in `wrangler.toml` or in your shell history.

Verify with `npx wrangler secret list`: it must print exactly one name,
`GITHUB_TOKEN`. If it prints anything starting `github_pat_`, the token leaked
into the name — revoke it and start over.

### 5. Deploy

```bash
cd cron && npx wrangler deploy
```

That uploads the Worker *and* registers the cron trigger.

## Verifying it

The health page needs no token and triggers nothing, so it is safe to open:

```bash
curl -s https://robn4-dashboard-cron.<your-subdomain>.workers.dev | python3 -m json.tool
```

```json
{
  "token_bound": true,
  "dashboard": { "age_minutes": 6, "healthy": true, "summary": "56F 3.7kt tide 4.17ft" }
}
```

`age_minutes` is the real test: renders land every 15 minutes, so anything past
~35 means a link in the chain is down rather than slow.

To watch a tick happen live:

```bash
cd cron && npx wrangler tail --format pretty
```

And from the GitHub side, a working cron shows up as a steady run of dispatches:

```bash
gh run list --repo chenrisius/robn4-kindle-dashboard --limit 10
```

## Expiry

**Set this token to *No expiration*.** Fine-grained tokens used to require a
finite life, which is why the first one carried an expiry date and why the
dashboard went dark on 12 Dec 2026 when it ran out. GitHub [made expiry optional
for fine-grained PATs in October 2024][pat-changelog]; the 366-day cap now
applies only to tokens issued against an *organization*, and this token's
resource owner is the personal account `chenrisius`, so the option is there.
The token in use since 15 Dec 2026 is set that way; the one before it was not,
which is what caused the outage.

That is a real trade, not a free win. A token that never expires is a token that
never stops working if it leaks. The reason it is the right call here is that
the blast radius is already as small as GitHub can make it: `Actions: Read and
write` on one public repository and nothing else. The worst a thief can do is
start a render — the same thing the Worker does every fifteen minutes, and the
same thing anyone can do by pushing a commit. There is no code, no secret and no
other repository behind it. Weigh that against a credential that silently kills
the dashboard on a date you will not remember, and the expiry is the bigger risk.

Two things that *will* still revoke it, both by GitHub's own rules: pushing it
to a public repository or gist, and leaving it unused for a year. The first is
the one to care about — this repository is public, so the token lives in
Cloudflare's secret store and must never be committed. The second cannot happen
at 96 dispatches a day.

**If it does ever stop working**, three things make it visible rather than silent:

- the Kindle badges a stale image with its age, so the device itself tells you;
- the health page flips `healthy: false`;
- `wrangler tail` prints `dispatch failed 401` on the next tick.

To fix: generate a new token the same way and re-run step 4. **You do not run
`npm run deploy`** — `wrangler secret put` creates and deploys a new version of
the Worker by itself, so the next cron tick inside 15 minutes carries the new
value. The dormant GitHub `schedule` block keeps the dashboard limping at a few
renders a day meanwhile, which is how this outage ran for three days before
anyone chased it rather than announcing itself.

[pat-changelog]: https://github.blog/changelog/2024-10-18-new-pat-rotation-policies-preview-and-optional-expiration-for-fine-grained-pats/

## Cost

Free. Cloudflare's free plan includes cron triggers and 100k Worker
invocations/day; this uses 96 plus the odd health check. Actions minutes are
free on a public repository.
