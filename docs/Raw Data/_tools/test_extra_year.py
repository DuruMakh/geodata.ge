"""Tests for extra_year.add_year_column on real archived workbooks. Run: python3 -I -m unittest discover -s "docs/Raw Data/_tools"."""

import io
import re
import sys
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from extra_year import _find_heading, _parse_cells, _shared_strings, _sheet_paths, add_year_column  # noqa: E402

RAW = Path(__file__).resolve().parents[1]
ACROSS = RAW / 'Health/geostat-health-annual/official/Main-characteristics-of-public-health.xlsx'
DOWN = RAW / 'Health/geostat-health-annual/official/Emergent-Medical-Care.xlsx'


def cells_of(data, sheet_index=0):
    zf = ZipFile(io.BytesIO(data))
    _, strings = _shared_strings(zf)
    _, part = _sheet_paths(zf)[sheet_index]
    return _parse_cells(zf.read(part).decode('utf-8'), strings), zf


class AddYearColumn(unittest.TestCase):
    def test_years_across_gain_a_column_copying_the_last_year(self):
        before, _ = cells_of(ACROSS.read_bytes())
        axis, row, last, year = _find_heading(before)
        printed = max(int(float(text)) for (_, r), (_, _, text) in before.items() if r == 2 and re.fullmatch(r'(19|20)\d\d(\.0+)?', text.strip()))
        self.assertEqual((axis, row, year), ('across', 2, printed))  # the newest year the file's heading row prints
        after, zf = cells_of(add_year_column(ACROSS.read_bytes()))
        self.assertEqual(_find_heading(after), ('across', 2, last + 1, printed + 1))
        rows = {r for (_, r) in before}
        for r in rows:
            if (last, r) in before and r != row:
                self.assertEqual(after[(last + 1, r)][2], before[(last, r)][2], f'row {r}')
            for (c, rr), cell in before.items():
                if rr == r and c <= last:
                    self.assertEqual(after[(c, r)][2], cell[2])
                if rr == r and c > last:
                    self.assertEqual(after[(c + 1, r)][2], cell[2])
        self.assertEqual(zf.namelist(), ZipFile(ACROSS).namelist())

    def test_years_down_gain_a_row_copying_the_last_year(self):
        before, _ = cells_of(DOWN.read_bytes())
        axis, col, last, year = _find_heading(before)
        self.assertEqual(axis, 'down')
        after, _ = cells_of(add_year_column(DOWN.read_bytes()))
        self.assertEqual(_find_heading(after), ('down', col, last + 1, year + 1))
        for (c, r), cell in before.items():
            if r == last and c != col:
                self.assertEqual(after[(c, last + 1)][2], cell[2])
            self.assertEqual(after[(c, r + 1 if r > last else r)][2], cell[2])

    def test_an_unknown_sheet_is_refused(self):
        with self.assertRaises(ValueError):
            add_year_column(ACROSS.read_bytes(), sheet='no such sheet')


if __name__ == '__main__':
    unittest.main()
