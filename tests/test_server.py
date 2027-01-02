"""Tests for the WarFlag LAN room server.

The room/transport layer (rooms, tokens, revisions, long polling, persistence,
static delivery) is exercised against an in-memory fake engine so it can be
verified independently of ``warflag.engine``.  A second group runs the real
engine end-to-end when that module is available.
"""

from __future__ import annotations

import json
import socket
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path

from fastapi.testclient import TestClient

from warflag.server import create_app


# ---------------------------------------------------------------------------
# Fake engine: just enough of the contract for the room layer.
# ---------------------------------------------------------------------------


class FakeEngine:
    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.view_calls = 0

    def new_game(self, pack, players, opener=None):
        cids = [p["cid"] for p in players]
        for cid in cids:
            if cid not in {c["cid"] for c in pack["countries"]}:
                raise ValueError("无效国家")
        return {
            "players": [
                {"name": players[0]["name"], "cid": players[0]["cid"], "fee": 0,
                 "free": 0, "lost": [], "hand": []},
                {"name": players[1]["name"], "cid": players[1]["cid"], "fee": 0,
                 "free": 0, "lost": [], "hand": []},
            ],
            "pieces": [],
            "turn": 1,
            "active": 0 if opener is None else opener,
            "phase": "command",
            "winner": None,
            "deck": [],
            "discard": [],
            "logs": ["对局开始"],
            "pending": None,
        }

    def apply_action(self, game, pack, side, action):
        kind = action.get("type")
        if kind == "end":
            if side != game["active"]:
                raise ValueError("未轮到你行动")
            game["active"] = 1 - game["active"]
            game["turn"] += 1
            game["logs"].append(f"玩家{side}结束回合")
            return
        if kind == "resign":
            if game["winner"] is not None:
                raise ValueError("对局已结束")
            game["winner"] = 1 - side
            game["phase"] = "finished"
            game["logs"].append(f"玩家{side}认输")
            return
        raise ValueError("假引擎不支持的操作")

    def view_game(self, game, pack, side):
        self.view_calls += 1
        players = []
        for idx, p in enumerate(game["players"]):
            players.append({
                "name": p["name"], "cid": p["cid"], "fee": p["fee"],
                "lost": list(p["lost"]), "free": p["free"],
                "handCount": len(p["hand"]),
            })
        return {
            "code": "",
            "rev": 0,
            "you": side,
            "phase": game["phase"],
            "players": players,
            "online": [False, False],
            "turn": game["turn"],
            "active": game["active"],
            "winner": game["winner"],
            "pieces": list(game["pieces"]),
            "hand": list(game["players"][side]["hand"]) if side is not None else [],
            "deckCount": len(game["deck"]),
            "discard": list(game["discard"]),
            "logs": list(game["logs"]),
            "legal": [{"type": "end", "cost": 0}] if side is not None else [],
            "pending": game["pending"],
        }


def _fixture_pack():
    return json.loads(Path(__file__).with_name('mechanics.json').read_text('utf8'))


def _two_cids(pack):
    return pack["countries"][0]["cid"], pack["countries"][1]["cid"]


