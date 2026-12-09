class Solution:
    def accountsMerge(self, accounts):
        parent = {}
        owner = {}

        def find(e):
            if parent.setdefault(e, e) != e:
                parent[e] = find(parent[e])
            return parent[e]

        for acct in accounts:
            name, first = acct[0], acct[1]
            for e in acct[1:]:
                owner[e] = name
                parent[find(e)] = find(first)
        groups = {}
        for e in owner:
            groups.setdefault(find(e), []).append(e)
        return [[owner[r]] + sorted(es) for r, es in groups.items()]
