from collections import Counter


class Solution:
    def isNStraightHand(self, hand, groupSize):
        if len(hand) % groupSize:
            return False
        cnt = Counter(hand)
        for start in sorted(cnt):
            k = cnt[start]
            if k == 0:
                continue
            for v in range(start, start + groupSize):
                if cnt[v] < k:
                    return False
                cnt[v] -= k
        return True
