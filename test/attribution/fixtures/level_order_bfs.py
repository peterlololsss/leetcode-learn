import collections


class Solution:
    def levelOrder(self, root):
        if not root:
            return []
        out = []
        q = collections.deque([root])
        while q:
            row = []
            for _ in range(len(q)):
                node = q.popleft()
                row.append(node.val)
                if node.left:
                    q.append(node.left)
                if node.right:
                    q.append(node.right)
            out.append(row)
        return out
