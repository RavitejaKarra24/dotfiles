"""Isolated router acceptance tests; no real user catalog/config is read."""

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("select_skills.py")
spec = importlib.util.spec_from_file_location("select_skills", SCRIPT)
router = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = router
spec.loader.exec_module(router)


class RouterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name) / "home"
        self.repo = self.home / "work" / "project"
        self.cwd = self.repo / "src"
        self.cwd.mkdir(parents=True)
        self.pi = self.home / ".pi/agent"
        self.codex = self.home / ".codex"
        self.shared = self.home / ".agents/skills"
        self.env = patch.dict(os.environ, {"HOME": str(self.home)}, clear=True)
        self.env.start()
        self.addCleanup(self.env.stop)
        # Only the repository-boundary probe is stubbed. CLI tests exercise the
        # real parser/discovery in-process with this same isolated environment.
        probe = patch.object(
            router.subprocess,
            "run",
            return_value=subprocess.CompletedProcess(
                [], 0, stdout=str(self.repo) + "\n"
            ),
        )
        probe.start()
        self.addCleanup(probe.stop)

    def skill(
        self, root, name, description="Fixture capability", *, folder=None, extra=""
    ):
        path = root / (folder or name) / "SKILL.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            f"---\nname: {name}\ndescription: {description}\n{extra}---\n# Instructions\n",
            encoding="utf-8",
        )
        return path.resolve()

    def settings(self, entries):
        self.pi.mkdir(parents=True, exist_ok=True)
        (self.pi / "settings.json").write_text(
            json.dumps({"skills": entries}), encoding="utf-8"
        )

    def config(self, text):
        self.codex.mkdir(parents=True, exist_ok=True)
        (self.codex / "config.toml").write_text(text, encoding="utf-8")

    def catalog(self):
        return router.discover_skills(self.cwd)

    def names(self):
        return [skill.name for skill in self.catalog()]

    def cli(self, *arguments):
        output = io.StringIO()
        with (
            patch.object(
                sys, "argv", [str(SCRIPT), "--cwd", str(self.cwd), *arguments]
            ),
            contextlib.redirect_stdout(output),
        ):
            router.main()
        return output.getvalue()

    def test_pi_precedes_legacy_shared_and_plugin_before_ranking(self):
        active = self.skill(self.pi / "skills/nested", "editor", "Active editor")
        self.skill(self.codex / "skills", "editor", "stalequasar " * 20)
        self.skill(self.shared, "EDITOR", "stalequasar")
        self.config('[plugins."editor@market"]\nenabled = true\n')
        self.skill(
            self.codex / "plugins/cache/market/editor/1.0/skills",
            "editor",
            "stalequasar",
        )
        skills = self.catalog()
        self.assertEqual(
            [(skill.name, skill.path) for skill in skills], [("editor", active)]
        )
        self.assertEqual(router.rank_skills(skills, "stalequasar"), [])
        self.assertEqual(router.rank_skills(skills, "active editor")[0][1].path, active)

    def test_rank_deduplicates_before_scoring_even_for_direct_callers(self):
        first = router.Skill("editor", "Active", self.home / "first.md")
        stale = router.Skill("EDITOR", "stalequasar", self.home / "second.md")
        self.assertEqual(router.rank_skills([first, stale], "stalequasar"), [])

    def test_skill_roots_do_not_recurse_into_nested_reference_skills(self):
        expected = self.skill(self.pi / "skills", "outer")
        self.skill(expected.parent / "references", "helper")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_hidden_and_dependency_directories_are_not_catalogs(self):
        expected = self.skill(self.pi / "skills", "visible")
        self.skill(self.pi / "skills/.cache", "hidden")
        self.skill(self.pi / "skills/node_modules", "dependency")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_positive_pi_extra_directories_files_and_relative_paths(self):
        self.skill(self.pi / "extras/nested", "extra", "Active extra")
        standalone = self.pi / "standalone.md"
        self.pi.mkdir(parents=True, exist_ok=True)
        standalone.write_text(
            "---\nname: standalone\ndescription: Standalone skill\n---\n"
        )
        home_skill = self.skill(self.home / "custom", "custom")
        self.settings(["+extras", "standalone.md", "~/custom/custom/SKILL.md"])
        self.skill(self.codex / "skills", "extra", "Stale extra")
        self.assertEqual(set(self.names()), {"extra", "standalone", "custom"})
        self.assertEqual(
            next(s.path for s in self.catalog() if s.name == "custom"), home_skill
        )
        self.assertEqual(
            next(s.description for s in self.catalog() if s.name == "extra"),
            "Active extra",
        )

    def test_verified_pi_agent_override_changes_settings_and_default_root(self):
        self.skill(self.pi / "skills", "wrong-default")
        custom = self.home / "alternate-agent"
        self.skill(custom / "skills", "active-override")
        self.skill(custom / "extra", "extra-override")
        custom.joinpath("settings.json").write_text('{"skills": ["extra"]}')
        with patch.dict(os.environ, {"PI_CODING_AGENT_DIR": str(custom)}):
            self.assertEqual(set(self.names()), {"active-override", "extra-override"})

    def test_pi_exclusion_blocks_names_symlinks_and_enabled_plugins(self):
        excluded = self.skill(
            self.pi / "skills", "declared-name", folder="disabled-folder"
        )
        self.skill(self.shared, "declared-name")
        self.skill(self.codex / "skills", "disabled-folder")
        link = self.codex / "skills/alias"
        link.symlink_to(excluded.parent, target_is_directory=True)
        self.config('[plugins."tools@market"]\nenabled = true\n')
        self.skill(self.codex / "plugins/cache/market/tools/1/skills", "declared-name")
        self.settings(["-skills/disabled-folder"])
        self.assertEqual(self.names(), [])

    def test_missing_pi_copy_does_not_resurrect_legacy_name(self):
        self.settings(["-skills/removed"])
        self.skill(self.shared, "removed")
        self.skill(self.codex / "skills", "removed")
        self.assertEqual(self.names(), [])

    def test_pi_file_and_directory_exclusions(self):
        self.skill(self.pi / "extras", "first")
        second = self.skill(self.pi / "skills", "second")
        self.settings(["extras", "-extras", f"-{second}"])
        self.assertEqual(self.names(), [])

    def test_codex_disabled_file_applies_to_pi_and_symlink_aliases(self):
        target = self.skill(self.pi / "skills", "disabled")
        link = self.codex / "skills/alias"
        link.parent.mkdir(parents=True)
        link.symlink_to(target.parent, target_is_directory=True)
        self.config(
            '[[skills.config]]\npath = "skills/alias/SKILL.md"\nenabled = false\n'
        )
        self.assertEqual(self.names(), [])
        self.assertNotIn("disabled", self.cli("--all"))

    def test_codex_home_override_and_disabled_directory(self):
        alternate = self.home / "alternate-codex"
        self.skill(alternate / "skills", "disabled")
        expected = self.skill(alternate / "skills", "enabled")
        alternate.joinpath("config.toml").write_text(
            '[[skills.config]]\npath = "skills/disabled"\nenabled = false\n'
        )
        self.skill(self.codex / "skills", "wrong-default")
        with patch.dict(os.environ, {"CODEX_HOME": str(alternate)}):
            self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_plugins_only_enabled_identity_and_newest_cached_version(self):
        self.config("""# A real TOML parser must handle quoted plugin identities.
[plugins."tools@market"]
enabled = true
[plugins."off@market"]
enabled = false
""")
        cache = self.codex / "plugins/cache"
        newest = self.skill(
            cache / "market/tools/1.10/skills", "plugin", "Current plugin"
        )
        self.skill(cache / "market/tools/1.9/skills", "plugin", "Stale plugin")
        self.skill(cache / "market/tools/1.9/skills", "old-only")
        self.skill(cache / "market/tools/v1.8/skills", "old-v-prefixed")
        self.skill(cache / "market/tools/staging/skills", "not-a-version")
        self.skill(cache / "market/off/1/skills", "disabled-plugin")
        self.skill(cache / "market/unconfigured/1/skills", "unrelated-plugin")
        self.skill(cache / "other/tools/99/skills", "wrong-marketplace")
        self.skill(cache / "market/tools/1.10/other", "not-a-skill-root")
        self.assertEqual([skill.path for skill in self.catalog()], [newest])

    def test_plugin_manifest_skill_roots(self):
        self.config('[plugins."tools@market"]\nenabled = true\n')
        version = self.codex / "plugins/cache/market/tools/2"
        manifest = version / ".codex-plugin/plugin.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text(json.dumps({"skills": "./special"}))
        expected = self.skill(version / "special", "declared")
        self.skill(version / "skills", "undeclared")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_project_nearest_override_beats_pi_without_ranking_stale_copy(self):
        self.skill(self.pi / "skills", "editor", "stalequasar")
        self.skill(self.repo / ".agents/skills", "editor", "Parent stalequasar")
        local = self.skill(self.cwd / ".agents/skills", "editor", "Local editor")
        self.assertEqual([skill.path for skill in self.catalog()], [local])
        self.assertEqual(router.rank_skills(self.catalog(), "stalequasar"), [])

    def test_repository_boundary_excludes_parent_and_sibling_projects(self):
        expected = self.skill(self.repo / ".agents/skills", "in-project")
        self.skill(self.repo.parent / ".agents/skills", "outside-project")
        self.skill(self.repo.parent / "sibling/.agents/skills", "sibling")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_no_git_home_catalog_remains_global_and_below_pi(self):
        self.skill(self.shared, "editor", "stalequasar")
        self.skill(self.shared, "disabled")
        expected = self.skill(self.pi / "skills", "editor", "Active editor")
        self.settings(["-skills/disabled"])
        with patch.object(router.subprocess, "run", side_effect=FileNotFoundError):
            self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_project_owned_copy_overrides_global_exclusion(self):
        self.settings(["-skills/excluded"])
        self.skill(self.pi / "skills", "excluded", "Global")
        expected = self.skill(self.repo / ".agents/skills", "excluded", "Project")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_project_owned_file_stays_owned_when_pi_links_to_it(self):
        expected = self.skill(self.repo / ".agents/skills", "excluded", "Project")
        self.settings(["-skills/excluded"])
        link = self.pi / "skills/excluded"
        link.parent.mkdir(parents=True)
        link.symlink_to(expected.parent, target_is_directory=True)
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_project_symlink_cannot_resurrect_excluded_global(self):
        self.settings(["-skills/excluded"])
        target = self.skill(self.pi / "skills", "excluded")
        link = self.repo / ".agents/skills/alias"
        link.parent.mkdir(parents=True)
        link.symlink_to(target.parent, target_is_directory=True)
        self.assertEqual(self.names(), [])

    def test_codex_disabled_file_does_not_disable_distinct_project_copy(self):
        disabled = self.skill(self.codex / "skills", "editor")
        self.config(f'[[skills.config]]\npath = "{disabled}"\nenabled = false\n')
        expected = self.skill(self.repo / ".agents/skills", "editor")
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_symlink_loops_and_duplicate_names_have_one_result(self):
        root = self.pi / "skills"
        expected = self.skill(root, "editor", folder="a")
        self.skill(root, "EDITOR", folder="b")
        (root / "loop").symlink_to(root, target_is_directory=True)
        (root / "alias").symlink_to(expected.parent, target_is_directory=True)
        self.assertEqual([skill.path for skill in self.catalog()], [expected])

    def test_opt_in_modes_do_not_route_on_incidental_description_matches(self):
        self.skill(self.pi / "skills", "caveman", "Brief concise output style")
        self.skill(
            self.pi / "skills", "i-have-adhd", "ADHD accessibility concise output"
        )
        for query in (
            "be brief",
            "concise output",
            "ADHD accessibility",
            "study caveman history",
        ):
            with self.subTest(query=query):
                self.assertEqual(router.rank_skills(self.catalog(), query), [])

    def test_opt_in_modes_explicit_triggers(self):
        self.skill(self.pi / "skills", "caveman", "Brief concise output style")
        self.skill(
            self.pi / "skills", "i-have-adhd", "ADHD accessibility concise output"
        )
        for query, expected in (
            ("/caveman explain this", "caveman"),
            ("$caveman", "caveman"),
            ("caveman mode", "caveman"),
            ("talk like caveman", "caveman"),
            ("/i-have-adhd", "i-have-adhd"),
            ("/skill:i-have-adhd", "i-have-adhd"),
            ("$i-have-adhd", "i-have-adhd"),
            ("enable adhd mode", "i-have-adhd"),
        ):
            with self.subTest(query=query):
                self.assertEqual(
                    [s.name for _, s in router.rank_skills(self.catalog(), query)],
                    [expected],
                )

    def test_disable_model_invocation_requires_exact_explicit_command(self):
        self.skill(
            self.pi / "skills",
            "manual",
            "Database migrations",
            extra='disable-model-invocation: "true" # opt-in\n',
        )
        self.skill(self.codex / "skills", "manual", "Database migrations")
        for query in ("database migrations", "manual", "/manual-extra", "/tmp/manual"):
            with self.subTest(query=query):
                self.assertEqual(router.rank_skills(self.catalog(), query), [])
        for query in ("/manual", "$manual", "/skill:manual"):
            with self.subTest(query=query):
                self.assertEqual(
                    [s.name for _, s in router.rank_skills(self.catalog(), query)],
                    ["manual"],
                )

    def test_cli_all_is_deduplicated_and_shows_explicit_only_not_disabled(self):
        self.skill(self.pi / "skills", "caveman", "Brief output")
        self.skill(self.codex / "skills", "caveman", "Stale brief output")
        self.skill(self.pi / "skills", "i-have-adhd", "ADHD output")
        self.skill(
            self.pi / "skills", "manual", extra="disable-model-invocation: true\n"
        )
        self.skill(self.pi / "skills", "disabled")
        self.settings(["-skills/disabled"])
        output = self.cli("--all")
        self.assertIn("Discovered 3 skills; showing 3 match(es)", output)
        self.assertEqual(output.count("- caveman\n"), 1)
        self.assertIn("- i-have-adhd\n", output)
        self.assertIn("- manual\n", output)
        self.assertNotIn("Stale", output)
        self.assertNotIn("disabled", output)
        self.assertIn("No matching", self.cli("brief output"))
        self.assertIn("- caveman score=", self.cli("/caveman"))

    def test_cli_limit_and_required_query(self):
        self.skill(self.pi / "skills", "alpha", "Database")
        self.skill(self.pi / "skills", "beta", "Database")
        self.assertIn("showing 1 match(es)", self.cli("--limit", "1", "database"))
        with (
            contextlib.redirect_stderr(io.StringIO()),
            self.assertRaises(SystemExit) as error,
        ):
            self.cli()
        self.assertEqual(error.exception.code, 2)

    def test_invalid_config_fails_closed(self):
        self.skill(self.codex / "skills", "should-not-leak")
        self.config("[invalid")
        with self.assertRaises(ValueError):
            self.catalog()
        with (
            contextlib.redirect_stderr(io.StringIO()),
            self.assertRaises(SystemExit) as error,
        ):
            self.cli("--all")
        self.assertEqual(error.exception.code, 2)

    def test_frontmatter_block_description_and_false_gate(self):
        path = self.pi / "skills/block/SKILL.md"
        path.parent.mkdir(parents=True)
        path.write_text(
            "---\nname: block\ndescription: >-\n  Database\n  migrations\ndisable-model-invocation: false\n---\n"
        )
        skill = self.catalog()[0]
        self.assertEqual(skill.description, "Database migrations")
        self.assertFalse(skill.disable_model_invocation)
        self.assertEqual(router.rank_skills([skill], "database")[0][1], skill)


if __name__ == "__main__":
    unittest.main()
