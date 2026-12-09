class Solution:
    def sumOfLeftLeaves(self, root):
        total = 0
        stack = [(root, False)]
        while stack:
            node, is_left = stack.pop()
            if node is None:
                continue
            if is_left and not node.left and not node.right:
                total += node.val
            stack.extend([(node.left, True), (node.right, False)])
        return total
