import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import cv2

from media import VideoError, VideoFiles
from storage import WorkspacePaths


class VideoFilesTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.workspace = WorkspacePaths(Path(scratch.name) / 'project')
        self.workspace.create()
        self.media = VideoFiles(self.workspace)

    def test_incomplete_upload_is_discarded(self):
        old = self.workspace.video / 'source_video.mp4'
        old.write_bytes(b'old source')
        with self.assertRaisesRegex(VideoError, 'прервалась'):
            with self.media.stage_upload(io.BytesIO(b'incomplete'), 20, 'broken.mp4'):
                self.fail('Incomplete upload reached publication')
        self.assertEqual(list(self.workspace.video.iterdir()), [old])
        self.assertEqual(old.read_bytes(), b'old source')
        self.assertEqual(list(self.workspace.workspace.glob('.video-*')), [])

    def test_video_returns_metadata_and_uniform_frames(self):
        demo = Path(__file__).resolve().parents[1] / 'demo_video.mp4'
        with demo.open('rb') as source:
            with self.media.stage_upload(source, demo.stat().st_size, 'Тестовое видео.mp4') as (staged, meta):
                self.assertEqual(meta['original_filename'], 'Тестовое видео.mp4')
                self.assertNotIn('local_path', meta)
                self.assertEqual(meta['total_frames'], 30)
                with self.media.stage_frames(staged, 3) as (frames, folder):
                    self.assertEqual([frame['frame_idx'] for frame in frames], [0, 14, 29])
                    self.assertTrue(all((folder / frame['name']).is_file() for frame in frames))
        self.assertEqual(list(self.workspace.frames.iterdir()), [])
        self.assertEqual(list(self.workspace.video.iterdir()), [])

    def test_consecutive_decode_matches_seeking_to_each_frame(self):
        demo = Path(__file__).resolve().parents[1] / 'demo_video.mp4'
        capture = cv2.VideoCapture(str(demo))
        try:
            with self.media.stage_frames(demo, 'all') as (frames, folder):
                self.assertEqual(len(frames), 30)
                for frame in frames:
                    capture.set(cv2.CAP_PROP_POS_FRAMES, frame['frame_idx'])
                    read, expected = capture.read()
                    self.assertTrue(read)
                    encoded, jpeg = cv2.imencode('.jpg', expected, [cv2.IMWRITE_JPEG_QUALITY, 95])
                    self.assertTrue(encoded)
                    self.assertEqual((folder / frame['name']).read_bytes(), jpeg.tobytes())
        finally:
            capture.release()


if __name__ == '__main__':
    unittest.main()