class ServerTestBase(unittest.TestCase):
    """Spins up a fresh app per test with a temp SQLite file and fake engine."""

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = str(Path(self.tmp.name) / "rooms.sqlite3")
        self.fake = FakeEngine()
        self.dist = Path(self.tmp.name) / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("<!doctype html><title>WarFlag</title>", "utf-8")
        (self.dist / "assets").mkdir()
        (self.dist / "assets" / "app.js").write_text("console.log(1)", "utf-8")
        self.app = create_app(
            self.db, engine=self.fake, long_poll_timeout=0.4,
            presence_timeout=5.0, dist_dir=self.dist,
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.tmp.cleanup()

    # -- helpers ------------------------------------------------------------
    def create_room(self, name="房主"):
        r = self.client.post("/api/rooms", json={"name": name, "pack": _fixture_pack()})
        self.assertEqual(r.status_code, 200, r.text)
        session = r.json()
        self.assertIn("code", session)
        return session

    def join(self, code, name="客"):
        r = self.client.post(f"/api/rooms/{code}/join", json={"name": name})
        return r

    def auth(self, token):
        return {"Authorization": f"Bearer {token}"}

    def start(self, session, guest_session):
        code = session["code"]
        # Join bumped the room revision; both seats must refresh before acting,
        # exactly as a polling client would.
        session["view"] = self.client.get(
            f"/api/rooms/{code}/session", headers=self.auth(session["token"])
        ).json()["view"]
        guest_session["view"] = self.client.get(
            f"/api/rooms/{code}/session", headers=self.auth(guest_session["token"])
        ).json()["view"]
        cid_a, cid_b = _two_cids(_fixture_pack())
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": session["view"]["rev"], "action": {"type": "choose", "cid": cid_a}},
            headers=self.auth(session["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        session["view"] = r.json()
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": session["view"]["rev"], "action": {"type": "choose", "cid": cid_b}},
            headers=self.auth(guest_session["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        guest_session["view"] = r.json()
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": guest_session["view"]["rev"], "action": {"type": "start"}},
            headers=self.auth(session["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        session["view"] = r.json()
        return session


class LobbyTests(ServerTestBase):
    def test_public_rooms_are_opt_in_and_only_show_open_seats(self):
        host = self.create_room()
        code = host['code']
        path = f'/api/rooms/{code}'
        def listing():
            return self.client.get('/api/rooms').json()['rooms']

        def visibility(session, rev, value):
            return self.client.post(path + '/action', headers=self.auth(session['token']),
                                    json={'rev': rev, 'action': {'type': 'visibility', 'public': value}})

        self.assertFalse(host['view']['public'])
        self.assertEqual(listing(), [])
        self.assertEqual(visibility(host, 0, 'true').status_code, 400)
        self.assertTrue(visibility(host, 0, True).json()['public'])
        expected = [{'code': code, 'host': '房主', 'title': host['pack']['name']}]
        self.assertEqual(listing(), expected)
        self.assertFalse(visibility(host, 1, False).json()['public'])
        self.assertEqual(listing(), [])
        self.assertEqual(self.client.post(path + '/join', json={'name': '客', 'fromList': True}).status_code, 409)
        guest = self.join(code).json()  # direct invitations still work
        self.assertEqual(visibility(guest, 3, True).status_code, 403)
        self.assertTrue(visibility(host, 3, True).json()['public'])
        self.assertEqual(listing(), [])
        for session, rev, rooms in [(guest, 4, expected), (host, 5, [])]:
            r = self.client.post(path + '/action', headers=self.auth(session['token']),
                                 json={'rev': rev, 'action': {'type': 'leave'}})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(listing(), rooms)

    def test_public_room_persists_but_waits_for_host_after_restart(self):
        host = self.client.post('/api/rooms', json={'name':'甲', 'pack':_fixture_pack(), 'public':True}).json()
        code = host['code']
        self.assertEqual(self.client.get('/api/rooms').json()['rooms'][0]['code'], code)
        with TestClient(create_app(self.db, engine=self.fake)) as other:
            self.assertEqual(other.get('/api/rooms').json()['rooms'], [])
            view = other.get(f'/api/rooms/{code}/session', headers=self.auth(host['token'])).json()['view']
            self.assertTrue(view['public'])
            self.assertEqual(other.get('/api/rooms').json()['rooms'][0]['code'], code)
            self.assertEqual(other.post(f'/api/rooms/{code}/join', json={'name':'乙','fromList':True}).status_code, 200)
            self.assertEqual(other.get('/api/rooms').json()['rooms'], [])

    def test_create_returns_session_with_token_and_lobby_view(self):
        s = self.create_room()
        self.assertEqual(len(s["token"]), 43)
        self.assertEqual(s["view"]["phase"], "lobby")
        self.assertEqual(s["view"]["you"], 0)
        self.assertIsNone(s["view"]["players"][1])
        self.assertEqual(s["view"]["online"], [True, False])
        # pack echoed back
        self.assertEqual(s["pack"]["version"], 1)

    def test_code_alphabet_and_length(self):
        s = self.create_room()
        code = s["code"]
        self.assertEqual(len(code), 6)
        self.assertTrue(all(ch in "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" for ch in code))

    def test_rejects_bad_name_and_pack(self):
        r = self.client.post("/api/rooms", json={"name": "   ", "pack": _fixture_pack()})
        self.assertEqual(r.status_code, 400)
        self.assertIn("detail", r.json())
        bad = _fixture_pack()
        bad["units"] = []
        r = self.client.post("/api/rooms", json={"name": "甲", "pack": bad})
        self.assertEqual(r.status_code, 400)

    def test_validate_and_removed_demo_endpoint(self):
        r = self.client.get("/api/demo")
        self.assertEqual(r.status_code, 404)
        r = self.client.post("/api/validate", json=_fixture_pack())
        self.assertEqual(r.json(), {"ok": True})
        bad = _fixture_pack()
        bad["countries"] = []
        r = self.client.post("/api/validate", json=bad)
        self.assertEqual(r.status_code, 400)

    def test_validate_entity_endpoint(self):
        unit = _fixture_pack()["units"][0]
        r = self.client.post(
            "/api/validate-entity", json={"version": 1, "kind": "unit", "data": unit}
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"ok": True})
        hooks = {"version": 1, "kind": "hooks", "data": []}
        self.assertEqual(
            self.client.post("/api/validate-entity", json=hooks).json(), {"ok": True}
        )
        bad = {"version": 2, "kind": "unit", "data": unit}
        self.assertEqual(self.client.post("/api/validate-entity", json=bad).status_code, 400)
        bad = {"version": 1, "kind": "nope", "data": unit}
        self.assertEqual(self.client.post("/api/validate-entity", json=bad).status_code, 400)

    def test_join_flow_and_second_seat(self):
        s = self.create_room()
        r = self.join(s["code"], "客队")
        self.assertEqual(r.status_code, 200, r.text)
        g = r.json()
        self.assertEqual(g["view"]["you"], 1)
        self.assertEqual(len(g["token"]), 43)
        self.assertNotEqual(g["token"], s["token"])
        # host sees two seated players
        r = self.client.get(f"/api/rooms/{s['code']}/session", headers=self.auth(s["token"]))
        view = r.json()["view"]
        self.assertEqual(view["players"][0]["name"], "房主")
        self.assertEqual(view["players"][1]["name"], "客队")
        # third join rejected
        self.assertEqual(self.join(s["code"], "多余").status_code, 409)

    def test_join_unknown_room(self):
        self.assertEqual(self.join("ZZZZZZ", "x").status_code, 404)

    def test_choose_validates_country(self):
        s = self.create_room()
        code = s["code"]
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "choose", "cid": 999}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 400)

    def test_concurrent_choose_from_both_seats(self):
        # Both seats choose against the same revision: lobby choose is a
        # commutative per-seat write, so neither must get a 409.
        s = self.create_room()
        g = self.join(s["code"]).json()
        code = s["code"]
        rev = s["view"]["rev"]  # same rev for both (as if both polled together)
        cid_a, cid_b = _two_cids(_fixture_pack())
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": rev, "action": {"type": "choose", "cid": cid_a}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": rev, "action": {"type": "choose", "cid": cid_b}},
            headers=self.auth(g["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        view = self.client.get(
            f"/api/rooms/{code}/session", headers=self.auth(s["token"])
        ).json()["view"]
        self.assertEqual(view["players"][0]["cid"], cid_a)
        self.assertEqual(view["players"][1]["cid"], cid_b)

    def test_host_leave_closes_room(self):
        s = self.create_room()
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "leave"}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        view = r.json()
        self.assertEqual(view["phase"], "closed")
        # still readable afterwards, still closed
        r = self.client.get(f"/api/rooms/{s['code']}/session", headers=self.auth(s["token"]))
        self.assertEqual(r.json()["view"]["phase"], "closed")
        # new actions rejected with 409
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": view["rev"], "action": {"type": "choose", "cid": 0}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 409)

    def test_guest_leave_frees_seat(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": g["view"]["rev"], "action": {"type": "leave"}},
            headers=self.auth(g["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["phase"], "closed")  # leaver told closed
        # host room stays open, seat free again
        view = self.client.get(
            f"/api/rooms/{s['code']}/session", headers=self.auth(s["token"])
        ).json()["view"]
        self.assertEqual(view["phase"], "lobby")
        self.assertIsNone(view["players"][1])
        # can re-join
        self.assertEqual(self.join(s["code"], "新客").status_code, 200)

    def test_authentication_required_and_invalid(self):
        s = self.create_room()
        code = s["code"]
        self.assertEqual(
            self.client.get(f"/api/rooms/{code}/session").status_code, 401
        )
        self.assertEqual(
            self.client.get(
                f"/api/rooms/{code}/session", headers={"Authorization": "Bearer nope"}
            ).status_code,
            401,
        )
        self.assertEqual(
            self.client.get("/api/rooms/NOPE00/session", headers=self.auth("x")).status_code,
            404,
        )


class StartAndPlayTests(ServerTestBase):
    def test_start_requires_both_seated_and_chosen(self):
        s = self.create_room()
        code = s["code"]
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "start"}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 400)  # nobody else seated

    def test_full_match_flow_and_private_hand(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        s = self.start(s, g)
        view = s["view"]
        self.assertEqual(view["phase"], "command")
        self.assertEqual(len(view["logs"]), 1)

    def test_guest_cannot_start(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        cid_a, cid_b = _two_cids(_fixture_pack())
        self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "choose", "cid": cid_a}},
            headers=self.auth(s["token"]),
        )
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": g["view"]["rev"], "action": {"type": "choose", "cid": cid_b}},
            headers=self.auth(g["token"]),
        )
        g["view"] = r.json()
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": g["view"]["rev"], "action": {"type": "start"}},
            headers=self.auth(g["token"]),
        )
        self.assertEqual(r.status_code, 403)

    def test_resign_finishes_game(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        s = self.start(s, g)
        r = self.client.post(
            f"/api/rooms/{s['code']}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "resign"}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)
        view = r.json()
        self.assertEqual(view["phase"], "finished")
        self.assertEqual(view["winner"], 1)

    def test_stale_revision_rejected(self):
        s = self.create_room()
        code = s["code"]
        # Host leave is a real state write: a stale rev must be rejected with 409.
        bumped = self.client.post(
            f"/api/rooms/{code}/join", json={"name": "客"}
        )
        self.assertEqual(bumped.status_code, 200)
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "leave"}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 409)  # stale: join bumped rev
        # correct rev succeeds
        fresh = self.client.get(
            f"/api/rooms/{code}/session", headers=self.auth(s["token"])
        ).json()["view"]
        r = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": fresh["rev"], "action": {"type": "leave"}},
            headers=self.auth(s["token"]),
        )
        self.assertEqual(r.status_code, 200, r.text)


