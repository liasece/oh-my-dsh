"""旧 profile 迁移只在临时副本上验证。运行 python3 -B test/test_migrate_profile.py。"""

import json
import os
import runpy
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'tools' / 'migrate-profile.py'
PATCH = """- id: peak-valley-model
  name: 'dsh-peak-valley-model'
  config:
    enabled: false
    timeline:
      - old
    sessions:
      alpha: true
      beta: false
    lastToggle:
      on: true
      at: 42
  disabled: false
- id: unrelated
  config:
    value: preserved
"""
BUNDLES = ['other', 'dsh-prompt-history', 'extra', 'dsh-peak-valley-model', 'dsh-prompt-candidates']


class MigrationTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.yml = self.root / 'cordis.patch.yml'
        self.yml.write_text(PATCH, encoding='utf-8')
        self.pkg = self.root / 'package.json'
        self.pkg.write_text(json.dumps({
            'dependencies': {key: 'link:test' for key in BUNDLES},
            'dsh': {'profile': {'bundles': BUNDLES}},
        }), encoding='utf-8')

    def invoke(self, *options):
        with patch.object(sys, 'argv', [str(SCRIPT), str(self.root), *options]):
            runpy.run_path(str(SCRIPT), run_name='__main__')

    def snapshot(self):
        return {path.name: path.read_bytes() for path in self.root.iterdir()}

    def test_dry_run_validates_without_writing(self):
        before = self.snapshot()
        self.invoke('--dry-run')
        self.assertEqual(before, self.snapshot())
        self.pkg.write_text('{}')
        with self.assertRaises(SystemExit):
            self.invoke('--dry-run')

    def test_invalid_package_never_modifies_patch(self):
        for invalid in ['{', '{}', '{"dsh":{"profile":{"bundles":"wrong"}}}',
                        '{"dependencies":[],"dsh":{"profile":{"bundles":["dsh-peak-valley-model"]}}}',
                        '{"dsh":{"profile":{"bundles":[]}}}']:
            with self.subTest(invalid=invalid):
                self.pkg.write_text(invalid)
                before = self.snapshot()
                with self.assertRaises(SystemExit):
                    self.invoke()
                self.assertEqual(before, self.snapshot())

    def test_unsupported_or_ambiguous_config_is_untouched(self):
        for text in [PATCH + PATCH, PATCH + '- id: oh-my-dsh\n',
                     PATCH + '- id: dsh-prompt-candidates\n  config:\n    enabled: false\n',
                     PATCH.replace('    sessions:', '    nested:\n      sessions: {}'),
                     PATCH.replace('sessions:', 'sessions: []'),
                     PATCH.replace('alpha: true', 'alpha: invalid')]:
            with self.subTest(text=text):
                self.yml.write_text(text, encoding='utf-8')
                before = self.snapshot()
                with self.assertRaises(SystemExit):
                    self.invoke()
                self.assertEqual(before, self.snapshot())

    def test_inline_sessions_and_comments_preserve_other_fields(self):
        text = PATCH.replace('sessions:\n      alpha: true\n      beta: false',
                             'sessions: {alpha: true, beta: false}  # overrides\n# defaults')
        self.yml.write_bytes(text.replace('\n', '\r\n').encode())
        self.invoke()
        result = self.yml.read_bytes()
        self.assertIn(b'      sessions: {alpha: true, beta: false}  # overrides\r\n', result)
        self.assertIn(b'      lastToggle:\r\n        on: true\r\n', result)
        self.assertIn(b'  disabled: false\r\n- id: unrelated\r\n', result)

    def test_preserves_session_state_and_row_fields(self):
        self.yml.write_text(PATCH.replace('- id: peak-valley-model', "- id: 'dsh-peak-valley-model'"))
        self.invoke()
        text = self.yml.read_text()
        self.assertIn('    peakValley:\n      enabled: true\n      sessions:\n        alpha: true\n'
                      '        beta: false\n      lastToggle:\n        on: true\n        at: 42\n', text)
        self.assertTrue(text.endswith(PATCH[PATCH.index('  disabled:'):]))
        self.assertNotIn('timeline:', text)
        self.assertNotIn('history:', text)
        package = json.loads(self.pkg.read_text())
        self.assertEqual(package['dsh']['profile']['bundles'], ['other', 'oh-my-dsh', 'extra'])
        self.assertEqual(package['dependencies'], {
            'oh-my-dsh': 'link:' + str(SCRIPT.parents[1]), 'other': 'link:test', 'extra': 'link:test',
        })

    def test_second_replace_failure_restores_original_bytes(self):
        replace = os.replace
        def fail_package(source, target):
            if Path(target) == self.pkg:
                raise OSError('simulated failure')
            return replace(source, target)
        before = self.snapshot()
        with patch.object(os, 'replace', fail_package), self.assertRaisesRegex(SystemExit, 'simulated failure'):
            self.invoke()
        self.assertEqual(before, self.snapshot())


if __name__ == '__main__':
    unittest.main()
