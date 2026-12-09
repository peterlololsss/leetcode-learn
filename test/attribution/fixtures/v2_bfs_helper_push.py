from collections import deque


class Solution:
    def minDepth(self, root):
        if root is None:
            return 0
        q = deque([(root, 1)])
        while q:
            node, d = q.popleft()
            if not node.left and not node.right:
                return d
            self._push_kids(q, node, d)
        return 0

    def _push_kids(self, q, node, d):
        for kid in (node.left, node.right):
            if kid:
                q.append((kid, d + 1))