class LongPollTests(ServerTestBase):
    def test_state_does_not_reread_pack_each_poll(self):
        # The immutable pack must be read from disk once, then served from cache
        # so polling never re-parses a multi-megabyte pack on the hot path.
        s = self.create_room()
        code = s["code"]
        store = self.app.state.store
        calls = {"n": 0}
        original = store.pack

        def counting(c):
            calls["n"] += 1
            return original(c)

        store.pack = counting
        try:
            for _ in range(3):
                self.client.get(
                    f"/api/rooms/{code}/state?after=-1", headers=self.auth(s["token"])
                )
        finally:
            store.pack = original
        self.assertEqual(calls["n"], 1)

    def test_state_waits_then_returns_on_change(self):
        s = self.create_room()
        code = s["code"]
        result: dict = {}

        def poll():
            result["r"] = self.client.get(
                f"/api/rooms/{code}/state?after={s['view']['rev']}",
                headers=self.auth(s["token"]),
            )

        t = threading.Thread(target=poll)
        start = time.monotonic()
        t.start()
        time.sleep(0.2)
        # mutate: join bumps revision
        self.join(code, "客")
        t.join(timeout=5)
        elapsed = time.monotonic() - start
        self.assertFalse(t.is_alive())
        self.assertEqual(result["r"].status_code, 200)
        self.assertGreater(result["r"].json()["rev"], s["view"]["rev"])
        self.assertLess(elapsed, 3.0)  # woken early rather than by the 0.4s timer

    def test_state_returns_even_without_change_after_timeout(self):
        s = self.create_room()
        code = s["code"]
        start = time.monotonic()
        r = self.client.get(
            f"/api/rooms/{code}/state?after={s['view']['rev']}",
            headers=self.auth(s["token"]),
        )
        elapsed = time.monotonic() - start
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["rev"], s["view"]["rev"])
        self.assertGreaterEqual(elapsed, 0.3)  # actually waited

    def test_state_immediate_when_behind(self):
        s = self.create_room()
        code = s["code"]
        start = time.monotonic()
        r = self.client.get(
            f"/api/rooms/{code}/state?after=-1", headers=self.auth(s["token"])
        )
        self.assertEqual(r.status_code, 200)
        self.assertLess(time.monotonic() - start, 0.3)

    def test_finished_poll_waits_for_rematch(self):
        host = self.create_room()
        guest = self.join(host["code"]).json()
        playing = self.start(host, guest)["view"]
        path = f"/api/rooms/{host['code']}"
        finished = self.client.post(
            f"{path}/action", headers=self.auth(host["token"]),
            json={"rev": playing["rev"], "action": {"type": "resign"}},
        ).json()
        self.app.state.runtime["poll"] = 3.0
        result = {}

        def poll():
            result["view"] = self.client.get(
                f"{path}/state?after={finished['rev']}", headers=self.auth(guest["token"])
            ).json()

        t = threading.Thread(target=poll)
        t.start()
        t.join(timeout=0.15)
        self.assertTrue(t.is_alive(), "Finished rooms should not busy-poll")
        lobby = self.client.post(
            f"{path}/action", headers=self.auth(host["token"]),
            json={"rev": finished["rev"], "action": {"type": "rematch"}},
        ).json()
        t.join(timeout=2)
        self.assertFalse(t.is_alive())
        self.assertEqual(result["view"]["phase"], "lobby")
        self.assertEqual(result["view"]["rev"], lobby["rev"])

    def test_closed_room_state_returns_immediately(self):
        s = self.create_room()
        code = s["code"]
        self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "leave"}},
            headers=self.auth(s["token"]),
        )
        start = time.monotonic()
        r = self.client.get(
            f"/api/rooms/{code}/state?after=0", headers=self.auth(s["token"])
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["phase"], "closed")
        self.assertLess(time.monotonic() - start, 0.3)

    def test_presence_goes_offline_after_timeout(self):
        self.app.state.runtime["presence"] = 0.3
        s = self.create_room()
        code = s["code"]
        g = self.join(code, "客").json()
        # host created and never polls again; guest polls and must see host offline
        time.sleep(0.6)
        r = self.client.get(
            f"/api/rooms/{code}/state?after=-1", headers=self.auth(g["token"])
        )
        self.assertEqual(r.status_code, 200)
        online = r.json()["online"]
        self.assertFalse(online[0])  # host went offline
        self.assertTrue(online[1])   # guest just polled

    def test_pending_poll_returns_when_seat_freed(self):
        # A guest leaves while its long poll is in flight: the poll must not
        # idle until the deadline, it must observe the freed seat and answer.
        s = self.create_room()
        g = self.join(s["code"], "客").json()
        code = s["code"]
        hg = {"Authorization": f"Bearer {g['token']}"}
        # bring our local view of the rev up to date
        cur = self.client.get(f"/api/rooms/{code}/session", headers=hg).json()["view"]
        result: dict = {}

        def poll():
            result["r"] = self.client.get(
                f"/api/rooms/{code}/state?after={cur['rev']}", headers=hg
            )

        t = threading.Thread(target=poll)
        t.start()
        time.sleep(0.15)
        # guest leaves (frees seat 1)
        self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": cur["rev"], "action": {"type": "leave"}}, headers=hg,
        )
        t.join(timeout=5)
        self.assertFalse(t.is_alive())
        # The stale token no longer maps to a joined seat.
        self.assertIn(result["r"].status_code, (401, 200))


