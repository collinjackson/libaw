#!/usr/bin/env python3
"""Tests for tools/awbw_zip.py that need no replay (standard library only).

    python3 -I tools/test_awbw_zip.py
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import awbw_zip  # noqa: E402


def php_line(pid, day, actions):
    """An actions-file line's PHP array (what follows "a:"), actions given as strings."""
    body = "".join(f'i:{k};s:{len(s.encode())}:"{s}";' for k, s in enumerate(actions))
    return f"a:3:{{i:0;i:{pid};i:1;i:{day};i:2;a:{len(actions)}:{{{body}}}}}".encode()


class LostActions(unittest.TestCase):
    def test_array_becomes_a_lost_action(self):
        # Some replays (2022 to January 2024) have the word "Array" in place of an action.
        acts = awbw_zip._actions(php_line(7, 3, ['{"action":"Build"}', "Array", '{"action":"End"}']))
        self.assertEqual([a["action"] for a in acts], ["Build", awbw_zip.LOST, "End"])
        self.assertEqual(acts[1]["recorded"], "Array")

    def test_lost_action_passes_through_as_api_action(self):
        out = awbw_zip.api_actions({"action": awbw_zip.LOST, "recorded": "Array"}, None)
        self.assertEqual(out[0]["action"], awbw_zip.LOST)


if __name__ == "__main__":
    unittest.main()
