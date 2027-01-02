"""Static SVGs must survive as vector art, never as active documents."""

import base64
import unittest

import json
from pathlib import Path
from warflag.rules import MAX_IMAGE_BYTES, validate_entity_file, validate_pack


def fixture_pack():
    return json.loads(Path(__file__).with_name('mechanics.json').read_text('utf8'))


def document(content):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">{content}</svg>'


def uri(raw):
    return 'data:image/svg+xml;base64,' + base64.b64encode(raw).decode('ascii')


class SvgTests(unittest.TestCase):
    def test_static_art_in_pack_and_entity_files(self):
        svg = document('''<title>陆军</title>
          <defs><linearGradient id="paint" x2="100%" gradientTransform="rotate(30)">
            <stop stop-color="#ffeeaa"/><stop offset="1" stop-color="rgb(2,3,4)"/>
          </linearGradient></defs>
          <g transform="translate(4, 4) scale(.9)" fill="url(#paint)" stroke="none">
            <path d="M2 1L32 27h-40z"/><circle r="9"/><text font-weight="600">一</text>
          </g>''')
        data = uri(svg.encode())
        pack = fixture_pack()
        for kind, key in (('unit', 'icon'), ('card', 'art'), ('country', 'icon'), ('country', 'back')):
            item = pack[{'unit': 'units', 'card': 'cards', 'country': 'countries'}[kind]][0]
            item[key] = data
            validate_entity_file({'version': 1, 'kind': kind, 'data': item})
            self.assertEqual(item[key], data)
        validate_pack(pack)

    def check_rejected(self, raw):
        item = fixture_pack()['units'][0]
        item['icon'] = uri(raw)
        with self.assertRaisesRegex(ValueError, 'icon'):
            validate_entity_file({'version': 1, 'kind': 'unit', 'data': item})

    def test_rejects_unsafe_elements_attributes_and_resources(self):
        for content in (
            '<script/>', '<animate/>', '<foreignObject/>', '<style/>', '<g onload="x"/>',
            '<rect style="fill:red"/>', '<use href="#x"/>', '<image href="data:image/png;base64,"/>',
            '<path fill="url(https://example.com)"/>', '<g stroke="u&#114;l(//example.com)"/>',
            '<g fill="url(#g) red"/>', '<g xml:base="https://example.com/"/>',
            '<g xmlns="http://www.w3.org/1999/xhtml"/>', '<path d="url(#id)"/>',
            '<g>' * 32 + '</g>' * 32, '<rect/>' * 4096,
        ):
            with self.subTest(content=content[:60]):
                self.check_rejected(document(content).encode())

    def test_rejects_bad_xml_and_encoding(self):
        safe = document('').encode()
        for raw in (
            b'<svg/>', b'<g xmlns="http://www.w3.org/2000/svg"/>', safe[:-1], b'\xff' + safe,
            b'<?xml-stylesheet href="style.css"?>' + safe, b'<!DOCTYPE svg [<!ENTITY x "XX">]>' + safe,
            document('<script/>').encode('utf-16le'), safe + b' ' * MAX_IMAGE_BYTES,
        ):
            with self.subTest(raw=raw[:80]):
                self.check_rejected(raw)
