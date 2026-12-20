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

    def test_end_with_an_error_message_and_build_of_nothing_are_lost(self):
        end = {"action": "End", "updatedInfo": "Already ending the player's turn"}
        build = {"action": "Build", "newUnit": {"global": None}}
        self.assertEqual(awbw_zip.api_actions(end, None)[-1]["action"], awbw_zip.LOST)
        self.assertEqual(awbw_zip.api_actions(build, None)[-1]["action"], awbw_zip.LOST)


class SplitTurns(unittest.TestCase):
    END = {"action": "End", "updatedInfo": {"event": "NextTurn"}}
    TAG = {"action": "Tag", "updatedInfo": {"event": "NextTurn"}}

    def states(self, keys):
        return [{"day": d, "turn": p} for d, p in keys]

    def test_a_turn_split_over_two_lines_is_joined(self):
        # Player 2's day-1 turn ends on a line of its own, numbered day 2 (here a tag game's Tag).
        mv = {"action": "Move"}
        turns = awbw_zip.Turns([(1, 1, [mv, self.END]), (2, 1, [mv]), (2, 2, [self.TAG]), (1, 2, [mv, self.END])])
        states = self.states([(1, 1), (1, 2), (2, 1)])
        out = awbw_zip.rejoin(states, turns)
        self.assertEqual([out.key(i) for i in range(len(out))], [(1, 1), (2, 1), (1, 2)])
        self.assertEqual(out[1][2], [mv, self.TAG])

    def test_no_join_when_it_does_not_line_up(self):
        mv = {"action": "Move"}
        turns = awbw_zip.Turns([(1, 1, [mv]), (1, 1, [mv]), (2, 1, [self.END])])
        states = self.states([(1, 2), (2, 1)])     # the first snapshot doesn't match
        self.assertIs(awbw_zip.rejoin(states, turns), turns)


if __name__ == "__main__":
    unittest.main()
