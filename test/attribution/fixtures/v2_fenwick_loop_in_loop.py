class Solution:
    def countSmaller(self, nums):
        ranks = {v: i + 1 for i, v in enumerate(sorted(set(nums)))}
        tree = [0] * (len(ranks) + 1)
        out = []
        for x in reversed(nums):
            i = ranks[x] - 1
            s = 0
            while i > 0:
                s += tree[i]
                i -= i & -i
            out.append(s)
            i = ranks[x]
            while i < len(tree):
                tree[i] += 1
                i += i & -i
        return out[::-1]
