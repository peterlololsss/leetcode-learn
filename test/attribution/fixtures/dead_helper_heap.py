import heapq


def unused_topk(nums, k):
    h = []
    for x in nums:
        heapq.heappush(h, x)
        if len(h) > k:
            heapq.heappop(h)
    return h[0]


class Solution:
    def _old_attempt(self, nums, k):
        return heapq.nlargest(k, nums)[-1]

    def findKthLargest(self, nums, k):
        return sorted(nums)[-k]