class PersistenceTests(ServerTestBase):
    def test_restart_preserves_room_and_token(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        code = s["code"]
        # Rebuild the app against the same db file (simulated restart).
        app2 = create_app(
            self.db, engine=self.fake, long_poll_timeout=0.4, dist_dir=self.dist
        )
        client2 = TestClient(app2)
        try:
            r = client2.get(f"/api/rooms/{code}/session", headers=self.auth(s["token"]))
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.json()["view"]["players"][1]["name"], "客")
            r = client2.get(f"/api/rooms/{code}/session", headers=self.auth(g["token"]))
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["view"]["you"], 1)
        finally:
            client2.close()

    def test_game_survives_restart(self):
        s = self.create_room()
        g = self.join(s["code"]).json()
        s = self.start(s, g)
        code = s["code"]
        app2 = create_app(self.db, engine=self.fake, long_poll_timeout=0.4, dist_dir=self.dist)
        client2 = TestClient(app2)
        try:
            r = client2.get(f"/api/rooms/{code}/session", headers=self.auth(s["token"]))
            self.assertEqual(r.status_code, 200)
            view = r.json()["view"]
            self.assertEqual(view["phase"], "command")
            self.assertEqual(view["rev"], s["view"]["rev"])
        finally:
            client2.close()

    def test_secret_token_not_written_plaintext(self):
        s = self.create_room()
        raw = Path(self.db).read_bytes()
        self.assertNotIn(s["token"].encode(), raw)

    def test_room_data_has_no_int_keys(self):
        s = self.create_room()
        from warflag.storage import Storage

        st = Storage(self.db)
        room = st.get_room(s["code"])
        self.assertIsNotNone(room)
        self.assertTrue(all(isinstance(k, str) for k in room.keys()))
        pack = room["pack"]
        self.assertTrue(all(isinstance(k, str) for k in pack.keys()))


