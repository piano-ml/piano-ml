# scripts/theoretical_keys.py
"""Respells the "theoretical" keys of a MusicXML score: more than 7 sharps or flats.

MusicXML accepts any <fifths>, but the renderers do not: OSMD's VexFlow throws on E# minor (8 sharps) and the
score is not shown. A key of 8 sharps sounds the same as one of 4 flats (G# major is Ab major): such a part is
respelled a diminished second up (G# -> Ab, E# -> F, B# -> C), one of 8 flats or more a diminished second down
(Fb -> E). The key, the notes and the chord symbols are respelled, but a note never takes more accidentals than it
had (a D natural stays one, not an E double-flat); the sound does not change.

Usage: python scripts/theoretical_keys.py <musicxml>  (rewrites the file when it has such a key)
"""
import sys
import xml.etree.ElementTree as ET

STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
SEMITONES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
ACCIDENTALS = {-2: 'flat-flat', -1: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp'}
MAX_FIFTHS = 7


def _local_name(tag):
    return tag.split('}')[-1] if '}' in tag else tag


def _child(elem, name):
    for child in elem:
        if _local_name(child.tag) == name:
            return child
    return None


def _number(elem, default=0.0):
    try:
        return float(elem.text) if elem is not None and elem.text else default
    except ValueError:
        return default


def _format_alter(alter):
    return str(int(alter)) if alter == int(alter) else str(alter)


def respell(step, alter, octave, direction):
    """The same pitch, one letter up (direction 1) or down (-1): (step, alter, octave)."""
    index = STEPS.index(step) + direction
    new_octave = octave + (index // len(STEPS))
    new_step = STEPS[index % len(STEPS)]
    pitch = SEMITONES[step] + alter + 12 * octave
    return new_step, pitch - SEMITONES[new_step] - 12 * new_octave, new_octave


def _respell_step(elem, step_name, alter_name, direction, octave_name=None):
    """Respells a <pitch> (with its octave) or a chord root/bass (no octave) in place."""
    step_elem = _child(elem, step_name)
    if step_elem is None or (step_elem.text or '').strip() not in SEMITONES:
        return None
    alter_elem = _child(elem, alter_name)
    octave_elem = _child(elem, octave_name) if octave_name else None
    old_alter = _number(alter_elem)
    step, alter, octave = respell(step_elem.text.strip(), old_alter, int(_number(octave_elem, 4)), direction)
    if abs(alter) > abs(old_alter):
        return None  # a note foreign to the key keeps its spelling: D natural, not E double-flat
    step_elem.text = step
    if alter_elem is None:
        alter_elem = ET.Element(alter_name)
        elem.insert(list(elem).index(step_elem) + 1, alter_elem)
    alter_elem.text = _format_alter(alter)
    if octave_elem is not None:
        octave_elem.text = str(octave)
    return alter


def _respell_note(note, direction):
    pitch = _child(note, 'pitch')
    if pitch is None:
        return
    alter = _respell_step(pitch, 'step', 'alter', direction, 'octave')
    accidental = _child(note, 'accidental')
    if accidental is not None and alter in ACCIDENTALS:
        accidental.text = ACCIDENTALS[alter]


def _respell_harmony(harmony, direction):
    for name in ('root', 'bass'):
        part = _child(harmony, name)
        if part is not None:
            _respell_step(part, f'{name}-step', f'{name}-alter', direction)


def _direction(fifths):
    """1 to respell sharps as flats, -1 flats as sharps, 0 for a key renderers know."""
    if fifths > MAX_FIFTHS:
        return 1
    if fifths < -MAX_FIFTHS:
        return -1
    return 0


def _respell_part(part):
    """Walks the part in order: the key in force decides how each note and chord symbol is respelled."""
    direction = 0
    count = 0
    for measure in part:
        for elem in measure:
            name = _local_name(elem.tag)
            if name == 'attributes':
                for key in elem:
                    fifths = _child(key, 'fifths') if _local_name(key.tag) == 'key' else None
                    if fifths is None:
                        continue
                    direction = _direction(int(_number(fifths)))
                    if direction:
                        fifths.text = str(int(_number(fifths)) - 12 * direction)
                        count += 1
            elif direction and name == 'note':
                _respell_note(elem, direction)
            elif direction and name == 'harmony':
                _respell_harmony(elem, direction)
    return count


def respell_theoretical_keys(root):
    """Respells every part whose key has more than 7 sharps or flats; returns how many keys were changed."""
    return sum(_respell_part(part) for part in root.iter() if _local_name(part.tag) == 'part')


def main(path):
    tree = ET.parse(path)
    count = respell_theoretical_keys(tree.getroot())
    if count:
        tree.write(path, encoding='utf-8', xml_declaration=True)
    print(f"Respelled {count} theoretical key(s)")


if __name__ == '__main__':
    if len(sys.argv) != 2:
        print("Usage: python scripts/theoretical_keys.py <musicxml>")
        sys.exit(1)
    main(sys.argv[1])
