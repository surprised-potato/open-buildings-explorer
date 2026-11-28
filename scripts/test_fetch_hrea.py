import unittest

from fetch_hrea import ORIGIN_X, ORIGIN_Y, PIXEL, src_window, url


class WindowTests(unittest.TestCase):
    def test_window_covers_the_bbox_on_whole_pixels(self):
        bbox = (122.3, 9.35, 123.65, 11.1)
        x0, y0, w, h = src_window(bbox)
        self.assertLessEqual(ORIGIN_X + x0 * PIXEL, bbox[0])
        self.assertGreaterEqual(ORIGIN_X + (x0 + w) * PIXEL, bbox[2])
        self.assertGreaterEqual(ORIGIN_Y - y0 * PIXEL, bbox[3])
        self.assertLessEqual(ORIGIN_Y - (y0 + h) * PIXEL, bbox[1])
        self.assertLess(w * PIXEL - (bbox[2] - bbox[0]), 2 * PIXEL)

    def test_url(self):
        self.assertTrue(url("set_lightscore", 2020).endswith("HREAv1.1_COGs/PHL/PHL/set_lightscore/PHL_set_lightscore_2020.tif"))


if __name__ == "__main__":
    unittest.main()
