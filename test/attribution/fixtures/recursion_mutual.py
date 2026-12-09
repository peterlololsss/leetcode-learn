def is_even(n):
    return True if n == 0 else is_odd(n - 1)


def is_odd(n):
    return False if n == 0 else is_even(n - 1)


class Solution:
    def check(self, n: int) -> bool:
        return is_even(n)
