"""Isolated native alias synchronization tests (no real home or network)."""

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("sync-pi-skills.py")
spec = importlib.util.spec_from_file_location("sync_pi_skills", SCRIPT)
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class SyncTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.pi = self.home / ".pi/agent"
        self.codex = self.home / ".codex"
        self.pi.mkdir(parents=True)
        (self.pi / "settings.json").write_text('{"skills": ["-skills/disabled"]}')
        env = patch.dict(os.environ, {"HOME": str(self.home)}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def skill(self, root, name):
        path = root / name / "SKILL.md"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f"---\nname: {name}\ndescription: Fixture\n---\n")
        return path

    def run_sync(self, *arguments):
        with (
            patch.object(sys, "argv", [str(SCRIPT), *arguments]),
            contextlib.redirect_stdout(io.StringIO()) as output,
        ):
            sync.main()
        return output.getvalue()

    def test_preview_is_non_mutating(self):
        self.skill(self.pi / "skills", "example")
        self.assertIn("Preview only", self.run_sync())
        self.assertFalse(self.codex.exists())

    def test_apply_uses_real_source_and_preserves_old_copy(self):
        source = self.skill(self.home / "source", "example")
        mirror = self.pi / "skills/example"
        mirror.mkdir(parents=True)
        (mirror / "SKILL.md").symlink_to(source)
        old = self.skill(self.codex / "skills", "example")
        old.write_text("---\nname: example\ndescription: Old copy\n---\n")
        self.skill(self.pi / "skills", "disabled")
        self.run_sync("--apply")
        alias = self.codex / "skills/example"
        self.assertTrue(alias.is_symlink())
        self.assertEqual(alias.resolve(), source.parent.resolve())
        backups = list((self.codex / "backups").glob("*/example/SKILL.md"))
        self.assertEqual(len(backups), 1)
        self.assertIn("Old copy", backups[0].read_text())
        self.assertFalse((self.codex / "skills/disabled").exists())
        self.assertIn("changes: 0", self.run_sync("--apply"))

    def test_positive_codex_source_is_not_replaced_by_self_symlink(self):
        source = self.skill(self.codex / "skills", "caveman")
        (self.pi / "settings.json").write_text(
            json.dumps({"skills": [str(source.parent)]})
        )
        self.run_sync("--apply")
        self.assertFalse(source.parent.is_symlink())
        self.assertTrue(source.is_file())
        self.assertIn("changes: 0", self.run_sync("--apply"))


if __name__ == "__main__":
    unittest.main()
