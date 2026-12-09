from typing import List
from math import prod
class Solution:
    def productExceptSelf(self, nums: List[int]) -> List[int]:
        return [prod(nums[:i]) * prod(nums[i + 1:]) for i in range(len(nums))]