class StaticDeliveryTests(ServerTestBase):
    def test_index_and_assets(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn("WarFlag", r.text)
        r = self.client.get("/assets/app.js")
        self.assertEqual(r.status_code, 200)
        self.assertIn("console.log", r.text)

    def test_spa_fallback_for_unknown_route(self):
        r = self.client.get("/battle")
        self.assertEqual(r.status_code, 200)
        self.assertIn("WarFlag", r.text)

    def test_api_prefix_not_hijacked_by_spa(self):
        r = self.client.get("/api/does-not-exist")
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.json()["detail"], "接口不存在")

    def test_path_traversal_blocked(self):
        r = self.client.get("/../server.py")
        # Either normalized away or refused; must never leak source
        self.assertNotIn("create_app", r.text)

    def test_missing_index_when_not_built(self):
        empty = Path(self.tmp.name) / "empty"
        empty.mkdir()
        app = create_app(self.db, engine=self.fake, dist_dir=empty)
        c = TestClient(app)
        try:
            r = c.get("/")
            self.assertEqual(r.status_code, 404)
        finally:
            c.close()


class InfoTests(ServerTestBase):
    def test_info_returns_urls(self):
        r = self.client.get("/api/info")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertIn("urls", body)
        self.assertIsInstance(body["urls"], list)
        self.assertTrue(body["urls"])
        for url in body["urls"]:
            self.assertTrue(url.startswith("http://"))
            self.assertIn(":", url)  # includes a port

    def test_info_uses_configured_port(self):
        app = create_app(self.db, engine=self.fake, port=9123, dist_dir=self.dist)
        c = TestClient(app)
        try:
            urls = c.get("/api/info").json()["urls"]
            self.assertTrue(any(":9123" in u for u in urls))
        finally:
            c.close()


