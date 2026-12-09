import string


class Solution:
    def groupAnagrams(self, strs):
        groups = {}
        for w in strs:
            key = tuple(w.count(c) for c in string.ascii_lowercase)
            groups.setdefault(key, []).append(w)
        return list(groups.values())
