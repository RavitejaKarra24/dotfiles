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
        if script == "install.sh":
            marker = '\nmain "$@"'
        elif script == "update.sh":
            marker = "\nprintf '%sDeveloper environment updater%s\\n'"
        else:
            marker = '\nrun_check "Bootstrap regression tests"'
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
            check=False,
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
                    check=False,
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
            check=False,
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

    @unittest.skipUnless(shutil.which("zsh"), "Zsh is unavailable")
    def test_zsh_node_selection_and_yazi_failure(self):
        local_bin = self.home / ".local/bin"
        local_bin.mkdir(parents=True)
        for name in ("node", "fzf", "atuin", "zoxide"):
            tool = local_bin / name
            tool.write_text("#!/bin/sh\n" + ("echo system\n" if name == "node" else "exit 0\n"))
            tool.chmod(0o755)
        nvm = self.home / ".nvm"
        nvm.mkdir()
        (nvm / "nvm.sh").write_text('node() { echo managed; }\nnvm() { echo loaded; }\n')
        for expected in ("system", "managed"):
            if expected == "managed":
                (nvm / "versions/node").mkdir(parents=True)
            result = subprocess.run(
                ["zsh", "-f", "-c", '''
source zsh/.zshrc
node
nvm
yazi() { return 23; }
y
'''],
                cwd=ROOT,
                env={"HOME": str(self.home), "TMPDIR": str(self.fixture), "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"},
                text=True, capture_output=True, timeout=10, check=False,
            )
            self.assertEqual(result.returncode, 23, result.stdout + result.stderr)
            self.assertEqual(result.stdout.splitlines(), [expected, "loaded"])
            self.assertFalse(list(self.fixture.glob("yazi-cwd.*")))

    def test_sketchybar_network_uses_link_bytes_with_or_without_a_mac_address(self):
        script = ROOT / "sketchybar/.config/sketchybar/plugins/network.sh"
        for address in ("aa:bb:cc:dd:ee:ff", ""):
            with self.subTest(address=address):
                harness = r'''
route() { echo 'interface: en0'; }
date() { echo 105; }
netstat() {
    echo "en0 1500 <Link#1> $ADDRESS 30 0 6120 15 0 65 0"
    echo 'en0 1500 10.0.0 10.0.0.1 30 - 99999 15 - 65 -'
}
sketchybar() { echo "$*"; }
echo '100 1000 en0' > "$TMPDIR/sketchybar_net_prev_$UID"
source "$1"
'''
                result = subprocess.run(
                    [BASH, "-c", harness, "test", str(script)],
                    env={"ADDRESS": address, "NAME": "network", "TMPDIR": str(self.fixture), "PATH": "/usr/bin:/bin"},
                    text=True, capture_output=True, timeout=10, check=False,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(result.stdout.strip(), "--set network label=1.0 KB/s")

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
        functions = [
            "preflight",
            "show_dry_run",
            "install_xcode_cli",
            "install_homebrew",
            "install_brew_packages",
            "disable_sketchybar_brew_service",
            "install_oh_my_zsh",
            "install_zsh_plugins",
            "install_nvm",
            "install_bun",
            "install_pi",
            "seed_local_configs",
            "stow_packages",
            "setup_pi_agent",
            "setup_secrets",
            "set_macos_defaults",
        ]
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

    def test_seeding_handles_folded_links_but_rejects_external_parents(self):
        config = self.write("codex/.codex/config.toml", "original\n")
        parent = self.home / ".codex"
        parent.symlink_to(config.parent, target_is_directory=True)
        command = 'HOME="$TEST_TARGET" seed_local_configs'
        result = self.run_function("install.sh", command)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        parent.unlink()
        external = self.fixture / "external"
        external.mkdir()
        (external / "config.toml").write_text("outside\n")
        parent.symlink_to(external, target_is_directory=True)
        refused = self.run_function("install.sh", command)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("symlinked directory", refused.stdout)
        self.assertEqual(config.read_text(), "original\n")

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
            check=False,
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
        check = subprocess.run(command, text=True, capture_output=True, check=False)
        self.assertEqual(check.returncode, 1, check.stdout + check.stderr)
        self.assertIn("model-visible", check.stdout)
        applied = subprocess.run([*command, "--apply"], text=True, capture_output=True, check=False)
        self.assertEqual(applied.returncode, 0, applied.stdout + applied.stderr)
        self.assertEqual(
            skill.read_text(),
            "---\nname: example\ndescription: An example.\ndisable-model-invocation: true\n---\n\nBody.\n",
        )
        self.assertEqual(subprocess.run(command, capture_output=True, check=False).returncode, 0)
        policy.write_text("example\nmissing-skill\n")
        missing = subprocess.run(command, text=True, capture_output=True, check=False)
        self.assertEqual(missing.returncode, 1)
        self.assertIn("missing-skill", missing.stdout)

    @unittest.skipUnless(shutil.which("stow"), "Stow is unavailable")
    def test_backup_conflicting_directory_records_manifest_and_restores(self):
        self.write("zsh/.config/tool", "managed file\n")
        conflict_dir = self.home / ".config/tool"
        conflict_dir.mkdir(parents=True)
        (conflict_dir / "saved.txt").write_text("user data\n")
        result = self.run_function("install.sh", 'PACKAGES=(zsh); stow_packages "$TEST_TARGET"')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(conflict_dir.is_symlink())
        manifest = self.fixture / "backup/manifest.tsv"
        self.assertTrue(manifest.exists())
        self.assertIn("\t-\n", manifest.read_text())
        conflict_dir.unlink()
        restored = subprocess.run(
            [BASH, str(ROOT / "restore.sh"), "--manifest", str(manifest), "--apply"],
            check=False,
            text=True, capture_output=True, timeout=10,
        )
        self.assertEqual(restored.returncode, 0, restored.stdout + restored.stderr)
        self.assertTrue(conflict_dir.is_dir())
        self.assertEqual((conflict_dir / "saved.txt").read_text(), "user data\n")

    def test_pi_skill_deps_install_next_to_real_package_json(self):
        skill_dir = self.repo / "pi/.pi/agent/skills/pi-skills/browser-tools"
        pkg = self.write("pi/.pi/agent/skills/pi-skills/browser-tools/package.json", "{}\n")
        self.write("pi/.pi/agent/skills/pi-skills/browser-tools/package-lock.json", "{}\n")
        stowed = self.home / ".pi/agent/skills/pi-skills/browser-tools"
        stowed.mkdir(parents=True)
        (stowed / "package.json").symlink_to(pkg)
        result = self.run_function("install.sh", r'''
HOME="$TEST_TARGET"
npm() { printf '%s|%s\n' "$PWD" "$*" >> "$TEST_TARGET/npm-calls"; }
install_pi_skill_deps
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = (self.home / "npm-calls").read_text().splitlines()
        self.assertEqual(calls, [f"{skill_dir.resolve()}|ci --ignore-scripts --no-fund --no-audit"])

    def test_setup_secrets_does_not_leak_umask(self):
        result = self.run_function("install.sh", r'''
HOME="$TEST_TARGET"
umask 022
setup_secrets
printf 'umask=%s\n' "$(umask)"
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("umask=0022", result.stdout)
        self.assertEqual((self.home / ".zshrc.secrets").stat().st_mode & 0o777, 0o600)

    def test_restore_handles_missing_backup_dir_and_missing_manifest_arg(self):
        env = {"HOME": str(self.home), "PATH": "/usr/bin:/bin"}
        no_dir = subprocess.run(
            [BASH, str(ROOT / "restore.sh")],
            check=False,
            text=True, capture_output=True, env=env, timeout=10,
        )
        self.assertEqual(no_dir.returncode, 1)
        self.assertIn("No backup manifest found", no_dir.stderr)

        missing_arg = subprocess.run(
            [BASH, str(ROOT / "restore.sh"), "--manifest"],
            check=False,
            text=True, capture_output=True, env=env, timeout=10,
        )
        self.assertEqual(missing_arg.returncode, 2)
        self.assertIn("Missing value for --manifest", missing_arg.stderr)

    def test_restore_checks_all_parents_before_consuming_any_backup(self):
        first = self.write("saved/first", "one")
        second = self.write("saved/second", "two")
        manifest = self.write(
            "manifest.tsv",
            f"{self.home}/first\t{first}\tfile\t-\n"
            f"{self.home}/blocked/second\t{second}\tfile\t-\n",
        )
        (self.home / "blocked").write_text("not a directory")
        result = subprocess.run(
            [BASH, str(ROOT / "restore.sh"), "--apply", "--manifest", str(manifest)],
            check=False,
            text=True, capture_output=True, timeout=10,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid restore parent", result.stderr)
        self.assertTrue(first.exists() and second.exists())
        self.assertFalse((self.home / "first").exists())

    def test_uninstall_validates_the_whole_request_before_unlinking(self):
        stow = self.write("bin/stow", '#!/bin/sh\ntouch "$HOME/stow-called"\n')
        stow.chmod(0o755)
        result = subprocess.run(
            [BASH, str(ROOT / "uninstall.sh"), "zsh", "bogus"],
            check=False,
            env={"HOME": str(self.home), "PATH": f"{stow.parent}:/usr/bin:/bin"},
            text=True, capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 2)
        self.assertFalse((self.home / "stow-called").exists())

    def test_uninstall_rejects_unknown_options_and_non_package_directories(self):
        for arg, expected_msg in [
            ("--unknown-flag", "Unknown option"),
            ("tests", "Unknown package"),
            ("seeds", "Unknown package"),
        ]:
            with self.subTest(arg=arg):
                result = subprocess.run(
                    [BASH, str(ROOT / "uninstall.sh"), "--dry-run", arg],
                    check=False,
                    text=True, capture_output=True, timeout=10,
                )
                self.assertEqual(result.returncode, 2)
                self.assertIn(expected_msg, result.stderr)

    def test_update_dry_run_includes_ai_coding_agents(self):
        fake_bin = self.fixture / "bin"
        fake_bin.mkdir()
        for tool in ("agy", "pi", "claude"):
            script = fake_bin / tool
            script.write_text("#!/bin/sh\nexit 0\n")
            script.chmod(0o755)
        result = subprocess.run(
            [BASH, str(ROOT / "update.sh"), "--dry-run"],
            check=False,
            text=True,
            capture_output=True,
            env={"PATH": f"{fake_bin}:/usr/bin:/bin", "HOME": str(self.home)},
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for expected in (
            "agy update",
            "pi update ",
            "pi update --extensions",
            "claude update",
        ):
            self.assertIn(expected, result.stdout)

    def test_update_rejects_partial_package_inventories(self):
        result = self.run_function("update.sh", '''
DRY_RUN=1
npm() {
    if [[ $1 == root ]]; then echo /packages; return; fi
    echo /packages/partial
    return 1
}
cargo() { echo 'partial v1.0.0:'; return 1; }
update_global_npm_packages
update_cargo_packages
[[ ${#FAILED[@]} == 2 ]]
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("none installed", result.stdout)
        self.assertNotIn("partial", result.stdout)
        self.assertEqual(result.stderr.count("[FAIL]"), 2)

    def test_update_cargo_and_go_edge_cases(self):
        go_bin = self.fixture / "go1/bin"
        go_bin.mkdir(parents=True)
        (go_bin / "localbin").write_text("stub\n")
        (go_bin / "remotebin").write_text("stub\n")
        result = self.run_function("update.sh", f'''
DRY_RUN=1
brew_manages() {{ return 1; }}
has() {{ return 1; }}
cargo() {{
    cat <<'EOF'
localpkg v0.1.0 (/tmp/localpkg):
    localpkg
branchpkg v0.1.0 (https://github.com/org/repo?branch=dev#123456):
    branchpkg
tagpkg v0.1.0 (https://github.com/org/repo?tag=v1.0#123456):
    tagpkg
EOF
}}
go() {{
    case "$1 $2" in
    "env GOBIN") printf '' ;;
    "env GOPATH") printf '%s:%s\\n' {shlex.quote(str(self.fixture / 'go1'))} {shlex.quote(str(self.fixture / 'go2'))} ;;
    "version -m")
        case "$3" in
        *localbin) printf '\\tpath\\tcommand-line-arguments\\n' ;;
        *remotebin) printf '\\tpath\\tgithub.com/example/remotebin\\n' ;;
        esac
        ;;
    esac
}}
update_cargo_packages
update_go_binaries
''')
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("[SKIP] Cargo package: localpkg (local path install (/tmp/localpkg))", result.stdout)
        self.assertIn("cargo install --git https://github.com/org/repo --branch dev branchpkg --locked --force", result.stdout)
        self.assertIn("[SKIP] Cargo package: tagpkg (pinned git source (tag=v1.0))", result.stdout)
        self.assertIn("[SKIP] Go package: command-line-arguments (not a remote module path)", result.stdout)
        self.assertIn("go install github.com/example/remotebin@latest", result.stdout)

    def test_update_pinned_codex_daemon_syncs_non_interactively(self):
        fake_bin = self.fixture / "bin"
        fake_bin.mkdir()
        calls_log = self.home / "codex-calls"
        codex_cli = fake_bin / "codex"
        codex_cli.write_text(
            "#!/bin/bash\n"
            'if [[ "$1" == --version ]]; then echo "codex-cli 0.177.1"; exit 0; fi\n'
            'if [[ "$*" == "app-server daemon version" ]]; then\n'
            '    echo "${FAKE_DAEMON_STATUS:-}"\n'
            '    exit "${FAKE_DAEMON_STATUS_RC:-0}"\n'
            "fi\n"
            f'printf "%s\\n" "$*" >> {shlex.quote(str(calls_log))}\n'
        )
        codex_cli.chmod(0o755)

        codex_home = self.home / ".codex"
        daemon_root = codex_home / "packages/app-server-daemon"
        release = daemon_root / "releases/local-deadbeef-aarch64-apple-darwin"
        (release / "bin").mkdir(parents=True)
        daemon_bin = release / "bin/codex"
        daemon_bin.write_text('#!/bin/bash\necho "codex-cli ${FAKE_DAEMON_VERSION}"\n')
        daemon_bin.chmod(0o755)
        (daemon_root / "current").symlink_to(release)

        # Outdated pinned daemon updates with --yes even without a TTY.
        outdated = self.run_function("update.sh", f'''
export PATH={shlex.quote(str(fake_bin))}:"$PATH"
export CODEX_HOME={shlex.quote(str(codex_home))}
export FAKE_DAEMON_VERSION=0.175.0
update_pinned_codex_daemon
''')
        self.assertEqual(outdated.returncode, 0, outdated.stdout + outdated.stderr)
        self.assertEqual(calls_log.read_text().splitlines(), ["app-server daemon update --from-cli --yes"])
        calls_log.unlink()

        # Matching package with stale running process restarts the daemon.
        stale_running = self.run_function("update.sh", f'''
export PATH={shlex.quote(str(fake_bin))}:"$PATH"
export CODEX_HOME={shlex.quote(str(codex_home))}
export FAKE_DAEMON_VERSION=0.177.1
export FAKE_DAEMON_STATUS='{{"status":"running","cliVersion":"0.177.1","appServerVersion":"0.175.0"}}'
update_pinned_codex_daemon
''')
        self.assertEqual(stale_running.returncode, 0, stale_running.stdout + stale_running.stderr)
        self.assertEqual(calls_log.read_text().splitlines(), ["app-server daemon restart"])
        calls_log.unlink()

        # Matching package and running daemon skips cleanly.
        up_to_date = self.run_function("update.sh", f'''
export PATH={shlex.quote(str(fake_bin))}:"$PATH"
export CODEX_HOME={shlex.quote(str(codex_home))}
export FAKE_DAEMON_VERSION=0.177.1
export FAKE_DAEMON_STATUS='{{"status":"running","cliVersion":"0.177.1","appServerVersion":"0.177.1"}}'
update_pinned_codex_daemon
''')
        self.assertEqual(up_to_date.returncode, 0, up_to_date.stdout + up_to_date.stderr)
        self.assertIn("already matches codex-cli 0.177.1", up_to_date.stdout)
        self.assertFalse(calls_log.exists())


if __name__ == "__main__":
    unittest.main()
