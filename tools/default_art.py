"""Original, self-contained linocuts for the default set. No fonts or image libraries.

The square blocks are drawn on a 128-unit grid. Card plates use 135 × 214 units,
printed at 4x. Names, costs and quantity badges are supplied by the game UI.
"""

from base64 import b64encode
from math import cos, pi, sin


INK = '#142831'
PAPER = '#fff0c9'
GOLD = '#edb951'
RED = '#c3412e'
SEA = '#397788'
MIST = '#a4c6bf'
MOSS = '#697747'


def _image(body, portrait=False):
    size = 'width="540" height="856" viewBox="0 0 135 214"' if portrait else (
        'width="128" height="128" viewBox="0 0 128 128"')
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" {size}>{body}</svg>'
    return 'data:image/svg+xml;base64,' + b64encode(svg.encode()).decode('ascii')


def path(color, d):
    return f'<path fill="{color}" d="{d}"/>'


def line(color, width, d):
    return f'<path fill="none" stroke="{color}" stroke-width="{width}" d="{d}"/>'


def rect(color, x, y, w, h):
    return f'<rect fill="{color}" x="{x}" y="{y}" width="{w}" height="{h}"/>'


def disc(color, x, y, radius):
    return f'<circle fill="{color}" cx="{x}" cy="{y}" r="{radius}"/>'


def ring(color, x, y, radius, width):
    return (f'<circle fill="none" stroke="{color}" stroke-width="{width}" '
            f'cx="{x}" cy="{y}" r="{radius}"/>')


def place(transform, block):
    return f'<g transform="{transform}">{block}</g>'


def spin(count, block, x=0, y=0):
    return ''.join(place(f'rotate({360*i/count:g} {x} {y})', block) for i in range(count))


def star(color, x, y, size):
    points = []
    for i in range(10):
        angle = pi*i/5
        r = size if i % 2 == 0 else size * .405
        points.append(f'{x+r*sin(angle):.2f} {y-r*cos(angle):.2f}')
    return path(color, 'M' + 'L'.join(points) + 'Z')


def _cuts(count, x, y, dx, dy, length, rise=0):
    """Repeated tapered cuts, in one path so even small plates stay compact."""
    return ''.join(f'M{x+dx*i:g} {y+dy*i:g}l{length:g} {rise:g} -1 1.4Z' for i in range(count))


def _soldier(coat=MOSS):
    # Steel helmet, upturned collar, bolt-action rifle slung over one shoulder.
    return (
        path(INK, 'M12 115L33 78L21 71L62 5L67 8L52 37L58 40L40 72L56 84Z')
        + path(PAPER, 'M26 70L48 39L32 68Z')
        + path(INK, 'M8 133L15 105Q22 88 47 84L46 69L33 62L37 47Q40 20 66 18Q94 16 100 44L108 49L106 54L96 55L95 63L102 75L94 78L91 94L79 93L85 105L125 128Z')
        + path(coat, 'M40 53Q48 16 80 24L65 29L55 42L92 36L64 48L99 46ZM18 120L23 103L44 91L56 101L35 100L75 124L39 113Z')
        + path(PAPER, 'M46 40Q60 16 81 25L66 26L54 34ZM58 53L102 49L91 52ZM79 56L92 55L93 60L79 59L91 63L87 66L94 64L98 73L90 74L87 81L77 70L81 84L66 75L70 64ZM39 95L55 91L71 104Z')
        + path(coat, 'M65 61L62 77L80 88L68 88L51 76L53 63ZM89 91L79 85L90 83Z')
        + path(PAPER, _cuts(6, 25, 108, 4, 2, -6, 13)))


def _tank(heavy, paint):
    track = (
        path(INK, 'M5 79L16 65H105L123 78L115 94L98 105H24L9 95Z')
        + path(paint, 'M10 82L16 77H115L110 90L98 101H25L13 93Z')
        + ''.join(disc(INK, i, 89, 10) + disc(paint, i, 89, 4) for i in range(24, 109, 16))
        + path(PAPER, 'M21 101H95L34 103Z' + _cuts(13, 15, 78, 7, 0, 4, 3)))
    if heavy:
        turret = (
            path(INK, 'M13 65V51L23 37H35V30H54V37H73L83 44V48H121V46H127V60H120V58H83L79 68Z')
            + path(paint, 'M17 55L26 41H70L56 46H30L50 50L62 62H31ZM72 45L78 49V58L72 53Z')
            + path(PAPER, 'M26 39H67L28 42L20 50ZM84 50H121L86 52Z')
            + star(PAPER, 42, 53, 8))
    else:
        turret = (
            path(INK, 'M31 69L37 47L49 42L48 35H58L61 41H74L82 49L119 32L123 40L83 57L78 68Z')
            + path(paint, 'M41 50L67 44L76 50L48 56L71 61H37Z')
            + path(PAPER, 'M43 49L59 44L68 45ZM85 50L117 36L105 43Z'))
    block = (track + turret
             + path(INK, 'M4 81L12 63H95L124 78V83Z')
             + path(paint, 'M10 77L17 67H89L112 76H36L27 70L24 77Z')
             + path(PAPER, 'M14 67L85 66L68 69H18L10 76Z' + _cuts(7, 38, 70, 7, 0, -3, 5)))
    return block if heavy else place('translate(2 9) scale(.93 .9)', block)


