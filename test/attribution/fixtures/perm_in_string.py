class Solution:
    def checkInclusion(self, s1: str, s2: str) -> bool:
        m = len(s1)
        if m > len(s2):
            return False
        want = [0] * 26
        have = [0] * 26
        for ch in s1:
            want[ord(ch) - 97] += 1
        for i in range(len(s2)):
            have[ord(s2[i]) - 97] += 1
            if i >= m:
                have[ord(s2[i - m]) - 97] -= 1
            if have == want:
                return True
        return False
