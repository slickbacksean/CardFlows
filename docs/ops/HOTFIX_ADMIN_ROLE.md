# Production hotfix plan: admin role bootstrap

This is the production hotfix plan for `slickbacksean/CardFlows`. Canonical copy is this file (also summarized on PR 141). **No production pushes, Railway variable changes, or prod DB writes were done here.** Dry-run cherry-picks were local only.

Railway production tracks the `production` branch. Tip at the last dry run: `fd026ce` (PR 139 merge). That commit is **not deployed yet**.

## Current state

| Surface | State |
|---|---|
| `main` | `44e4eb6` — PR 135 merged (auth-gate tests + `requireAdminRole` on community report routes) |
| `production` | `fd026ce` — PR 139 merged the community admin **gate** (`7606185`). **Not deployed.** |
| Still missing on production | Startup **call** to `bootstrapAdminRoles` (this PR). Without it, `ADMIN_EMAILS` / `ADMIN_USER_IDS` never write `role = admin`, so after the gate deploys Sean would get 403. |

Already on `production` (from #122 / #139), so **do not** cherry-pick PR 135 or PR 139 again:

- `requireAdminRole`, `isAdmin`, unimplemented-until-now `bootstrapAdminRoles`
- `user_accounts.role` and migration `0032_admin_creator_tracking.sql`
- `logAdminAction` and `admin_actions`
- Community report routes **gated** (`7606185` / merge `fd026ce`)

## Recommendation

Cherry-pick **only this PR** onto a hotfix branch off `production`. Do **not** merge `main` (TCGCSV + TestFlight + auth-gate tests ride along). Do **not** re-cherry-pick PR 135.

| Order | SHA | What |
|---|---|---|
| 1 | `63e2be2fffd4ca412f5fda1e9a73f6ee5c1be43a` | Grant-only `bootstrapAdminRoles` at `createApp` / API startup |
| 2 | this PR’s commit that added this file | Ops plan. README in #1 links here. SHA is in PR 141. |

Skip a production-only patch: #1 applied cleanly onto `fd026ce` in the local dry run.

## Cherry-pick dry run (local VM, not pushed)

Base: `origin/production` @ `fd026cefe3ccab0fb892d4ce6333d78fb4b17ae3`.

| Commit | Onto `fd026ce` | Result |
|---|---|---|
| `63e2be2` (startup bootstrap) | direct | **Clean** (auto-merged `app.ts`, `.env.example`, `RELEASE_ENV.md`) |
| Docs commit on this PR | direct | new file; expect clean |
| PR 135 `e1e0c82` / `a044720` | — | **Do not pick.** Gate is already on production via `7606185`. Auth-gate tests are `main`-only. |
| Old PR 141 `ebc0446` (auth-gate stopgap) | — | Dropped. `main` now has PR 135’s tests. |
| `fdf8a8b`, `819e663` | — | Unrelated; skip |

## Extra prerequisite commits from `main`

None. The community gate is already on `production`. Auth-gate tests and TCGCSV are not required to grant admin at boot.

`app.routes` enumeration used by PR 135’s auth-gate / admin-gate tests exists on `main` only as those test files. Production has `app.community-admin-reports.test.ts` from PR 139 instead. Hono `app.routes` itself exists on both.

## Git steps (Sean)

Do not force-push `production`. PR **into `production`**, not `main`.

```sh
git fetch origin production cursor/bootstrap-admin-roles-startup-a1df

git checkout -b hotfix/admin-role-bootstrap origin/production

git cherry-pick 63e2be2fffd4ca412f5fda1e9a73f6ee5c1be43a
# Then cherry-pick this PR's docs/ops/HOTFIX_ADMIN_ROLE.md commit (SHA in PR 141).

pnpm test
pnpm --filter @cardflow/api exec tsc --noEmit

git push -u origin hotfix/admin-role-bootstrap
```

If a cherry-pick conflicts: stop. The dry run on `fd026ce` had none for `63e2be2`; a newer `production` tip needs a fresh dry run.

## Sean's manual steps after the production PR is ready

1. **Set `ADMIN_EMAILS` on Railway** for the production API (comma-separated, trimmed, case-insensitive). Optionally `ADMIN_USER_IDS`. Unset or empty is a no-op. Do not put values in git or logs.
2. Merge the hotfix PR into `production` (or fast-forward). Railway deploys `production`. This deploy should include **both** PR 139’s gate (`fd026ce`, currently undeployed) **and** this bootstrap, unless 139 was deployed in the meantime — then only bootstrap is new.
3. Watch API logs for `{"event":"admin_role_bootstrap","granted":N}` (count only). Later restarts with `granted: 0` are expected (idempotent). Failure is `{"event":"admin_role_bootstrap_failed"}` without emails/ids; `/health` must still come up.
4. Run the QA list. If Sean is 403 and `granted` was 0, the env does not match a `user_accounts` row. Fix env and **redeploy/restart** (bootstrap runs at process start).

## QA smoke list (after deploy)

1. Signed-out `GET /v1/community/admin/reports` and `POST .../resolve` → **401**.
2. Normal signed-in user → **403**.
3. Sean’s admin account → **200** on `GET /v1/community/admin/reports` after bootstrap granted the role.
4. Resolve (optional): 200 `{ success: true }`. **Not audited today** — `resolveReport` does not call `logAdminAction`.
5. `/admin` shell still loads (HTML 200 or 301).
6. `GET /health` OK (`ok`, SQLite `db.ok`, WAL).
7. Scan and other core routes unchanged.
8. Unwired `/v1/admin/*` SPA JSON stays unregistered (signed-out 401; signed-in non-admin 404). Out of scope.

## Rollback

1. Revert the bootstrap hotfix PR, or point `production` at `fd026ce` if that was the previous tip and the gate should stay.
2. **Rollback does not demote.** Anyone already flipped to `admin` stays `admin`. If you roll back past `fd026ce`, community report routes are open to every signed-in user again.
3. To revoke: a one-off `UPDATE user_accounts SET role = 'user' WHERE ...` on the volume DB. Not part of this hotfix; not run here.

## Audit row at bootstrap (why not)

`logAdminAction` always stores a real `adminUserId`. Existing `admin_grant` / `admin_revoke` rows are admin login/logout. Startup has no acting admin. Console logs `{ event, granted }` counts only.

## Unverified

- Whether production `ADMIN_EMAILS` is already set (Railway variables were not read).
- Live QA / whether `fd026ce` has been deployed since this was written.
- `pnpm test` on a production-tree worktree after cherry-pick (dry run checked git apply only).
