class Solution:
    def rightSideView(self, root):
        if root is None:
            return []
        out = []
        level = [root]
        while level:
            out.append(level[-1].val)
            nxt = []
            for node in level:
                for child in (node.left, node.right):
                    if child:
                        nxt.append(child)
            level = nxt
        return out
