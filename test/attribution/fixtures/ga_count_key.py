class Solution:
    def groupAnagrams(self, strs):
        groups = {}
        for w in strs:
            key = [0] * 26
            for ch in w:
                key[ord(ch) - 97] += 1
            groups.setdefault(tuple(key), []).append(w)
        return list(groups.values())
