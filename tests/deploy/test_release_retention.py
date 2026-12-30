import importlib.util
import os
from pathlib import Path
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location('retention', Path(__file__).resolve().parents[2] / 'deploy/preview-release-retention.py')
retention = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(retention)


class RetentionTest(unittest.TestCase):
    def test_running_pinned_staging_rollback_and_unknown_paths_are_preserved(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            releases = root / '.openpbl-runtime/releases'
            for i in range(10):
                folder = releases / str(i)
                (folder / '.next-build').mkdir(parents=True)
                (folder / '.next-build/BUILD_ID').write_text(str(i))
                (folder / 'server.js').write_bytes(b'x' * 100)
                marker = folder / '.release-ready'
                marker.write_text(str(i))
                os.utime(marker, (100 + i, 100 + i))
            (releases / 'unknown').symlink_to(root)
            (releases / 'broken').mkdir()
            (root / 'proc/1/fd').mkdir(parents=True)
            (root / 'proc/1/cwd').symlink_to(releases / '1')
            (root / 'proc/1/fd/9').symlink_to(releases / '2/server.js')
            (root / 'config/openpbl').mkdir(parents=True)
            (root / 'config/openpbl/site.env').write_text('OPENPBL_RUNTIME_BUILD_ID=3\n')
            (root / '.next-build').mkdir()
            (root / '.next-build/BUILD_ID').write_text('4')
            snapshot = retention.preview(root, root / 'config', root / 'proc', ['5'], 30, 50 * 86400)
            self.assertTrue(snapshot['previewOnly'])
            self.assertEqual([r['buildId'] for r in snapshot['releases'] if not r['retain']], ['0', '6'])
            self.assertGreater(snapshot['reviewCandidateBytes'], 0)
            self.assertEqual(len(list(releases.iterdir())), 12)
            self.assertEqual((releases / '0/server.js').read_bytes(), b'x' * 100)


if __name__ == '__main__':
    unittest.main()
