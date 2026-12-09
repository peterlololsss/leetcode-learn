class Solution:
    def findOrder(self, numCourses, prerequisites):
        graph = [[] for _ in range(numCourses)]
        need = [0] * numCourses
        for c, p in prerequisites:
            graph[p].append(c)
            need[c] += 1
        order = [c for c in range(numCourses) if need[c] == 0]
        head = 0
        while head < len(order):
            u = order[head]
            head += 1
            for v in graph[u]:
                need[v] -= 1
                if need[v] == 0:
                    order.append(v)
        return order if len(order) == numCourses else []
