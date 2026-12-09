class BitNode:
    def __init__(self):
        self.kids = [None, None]


class Solution:
    def findMaximumXOR(self, nums):
        root = BitNode()
        for x in nums:
            node = root
            for b in range(31, -1, -1):
                bit = (x >> b) & 1
                if node.kids[bit] is None:
                    node.kids[bit] = BitNode()
                node = node.kids[bit]
        best = 0
        for x in nums:
            node = root
            cur = 0
            for b in range(31, -1, -1):
                bit = (x >> b) & 1
                if node.kids[1 - bit] is not None:
                    cur |= 1 << b
                    node = node.kids[1 - bit]
                else:
                    node = node.kids[bit]
            best = max(best, cur)
        return best
