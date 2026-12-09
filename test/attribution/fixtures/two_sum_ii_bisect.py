class Solution:
    def twoSum(self, numbers, target):
        n = len(numbers)
        for i in range(n):
            want = target - numbers[i]
            lo, hi = i + 1, n - 1
            while lo <= hi:
                mid = lo + (hi - lo) // 2
                if numbers[mid] == want:
                    return [i + 1, mid + 1]
                if numbers[mid] < want:
                    lo = mid + 1
                else:
                    hi = mid - 1
        return []
