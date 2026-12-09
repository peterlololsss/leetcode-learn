import heapq


class Solution:
    def findKthLargest(self, nums, k):
        h = [-x for x in nums]
        heapq.heapify(h)
        for _ in range(k - 1):
            heapq.heappop(h)
        return -h[0]
