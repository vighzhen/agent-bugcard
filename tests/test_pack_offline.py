"""通过命令行验证浏览器离线包，不处理真实用户日志。"""

import subprocess
import sys
import unittest
import warnings
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / 'scripts/pack-offline.py'


class OfflinePackageTest(unittest.TestCase):
    def run_pack(self, *args, script=PACK):
        return subprocess.run(
            [sys.executable, str(script), *map(str, args)],
            cwd=ROOT, capture_output=True, text=True, check=False,
        )

    def test_lf_and_crlf_checkouts_generate_identical_archives(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            output = []
            scripts = []
            inputs = {
                'docs/index.html': '<p>离线</p>\n<p>offline</p>\n'.encode(),
                'LICENSE': b'Synthetic\nLicense\n',
            }
            for name, ending in (('lf', b'\n'), ('crlf', b'\r\n')):
                root = base / name
                (root / 'docs').mkdir(parents=True)
                (root / 'scripts').mkdir()
                script = root / 'scripts/pack-offline.py'
                copyfile(PACK, script)
                for path, content in inputs.items():
                    (root / path).write_bytes(content.replace(b'\n', ending))
                archive = root / 'test.zip'
                result = self.run_pack(archive, script=script)
                self.assertEqual(result.returncode, 0, result.stderr)
                output.append(archive)
                scripts.append(script)
                for path, content in inputs.items():
                    self.assertEqual((root / path).read_bytes(), content.replace(b'\n', ending))

            self.assertEqual(output[0].read_bytes(), output[1].read_bytes())
            result = self.run_pack('--check', output[0], script=scripts[1])
            self.assertEqual(result.returncode, 0, result.stderr)
            with ZipFile(output[1]) as archive:
                self.assertEqual(archive.read('agent-bugcard.html'), inputs['docs/index.html'])
                self.assertEqual(archive.read('LICENSE'), inputs['LICENSE'])

    def test_verified_bundle_and_rejected_variants(self):
        with TemporaryDirectory() as directory:
            archive = Path(directory) / 'test.zip'
            self.assertEqual(self.run_pack(archive).returncode, 0)
            self.assertEqual(self.run_pack('--check', archive).returncode, 0)
            with ZipFile(archive) as package:
                files = [(name, package.read(name)) for name in package.namelist()]
            self.assertEqual({name for name, _ in files}, {
                'agent-bugcard.html', 'README.txt', 'LICENSE',
            })

            cases = {
                'extra': files + [('synthetic-extra.jsonl', b'{}\n')],
                'missing': [item for item in files if item[0] != 'README.txt'],
                'duplicate': files + files[:1],
                'stale': [
                    (name, b'stale') if name == 'README.txt' else (name, value)
                    for name, value in files
                ],
                'wrong-license': [
                    (name, b'wrong') if name == 'LICENSE' else (name, value)
                    for name, value in files
                ],
            }
            for case, entries in cases.items():
                with self.subTest(case=case):
                    with warnings.catch_warnings(), ZipFile(archive, 'w') as package:
                        warnings.filterwarnings('ignore', message='Duplicate name:')
                        for name, value in entries:
                            package.writestr(name, value)
                    result = self.run_pack('--check', archive)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn('Offline ZIP', result.stderr)
                    self.assertNotIn('synthetic-extra', result.stderr)
            archive.write_bytes(b'not a ZIP')
            result = self.run_pack('--check', archive)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('corrupt', result.stderr)
