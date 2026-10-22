# Conservative Pi configuration review

Reviewed against managed Pi 1.4.0 on 2026-10-22. This supplements, rather than rewrites, `~/.pi/learnings.md`. No credentials, historical session contents, or provider accounts were inspected for this review.

## What the original review gets right

- The setup has durable Stow sources, lockfiles, substantial synthetic extension tests, and a carefully bounded local-only recorder.
- Root development SDKs were 0.80.6, account-pool development SDKs were 1.0.1, and the managed runtime was 1.4.0.
- `check:host` was broken through the live Stow path and selected retained 1.3.0 even from the repository.
- `.env` was 0644; the session directory was 0755. Existing session files also needed private permissions.
- `pi-spark` was installed at 1.1.0 but declared without a version.
- There was no GitHub Actions workflow. Pre-existing UI/model/README edits and an untracked footer test were present; they have been preserved, not committed or reverted.
- The advertised skill catalog is large: an offline resolver/parser measurement found 109 loaded skills, 106 advertised, 24 excluded files, and approximately 49,505 catalog characters (~12,376 tokens using characters/4). This is not an exact tokenizer measurement.

## Corrections and qualifications

### The red tests were path-dependent

Before changes, `npm test` from the canonical dotfiles package passed 192 Node tests (four skipped) and 22 file-search tests. The same command through `~/.pi/agent` failed eight CLI/RPC cases and never reached file-search.

The live CLI fixture invoked bare `pi`; npm selected its 0.80.6 development executable, which lacks `ModelRuntime.create`. Its host-side SDK mapping produced the reported undefined-property failure. The canonical fixture instead pinned retained Pi 1.3.0. Both paths were misleading as evidence for current 1.4.0. Synthetic tests against the actual 1.4.0 host passed before the dependency upgrade; this was not proof of a broken live account pool.

Changing only the account extension's 1.0.1 dependency would not fix this PATH error. Host selection, duplicated live fixture files, and both root dependency trees all mattered.

### Skills are already progressively loaded

Pi advertises only a skill's name, description, and path. Full `SKILL.md` instructions enter context when read or explicitly invoked. The model uses the catalog to choose relevant files; Pi does not provide a built-in semantic per-task catalog shortlisting stage.

- `/skill:name` forces a workflow but does not remove the rest of the catalog.
- `disable-model-invocation: true` removes a catalog entry while keeping explicit invocation; it is not filesystem access control.
- `enableSkillCommands: false` changes command discovery, not catalog size.
- `pi --no-skills --skill /absolute/path/to/SKILL.md` supports a narrowly scoped run.
- Pi discovers shared `~/.agents/skills` as well as Pi's skills directory. Removing a Pi symlink alone need not remove the skill.

The installed implementation confirms this in `dist/core/skills.js` (`formatSkillsForPrompt`), `resource-loader.js` (`skillsOverride`), and the package manager's resource discovery.

### Are the skills worth it?

Not equally. Document-format skills contain concrete helpers and format-specific validation; platform/API recipes can prevent expensive mistakes. `frontend-design-guidelines` supplies a useful engineering baseline, while `improve-ui` has a distinct read-only, evidence-based planning role. Multiple art-direction guides overlap and should be alternatives, not a mandatory stack.

Representative inspection also found caveats: Android intent guidance mixes an API 23 prerequisite with newer API examples; macOS settings guidance can over-prescribe AppKit; `learn` describes `.superstack/learnings.md`, not an automatic memory mechanism for this file. Bundled helper existence is not proof that every helper's dependencies or runtime work.

Keep the library for now, load one baseline plus a genuinely matching specialist, and force important workflows explicitly. Measure representative task outcomes before pruning. Neither an arbitrary 30–40-skill target nor changing high thinking to medium is a demonstrated improvement. No skill availability, shared skill files, model defaults, or thinking defaults were changed.

### Other claims need narrower wording

- The repository already has `doctor.sh` Gitleaks integration, `.gitleaks.toml`, and scanner regression tests. “No secret scanner” was too broad; CI enforcement is a separate concern.
- Uncommitted changes are not permission to commit or revert another session's work.
- No external benchmark claims, historical cache ratio, total fixed-prompt token count, account-policy compliance, or claims of superiority over other setups were revalidated here.
- Physical live extension copies and separate dependency trees mean a successful repository check is not automatically installed-runtime verification.

