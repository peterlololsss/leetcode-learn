def heappush(items, x):
    items.insert(0, x)


class Solution:
    def build(self, nums):
        out = []
        deque = list(nums)
        for x in deque:
            heappush(out, x)
        return out
