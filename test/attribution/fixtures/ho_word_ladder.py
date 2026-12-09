from collections import deque, defaultdict


class Solution:
    def ladderLength(self, beginWord, endWord, wordList):
        if endWord not in wordList:
            return 0
        buckets = defaultdict(list)
        for w in wordList:
            for i in range(len(w)):
                buckets[w[:i] + "*" + w[i + 1:]].append(w)
        seen = {beginWord}
        q = deque([(beginWord, 1)])
        while q:
            w, d = q.popleft()
            for i in range(len(w)):
                for nb in buckets[w[:i] + "*" + w[i + 1:]]:
                    if nb == endWord:
                        return d + 1
                    if nb not in seen:
                        seen.add(nb)
                        q.append((nb, d + 1))
        return 0
