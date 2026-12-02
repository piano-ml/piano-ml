"""Run from backend/: python3 -m unittest discover -s scripts/tests -p 'test_*.py' (CI runs it: .github/workflows/test.yaml)"""
import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from theoretical_keys import respell, respell_theoretical_keys  # noqa: E402

SEMITONES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def midi(step, alter, octave):
    return SEMITONES[step] + alter + 12 * (octave + 1)


def score(fifths, notes, harmony=''):
    """One part, one measure: a key and notes given as (step, alter or None, octave, accidental or None)."""
    body = ''
    for step, alter, octave, accidental in notes:
        alter_xml = f'<alter>{alter}</alter>' if alter is not None else ''
        accidental_xml = f'<accidental>{accidental}</accidental>' if accidental else ''
        body += (f'<note><pitch><step>{step}</step>{alter_xml}<octave>{octave}</octave></pitch>'
                 f'<duration>1</duration>{accidental_xml}</note>')
    return ET.fromstring(
        f'<score-partwise><part id="P1"><measure number="1"><attributes><key><fifths>{fifths}</fifths>'
        f'<mode>minor</mode></key></attributes>{harmony}{body}<note><rest/><duration>1</duration></note>'
        f'</measure></part></score-partwise>')


def pitches(root):
    return [(p.findtext('step'), float(p.findtext('alter') or 0), int(p.findtext('octave'))) for p in root.iter('pitch')]


class RespellTest(unittest.TestCase):

    def test_keeps_the_pitch_one_letter_up_or_down(self):
        self.assertEqual(respell('G', 1, 4, 1), ('A', -1, 4))
        self.assertEqual(respell('E', 1, 4, 1), ('F', 0, 4))
        self.assertEqual(respell('B', 1, 4, 1), ('C', 0, 5))
        self.assertEqual(respell('F', 2, 4, 1), ('G', 0, 4))
        self.assertEqual(respell('F', -1, 4, -1), ('E', 0, 4))
        self.assertEqual(respell('C', -1, 5, -1), ('B', 0, 4))

    def test_eight_sharps_become_four_flats_and_sound_the_same(self):
        notes = [('E', 1, 4, None), ('G', 1, 4, 'sharp'), ('B', 1, 3, None), ('C', 2, 5, 'double-sharp'), ('D', None, 4, 'natural')]
        root = score(8, notes)
        before = [midi(*p) for p in pitches(root)]

        self.assertEqual(respell_theoretical_keys(root), 1)

        self.assertEqual(root.findtext('.//fifths'), '-4')
        self.assertEqual(root.findtext('.//mode'), 'minor')
        self.assertEqual([midi(*p) for p in pitches(root)], before)
        self.assertEqual(pitches(root)[:4], [('F', 0, 4), ('A', -1, 4), ('C', 0, 4), ('D', 0, 5)])
        self.assertEqual(pitches(root)[4], ('D', 0, 4))  # foreign to the key: kept, not E double-flat
        self.assertEqual([a.text for a in root.iter('accidental')], ['flat', 'natural', 'natural'])

    def test_eight_flats_become_four_sharps(self):
        root = score(-8, [('F', -1, 4, None), ('B', -2, 3, None), ('G', 1, 4, 'sharp')])
        before = [midi(*p) for p in pitches(root)]

        self.assertEqual(respell_theoretical_keys(root), 1)

        self.assertEqual(root.findtext('.//fifths'), '4')
        self.assertEqual([midi(*p) for p in pitches(root)], before)
        self.assertEqual(pitches(root), [('E', 0, 4), ('A', 0, 3), ('G', 1, 4)])

    def test_respells_chord_symbols(self):
        harmony = ('<harmony><root><root-step>G</root-step><root-alter>1</root-alter></root><kind>minor</kind>'
                   '<bass><bass-step>B</bass-step></bass></harmony>')
        root = score(8, [], harmony)

        respell_theoretical_keys(root)

        self.assertEqual((root.findtext('.//root-step'), root.findtext('.//root-alter')), ('A', '-1'))
        self.assertEqual((root.findtext('.//bass-step'), root.findtext('.//bass-alter')), ('B', None))  # foreign: kept

    def test_leaves_the_keys_renderers_know(self):
        for fifths in (7, 0, -7):
            root = score(fifths, [('G', 1, 4, 'sharp')])
            self.assertEqual(respell_theoretical_keys(root), 0)
            self.assertEqual(root.findtext('.//fifths'), str(fifths))
            self.assertEqual(pitches(root), [('G', 1, 4)])

    def test_respells_only_while_the_theoretical_key_is_in_force(self):
        root = ET.fromstring(
            '<score-partwise><part id="P1">'
            '<measure number="1"><attributes><key><fifths>8</fifths></key></attributes>'
            '<note><pitch><step>G</step><alter>1</alter><octave>4</octave></pitch></note></measure>'
            '<measure number="2"><attributes><key><fifths>2</fifths></key></attributes>'
            '<note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch></note></measure>'
            '</part></score-partwise>')

        self.assertEqual(respell_theoretical_keys(root), 1)

        self.assertEqual(pitches(root), [('A', -1, 4), ('F', 1, 4)])
        self.assertEqual([f.text for f in root.iter('fifths')], ['-4', '2'])


if __name__ == '__main__':
    unittest.main()
