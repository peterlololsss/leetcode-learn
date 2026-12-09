import heapq


class Solution:
    def shortestSubarray(self, nums, k):
        heap = [(0, -1)]
        acc = 0
        best = float("inf")
        for i, x in enumerate(nums):
            acc += x
            while heap and acc - heap[0][0] >= k:
                best = min(best, i - heapq.heappop(heap)[1])
            heapq.heappush(heap, (acc, i))
        return -1 if best == float("inf") else best
