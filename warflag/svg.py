"""Passive SVG subset shared with the workshop. Only paint can use local url(#id)."""

import json
import re
from pathlib import Path
from xml.etree import ElementTree


_POLICY = json.loads(Path(__file__).with_name('svg-policy.json').read_text(encoding='utf-8'))
_NS = '{' + _POLICY['namespace'] + '}'
_ELEMENTS = {_NS + name for name in _POLICY['elements']}
_ATTRIBUTES = {name: re.compile(group['pattern']) for group in _POLICY['attributes']
               for name in group['names']}


def is_static_svg(raw: bytes) -> bool:
    try:
        text = raw.decode('utf-8-sig')
        # Reject DTDs, entities, processing instructions and alternate XML encodings
        # before parsing. A bare UTF-8 document is sufficient for embedded art.
        if '\0' in text or '<?' in text or '<!' in text or text.count('<') > 2 * _POLICY['maxElements']:
            return False
        root = ElementTree.fromstring(text)
    except (ValueError, ElementTree.ParseError):
        return False
    if root.tag != _NS + 'svg':
        return False

    stack = [(root, 1)]
    count = 0
    while stack:
        element, depth = stack.pop()
        count += 1
        if count > _POLICY['maxElements'] or depth > _POLICY['maxDepth']:
            return False
        if element is not root and element.tag not in _ELEMENTS:
            return False
        for name, value in element.items():
            pattern = _ATTRIBUTES.get(name)
            if not pattern or not pattern.fullmatch(value.strip()):
                return False
        stack.extend((child, depth + 1) for child in element)
    return True
