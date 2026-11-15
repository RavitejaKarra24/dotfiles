"""Exercise bootstrap safety and audit failures using disposable fixtures."""

import pathlib
import shlex
import shutil
import subprocess
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
BASH = "/bin/bash"


class BootstrapTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="dotfiles-test-")
        self.addCleanup(self.temporary.cleanup)
        self.fixture = pathlib.Path(self.temporary.name)
        self.repo = self.fixture / "repo"
        self.home = self.fixture / "home"
        self.repo.mkdir()
        self.home.mkdir()
        (self.repo / "zsh").mkdir()

    def write(self, relative, content):
        path = self.repo / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        return path

    def run_function(self, script, command):
        source = (ROOT / script).read_text()
        marker = '\nmain "$@"' if script == "install.sh" else '\nrun_check "Bootstrap regression tests"'
        source = source.split(marker, 1)[0]
        setup = f"""
ROOT={shlex.quote(str(self.repo))}
DOTFILES_DIR="$ROOT"
BACKUP_DIR={shlex.quote(str(self.fixture / 'backup'))}
TEST_TARGET={shlex.quote(str(self.home))}
PACKAGES=(zsh bash)
# Guarantee a failing file is checked before a passing file.
find() {{ command find "$@" | sort; }}
"""
        harness = self.fixture / "harness.sh"
        harness.write_text(source + setup + command + "\n")
        return subprocess.run(
            [BASH, "--noprofile", "--norc", str(harness)],
            text=True,
            capture_output=True,
            cwd=self.repo,
            timeout=20,
        )

    def test_syntax_failures_survive_later_successes(self):
        cases = [
            ("check_shell_syntax", "a.sh", "z.sh", "if then\n", "true\n", "bash"),
            ("check_shell_syntax", "zsh/a.zsh", "zsh/z.zsh", "if then\n", "true\n", "zsh"),
            ("check_json", "a.json", "z.json", "{broken\n", "{}\n", "jq"),
            ("check_lua", "a.lua", "z.lua", "local =\n", "return {}\n", "luac"),
        ]
        for function, bad, good, invalid, valid, tool in cases:
            with self.subTest(function=function, file=bad):
                if not shutil.which(tool):
                    self.skipTest(f"{tool} is unavailable")
                bad_path = self.write(bad, invalid)
                good_path = self.write(good, valid)
                self.write("zsh/.zshrc", "true\n")
                failed = self.run_function("doctor.sh", f'run_check "fixture" {function}; exit "$FAILURES"')
                self.assertNotEqual(failed.returncode, 0, failed.stdout + failed.stderr)
                bad_path.write_text(valid)
                passed = self.run_function("doctor.sh", f'run_check "fixture" {function}; exit "$FAILURES"')
                self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)
                bad_path.unlink()
                good_path.unlink()

    def test_stow_detects_collisions_between_packages(self):
        if not shutil.which("stow"):
            self.skipTest("Stow is unavailable")
        self.write("zsh/.shared-config", "zsh\n")
        self.write("bash/.shared-config", "bash\n")
        for script, command in [
            ("doctor.sh", 'run_check "fixture" check_stow; exit "$FAILURES"'),
            ("install.sh", "brew() { return 0; }; show_dry_run"),
        ]:
            with self.subTest(script=script):
                result = self.run_function(script, command)
                self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("conflict", result.stderr.lower())
        self.assertEqual(list(self.home.iterdir()), [])

    def test_secret_scan_uses_current_git_visible_files(self):
        self.write(".gitignore", "ignored.txt\n")
        tracked = self.write("tracked.txt", "old\n")
        deleted = self.write("deleted.txt", "deleted\n")
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True, capture_output=True)
        subprocess.run(["git", "-C", str(self.repo), "add", "."], check=True, capture_output=True)
        tracked.write_text("unstaged\n")
        deleted.unlink()
        self.write("untracked.txt", "untracked\n")
        self.write("ignored.txt", "machine-local\n")
        (self.repo / "link.txt").symlink_to(self.repo / "ignored.txt")
        command = r'''
gitleaks() {
    [[ "$1" == detect && "$2" == --no-git && "$3" == --source ]] || return 1
    [[ "$(cat "$4/tracked.txt")" == unstaged ]] || return 1
    [[ -f "$4/untracked.txt" && -f "$4/.gitignore" ]] || return 1
    [[ ! -e "$4/deleted.txt" && ! -e "$4/ignored.txt" && ! -e "$4/link.txt" && ! -d "$4/.git" ]]
}
run_check "fixture" check_secrets
exit "$FAILURES"
'''
        result = self.run_function("doctor.sh", command)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        failed = self.run_function("doctor.sh", 'gitleaks() { return 1; }; run_check "fixture" check_secrets; exit "$FAILURES"')
        self.assertNotEqual(failed.returncode, 0, failed.stdout + failed.stderr)

    @unittest.skipUnless(shutil.which("gitleaks"), "Gitleaks is unavailable")
    def test_secret_config_allowlists_nothing(self):
        cases = [
            ("agents/.agents/skills/example/SKILL.md", "TOKEN_VALUE", 1),
            ("other.md", "TOKEN_VALUE", 1),
            ("other.md", "synth3tic_validati0n_t0ken_ABCD1234", 1),
        ]
        for relative, token, expected in cases:
            with self.subTest(path=relative, expected=expected):
                path = self.write(relative, 'curl -H "' + "Authorization: Bearer " + token + '" https://example.com\n')
                result = subprocess.run(
                    ["gitleaks", "detect", "--no-git", "--source", str(self.repo),
                     "--config", str(ROOT / ".gitleaks.toml"), "--no-banner", "--redact"],
                    text=True, capture_output=True, timeout=20,
                )
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
                path.unlink()

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_backup_respects_package_ignores_and_can_be_restored(self):
        self.write("zsh/.zshrc", "managed\n")
        self.write("zsh/README.md", "package documentation\n")
        self.write("zsh/.stow-local-ignore", "^/README.*\n")
        target = self.home / ".zshrc"
        target.write_text("original\n")
        readme = self.home / "README.md"
        readme.write_text("personal notes\n")
        result = self.run_function("install.sh", 'PACKAGES=(zsh); stow_packages "$TEST_TARGET"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(target.is_symlink())
        self.assertEqual(target.read_text(), "managed\n")
        self.assertEqual(readme.read_text(), "personal notes\n")
        self.assertFalse(readme.is_symlink())
        self.assertFalse((self.fixture / "backup/README.md").exists())
        self.assertEqual((self.fixture / "backup/.zshrc").read_text(), "original\n")
        target.unlink()
        restored = subprocess.run(
            [BASH, str(ROOT / "restore.sh"), "--manifest", str(self.fixture / "backup/manifest.tsv"), "--apply"],
            text=True, capture_output=True, timeout=10,
        )
        self.assertEqual(restored.returncode, 0, restored.stdout + restored.stderr)
        self.assertEqual(target.read_text(), "original\n")

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_backup_refuses_symlinked_parent_without_moving_files(self):
        self.write("zsh/.config/tool/config", "managed\n")
        self.write("zsh/.zshrc", "managed shell\n")
        external = self.fixture / "external"
        (external / "tool").mkdir(parents=True)
        (external / "tool/config").write_text("external config\n")
        (self.home / ".config").symlink_to(external, target_is_directory=True)
        (self.home / ".zshrc").write_text("original shell\n")
        result = self.run_function("install.sh", 'PACKAGES=(zsh); stow_packages "$TEST_TARGET"')
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("symlinked directory", result.stdout)
        self.assertEqual((external / "tool/config").read_text(), "external config\n")
        self.assertEqual((self.home / ".zshrc").read_text(), "original shell\n")
        self.assertFalse((self.fixture / "backup").exists())

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_absolute_directory_link_into_package_is_unfolded(self):
        self.write("zsh/.config/tool/config", "managed\n")
        self.write("zsh/.config/tool/nested/file", "nested\n")
        source = self.repo / "zsh/.config/tool"
        (self.home / ".config").mkdir()
        (self.home / ".config/tool").symlink_to(source, target_is_directory=True)
        result = self.run_function("install.sh", 'PACKAGES=(zsh); stow_packages "$TEST_TARGET"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Unfolded directory link", result.stdout)
        tool = self.home / ".config/tool"
        self.assertFalse(tool.is_symlink())
        self.assertTrue((tool / "config").is_symlink())
        self.assertEqual((tool / "nested/file").read_text(), "nested\n")
        self.assertEqual((source / "config").read_text(), "managed\n")
        self.assertFalse((self.fixture / "backup").exists())

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_backup_refuses_unrelated_leaf_symlink(self):
        self.write("zsh/.zshrc", "managed\n")
        self.write("zsh/.other", "managed other\n")
        external = self.fixture / "external"
        external.write_text("external\n")
        (self.home / ".zshrc").symlink_to(external)
        (self.home / ".other").write_text("original other\n")
        result = self.run_function("install.sh", 'PACKAGES=(zsh); stow_packages "$TEST_TARGET"')
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(external.read_text(), "external\n")
        self.assertEqual((self.home / ".other").read_text(), "original other\n")
        self.assertFalse((self.fixture / "backup").exists())

    def test_yazi_diagnostic_has_terminal_and_preserves_failures(self):
        diagnostic = r'''#!/bin/bash
[[ "$*" == 'env --help' ]] && exit 0
[[ -t 0 && -t 1 ]] || exit 2
[[ "$YAZI_CONFIG_HOME" == "$EXPECTED_CONFIG" ]] || exit 3
printf 'fixture diagnostic\n'
exit "$DIAGNOSTIC_STATUS"
'''
        for executable in ("ya", "yazi"):
            self.write(f"bin/{executable}", diagnostic).chmod(0o755)
        for legacy in (False, True):
            for status in (0, 7):
                with self.subTest(legacy=legacy, status=status):
                    command = f'''
export PATH="$ROOT/bin:$PATH"
export EXPECTED_CONFIG="$ROOT/yazi/.config/yazi"
export DIAGNOSTIC_STATUS={status}
'''
                    if legacy:
                        command += 'ya() { return 1; };\n'
                    result = self.run_function("doctor.sh", command + "check_yazi")
                    self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                    if status:
                        self.assertIn("fixture diagnostic", result.stderr)

    def test_pi_updates_propagate_failures_and_skip_missing_cli(self):
        for failing in ("none", "update", "update --extensions"):
            with self.subTest(failing=failing):
                result = self.run_function("install.sh", f'''
pi() {{
    printf '%s\\n' "$*" >> "$TEST_TARGET/pi-calls"
    [[ "$*" != {shlex.quote(failing)} ]]
}}
update_pi
''')
                expected = ["update"] if failing == "update" else ["update", "update --extensions"]
                calls = self.home / "pi-calls"
                self.assertEqual(calls.read_text().splitlines(), expected)
                calls.unlink()
                self.assertEqual(result.returncode == 0, failing == "none", result.stdout + result.stderr)
        missing = self.run_function("install.sh", r'''
command() {
    if [[ "$1" == -v && "$2" == pi ]]; then return 1; fi
    builtin command "$@"
}
update_pi
''')
        self.assertEqual(missing.returncode, 0, missing.stdout + missing.stderr)
        self.assertIn("pi not found", missing.stdout)

    def test_nvm_install_survives_exported_missing_nvm_dir(self):
        # The stowed .zshrc exports NVM_DIR before ~/.nvm exists; the real nvm
        # installer aborts in that state and would otherwise append to .zshrc.
        result = self.run_function("install.sh", r'''
HOME="$TEST_TARGET"
export NVM_DIR="$HOME/.nvm"
curl() {
    cat <<'EOF'
[ -d "$NVM_DIR" ] || { echo "NVM_DIR missing" >&2; exit 1; }
[ "$PROFILE" = /dev/null ] || { echo "would edit profile" >&2; exit 1; }
echo "nvm() { :; }" > "$NVM_DIR/nvm.sh"
EOF
}
install_nvm
install_nvm
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.home / ".nvm" / "nvm.sh").exists())
        self.assertIn("NVM already installed", result.stdout)

    def test_pi_updates_follow_setup_but_never_run_in_dry_run(self):
        functions = (
            "preflight show_dry_run install_xcode_cli install_homebrew install_brew_packages "
            "disable_sketchybar_brew_service install_oh_my_zsh install_zsh_plugins "
            "install_tpm install_vim_plug install_rust install_nvm install_bun install_pi "
            "seed_local_configs stow_packages setup_pi_agent setup_secrets set_macos_defaults"
        ).split()
        stubs = "\n".join(
            f'{name}() {{ echo {name} >> "$TEST_TARGET/steps"; }}' for name in functions
        )
        for dry_run in (False, True):
            with self.subTest(dry_run=dry_run):
                result = self.run_function("install.sh", stubs + f'''
pi() {{ printf '%s\\n' "$*" >> "$TEST_TARGET/steps"; }}
DRY_RUN={int(dry_run)}
main
''')
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                steps_file = self.home / "steps"
                steps = steps_file.read_text().splitlines()
                steps_file.unlink()
                if dry_run:
                    self.assertEqual(steps, ["preflight", "show_dry_run"])
                else:
                    setup = steps.index("setup_pi_agent")
                    self.assertEqual(steps[setup + 1:setup + 4], [
                        "update", "update --extensions", "setup_secrets",
                    ])

    def test_pi_setup_installs_account_pool_from_separate_lockfile(self):
        package = self.write("pi/.pi/agent/package.json", "{}\n")
        self.write("pi/.pi/agent/extensions/codex-accounts/package-lock.json", "{}\n")
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        (agent / "package.json").symlink_to(package)
        result = self.run_function("install.sh", r'''
HOME="$TEST_TARGET"
npm() { printf '%s|%s\n' "$PWD" "$*" >> "$TEST_TARGET/npm-calls"; }
install_pi_skill_deps() { :; }
setup_pi_agent
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = (self.home / "npm-calls").read_text().splitlines()
        root = package.parent.resolve()
        self.assertEqual(calls, [
            f"{root}|ci --no-fund --no-audit",
            f"{root}/extensions/codex-accounts|ci --ignore-scripts --no-fund --no-audit",
        ])

    def test_pi_setup_protects_env_and_session_directory(self):
        package = self.write("pi/.pi/agent/package.json", "{}\n")
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        (agent / "package.json").symlink_to(package)
        (agent / ".env.example").write_text("# placeholder only\n")
        command = r'''
HOME="$TEST_TARGET"
npm() { :; }
install_pi_skill_deps() { :; }
setup_pi_agent
'''
        for existing in (False, True):
            with self.subTest(existing=existing):
                if existing:
                    (agent / ".env").chmod(0o644)
                    (agent / "sessions").chmod(0o755)
                result = self.run_function("install.sh", command)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual((agent / ".env").stat().st_mode & 0o777, 0o600)
                self.assertEqual((agent / "sessions").stat().st_mode & 0o777, 0o700)

    def test_pi_seeds_preserve_existing_machine_settings(self):
        for name in ("settings.json", "mcp.json", "spark.json"):
            self.write(f"seeds/pi/{name}", (ROOT / "seeds/pi" / name).read_text())
        existing = self.write("pi/.pi/agent/settings.json", '{"local": true}\n')
        result = self.run_function("install.sh", 'HOME="$TEST_TARGET" seed_local_configs')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(existing.read_text(), '{"local": true}\n')
        for name in ("mcp.json", "spark.json"):
            self.assertEqual(
                (self.repo / "pi/.pi/agent" / name).read_bytes(),
                (ROOT / "seeds/pi" / name).read_bytes(),
            )

    def test_seeding_adopts_unlinked_live_config_from_home(self):
        for name in ("settings.json", "mcp.json", "spark.json"):
            self.write(f"seeds/pi/{name}", (ROOT / "seeds/pi" / name).read_text())
        stale = self.write("pi/.pi/agent/settings.json", '{"stale": true}\n')
        agent = self.home / ".pi/agent"
        agent.mkdir(parents=True)
        (agent / "settings.json").write_text('{"live": true}\n')
        (agent / "mcp.json").write_text('{"live-mcp": true}\n')
        result = self.run_function("install.sh", 'HOME="$TEST_TARGET" seed_local_configs')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(stale.read_text(), '{"live": true}\n')
        self.assertEqual((self.repo / "pi/.pi/agent/mcp.json").read_text(), '{"live-mcp": true}\n')
        self.assertEqual(
            (self.fixture / "backup/pi/.pi/agent/settings.json").read_text(), '{"stale": true}\n'
        )
        self.assertEqual(
            (self.repo / "pi/.pi/agent/spark.json").read_bytes(),
            (ROOT / "seeds/pi/spark.json").read_bytes(),
        )

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_pi_stow_excludes_new_runtime_state_and_checker(self):
        self.write("pi/.stow-local-ignore", (ROOT / "pi/.stow-local-ignore").read_text())
        self.write("pi/.pi/agent/extensions/example/index.ts", "export default {};\n")
        private = (
            "install/releases/payload.js", "performance/metadata-private.jsonl",
            "checkpoints/private.md", "codex-accounts-backups/auth.json",
            "codex-accounts-state.json", "mcp-auth.json", "mcp.json.rea.backup",
        )
        for name in private:
            self.write(f"pi/.pi/agent/{name}", "private fixture\n")
        self.write("pi/scripts/check-pi-host.mjs", "// repository-only checker\n")
        result = subprocess.run(
            ["stow", "--no-folding", "-d", str(self.repo), "-t", str(self.home), "pi"],
            text=True, capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.home / ".pi/agent/extensions/example/index.ts").is_symlink())
        for name in private:
            self.assertFalse((self.home / ".pi/agent" / name).exists())
        self.assertFalse((self.home / "scripts").exists())

    def test_skill_policy_detects_and_restores_stripped_flag(self):
        skill = self.write(
            "skills/example/SKILL.md",
            "---\nname: example\ndescription: An example.\nuser-invocable: false\n---\n\nBody.\n",
        )
        policy = self.write("policy.txt", "# comment\nexample\n")
        command = ["python3", str(ROOT / "skill-policy.py"), "--policy", str(policy),
                   "--root", str(self.repo / "skills")]
        check = subprocess.run(command, text=True, capture_output=True)
        self.assertEqual(check.returncode, 1, check.stdout + check.stderr)
        self.assertIn("model-visible", check.stdout)
        applied = subprocess.run([*command, "--apply"], text=True, capture_output=True)
        self.assertEqual(applied.returncode, 0, applied.stdout + applied.stderr)
        self.assertEqual(
            skill.read_text(),
            "---\nname: example\ndescription: An example.\ndisable-model-invocation: true\n---\n\nBody.\n",
        )
        self.assertEqual(subprocess.run(command, capture_output=True).returncode, 0)
        policy.write_text("example\nmissing-skill\n")
        missing = subprocess.run(command, text=True, capture_output=True)
        self.assertEqual(missing.returncode, 1)
        self.assertIn("missing-skill", missing.stdout)


if __name__ == "__main__":
    unittest.main()