def _tower(paint=SEA):
    return (
        path(INK, 'M34 62L28 49H95L91 63L83 68L97 106L107 113H16L26 105L40 69Z')
        + path(paint, 'M36 60L33 53H67L63 61L46 65L64 66V106H31L44 70L56 61ZM84 72L90 101L79 82Z')
        + path(INK, 'M41 51V42L54 34L66 36L93 7L99 13L76 39L81 43L108 17L114 22L87 51Z')
        + path(paint, 'M56 37L66 41L51 43L45 48ZM80 41L106 18L96 31Z')
        + path(INK, 'M43 75L60 72V81L42 83ZM49 107V92H60V107Z')
        + path(PAPER, 'M32 51H84L61 54H35ZM44 66L49 65L31 105Z' + _cuts(6, 66, 74, 0, 5, 13, -5)))


def _sea():
    return (path(SEA, 'M-5 89L32 95L52 87L98 94L145 83V150H-5Z')
            + path(INK, 'M-5 110L44 103L99 108L141 96V144H-5Z')
            + path(PAPER, 'M0 98L43 101L15 102ZM43 100L113 94L88 99ZM67 111L126 104L86 112ZM15 119L72 115L43 120Z'))


def _ship(kind):
    if kind == 6:
        return (path(INK, 'M4 79L29 66H43L47 46H54V31H64V36H59V46H69L73 64Q106 61 124 72L117 83L94 94H33L18 85L5 89Z')
                + path(SEA, 'M23 75L48 67L66 69L113 66L118 74L94 71L44 77ZM51 50H62L51 60Z')
                + path(PAPER, 'M38 71Q98 58 116 69L96 66ZM55 49H65L63 52Z' + _cuts(9, 45, 78, 6, 0, 3, 0))
                + _sea())
    superstructure = (
        path(INK, 'M16 76V51H20V67H31V45H45V28H51V44H59V55H73V42H78V68H86V49H91V68H105V76Z')
        + path(RED, 'M45 34H51V42H45Z')
        + path(PAPER, 'M34 50H52L51 54H34ZM21 69H36L36 73H21Z')
        + line(INK, 2, 'M18 54L33 64M77 45L60 60M90 52L105 68') if kind == 4 else
        path(INK, 'M11 70L21 63L12 58L13 54L34 61V53H46V43H39V38H50V22H54V38H65V44H60V58H71L79 52L109 37L112 42L90 55L95 58L118 48L121 53L96 66L106 72Z')
        + path(SEA, 'M49 44H58L54 51L60 64L41 60ZM71 59H86L91 65H73Z')
        + path(PAPER, _cuts(4, 45, 53, 4, 0, 2, 1)))
    return (superstructure
            + path(INK, 'M4 68L62 71L124 59L112 85L92 98H28L15 90Z')
            + path(SEA, 'M10 73L69 76L116 65L104 80L67 85H16Z')
            + path(PAPER, 'M24 74L62 74L120 62L92 71L64 77Z' + _cuts(7, 25, 78, 6, 0, 3, 1))
            + _sea())


def _plane(bomber=True, paint=SEA):
    # Overhead planform; a broad four-engine wing distinguishes the heavy aircraft.
    if bomber:
        wing = (path(INK, 'M5 63V46L34 38L60 36H69L96 38L123 46V63L71 69H54Z')
                + path(paint, 'M10 51L52 40L50 57L19 59L39 53ZM75 39L118 49L118 53L79 49L115 58L78 61Z')
                + ''.join(path(INK, f'M{x} 60l-1 -25 3 -6h4l3 6 -1 25Z')
                          + path(PAPER, f'M{x-6} 31h20l-12 2Z') for x in (17, 39, 81, 103))
                + path(INK, 'M36 112V93H42L47 99H84L87 93H93V112Z'))
    else:
        wing = (path(INK, 'M55 32L16 49L5 60V74L52 67H78L123 74V60L113 49L72 32Z')
                + path(paint, 'M11 59L52 39L48 49L15 65ZM76 40L114 55L118 66L78 57Z')
                + path(INK, 'M38 112L42 102L63 91L88 103L91 112Z')
                + line(INK, 3, 'M42 14H86') + star(PAPER, 28, 57, 8))
    return (wing + path(INK, 'M64 5Q77 9 75 52L69 89L68 113L64 123L60 113L57 87L52 52Q51 10 64 5Z')
            + path(paint, 'M64 9L61 25L55 45L57 24ZM64 43L69 38L64 97L59 50Z')
            + path(PAPER, 'M57 36Q59 17 70 30L71 35L64 31ZM61 49L63 50V82ZM43 105L59 101L57 105Z'))


