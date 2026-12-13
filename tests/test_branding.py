from unittest import TestCase
from PIL import Image

from sigurmark.paths import BRANDING, application_icon


class BrandingTests(TestCase):
    def test_logo_has_no_white_matte(self):
        with Image.open(BRANDING / 'SigurMark.png') as logo:
            alpha = logo.getchannel('A')
            self.assertEqual(alpha.getextrema(), (0, 255))
            self.assertEqual(alpha.getpixel((0, 0)), 0)
            # The space inside the upper arch must also be clear.
            self.assertEqual(alpha.getpixel((logo.width // 2, logo.height // 7)), 0)
            self.assertGreater(sum(alpha.histogram()[1:-1]), 0)

    def test_platform_icons_are_square_and_transparent(self):
        for platform, expected in [('darwin', 'ICNS'), ('win32', 'ICO'), ('linux', 'PNG')]:
            with self.subTest(platform=platform), Image.open(application_icon(platform)) as icon:
                self.assertEqual(icon.format, expected)
                self.assertEqual(icon.width, icon.height)
                self.assertGreaterEqual(icon.width, 256)
                self.assertEqual(icon.convert('RGBA').getchannel('A').getextrema(), (0, 255))
