class Solution:
    def mergeTwoLists(self, a, b):
        if not a or not b:
            return a or b
        if a.val > b.val:
            a, b = b, a
        a.next = self.mergeTwoLists(a.next, b)
        return a