def _wire():
    return (line(INK, 3, 'M-10 84L144 66M-6 114L144 94')
            + line(INK, 2.7, ''.join(f'M{x-4} {y-6}l8 12m0 -13l-9 13'
                                     for x in range(10, 140, 23) for y in (82-x//8, 113-x//8)))
            + path(INK, 'M8 131L16 57L24 61L17 140ZM110 140L106 55L114 52L121 136Z'))


def _camp():
    return (path(INK, 'M27 44L61 21L96 44H86V67H37V44ZM40 64H46L40 110H31ZM76 64H83L95 110H86Z')
            + path(MIST, 'M38 40L60 25L69 34ZM42 47H55V57H42ZM60 47H71V57H60ZM76 47H81V57H76Z')
            + line(INK, 4, 'M39 66L87 102M80 66L36 104') + _wire())


def _unit(uid):
    elite = uid >= 10
    kind = uid - 10 if 10 <= uid <= 13 else uid
    field = RED if elite else MOSS if kind <= 2 else '#657679' if kind == 9 else SEA
    paint = GOLD if elite else field
    sky = rect(field, 0, 0, 128, 128) + disc(PAPER if not elite else GOLD, 64, 64, 55)
    if kind <= 3:
        block = (_soldier(paint), _tank(False, paint), _tank(True, paint), _tower(paint))[kind]
        sky += path(paint, 'M0 94L48 86L128 77V128H0Z')
        sky += path(INK, 'M0 114L48 111L128 105V128H0Z')
        sky += path(PAPER, _cuts(4, -4, 110, 6, 5, 49, -6) + _cuts(3, 68, 111, 12, 5, 55, -6))
    elif kind in (4, 5, 6):
        block = _ship(kind)
        sky += path(MIST, 'M0 47L48 32L0 39ZM128 31L68 41L128 26Z')
    elif kind == 9:
        block = _camp()
        sky += path('#879494', 'M0 90L31 72L60 89L97 74L128 87V128H0Z')
    else:
        sky += path(MIST if not elite else PAPER, _cuts(5, 0, 88, 4, 7, 130, -44))
        block = place('rotate(29 64 64)', _plane(kind != 8, paint))
        if kind == 14:
            block += disc(INK, 94, 87, 25) + disc(GOLD, 94, 87, 22) + disc(INK, 94, 87, 4)
            block += spin(3, path(INK, 'M91 82L85 71Q94 66 103 71L97 82Z'), 94, 87)
    if elite:
        block += path(INK, 'M0 84L21 94L42 84V128H0Z')
        block += path(GOLD, 'M4 91L21 100L38 91V99L21 108L4 99ZM4 104L21 113L38 104V112L21 121L4 112Z')
    return _image(sky + block + line(INK, 3, 'M1 1H127V127H1Z'))


# Country seals: sun, eagle, star and wheat, stripes and stars. The back
# repeats its country's seal in a rotationally symmetric compass surround.
_LIVERY = (('#912d27', '#f6d4a5'), ('#334347', '#e9c57c'),
           ('#85271e', '#fac04e'), ('#214467', '#f0d8ab'))


def _seal(cid):
    bg, foil = _LIVERY[cid]
    if cid == 0:
        return (disc(PAPER, 0, 0, 49) + disc(RED, 0, 0, 30)
                + spin(16, path(bg, 'M0 -47L2 -42L0 -38L-2 -42Z')))
    if cid == 1:
        wing = (path(INK, 'M0 -12L15 -20L38 -31L42 -22L24 -13L43 -17L42 -7L22 -3L42 -1L38 9L20 5L33 16L26 24L12 10L8 19L19 33L7 30L0 43Z')
                + path(foil, 'M17 -12L36 -22L24 -13ZM14 -2L36 -9L22 -2ZM12 3L24 12L14 8Z'))
        return (disc(foil, 0, 0, 49) + wing + place('scale(-1 1)', wing)
                + path(INK, 'M-6 -8L-4 -21L-17 -22L-14 -30L-8 -31L-5 -37L13 -35L9 -29L8 -7Z')
                + path(foil, 'M-7 -31L1 -32L-5 -28ZM-8 -10L0 -6L8 -10L0 12Z'))
    if cid == 2:
        wheat = ''.join(place(f'rotate({i*12})', path(foil, 'M-23 32Q-36 31 -34 21Q-24 22 -23 32Z'))
                        for i in range(10))
        return (disc(RED, 0, 0, 49) + wheat + place('scale(-1 1)', wheat)
                + star(foil, 0, -2, 31) + star(bg, 0, -2, 17)
                + path(foil, 'M-22 36L0 33L22 36L0 42Z'))
    return (disc(bg, 0, 0, 49) + spin(12, star(PAPER, 0, -40, 5))
            + path(PAPER, 'M-27 -20H27V4Q25 21 0 32Q-25 21 -27 4Z')
            + path(RED, 'M-25 2H-18V16L-23 10ZM-12 2H-5V27L-12 22ZM5 2H12V22L5 27ZM18 2H25L23 10L18 16Z')
            + rect(bg, -25, -18, 50, 18) + ''.join(star(PAPER, x, -9, 7) for x in (-16, 0, 16)))


def _country(cid, portrait=False):
    bg, foil = _LIVERY[cid]
    seal = (disc(INK, 0, 0, 60) + ring(foil, 0, 0, 57, 2) + ring(foil, 0, 0, 51, 1)
            + spin(24, disc(foil, 0, -54, 1.1)) + _seal(cid))
    if not portrait:
        return _image(rect(bg, 0, 0, 128, 128) + place('translate(64 64)', seal))
    compass = (spin(2, path(foil, 'M0 -95L9 -66L0 -50L-9 -66ZM-44 -91L-16 -89L-28 -83Z')
                    + path(bg, 'M0 -91L6 -66L0 -58Z')
                    + line(foil, 1, 'M-53 -61V-93H-22M-48 -58V-78L-16 -83L-10 -92M-53 -53L-18 -70L-7 -95')
                    + star(foil, -38, -69, 7))
               + line(foil, .8, 'M-56 0L0 -85L56 0L0 85ZM-56 -43L0 -59L56 -43V43L0 59L-56 43Z'))
    return _image(rect(bg, 0, 0, 135, 214)
                  + line(foil, 2, 'M5 5H130V209H5Z')
                  + line(foil, .8, 'M8 8H127V206H8Z')
                  + place('translate(67.5 107)', compass + place('scale(-1 1)', compass)
                          + spin(36, path(foil, 'M0 -59L1 -51H-1Z'))
                          + place('scale(.84)', seal)), True)


# Card backgrounds and shared scenery.
def _burst(field, ray, x=67, y=96):
    return rect(field, 0, 0, 135, 214) + spin(16, path(ray, f'M{x} {y}l-30 -250h44Z'), x, y)


def _hills(far, near):
    return (path(far, 'M0 118L20 98L34 106L66 76L88 104L108 92L135 113V214H0Z')
            + path(PAPER, 'M36 106L66 76L83 99L69 91L73 99L60 88L55 99L53 94Z')
            + path(near, 'M0 113L42 134L92 115L109 121L135 108V214H0Z'))


def _factory(color=INK):
    return (path(color, 'M-3 115L21 104L23 60H35L39 115L61 101V116L85 104L87 77H98L101 119L135 100V215H-3Z')
            + path(PAPER, 'M23 66H35V71H23ZM87 83H98V87H87Z' + _cuts(10, 6, 127, 13, 0, 8, -2)
                   + _cuts(10, 6, 136, 13, 0, 8, -2)))


def _waves():
    return (path(SEA, 'M0 128L135 117V214H0Z')
            + path(INK, 'M0 172L37 163L53 171L135 146V214H0Z')
            + path(PAPER, 'M0 155L57 144L22 154ZM135 154L66 175L110 168ZM0 177L54 174L20 181ZM92 182L132 176L112 183Z'
                   + _cuts(5, 27, 181, 5, 6, 45, -5)))


def _gear():
    return (spin(12, rect(INK, -6, -48, 12, 13)) + ring(INK, 0, 0, 33, 15)
            + ring(PAPER, 0, 0, 35, 1) + spin(6, rect(INK, -4, -29, 8, 20))
            + disc(INK, 0, 0, 16) + disc(GOLD, 0, 0, 7))


def _industry(plan=False):
    smoke = (path(INK, 'M22 58Q11 52 19 41Q16 29 33 32Q43 19 58 24L135 0L88 28L123 19L81 40L49 44L30 55Z')
             + path(RED, 'M87 76L89 65Q93 55 107 56L135 38L135 59L95 72Z'))
    if plan:
        return (rect(RED, 0, 0, 135, 214) + disc(GOLD, 72, 85, 59)
                + path(PAPER, 'M11 32H109L99 57H35L32 76Q91 60 103 105Q119 166 34 170L16 144Q77 147 73 112Q71 85 7 105Z')
                + place('translate(0 43)', _factory()) + disc(RED, 94, 152, 40)
                + place('translate(94 152) scale(.76)', _gear()))
    return (_burst(GOLD, PAPER, 66, 131) + smoke + _factory()
            + disc(RED, 68, 140, 53) + place('translate(68 140) rotate(10)', _gear()))


def _conceal():
    return (rect(SEA, 0, 0, 135, 214) + disc(PAPER, 90, 52, 32) + disc(SEA, 78, 40, 31)
            + path(MIST, 'M0 85L124 62L28 70ZM135 45L63 61L135 52Z')
            + _hills(MIST, '#274451')
            + path(INK, 'M0 158Q25 117 40 113Q49 79 73 80Q101 77 111 117L123 125L96 141L112 165L135 188V214H0Z')
            + path(SEA, 'M22 148L50 112L56 101L79 88L61 105L54 121L103 111L72 126L57 129ZM49 146L72 161L46 153L18 175Z')
            + path(PAPER, 'M66 132L93 125L81 133L83 128L75 134Z')
            + path(INK, 'M0 214V90L22 168L26 130L34 158L38 136L42 184L59 157L54 214ZM135 214V92L120 167L113 146L102 192Z')
            + path(MIST, _cuts(6, -5, 177, 4, 8, 65, -9) + _cuts(4, 85, 191, 6, 6, 54, -13)))


def _advance():
    arrow = path(RED, 'M-2 126L69 56L44 54L125 14L95 93L89 75L0 170Z')
    return (rect(PAPER, 0, 0, 135, 214) + arrow
            + path(GOLD, 'M0 104L54 57L0 86ZM77 128L131 56L135 81L87 127Z')
            + path(INK, 'M0 177L135 136V214H0Z')
            + place('translate(-9 86) rotate(-14 64 64) scale(1.08)', _tank(False, MOSS))
            + path(PAPER, _cuts(6, -12, 189, 14, 4, 82, -23)))


def _mobilize(recruits=False):
    if recruits:
        return (rect(PAPER, 0, 0, 135, 214) + disc(RED, 68, 67, 47) + _hills('#9b9b78', MOSS)
                + place('translate(28 72) scale(.87)', _soldier())
                + place('translate(-27 95) scale(.97)', _soldier(MOSS)))
    return (rect(GOLD, 0, 0, 135, 214)
            + path(RED, 'M0 30Q44 6 75 25L135 9V86Q98 105 64 88L0 120Z')
            + path(INK, 'M0 164L135 128V214H0Z')
            + ''.join(place(f'translate({x} {y}) scale({s})', _soldier(coat))
                      for x, y, s, coat in ((62, 53, .68, RED), (22, 49, .97, SEA), (-45, 43, 1.4, RED))))


def _counter():
    return (_burst(RED, '#912e25', 70, 122)
            + path(INK, 'M15 63L68 40L120 63V111Q119 151 68 180Q15 151 15 111Z')
            + path(GOLD, 'M22 68L68 48L113 68V110Q113 146 68 171Q22 145 22 110Z')
            + path(INK, 'M26 71L68 53L109 71V110Q109 141 68 166Q26 141 26 110Z')
            + path(SEA, 'M68 53L109 71V110Q109 141 68 166Z')
            + path(PAPER, 'M35 100L65 69V86Q98 85 100 119L83 132Q91 104 65 106V125Z'))


def _undercover(outlaw=False):
    if outlaw:
        return (rect(GOLD, 0, 0, 135, 214) + _hills(RED, MOSS)
                + path(INK, 'M0 214V169L39 137L25 78Q22 47 67 42Q111 39 113 80L99 141L135 169V214Z')
                + path(RED, 'M23 95Q56 105 113 90L94 130L66 165L39 124ZM99 95L135 78L121 97L135 106L98 108Z')
                + path(PAPER, 'M29 75L60 84L50 86L48 83L41 83ZM106 72L73 83L81 84L86 80L89 81ZM58 95L67 86L72 94Z')
                + path(GOLD, 'M28 69Q40 40 78 48L54 54L40 65Z' + _cuts(5, 34, 108, 5, 7, 58, -9))
                + path(MOSS, 'M3 175L30 148L65 205ZM132 174L99 148L70 205Z'))
    return (rect(SEA, 0, 0, 135, 214) + disc(GOLD, 66, 80, 54)
            + path(INK, 'M9 98L27 82L40 37L57 39L87 29L109 72L132 75L103 89L95 120L127 103L110 151L135 171V214H0V172L25 150L8 118L44 129L33 96Z')
            + path(SEA, 'M38 63L48 41L56 46L81 37L59 55L49 59ZM13 178L43 163L75 214L41 190L48 199Z')
            + path(PAPER, 'M34 72L102 60L107 70L28 82ZM44 101L65 104L58 136L51 120ZM75 104L98 94L90 111ZM12 125L54 138L96 201L43 154ZM117 113L93 155L79 144Z')
            + path(RED, 'M54 106L63 107L59 111ZM78 106L90 102L83 108ZM73 153L85 164L77 178L65 161Z'))


def _arms():
    shell = (path(INK, 'M0 0Q0 -33 11 -51Q22 -33 22 0V54H0Z')
             + path(GOLD, 'M2 1H20V48H2ZM3 -6H19V-2H3Z')
             + path(PAPER, 'M4 3H7V44H4ZM4 -13Q5 -34 11 -43L9 -28Z'))
    return (rect(PAPER, 0, 0, 135, 214) + path(RED, 'M0 119L126 17L96 70L135 60V214H0Z')
            + ''.join(place(f'translate({x} {y}) rotate(18)', shell)
                      for x, y in ((24, 123), (54, 100), (84, 77)))
            + place('translate(0 55)', _factory()))


def _harvest():
    wheat = (line(GOLD, 3, 'M0 0V-90') + path(GOLD, 'M0 -76Q-14 -93 0 -108Q11 -93 0 -76Z')
             + ''.join(path(GOLD, f'M0 {y}q-16 -4 -14 -23q12 5 14 16q4 -17 15 -20q-1 19 -15 27Z')
                       for y in (-56, -39, -22)))
    return (rect(MIST, 0, 0, 135, 214) + disc(PAPER, 76, 61, 37) + _hills(GOLD, MOSS)
            + path(INK, 'M10 90L37 67L63 89L56 90V119H18V90ZM0 150Q70 114 135 133V214H0Z')
            + path(PAPER, 'M21 91L37 77L50 91V116H37V98H28V116H21ZM58 53L71 56L80 52L72 61ZM86 49L98 52L112 41L98 56Z')
            + ''.join(place(f'translate({x} 211) rotate({angle})', wheat) for x, angle in ((64, -29), (68, 2), (74, 23))))


def _swords():
    blade = (path(INK, 'M-5 0L-6 -52H-19V-60H-6Q-7 -148 10 -192L15 -202Q6 -171 7 -60H20V-52H6V0Z')
             + path(PAPER, 'M-3 -64Q-3 -140 10 -184Q1 -139 1 -64Z')
             + path(GOLD, 'M-16 -58H17V-54H-16Z' + _cuts(7, -4, -50, 0, 7, 8, 4)))
    return (rect(PAPER, 0, 0, 135, 214) + disc(RED, 68, 87, 52)
            + path(MOSS, 'M0 166L34 150L50 158L87 149L135 154V214H0Z')
            + place('translate(119 190) rotate(-32)', blade)
            + place('translate(17 190) rotate(32)', blade))


def _memorial(camp=False):
    sky = rect('#4c6269', 0, 0, 135, 214)
    if camp:
        return (sky + disc('#e5dac0', 72, 70, 39)
                + path('#879494', 'M0 148L34 114L52 135L94 116L135 138V214H0Z')
                + place('translate(-8 17) scale(1.22)', _camp())
                + path(INK, 'M0 165L135 156V214H0Z')
                + path(MIST, 'M0 166L68 163L33 167ZM135 162L75 172L129 168Z'))
    candle = (path(GOLD, 'M0 -6Q-18 -12 -3 -34L3 -51Q24 -16 0 -6Z')
              + path(PAPER, 'M0 -6Q-10 -11 3 -28Q9 -17 0 -6Z')
              + rect(INK, -2, -10, 4, 10) + rect(PAPER, -14, 0, 28, 94)
              + path('#b7a78e', 'M3 3L14 0V94H-2V13Q4 24 3 3Z'))
    return (sky + path(INK, 'M0 81L42 56L98 78L135 45V214H0Z')
            + place('translate(69 111)', candle)
            + place('translate(29 153) scale(.65)', candle)
            + place('translate(106 144) scale(.74)', candle)
            + path(INK, 'M0 177L135 185V214H0Z')
            + path('#819093', 'M9 180L43 183L24 185ZM64 185L128 187L86 190Z'))


def _quarantine():
    # A warning sign over the silhouette of a respirator.
    mask = (path(INK, 'M17 94Q17 55 67 53Q118 55 118 94L107 135L88 167L48 167L25 133Z')
            + path(MOSS, 'M28 92Q27 63 65 61L53 80L34 89ZM64 86L72 85L82 129L51 130Z')
            + disc(INK, 68, 153, 30) + ring(GOLD, 68, 153, 23, 4)
            + line(MOSS, 3, 'M58 142V164M65 138V168M72 138V168M79 142V164'))
    for x in (42, 94):
        mask += disc(GOLD, x, 103, 20) + disc(INK, x, 103, 15) + disc(MIST, x, 103, 12)
        mask += path(PAPER, f'M{x-10} 103l13 -10 5 3 -15 12Z')
    return (rect(MOSS, 0, 0, 135, 214) + path('#a3ad75', 'M0 68L135 27V167L0 200Z')
            + mask + path(GOLD, 'M67 14L86 48H48Z') + path(INK, 'M64 25H70L69 37H65ZM65 40H69V44H65Z'))


def _submarine():
    return (rect(SEA, 0, 0, 135, 214) + disc(GOLD, 39, 54, 26)
            + place('translate(56 23) scale(.57)', _ship(4))
            + path(MIST, 'M0 76L135 71V214H0Z')
            + place('translate(-5 49) scale(1.16)', _ship(6))
            + rect(INK, 0, 207, 135, 7)
            + line(INK, 2, 'M0 85H21M114 85H135M68 32V52') + ring(INK, 68, 85, 57, 2)
            + path(PAPER, 'M0 165L69 179L19 174ZM130 186L68 196L96 188Z'))


def _flak():
    return (rect(INK, 0, 0, 135, 214)
            + path(SEA, 'M32 150L65 0H101ZM79 158L135 33V87Z')
            + path(MIST, 'M80 161L0 97V35ZM36 164L135 0V60Z')
            + disc(GOLD, 91, 40, 26) + place('translate(68 16) scale(.36) rotate(28 64 64)', _plane())
            + place('translate(-8 53) scale(1.16)', _tower())
            + path(INK, 'M0 158L22 156V175L135 172V214H0Z')
            + path(SEA, _cuts(6, -12, 182, 7, 4, 73, -6)))


def _channel():
    return (rect(GOLD, 0, 0, 135, 214) + disc(PAPER, 88, 63, 39)
            + path(INK, 'M0 44L52 60L48 71L37 94L30 135H0Z')
            + path(PAPER, 'M1 60L47 65L32 100L29 129H0Z')
            + path(MIST, 'M25 62L20 99L34 72L14 140H0L15 69L2 87L2 64Z')
            + place('translate(56 27) scale(.37) rotate(-60 64 64)', _plane(False))
            + place('translate(101 21) scale(.24) rotate(-60 64 64)', _plane(False))
            + _waves() + place('translate(17 64) scale(.95)', _ship(5))
            + place('translate(-14 117) scale(.87)', _ship(4))
            + path(INK, 'M0 208L72 203L135 199V214H0Z'))


def _last_line():
    return (rect('#b84632', 0, 0, 135, 214) + disc(GOLD, 41, 76, 38)
            + path('#884332', 'M0 116L14 104L28 108L40 101L58 110L135 90V214H0Z')
            + path(PAPER, 'M39 112L53 99L56 108L78 90L84 97L96 88L109 111L82 123Z')
            + place('translate(13 41) scale(.94)', _soldier(RED))
            + place('translate(1 68)', _wire())
            + line(GOLD, 2, 'M0 149L135 133M23 137L35 152M36 135L21 154M99 127L111 143M112 126L98 144')
            + path(MOSS, 'M0 166L23 152L51 161L86 154L101 160L135 147V214H0Z')
            + path(INK, 'M0 174L27 161L51 169L83 163L102 167L135 158V214H0Z')
            + path(GOLD, _cuts(5, -8, 179, 12, 6, 58, -6)))


def _winter():
    pine = path(INK, 'M0 -108L18 -67L7 -71L23 -39L10 -45L30 -8L4 -14V0H-4V-14L-30 -8L-10 -45L-23 -39L-7 -71L-18 -67Z')
    flake = spin(6, line(PAPER, 4, 'M0 0V-45M-13 -36L0 -24L13 -36M-9 -21L0 -12L9 -21'))
    return (rect(SEA, 0, 0, 135, 214) + _hills(MIST, PAPER)
            + place('translate(72 58)', flake)
            + ''.join(place(f'translate({x} {y}) scale({s})', pine)
                      for x, y, s in ((14, 179, 1.12), (43, 172, .69), (64, 169, .44), (113, 179, .9)))
            + path(PAPER, 'M0 161L63 176L135 157V188H0Z' + _cuts(10, -13, 50, 7, 13, 66, -22))
            + path(MIST, 'M135 164L12 194L135 182ZM0 202L99 195L0 210Z'))


def _bond():
    certificate = (rect(INK, 0, 0, 88, 127) + rect(PAPER, 4, 4, 80, 119)
                   + line(SEA, 1, 'M8 8H80V119H8Z') + ring(SEA, 44, 44, 27, 4)
                   + star(SEA, 44, 44, 22) + rect(INK, 17, 78, 54, 6)
                   + line(SEA, 2, 'M17 91H68M17 98H55M17 105H45'))
    return (_burst(SEA, MIST) + place('translate(11 61) rotate(-8)', certificate)
            + place('translate(39 28) rotate(12)', certificate)
            + path(RED, 'M79 133L101 145L88 194L72 173L53 184Z')
            + disc(RED, 91, 135, 24) + ring(GOLD, 91, 135, 18, 2) + star(GOLD, 91, 135, 14))


def _bank(blocked):
    building = (path(INK, 'M9 83L67 43L126 83V94H9ZM15 142H119V151H15ZM8 153H126V162H8Z')
                + path(PAPER, 'M21 81L67 51L112 81Z') + star(INK, 67, 70, 12)
                + ''.join(rect(INK, x, 94, 14, 49) + rect(SEA, x+3, 98, 3, 40)
                          for x in (18, 39, 60, 81, 102)))
    if blocked:
        return (rect(MIST, 0, 0, 135, 214) + building + ring(RED, 67, 108, 56, 12)
                + line(RED, 13, 'M26 147L108 68'))
    coin = (disc(INK, 0, 0, 34) + disc(GOLD, 0, 0, 30) + ring(PAPER, 0, 0, 26, 2)
            + line(INK, 5, 'M12 -13H-5Q-19 -7 -5 -1L6 2Q19 8 6 14H-12M0 -20V20'))
    return (_burst(GOLD, PAPER) + building + rect(SEA, 0, 163, 135, 51)
            + place('translate(42 156)', coin) + place('translate(95 164) scale(.75)', coin))


def _freedom():
    chain = (line(INK, 11, 'M-6 9Q-22 16 -19 39Q-15 74 4 66Q24 62 16 29Q13 11 4 9M0 45V98')
             + line(MIST, 2, 'M-11 17Q-20 33 -11 52M-1 46V93'))
    return (_burst(GOLD, PAPER, 67, 127)
            + path(INK, 'M13 89Q39 86 53 97Q42 65 16 37Q59 49 72 80Q84 50 124 38L103 75L109 75L90 96L104 89L122 96L101 100Q76 132 50 111L21 118L31 103Z')
            + path(PAPER, 'M39 55L62 75L68 89ZM83 81L109 54L93 80Z')
            + place('translate(58 126) rotate(29)', chain)
            + place('translate(78 126) rotate(-29)', chain)
            + path(RED, 'M54 121L42 115L48 123ZM75 122L89 116L80 125ZM67 134L60 144L68 142Z'))


def _atom():
    orbit = '<ellipse cx="0" cy="0" rx="58" ry="21" fill="none" stroke="' + PAPER + '" stroke-width="3"/>'
    return (rect(INK, 0, 0, 135, 214) + disc(SEA, 67, 91, 60)
            + place('translate(67 91)', spin(3, orbit + disc(GOLD, 58, 0, 6)))
            + disc(GOLD, 67, 91, 13) + disc(RED, 67, 91, 8)
            + path(MIST, 'M0 169L30 156H44L57 173L72 158H91L99 176L135 144V214H0Z')
            + place('translate(0 46)', _factory()))


def _airdrop():
    chute = (path(INK, 'M-53 0Q-48 -53 0 -53Q48 -53 53 0Q41 -10 29 0Q13 -11 0 0Q-14 -11 -29 0Q-41 -10 -53 0Z')
             + path(PAPER, 'M-48 -6Q-38 -41 -7 -49Q-28 -33 -31 -7ZM-3 -48Q-22 -35 -25 -7L-4 -8ZM1 -48Q20 -36 24 -7L2 -8ZM9 -48Q36 -40 47 -7L31 -8Z')
             + line(INK, 2, 'M-52 -3L-12 51L-28 -3M0 -3V53M28 -3L12 51L52 -3')
             + rect(INK, -17, 48, 34, 28) + rect(GOLD, -14, 51, 28, 22)
             + line(INK, 3, 'M-9 50V74M9 50V74M-16 58H16'))
    return (rect(SEA, 0, 0, 135, 214) + path(MIST, 'M0 57L135 29V42L0 65ZM135 84L40 122L135 108Z')
            + path(INK, 'M0 197L64 182L135 193V214H0Z')
            + place('translate(108 45) scale(.36)', chute)
            + place('translate(58 102)', chute))


_PLATES = (
    _industry, _conceal, _advance, _mobilize, _counter, _undercover,
    lambda: _undercover(outlaw=True), _arms, _harvest, lambda: _mobilize(recruits=True),
    _swords, _memorial, _quarantine, _submarine, _flak, lambda: _memorial(camp=True),
    _channel, lambda: _industry(plan=True), _last_line, _winter, _bond,
    lambda: _bank(False), lambda: _bank(True), _freedom, _atom, _airdrop,
)


def _card(zid):
    # Keyline with small registration diamonds, dark outer edge for light skies.
    frame = (line(INK, 6, 'M0 0H135V214H0Z') + line(PAPER, 1, 'M5 5H130V209H5Z')
             + path(INK, 'M53 0H82L68 9ZM53 214H82L68 205Z')
             + path(PAPER, 'M63 3L68 1L73 3L68 6ZM63 211L68 208L73 211L68 213Z'))
    return _image(_PLATES[zid]() + frame, True)


def decorate(pack):
    """Install the default blocks by stable ID, independently of list order."""
    for unit in pack['units']:
        unit['icon'] = _unit(unit['uid'])
    for card in pack['cards']:
        card['art'] = _card(card['zid'])
    for country in pack['countries']:
        country['icon'] = _country(country['cid'])
        country['back'] = _country(country['cid'], portrait=True)
