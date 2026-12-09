class Solution:
    def minEatingSpeed(self, piles, h):
        speed = 1
        while True:
            if sum((p + speed - 1) // speed for p in piles) <= h:
                return speed
            speed += 1
