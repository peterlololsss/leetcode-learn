class Solution:
    def isValid(self, s):
        pairs = {")": "(", "]": "[", "}": "{"}
        open_ = []
        for ch in s:
            if ch in pairs:
                if not open_ or open_[-1] != pairs[ch]:
                    return False
                del open_[-1]
            else:
                open_.append(ch)
        return not open_
