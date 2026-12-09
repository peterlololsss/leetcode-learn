from collections import deque


class Solution:
    def removeStars(self, s: str) -> str:
        out = deque()
        skip = 0
        for ch in reversed(s):
            if ch == '*':
                skip += 1
            elif skip:
                skip -= 1
            else:
                out.appendleft(ch)
        return ''.join(out)