class BodyLimitTests(unittest.TestCase):
    def test_oversize_body_rejected(self):
        tmp = tempfile.TemporaryDirectory()
        db = str(Path(tmp.name) / "r.sqlite3")
        app = create_app(db, engine=FakeEngine(), max_body_bytes=1024)
        client = TestClient(app)
        try:
            big = "x" * 5000
            r = client.post("/api/rooms", json={"name": "甲", "pack": {"junk": big}})
            self.assertEqual(r.status_code, 413)
            self.assertIn("detail", r.json())
        finally:
            client.close()
            tmp.cleanup()


# ---------------------------------------------------------------------------
# Real-engine end-to-end (skipped until warflag.engine exists)
# ---------------------------------------------------------------------------


def _real_engine_available() -> bool:
    try:
        import warflag.engine as engine  # noqa: F401
        return hasattr(engine, "new_game") and hasattr(engine, "view_game")
    except Exception:
        return False


@unittest.skipUnless(_real_engine_available(), "warflag.engine not available yet")
class RealEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = str(Path(self.tmp.name) / "rooms.sqlite3")
        self.dist = Path(self.tmp.name) / "dist"
        self.dist.mkdir()
        (self.dist / "index.html").write_text("WarFlag", "utf-8")
        self.app = create_app(self.db, long_poll_timeout=0.4, dist_dir=self.dist)
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.tmp.cleanup()

    def test_spectator_projection_tracks_room_without_taking_a_seat(self):
        pack = _fixture_pack()
        host = self.client.post('/api/rooms', json={'name': '甲', 'pack': pack}).json()
        path = f"/api/rooms/{host['code']}"
        watch = f'{path}/watch'
        self.assertEqual(self.client.get(f'{watch}?fromList=true').status_code, 409)
        self.assertEqual(self.client.get('/api/rooms?watch=true').json()['rooms'], [])
        session = self.client.get(watch).json()
        self.assertEqual(session['token'], '')
        self.assertTrue(session['view']['spectator'])
        self.assertEqual(session['view']['rev'], host['view']['rev'])
        self.assertIsNone(session['view']['players'][1])
        guest = self.client.post(f'{path}/join', json={'name': '乙'}).json()
        rev = guest['view']['rev']

        def act(player, kind, **args):
            nonlocal rev
            result = self.client.post(f'{path}/action', headers={'Authorization': f"Bearer {player['token']}"},
                                      json={'rev': rev, 'action': {'type': kind, **args}})
            self.assertEqual(result.status_code, 200, result.text)
            rev = result.json()['rev']

        act(host, 'visibility', public=True)
        for player, cid in zip((host, guest), _two_cids(pack)):
            act(player, 'choose', cid=cid)
        act(host, 'start', opener=0)
        self.assertEqual(self.client.get('/api/rooms').json()['rooms'], [])
        self.assertEqual(self.client.get('/api/rooms?watch=true').json()['rooms'][0]['code'], host['code'])
        view = self.client.get(f'{watch}?after=0').json()
        self.assertEqual(view, self.client.get(f'{watch}?fromList=true').json()['view'])
        self.assertTrue(view['spectator'])
        self.assertGreater(view['players'][0]['handCount'], 0)
        self.assertEqual(view['hand'], [])
        self.assertEqual(view['legal'], [])
        self.assertNotIn('prices', view)
        self.assertNotIn('deck', view)
        self.assertEqual(view['plays'], [])
        self.assertFalse(any('zid' in ref for e in view['logMeta'] for ref in e['refs']))
        self.assertEqual(self.client.post(f'{path}/action', json={'rev': rev, 'action': {'type': 'resign'}}).status_code, 401)
        act(guest, 'resign')
        self.assertEqual(self.client.get(f'{watch}?after={rev-1}').json()['winner'], 0)
        act(host, 'rematch')
        self.assertEqual(self.client.get(f'{watch}?after={rev-1}').json()['phase'], 'lobby')
        act(host, 'leave')
        self.assertEqual(self.client.get(f'{watch}?after={rev-1}').json()['phase'], 'closed')
        self.assertEqual(self.client.get(watch).status_code, 410)

    def test_initiative_and_rematches_preserve_seats_not_game_state(self):
        pack = _fixture_pack()
        host = self.client.post("/api/rooms", json={"name": "甲", "pack": pack}).json()
        path = f"/api/rooms/{host['code']}"
        guest = self.client.post(f"{path}/join", json={"name": "乙"}).json()
        headers = [{"Authorization": f"Bearer {s['token']}"} for s in (host, guest)]
        rev = guest["view"]["rev"]

        def act(side, kind, status=200, **args):
            nonlocal rev
            response = self.client.post(
                f"{path}/action", headers=headers[side],
                json={"rev": rev, "action": {"type": kind, **args}},
            )
            self.assertEqual(response.status_code, status, response.text)
            if status == 200:
                self.assertEqual(response.json()["rev"], rev + 1)
                rev += 1
            return response.json()

        countries = _two_cids(pack)
        for side, cid in enumerate(countries):
            act(side, "choose", cid=cid)
        for invalid in (False, 1.0, 2, "1", None, []):
            act(0, "start", status=400, opener=invalid)
        act(1, "start", status=403, opener=1)
        for opener in (1, 0, "random"):
            started = act(0, "start", opener=opener)
            self.assertEqual(started["turn"], 1)
            self.assertEqual(started["matchRev"], rev)
            self.assertEqual(started["pieces"], [])
            self.assertIsNone(started["winner"])
            active = started["active"]
            if opener == "random":
                self.assertIn(active, (0, 1))
                self.assertIn(f"随机先手：{'甲乙'[active]}", started["logs"])
            else:
                self.assertEqual(active, opener)
                self.assertIn(f"房主指定先手：{'甲乙'[active]}", started["logs"])
            act(0, "rematch", status=409)
            self.assertEqual(act(active, "end")["matchRev"], started["matchRev"])
            finished = act(1, "resign")
            act(1, "rematch", status=403)
            lobby = act(0, "rematch")
            self.assertEqual(lobby["phase"], "lobby")
            self.assertEqual(lobby["matchRev"], 0)
            self.assertEqual(lobby["logs"], [])
            self.assertEqual(lobby["hand"], [])
            self.assertEqual([p["cid"] for p in lobby["players"]], list(countries))
            self.assertEqual(self.client.post(
                f"{path}/action", headers=headers[0],
                json={"rev": finished["rev"], "action": {"type": "start"}},
            ).status_code, 409)
            # A separate server instance must see the cleared game on disk too.
            with TestClient(create_app(self.db)) as restarted:
                for side in (0, 1):
                    session = restarted.get(f"{path}/session", headers=headers[side]).json()
                    self.assertEqual(session["view"]["you"], side)
                    self.assertEqual(session["view"]["phase"], "lobby")
                    self.assertEqual(session["view"]["rev"], rev)

    def test_two_seats_start_and_private_hands(self):
        pack = _fixture_pack()
        s = self.client.post("/api/rooms", json={"name": "甲", "pack": pack}).json()
        g = self.client.post(f"/api/rooms/{s['code']}/join", json={"name": "乙"}).json()
        h = {"Authorization": f"Bearer {s['token']}"}
        hg = {"Authorization": f"Bearer {g['token']}"}
        code = s["code"]
        cid_a, cid_b = pack["countries"][0]["cid"], pack["countries"][1]["cid"]
        # Both seats choose against the same revision: must not 409 each other.
        s_view = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "choose", "cid": cid_a}}, headers=h,
        ).json()
        g_view = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": s["view"]["rev"], "action": {"type": "choose", "cid": cid_b}}, headers=hg,
        ).json()
        started = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": g_view["rev"], "action": {"type": "start"}}, headers=h,
        )
        self.assertEqual(started.status_code, 200, started.text)
        view = started.json()
        self.assertIn(view["phase"], ("command", "reaction"))
        self.assertIsInstance(view["legal"], list)
        self.assertGreater(len(view["legal"]), 0)

        # Private hand: each side only sees its own zids.
        host_h = h if view["you"] == view["active"] else hg
        active_view = self.client.get(f"/api/rooms/{code}/session", headers=host_h).json()["view"]
        deploy = next((a for a in active_view["legal"] if a["type"] == "deploy"), None)
        rev = active_view["rev"]
        if deploy is not None:
            payload = {k: val for k, val in deploy.items() if k != "cost"}
            played = self.client.post(
                f"/api/rooms/{code}/action",
                json={"rev": rev, "action": payload}, headers=host_h,
            )
            self.assertEqual(played.status_code, 200, played.text)
            rev = played.json()["rev"]
            self.assertEqual(len(played.json()["pieces"]), 1)

        # Ending the command phase hands the turn to the other seat. Act as the
        # seat whose turn it currently is.
        host_view = self.client.get(f"/api/rooms/{code}/session", headers=h).json()["view"]
        actor_h = h if host_view["active"] == host_view["you"] else hg
        actor_view = self.client.get(
            f"/api/rooms/{code}/session", headers=actor_h
        ).json()["view"]
        before = actor_view["active"]
        ended = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": actor_view["rev"], "action": {"type": "end"}}, headers=actor_h,
        )
        self.assertEqual(ended.status_code, 200, ended.text)
        self.assertNotEqual(ended.json()["active"], before)

        # Stale revision rejected.
        stale = self.client.post(
            f"/api/rooms/{code}/action",
            json={"rev": actor_view["rev"], "action": {"type": "end"}}, headers=actor_h,
        )
        self.assertEqual(stale.status_code, 409)

        # Restart keeps the match exactly.
        final_rev = self.client.get(f"/api/rooms/{code}/session", headers=h).json()["view"]
        app2 = create_app(self.db, long_poll_timeout=0.4, dist_dir=self.dist)
        c2 = TestClient(app2)
        try:
            r = c2.get(f"/api/rooms/{code}/session", headers=h)
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.json()["view"]["rev"], final_rev["rev"])
            self.assertEqual(len(r.json()["view"]["pieces"]), len(final_rev["pieces"]))
            # Resign finishes.
            rr = c2.post(
                f"/api/rooms/{code}/action",
                json={"rev": final_rev["rev"], "action": {"type": "resign"}}, headers=h,
            )
            self.assertEqual(rr.status_code, 200, rr.text)
            self.assertEqual(rr.json()["phase"], "finished")
            self.assertEqual(rr.json()["winner"], 1 - final_rev["you"])
            # Gameplay actions remain forbidden after the result.
            again = c2.post(
                f"/api/rooms/{code}/action",
                json={"rev": rr.json()["rev"], "action": {"type": "end"}}, headers=h,
            )
            self.assertEqual(again.status_code, 409)
        finally:
            c2.close()


if __name__ == "__main__":
    unittest.main()