## Changes applied

- Pinned root Pi SDKs and account-pool development SDKs to 1.4.0 using npm, preserving wildcard host peers. Reconciled both root dependency trees and the separate account-pool installs from lockfiles; ran the existing reviewed compiler patch explicitly after script-disabled installs.
- CLI fixtures now use the managed launcher or explicit `PI_TEST_CLI`, require the pinned host version, and support `PI_TEST_EXTENSION` for testing the physical live source.
- Host checks follow `install/current-version`, or explicit `PI_TEST_HOST` for CI, rather than a retained release. Added host-resolution regression fixtures.
- Test orchestration runs every group despite failures and fails if test discovery is empty. Added failure-propagation regression coverage.
- Removed obsolete child-session SDK options; child runtimes continue to use the trust-aware resource loader and bind their own provider extensions.
- Restricted `.env` to 0600 and existing session directories/files to 0700/0600 without reading contents. Bootstrap now protects the env file and session directory too.
- Pinned `pi-spark@1.1.0` in both live settings and the durable seed. Added shared-worktree git-safety instructions.
- Added GitHub Actions for locked installs, type/format checks, synthetic extension/CLI tests, host-loader recorder fixtures, and bootstrap tests. Updated the upgrade checklist.
- Linked reviewed account-pool config/fixtures and recorder docs/fixture to their canonical files. Originals remain in the private `~/.pi/agent/codex-accounts-backups/config-fixes-20261022T220136/` directory.

## Verification

| Check                                            | Result                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`, canonical and live roots        | Pass; existing nonblocking Effect language-service suggestions remain.                                                                                                                                                                                                                         |
| `npm run format:check`, canonical and live roots | Pass. Account-pool's separate format check also passes.                                                                                                                                                                                                                                        |
| `npm test`, canonical and live roots             | Per run: 4 checker/runner tests, 192 extension tests, and 22 file-search tests pass; 4 live adapter tests skip. The runner deliberately resolves canonical test sources. The live-path run explicitly points CLI/RPC fixtures at the physical live account extension with `PI_TEST_EXTENSION`. |
| `npm run check:host`, canonical and live roots   | 16 recorder fixtures pass through the actual managed 1.4.0 loader and runner.                                                                                                                                                                                                                  |
| Local CI-style host selection                    | Explicit workspace `PI_TEST_CLI` / `PI_TEST_HOST` / `PI_CODING_AGENT_DIR`: 8 CLI/RPC and 16 recorder fixtures pass without a managed-release path. This is not an executed GitHub Actions/Linux run.                                                                                           |
| Real-SDK child-session smoke                     | Parent inspected and reran a temporary synthetic harness: 5 child runs verify selected/inherited model, pooled routing, 5% rotation/blocking, trust isolation, startup/shutdown and disposal; zero network attempts. This temporary harness is not part of CI.                                 |
| Bootstrap regressions                            | 12 Python tests pass. `bash -n`, ShellCheck, and shfmt pass for `install.sh`.                                                                                                                                                                                                                  |
| Settings and permissions                         | Live durable settings equal the seed after removing the transient changelog field; model/thinking/skill selections unchanged. Private modes checked without reading session contents.                                                                                                          |
| CI configuration and worktree hygiene            | Workflow YAML parsed locally; `git diff --check` passes. GitHub Actions and a fresh interactive Pi session remain untested.                                                                                                                                                                    |

The final permission sweep verified 212 current session files at 0600. One new file created during validation required a second sweep; Pi's future file-creation modes still depend on its process umask. The 0700 session root protects descendants from other users regardless of those modes. No global shell umask was changed.

No authenticated provider, current remote quota, or manual TUI acceptance test was performed. Dependency installation was explicit; dependency lifecycle scripts were disabled except for the separately invoked, existing compiler patch.

## Deliberately left unchanged

Credentials and secret sources, provider/account routing policy, MCP configuration, skills and their shared/Codex copies, retention/deletion policy, existing UI/model edits, and git history. No commits, session deletion, secret rotation, live provider requests, or active security testing were performed. A fresh interactive Pi session and actual GitHub Actions run remain separate acceptance steps.
