from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image

from sigurmark.services import inference


class InferenceTests(unittest.TestCase):
    def test_only_approved_weights_and_classes_produce_proposals(self):
        with TemporaryDirectory() as name:
            root = Path(name)
            weights = root / 'weights.pt'
            weights.write_bytes(b'validated fixture')
            frame = root / 'кадр.png'
            Image.new('RGB', (32, 24), 'blue').save(frame)
            service = inference.InferenceService(root, weights, root, root)
            self.assertFalse(service.capabilities()['available'])
            with self.assertRaises(inference.InferenceError):
                service.detect_image(frame)

            def box(index, confidence):
                return SimpleNamespace(
                    cls=[SimpleNamespace(item=lambda: index)],
                    conf=[SimpleNamespace(item=lambda: confidence)],
                    xyxy=[SimpleNamespace(tolist=lambda: [-2, 5, 28, 40])],
                )
            model = unittest.mock.Mock(return_value=[SimpleNamespace(boxes=[
                box(0, .74), box(0, .2), box(1, .95),
            ])])
            model.names = ['person', 'unvalidated']
            checksum = sha256(weights.read_bytes()).hexdigest()
            with patch.dict(inference.VALIDATED_PROFILES, {checksum: {'person': ('Человек', .5)}}):
                with patch.object(service, '_load_model', return_value=model):
                    result = service.detect_image(frame)
                    self.assertEqual(len(result['shapes']), 1)
                    proposal = result['shapes'][0]
                    self.assertEqual(proposal['confidence'], .74)
                    self.assertEqual((proposal['x'], proposal['y'], proposal['width'], proposal['height']),
                                     (0, 5, 28, 19))
                    self.assertEqual(result['model']['version'], f'sha256:{checksum}')
                    self.assertNotIn('threat_status', result)
                    model.side_effect = RuntimeError('Model fixture failure')
                    with self.assertRaisesRegex(inference.InferenceError, 'не смогла'):
                        service.detect_image(frame)
                weights.write_bytes(b'substituted model')
                self.assertFalse(service.capabilities()['available'])
