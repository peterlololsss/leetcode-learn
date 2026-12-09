#!/usr/bin/env python3
"""Validate the leetcode-learn domain catalog (README.md in this directory is the spec).

Usage: python3 validate_catalog.py   (run from this directory)

Reads kc-graph.json, items.json, check-templates.json and cores/*.json. Prints ERROR and WARN
lines, then a stats block. Exits 1 if any ERROR was reported. Standard library only.
"""
import ast
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))

ID_RE = re.compile(r"^[a-z]+\.[a-z0-9]+(-[a-z0-9]+)*$")

KIND_PREFIX = {
    "area": "area", "skill": "skill", "technique": "tech", "ds": "ds",
    "transform": "xf", "modeling": "mod", "analysis": "an", "impl": "impl",
    "math": "math", "process": "proc",
}
PREFIX_KIND = {v: k for k, v in KIND_PREFIX.items()}

ALLOWED_FORMS = {
    "area": set(),
    "skill": {"solve", "resolve"},
    "technique": {"solve", "resolve", "classify", "trace", "counterexample"},
    "ds": {"trace", "cost", "classify", "solve"},
    "transform": {"optimize", "solve", "classify", "cost", "counterexample"},
    "modeling": {"classify", "solve"},
    "analysis": {"cost", "counterexample", "classify"},
    "impl": {"solve", "trace"},
    "math": {"solve", "cost", "trace"},
    "process": {"event"},
}

# research/03 section 3: the 25 in-scope ladder skills.
LEGACY_SKILLS = {
    "hashing", "two-pointers", "sliding-window", "prefix-sum", "binary-search",
    "binary-search-answer", "stack", "monotonic-stack", "linked-list", "heap",
    "intervals", "greedy", "tree-traversal", "bst", "trie", "backtracking",
    "graph-traversal", "topological-sort", "union-find", "weighted-graph",
    "dp-1d", "dp-2d", "bit-manipulation", "math-geometry", "design",
}

EDGE_TYPES = {"requires", "uses", "encompasses", "contrasts", "cue_for", "variant_of"}
DECISION_EDGE_TYPES = {"requires", "encompasses"}
SOURCE_RE = re.compile(r"^(curriculum:[a-z0-9][a-z0-9._-]*|expert|data|llm_proposed)$")

SIGNATURE_VOCAB = {
    "hash_map", "hash_set", "counter", "sort_call", "heap", "deque", "stack_list",
    "recursion", "memo", "dp_array", "nested_loop", "two_index", "binary_search_loop",
    "bisect_call", "union_find", "trie_node", "bfs_queue", "bit_ops", "prefix_array",
    "ordered_map", "backtrack_undo", "node_recursion", "linked_nodes",
    "prefix_2d", "sum_call", "linear_scan", "loop_depth3", "deque_stack", "query_before_store",
}
TEMPLATE_FORMS = {"trace", "cost", "classify", "counterexample"}
POOLS = {"general", "transfer_reserve", "worked_example"}
DIFFICULTIES = {"Easy", "Medium", "Hard"}
ROLES = {"core", "support"}

MAX_SUMMARY_WORDS = 30
MAX_MISCONCEPTION_WORDS = 30
MAX_DISCRIMINATOR_WORDS = 30
MAX_DETAILS_WORDS = 40
MAX_HARD_REQUIRES = 20
MAX_ENCOMPASSES = 12

errors = []
warns = []


def err(rule, msg):
    errors.append("ERROR %s %s" % (rule, msg))


def warn(rule, msg):
    warns.append("WARN %s %s" % (rule, msg))


def words(s):
    return len(str(s).split())


def nonempty(v):
    if v is None:
        return False
    if isinstance(v, (str, list, dict)):
        return len(v) > 0
    return True


def load(name):
    path = os.path.join(HERE, name)
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        err("LOAD", "%s not found" % name)
    except json.JSONDecodeError as e:
        err("LOAD", "%s is not valid JSON: %s" % (name, e))
    return None


def node_ref_ok(s):
    """True if s looks like a node id (known prefix + id shape)."""
    return isinstance(s, str) and bool(ID_RE.match(s)) and s.split(".", 1)[0] in PREFIX_KIND


def find_cycle(adj, nodes):
    """Return one cycle as a list of ids, or None. Iterative 3-colour DFS."""
    color = {n: 0 for n in nodes}
    for start in nodes:
        if color[start]:
            continue
        stack = [(start, iter(adj.get(start, ())))]
        path = [start]
        color[start] = 1
        while stack:
            u, it = stack[-1]
            advanced = False
            for v in it:
                if color.get(v, 0) == 1:
                    return path[path.index(v):] + [v]
                if color.get(v, 0) == 0:
                    color[v] = 1
                    stack.append((v, iter(adj.get(v, ()))))
                    path.append(v)
                    advanced = True
                    break
            if not advanced:
                color[u] = 2
                stack.pop()
                path.pop()
    return None


def longest_chain(adj, nodes):
    """Longest path (in nodes) in a DAG given as adjacency; returns list of ids."""
    memo = {}
    order = []
    seen = set()
    for s in nodes:  # iterative post-order
        if s in seen:
            continue
        stack = [(s, False)]
        while stack:
            u, done = stack.pop()
            if done:
                order.append(u)
                continue
            if u in seen:
                continue
            seen.add(u)
            stack.append((u, True))
            for v in adj.get(u, ()):
                if v not in seen:
                    stack.append((v, False))
    for u in order:  # children before parents
        best = [u]
        for v in adj.get(u, ()):
            cand = [u] + memo[v]
            if len(cand) > len(best):
                best = cand
        memo[u] = best
    return max(memo.values(), key=len) if memo else []


def main():
    graph = load("kc-graph.json")
    items_doc = load("items.json")
    tmpl_doc = load("check-templates.json")
    if graph is None or items_doc is None or tmpl_doc is None:
        report({}, [], [], {}, [], {})
        return

    raw_nodes = list(graph.get("areas", [])) + list(graph.get("nodes", []))
    for a in graph.get("areas", []):
        if a.get("kind") != "area":
            err("R1", "%s is listed under 'areas' but kind=%r" % (a.get("id"), a.get("kind")))

    # ---------------- R1: ids ----------------
    nodes = {}
    for n in raw_nodes:
        nid, kind = n.get("id"), n.get("kind")
        if not isinstance(nid, str) or not ID_RE.match(nid):
            err("R1", "bad id %r" % (nid,))
            continue
        if nid in nodes:
            err("R1", "duplicate id %s" % nid)
            continue
        if kind not in KIND_PREFIX:
            err("R1", "%s has unknown kind %r" % (nid, kind))
            continue
        if nid.split(".", 1)[0] != KIND_PREFIX[kind]:
            err("R1", "%s: prefix does not match kind %s (expected %s.)" % (nid, kind, KIND_PREFIX[kind]))
        nodes[nid] = n

    kind_of = {k: v["kind"] for k, v in nodes.items()}

    # ---------------- R2: parents ----------------
    for nid, n in nodes.items():
        kind = n["kind"]
        parent = n.get("parent")
        if kind == "area":
            if parent:
                err("R2", "area %s must not have a parent" % nid)
            continue
        if not parent or parent not in nodes:
            err("R2", "%s: parent %r does not exist" % (nid, parent))
            continue
        pk = kind_of[parent]
        if kind == "skill" and pk != "area":
            err("R2", "skill %s: parent %s must be an area" % (nid, parent))
        elif kind == "technique" and pk != "skill":
            err("R2", "technique %s: parent %s must be a skill" % (nid, parent))
        elif kind not in ("skill", "technique") and pk not in ("area", "skill"):
            err("R2", "%s: parent %s must be an area or a skill" % (nid, parent))

    # ---------------- R3: the 25 legacy skills ----------------
    legacy_seen = Counter()
    for nid, n in nodes.items():
        if n["kind"] != "skill":
            continue
        lid = n.get("legacy_skill_id")
        legacy_seen[lid] += 1
        if lid not in LEGACY_SKILLS:
            err("R3", "%s: legacy_skill_id %r is not one of the 25" % (nid, lid))
        elif nid != "skill." + lid:
            err("R3", "%s: id must be skill.%s" % (nid, lid))
    for lid, c in legacy_seen.items():
        if c > 1:
            err("R3", "legacy skill %s appears %d times" % (lid, c))
    missing = LEGACY_SKILLS - set(legacy_seen)
    if missing:
        err("R3", "missing legacy skills: %s" % ", ".join(sorted(missing)))

    # ---------------- R4: fields ----------------
    required = {
        "skill": ["legacy_skill_id", "family"],
        "technique": ["invariant", "subgoals", "cues", "fails_when", "complexity"],
        "ds": ["operations", "invariant", "library", "pitfalls"],
        "transform": ["from", "to", "trigger", "gain", "fails_when"],
        "modeling": ["cues", "move"],
        "analysis": ["details"],
        "impl": ["details", "pitfalls"],
        "math": ["details"],
        "process": ["observed_by"],
    }
    for nid, n in nodes.items():
        kind = n["kind"]
        if not nonempty(n.get("name")):
            err("R4", "%s: missing name" % nid)
        if not nonempty(n.get("summary")):
            err("R4", "%s: missing summary" % nid)
        elif words(n["summary"]) > MAX_SUMMARY_WORDS:
            err("R4", "%s: summary has %d words (max %d)" % (nid, words(n["summary"]), MAX_SUMMARY_WORDS))
        al = n.get("aliases")
        if not isinstance(al, dict) or not isinstance(al.get("en"), list) or not isinstance(al.get("zh"), list):
            err("R4", "%s: aliases must be {en: [], zh: []}" % nid)
        if not isinstance(n.get("sources"), list) or not n.get("sources"):
            err("R4", "%s: sources must be a non-empty list" % nid)
        if "in_scope" in n and not isinstance(n["in_scope"], bool):
            err("R4", "%s: in_scope must be a boolean" % nid)
        forms = n.get("evidence_forms")
        if kind == "area":
            if forms:
                err("R4", "area %s must not declare evidence_forms" % nid)
        else:
            if not isinstance(forms, list) or not forms:
                err("R4", "%s: evidence_forms must be non-empty" % nid)
            else:
                bad = [f for f in forms if f not in ALLOWED_FORMS[kind]]
                if bad:
                    err("R4", "%s: evidence_forms %s not allowed for kind %s" % (nid, bad, kind))
        for f in required.get(kind, []):
            if not nonempty(n.get(f)):
                err("R4", "%s: required field %r missing or empty" % (nid, f))
        for m in n.get("misconceptions", []) or []:
            if not (isinstance(m, dict) and nonempty(m.get("id")) and nonempty(m.get("text")) and nonempty(m.get("shows_as"))):
                err("R4", "%s: misconception needs id, text, shows_as: %r" % (nid, m))
            elif words(m["text"]) > MAX_MISCONCEPTION_WORDS:
                err("R4", "%s: misconception %s has %d words (max %d)" % (nid, m["id"], words(m["text"]), MAX_MISCONCEPTION_WORDS))
        if kind == "technique":
            sg, cues, fw, cx = n.get("subgoals"), n.get("cues"), n.get("fails_when"), n.get("complexity")
            if isinstance(sg, list) and not 3 <= len(sg) <= 6:
                err("R4", "%s: subgoals must have 3-6 entries (has %d)" % (nid, len(sg)))
            if isinstance(cues, list) and not 2 <= len(cues) <= 5:
                err("R4", "%s: cues must have 2-5 entries (has %d)" % (nid, len(cues)))
            if not isinstance(fw, list) or len(fw) < 1:
                err("R4", "%s: fails_when must be a list with >= 1 entry" % nid)
            if not (isinstance(cx, dict) and nonempty(cx.get("time")) and nonempty(cx.get("space"))):
                err("R4", "%s: complexity must be {time, space}" % nid)
        if kind == "ds":
            ops = n.get("operations")
            if isinstance(ops, list):
                for o in ops:
                    if not (isinstance(o, dict) and nonempty(o.get("op")) and nonempty(o.get("cost"))):
                        err("R4", "%s: operation needs op and cost: %r" % (nid, o))
            lib = n.get("library")
            if not (isinstance(lib, dict) and all(nonempty(lib.get(k)) for k in ("python", "java", "cpp"))):
                err("R4", "%s: library must have python, java and cpp" % nid)
        if kind == "transform":
            to = n.get("to")
            if to and to not in nodes:
                err("R4", "%s: 'to' %r is not an existing node" % (nid, to))
            frm = n.get("from")
            if node_ref_ok(frm) and frm not in nodes:
                err("R4", "%s: 'from' %r looks like a node id but does not exist" % (nid, frm))
            if not isinstance(n.get("gain"), dict) or not n.get("gain"):
                err("R4", "%s: gain must be a non-empty object" % nid)
        if kind in ("analysis", "impl", "math") and nonempty(n.get("details")):
            if words(n["details"]) > MAX_DETAILS_WORDS:
                err("R4", "%s: details has %d words (max %d)" % (nid, words(n["details"]), MAX_DETAILS_WORDS))

    # ---------------- R5: edges ----------------
    edges = graph.get("edges", [])
    seen_edges = set()
    seen_contrasts = set()
    good_edges = []
    for i, e in enumerate(edges):
        t, a, b = e.get("type"), e.get("from"), e.get("to")
        tag = "edge[%d] %s %s->%s" % (i, t, a, b)
        ok = True
        if t not in EDGE_TYPES:
            err("R5", "%s: unknown edge type" % tag)
            ok = False
        for end in (a, b):
            if end not in nodes:
                err("R5", "%s: endpoint %r does not exist" % (tag, end))
                ok = False
        if a == b:
            err("R5", "%s: self-loop" % tag)
            ok = False
        src = e.get("source")
        if not isinstance(src, str) or not SOURCE_RE.match(src):
            err("R5", "%s: bad source %r" % (tag, src))
        if not isinstance(e.get("audited"), bool):
            err("R5", "%s: audited must be a boolean" % tag)
        key = (t, a, b)
        if key in seen_edges:
            err("R5", "%s: duplicate edge" % tag)
            ok = False
        seen_edges.add(key)
        if t == "contrasts":
            pair = (t,) + tuple(sorted((str(a), str(b))))
            if pair in seen_contrasts:
                err("R5", "%s: contrasts pair stored twice" % tag)
                ok = False
            seen_contrasts.add(pair)
            d = e.get("discriminator")
            if not nonempty(d):
                err("R5", "%s: contrasts needs a discriminator" % tag)
            elif words(d) > MAX_DISCRIMINATOR_WORDS:
                err("R5", "%s: discriminator has %d words (max %d)" % (tag, words(d), MAX_DISCRIMINATOR_WORDS))
        if t == "requires" and e.get("strength") not in ("hard", "soft"):
            err("R5", "%s: requires needs strength hard|soft" % tag)
        if ok:
            good_edges.append(e)

    adj = defaultdict(lambda: defaultdict(list))  # type -> from -> [to]
    for e in good_edges:
        adj[e["type"]][e["from"]].append(e["to"])

    # ---------------- R6: acyclic ----------------
    for t in ("requires", "variant_of"):
        cyc = find_cycle(adj[t], list(nodes))
        if cyc:
            err("R6", "%s cycle: %s" % (t, " -> ".join(cyc)))
    req_chain = longest_chain(adj["requires"], list(nodes)) if not find_cycle(adj["requires"], list(nodes)) else []

    # ---------------- R7: encompasses ----------------
    reach_adj = defaultdict(set)
    for t in ("requires", "uses"):
        for a, bs in adj[t].items():
            reach_adj[a].update(bs)
    for e in good_edges:
        if e["type"] != "encompasses":
            continue
        w = e.get("weight")
        if not isinstance(w, (int, float)) or isinstance(w, bool) or not 0 < w <= 1:
            err("R7", "encompasses %s->%s: weight %r not in (0, 1]" % (e["from"], e["to"], w))
        seen, stack = {e["from"]}, [e["from"]]
        while stack:
            u = stack.pop()
            for v in reach_adj.get(u, ()):
                if v not in seen:
                    seen.add(v)
                    stack.append(v)
        if e["to"] not in seen:
            err("R7", "encompasses %s->%s: target not reachable via requires/uses" % (e["from"], e["to"]))

    # ---------------- R8: cue_for ----------------
    for e in good_edges:
        if e["type"] != "cue_for":
            continue
        if kind_of[e["from"]] != "modeling":
            err("R8", "cue_for %s->%s must start at a mod.* node" % (e["from"], e["to"]))
        if kind_of[e["to"]] not in ("technique", "ds", "skill"):
            err("R8", "cue_for %s->%s must end at tech.*, ds.* or skill.*" % (e["from"], e["to"]))

    # ---------------- R9: items ----------------
    items = items_doc.get("items", [])
    slugs = Counter(it.get("slug") for it in items)
    for s, c in slugs.items():
        if c > 1:
            err("R9", "duplicate slug %s" % s)
    for it in items:
        slug = it.get("slug")
        if it.get("difficulty") not in DIFFICULTIES:
            err("R9", "%s: difficulty %r" % (slug, it.get("difficulty")))
        if it.get("pool") not in POOLS:
            err("R9", "%s: pool %r" % (slug, it.get("pool")))
        if not isinstance(it.get("title_leaks"), bool):
            err("R9", "%s: title_leaks must be a boolean" % slug)
        if not nonempty(it.get("surface")):
            err("R9", "%s: surface missing" % slug)
        aps = it.get("approaches") or []
        if not aps:
            err("R9", "%s: no approaches" % slug)
        ap_ids = Counter(a.get("id") for a in aps)
        for aid, c in ap_ids.items():
            if c > 1:
                err("R9", "%s: duplicate approach id %s" % (slug, aid))
        any_pass = False
        for a in aps:
            aid = a.get("id")
            ns = a.get("nodes") or []
            if a.get("passes") is not False and not any(x.get("role") == "core" for x in ns):
                err("R9", "%s/%s: no core node" % (slug, aid))
            for x in ns:
                ref = x.get("id")
                if ref not in nodes:
                    err("R9", "%s/%s: node %r does not exist" % (slug, aid, ref))
                elif kind_of[ref] == "area":
                    err("R9", "%s/%s: node %s is an area" % (slug, aid, ref))
                if x.get("role") not in ROLES:
                    err("R9", "%s/%s: role %r" % (slug, aid, x.get("role")))
            p = a.get("passes")
            if p is True:
                any_pass = True
            elif p is not False and p != "unknown":
                err("R9", "%s/%s: passes must be true, false or \"unknown\"" % (slug, aid))
            # R10 (signature vocabulary) is checked here as items are walked.
            # A token is a required feature, or "!feature": the feature must be absent.
            sig = a.get("signature") or []
            req = [t for t in sig if isinstance(t, str) and not t.startswith("!")]
            excl = [t[1:] for t in sig if isinstance(t, str) and t.startswith("!")]
            for tok in req + excl:
                if tok not in SIGNATURE_VOCAB:
                    err("R10", "%s/%s: signature token %r not in vocabulary" % (slug, aid, tok))
            if len(set(req)) != len(req) or len(set(excl)) != len(excl):
                err("R10", "%s/%s: duplicate signature token" % (slug, aid))
            if set(req) & set(excl):
                err("R10", "%s/%s: signature both requires and excludes %s" % (slug, aid, sorted(set(req) & set(excl))))
            if excl and not req:
                err("R10", "%s/%s: a signature of exclusions only never matches" % (slug, aid))
        if aps and not any_pass:
            err("R9", "%s: no approach has passes: true" % slug)
        for tr in it.get("transforms") or []:
            xn = tr.get("node")
            if xn not in nodes or kind_of.get(xn) != "transform":
                err("R9", "%s: transform ref %r is not an xf.* node" % (slug, xn))
            for k in ("from_approach", "to_approach"):
                if tr.get(k) not in ap_ids:
                    err("R9", "%s: transform %s %s=%r not an approach" % (slug, xn, k, tr.get(k)))
        if it.get("title_leaks") is True and it.get("pool") == "transfer_reserve":
            err("R9", "%s: title_leaks item placed in transfer_reserve" % slug)

    # ---------------- R10: check templates ----------------
    refs = tmpl_doc.get("references", [])
    ref_ids = set()
    for r in refs:
        if not nonempty(r.get("id")) or not nonempty(r.get("contract")):
            err("R10", "reference needs id and contract: %r" % (r,))
        if r.get("id") in ref_ids:
            err("R10", "duplicate reference %s" % r.get("id"))
        ref_ids.add(r.get("id"))
    tids = Counter()
    templates = tmpl_doc.get("templates", [])
    for t in templates:
        tid = t.get("id")
        tids[tid] += 1
        if t.get("form") not in TEMPLATE_FORMS:
            err("R10", "%s: unknown form %r" % (tid, t.get("form")))
        tn = t.get("nodes") or []
        if not tn:
            err("R10", "%s: no nodes" % tid)
        for x in tn:
            if x not in nodes:
                err("R10", "%s: node %r does not exist" % (tid, x))
        g = t.get("grader") or {}
        if not nonempty(g.get("kind")) or g.get("reference") not in ref_ids:
            err("R10", "%s: grader must name a kind and a declared reference (got %r)" % (tid, g.get("reference")))
        if not nonempty(t.get("answer_parse")):
            err("R10", "%s: missing answer parser" % tid)
        gen = t.get("generator") or {}
        if not nonempty(gen.get("kind")):
            err("R10", "%s: missing generator kind" % tid)
        if not nonempty(t.get("prompt")):
            err("R10", "%s: missing prompt" % tid)
        if not isinstance(t.get("time_box_s"), int) or t.get("time_box_s") <= 0:
            err("R10", "%s: missing time box" % tid)
    for tid, c in tids.items():
        if c > 1:
            err("R10", "duplicate template id %s" % tid)

    # ---------------- R11 (WARN): coverage ----------------
    core_items = defaultdict(set)  # node -> slugs where core
    for it in items:
        for a in it.get("approaches") or []:
            for x in a.get("nodes") or []:
                if x.get("role") == "core":
                    core_items[x.get("id")].add(it.get("slug"))
        for tr in it.get("transforms") or []:
            core_items[tr.get("node")].add(it.get("slug"))
    for nid, n in sorted(nodes.items()):
        if n["kind"] in ("technique", "ds", "transform"):
            c = len(core_items[nid])
            if c < 2:
                warn("R11", "%s is core in %d item(s) (need >= 2, 3 preferred)" % (nid, c))
    skill_set = {}
    for nid, n in nodes.items():
        if n["kind"] == "skill":
            skill_set[nid] = {nid}
    for nid, n in nodes.items():
        if n["kind"] == "technique" and n.get("parent") in skill_set:
            skill_set[n["parent"]].add(nid)
    skill_items = defaultdict(list)
    for it in items:
        passing = [a for a in it.get("approaches") or [] if a.get("passes") is True]
        if not passing:
            continue
        core_sets = [{x.get("id") for x in a.get("nodes") or [] if x.get("role") == "core"} for a in passing]
        common = set.intersection(*core_sets)
        for sk, members in skill_set.items():
            if common & members:
                skill_items[sk].append(it)
    for sk in sorted(skill_set):
        its = skill_items[sk]
        if len(its) < 4:
            warn("R11", "%s has %d item(s) where it or one of its techniques is core in every passing approach (need >= 4)" % (sk, len(its)))
        tr = [i for i in its if i.get("pool") == "transfer_reserve"]
        if len(tr) < 2:
            warn("R11", "%s has %d transfer_reserve item(s) (need >= 2)" % (sk, len(tr)))

    # ---------------- R12 (WARN): alias collisions ----------------
    for lang in ("en", "zh"):
        owners = defaultdict(set)
        for nid, n in nodes.items():
            for a in (n.get("aliases") or {}).get(lang, []) or []:
                owners[str(a).strip().lower()].add(nid)
        for alias, ids in sorted(owners.items()):
            if len(ids) < 2:
                continue
            ids = sorted(ids)
            for i in range(len(ids)):
                for j in range(i + 1, len(ids)):
                    x, y = ids[i], ids[j]
                    if nodes[x].get("parent") == y or nodes[y].get("parent") == x:
                        continue
                    warn("R12", "alias %r (%s) shared by %s and %s" % (alias, lang, x, y))

    # ---------------- R13 (WARN): unverified items ----------------
    unverified = [it.get("slug") for it in items if it.get("verified") is not True]
    if unverified:
        warn("R13", "%d item(s) with verified: false: %s" % (len(unverified), ", ".join(unverified)))

    # ---------------- R14: every evidence use must be a form the node declares ----------------
    # An item approach is 'solve' evidence for its nodes; an item transform is 'optimize' evidence
    # for its xf node; a check template is evidence of its own form for each node it lists.
    def declared(nid):
        n = nodes.get(nid) or {}
        return set(n.get("evidence_forms") or []) & ALLOWED_FORMS.get(n.get("kind"), set())
    for it in items:
        for a in it.get("approaches") or []:
            for ref in a.get("nodes") or []:
                if ref.get("id") in nodes and "solve" not in declared(ref.get("id")):
                    err("R14", "%s/%s: node %s does not declare 'solve' evidence" % (it.get("slug"), a.get("id"), ref.get("id")))
        for tr in it.get("transforms") or []:
            if tr.get("node") in nodes and "optimize" not in declared(tr.get("node")):
                err("R14", "%s: transform %s does not declare 'optimize' evidence" % (it.get("slug"), tr.get("node")))
    for tp in templates:
        for x in tp.get("nodes") or []:
            if x in nodes and tp.get("form") not in declared(x):
                err("R14", "%s: node %s does not declare %r evidence" % (tp.get("id"), x, tp.get("form")))

    # ---------------- R15 (WARN): attribution coverage ----------------
    # An empty signature never matches (attribution requires a non-empty signature), so such an
    # approach is credited only through the audited complete-list fallback. Nested signatures with
    # different core sets under-credit: a file matching both gets only the intersection.
    for it in items:
        aps = [a for a in it.get("approaches") or [] if a.get("passes") is not False]
        req = lambda x: {t for t in x.get("signature") or [] if not t.startswith("!")}
        excl = lambda x: {t[1:] for t in x.get("signature") or [] if t.startswith("!")}
        for a in aps:
            if not a.get("signature"):
                warn("R15", "%s/%s: empty signature, not attributable by code" % (it.get("slug"), a.get("id")))
        for a in aps:
            for b in aps:
                sa, sb = req(a), req(b)
                core = lambda x: {r["id"] for r in x.get("nodes") or [] if r.get("role") == "core"}
                # b's code always satisfies a too unless a excludes something b requires
                if a is not b and sa and sa <= sb and not (excl(a) & sb) and core(a) != core(b):
                    warn("R15", "%s: signature of %s is inside %s with different cores" % (it.get("slug"), a.get("id"), b.get("id")))

    # ---------------- R16: skill credit is explicit and comes from techniques ----------------
    for it in items:
        for a in it.get("approaches") or []:
            refs = a.get("nodes") or []
            if any(str(r.get("id", "")).startswith("skill.") for r in refs):
                err("R16", "%s/%s: skill.* nodes may not appear in approaches" % (it.get("slug"), a.get("id")))
            tech_skills = {nodes[r["id"]].get("parent", "").split(".", 1)[-1] for r in refs
                           if r.get("role") == "core" and r.get("id") in nodes and kind_of[r["id"]] == "technique"}
            sk = a.get("skill")
            if tech_skills and sk not in tech_skills:
                err("R16", "%s/%s: skill %r must be the skill of one of its core techniques %s" % (it.get("slug"), a.get("id"), sk, sorted(tech_skills)))
            if not tech_skills and sk is not None:
                err("R16", "%s/%s: skill %r but no core technique" % (it.get("slug"), a.get("id"), sk))

    # ---------------- R17: hard prerequisites point at laddered, in-scope nodes ----------------
    for e in good_edges:
        if e["type"] == "requires" and e.get("strength") == "hard":
            tn = nodes.get(e["to"]) or {}
            if kind_of.get(e["to"]) not in ("skill", "technique", "ds", "transform") or tn.get("in_scope") is False:
                err("R17", "hard requires %s -> %s: target must be a laddered, in-scope node" % (e["from"], e["to"]))

    # ---------------- R18: leak terms are specific ----------------
    EN_STOP = {"set", "list", "dict", "dictionary", "array", "arrays", "stack", "queue", "map", "tree", "trees",
               "graph", "graphs", "string", "strings", "window", "pointer", "pointers", "sort", "sorting", "search",
               "math", "matrix", "grid", "design", "hash", "hashing", "count", "counting", "prefix", "interval",
               "intervals", "bit", "bits", "table", "loop", "loops"}
    for nid, n in nodes.items():
        lt = n.get("leak_terms")
        if lt is None:
            continue
        for term in lt.get("zh", []) or []:
            if len(term) < 2:
                err("R18", "%s: single-character zh leak term %r" % (nid, term))
        for term in lt.get("en", []) or []:
            if len(term.split()) == 1 and term.lower() in EN_STOP:
                err("R18", "%s: generic English leak term %r" % (nid, term))

    # ---------------- R19: curated worked examples ----------------
    # A technique node may carry worked_examples: another problem solved with the technique, its code marked with
    # the node's subgoal labels (KNOWLEDGE §3.5). They are shown at hint rung 4 and in e0 = 4 entry scaffolds.
    WE_FIELDS = ("id", "slug", "title", "statement", "example", "subgoals", "code", "complexity", "invariant_here")
    SUBGOAL_RE = re.compile(r"^\s*#\s*Subgoal\s+(\d+):\s*(.+?)\s*$", re.M)
    base = lambda s: re.sub(r"-(ii|iii|iv|v)$", "", s)
    pool_of = {it.get("slug"): it.get("pool") for it in items}
    group_of = {it.get("slug"): it.get("variant_group") for it in items if it.get("variant_group")}
    we_ids = Counter()
    we_count = we_techs = 0
    for nid, n in nodes.items():
        wes = n.get("worked_examples")
        if wes is None:
            continue
        if n["kind"] != "technique" or not isinstance(wes, list):
            err("R19", "%s: worked_examples must be a list on a technique node" % nid)
            continue
        we_techs += 1
        here = Counter()
        for e in wes:
            eid = e.get("id")
            we_ids[eid] += 1
            we_count += 1
            missing = [k for k in WE_FIELDS if not nonempty(e.get(k))]
            if missing:
                err("R19", "%s/%s: missing %s" % (nid, eid, ", ".join(missing)))
                continue
            if not re.match(r"^we\.%s\.[0-9]+$" % re.escape(nid.split(".", 1)[1]), eid):
                err("R19", "%s: example id %r must be we.%s.<n>" % (nid, eid, nid.split(".", 1)[1]))
            slug = e["slug"]
            here[slug] += 1
            if e["subgoals"] != n.get("subgoals"):
                err("R19", "%s: subgoals differ from the node's" % eid)
            try:
                ast.parse(e["code"])
            except SyntaxError as x:
                err("R19", "%s: code does not parse: %s" % (eid, x))
            labels = [(int(k), v) for k, v in SUBGOAL_RE.findall(e["code"])]
            if labels != list(enumerate(n.get("subgoals") or [], 1)):
                err("R19", "%s: subgoal comments are not exactly the node's labels, once each and in order" % eid)
            if pool_of.get(slug) in ("general", "transfer_reserve"):
                err("R19", "%s: %s is a %s item, so its solution may not be shown" % (eid, slug, pool_of[slug]))
            not_for = e.get("not_for") or []
            for s in not_for:
                if s not in pool_of:
                    err("R19", "%s: not_for %s is not an item" % (eid, s))
            # A variant's code solves the base problem after a one-line change, or none.
            for it in items:
                s = it.get("slug")
                if s == slug or it.get("pool") == "worked_example":
                    continue
                if base(s) == base(slug) or (group_of.get(slug) and group_of.get(s) == group_of.get(slug)):
                    if it.get("pool") == "transfer_reserve":
                        err("R19", "%s: %s is a variant of transfer item %s" % (eid, slug, s))
                    elif s not in not_for:
                        err("R19", "%s: %s is a variant of %s; list it in not_for" % (eid, slug, s))
        for s, c in here.items():
            if c > 1:
                err("R19", "%s: slug %s appears %d times" % (nid, s, c))
    for eid, c in we_ids.items():
        if c > 1:
            err("R19", "duplicate worked example id %s" % eid)
    print("worked examples: %d on %d techniques" % (we_count, we_techs))

    # ---------------- R20: cores ----------------
    # A core (cores/<id>.json) is a small subset for a trial, audited by its author with learnctl core apply.
    # Whether each core item's target technique has curated examples is checked by learnctl, which computes targets.
    core_dir = os.path.join(HERE, "cores")
    tmpl_ids = {t.get("id") for t in templates}
    skill_ids = {n.get("legacy_skill_id") for n in nodes.values() if n["kind"] == "skill"}
    for fn in sorted(os.listdir(core_dir)) if os.path.isdir(core_dir) else []:
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(core_dir, fn), encoding="utf-8") as f:
                core = json.load(f)
        except (OSError, json.JSONDecodeError) as e:
            err("R20", "cores/%s: %s" % (fn, e))
            continue
        if core.get("id") != fn[:-5]:
            err("R20", "cores/%s: id %r must match the file name" % (fn, core.get("id")))
        for k in ("title", "skills", "items"):
            if not nonempty(core.get(k)):
                err("R20", "cores/%s: missing %s" % (fn, k))
        for s in core.get("skills") or []:
            if s not in skill_ids:
                err("R20", "cores/%s: unknown skill %s" % (fn, s))
        listed = Counter()
        for key, pool in (("items", "general"), ("transfer_reserve", "transfer_reserve")):
            for s in core.get(key) or []:
                listed[s] += 1
                if s not in pool_of:
                    err("R20", "cores/%s: %s is not an item" % (fn, s))
                elif pool_of[s] != pool:
                    err("R20", "cores/%s: %s is in pool %s, not %s" % (fn, s, pool_of[s], pool))
        for s, c in listed.items():
            if c > 1:
                err("R20", "cores/%s: %s is listed %d times" % (fn, s, c))
        for t in core.get("templates") or []:
            if t not in tmpl_ids:
                err("R20", "cores/%s: unknown template %s" % (fn, t))

    # A core's model review (cores/reviews/<id>.json) stands in for a person's audit when no person can audit the
    # core (learnctl core apply --model-review). learnctl also checks that it covers exactly the current packet;
    # here: its shape, and whether the core file is still the one reviewed.
    rev_dir = os.path.join(core_dir, "reviews")
    for fn in sorted(os.listdir(rev_dir)) if os.path.isdir(rev_dir) else []:
        if not fn.endswith(".json"):
            continue
        cid = fn[:-5]
        try:
            with open(os.path.join(rev_dir, fn), encoding="utf-8") as f:
                rv = json.load(f)
        except (OSError, json.JSONDecodeError) as e:
            err("R20", "cores/reviews/%s: %s" % (fn, e))
            continue
        if rv.get("core") != cid:
            err("R20", "cores/reviews/%s: core %r must match the file name" % (fn, rv.get("core")))
        core_path = os.path.join(core_dir, cid + ".json")
        if not os.path.isfile(core_path):
            err("R20", "cores/reviews/%s: there is no core %s" % (fn, cid))
        if rv.get("kind") != "model_review":
            err("R20", "cores/reviews/%s: kind must be model_review" % fn)
        if rv.get("human_audit") is not False:
            err("R20", "cores/reviews/%s: human_audit must be false (a model review is no person's audit)" % fn)
        revs = rv.get("reviewers")
        if not isinstance(revs, list) or not revs or any(not isinstance(x, dict) or not x.get("role") or not x.get("model") for x in revs):
            err("R20", "cores/reviews/%s: reviewers must list each reviewer's role and model" % fn)
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", str(rv.get("reviewed_on") or "")):
            err("R20", "cores/reviews/%s: reviewed_on must be a date (YYYY-MM-DD)" % fn)
        for k in ("core_sha256", "packet_sha256"):
            if not re.match(r"^[0-9a-f]{64}$", str(rv.get(k) or "")):
                err("R20", "cores/reviews/%s: %s must be a sha256" % (fn, k))
        if os.path.isfile(core_path):
            with open(core_path, "rb") as f:
                if hashlib.sha256(f.read()).hexdigest() != rv.get("core_sha256"):
                    warn("R20", "cores/reviews/%s: the core file changed since the review; learnctl core apply --model-review refuses it" % fn)

    # ---------------- coordinator limits (WARN), over LIVE edges only ----------------
    live = [e for e in good_edges if not (e.get("source") == "llm_proposed" and not e.get("audited"))]
    hard_req = [e for e in live if e["type"] == "requires" and e.get("strength") == "hard"]
    enc = [e for e in live if e["type"] == "encompasses"]
    print("live decision edges: %d hard requires, %d encompasses (inert until audited: %d edges)" % (len(hard_req), len(enc), len(good_edges) - len(live)))
    if len(hard_req) > MAX_HARD_REQUIRES:
        warn("LIMIT", "%d hard requires edges (max %d)" % (len(hard_req), MAX_HARD_REQUIRES))
    if len(enc) > MAX_ENCOMPASSES:
        warn("LIMIT", "%d encompasses edges (max %d)" % (len(enc), MAX_ENCOMPASSES))

    report(nodes, good_edges, items, core_items, req_chain, skill_items, templates)


def report(nodes, edges, items, core_items, req_chain, skill_items, templates=()):
    for line in errors:
        print(line)
    for line in warns:
        print(line)
    print()
    print("== stats ==")
    if nodes:
        kinds = Counter(n["kind"] for n in nodes.values())
        oos = sum(1 for n in nodes.values() if n.get("in_scope") is False)
        print("nodes by kind: " + ", ".join("%s=%d" % (k, kinds.get(k, 0)) for k in KIND_PREFIX) +
              "  (total %d, in_scope=false %d)" % (len(nodes), oos))
        et = Counter(e["type"] for e in edges)
        print("edges by type: " + ", ".join("%s=%d" % (k, et.get(k, 0)) for k in sorted(EDGE_TYPES)) +
              "  (total %d)" % len(edges))
        hard = sum(1 for e in edges if e["type"] == "requires" and e.get("strength") == "hard")
        soft = sum(1 for e in edges if e["type"] == "requires" and e.get("strength") == "soft")
        dec = sum(1 for e in edges if e["type"] in DECISION_EDGE_TYPES)
        print("decision edges (requires+encompasses): %d (requires hard=%d soft=%d, encompasses=%d); content edges: %d"
              % (dec, hard, soft, et.get("encompasses", 0), len(edges) - dec))
        src = Counter((e.get("source"), e.get("audited")) for e in edges)
        print("edges by source/audited: " + ", ".join("%s/%s=%d" % (s, str(a).lower(), c) for (s, a), c in sorted(src.items(), key=str)))
        inert = sum(1 for e in edges if e.get("source") == "llm_proposed" and e.get("audited") is False)
        print("inert edges (llm_proposed, unaudited): %d" % inert)
        if req_chain:
            print("longest requires chain (%d nodes): %s" % (len(req_chain), " -> ".join(req_chain)))
    if items:
        print("items: %d" % len(items))
        print("items by difficulty: " + ", ".join("%s=%d" % kv for kv in sorted(Counter(i.get("difficulty") for i in items).items())))
        print("items by pool: " + ", ".join("%s=%d" % kv for kv in sorted(Counter(i.get("pool") for i in items).items())))
        n_multi = sum(1 for i in items if sum(1 for a in i.get("approaches", []) if a.get("passes") is True) >= 2)
        n_opt = sum(1 for i in items if any(a.get("passes") is False for a in i.get("approaches", [])))
        print("items with >= 2 passing approaches: %d; items with a failing approach: %d; title_leaks: %d; verified: %d"
              % (n_multi, n_opt, sum(1 for i in items if i.get("title_leaks")), sum(1 for i in items if i.get("verified") is True)))
        print("items by surface: " + ", ".join("%s=%d" % kv for kv in sorted(Counter(i.get("surface") for i in items).items())))
    if templates:
        print("check templates: %d by form: %s" % (len(templates), ", ".join("%s=%d" % kv for kv in sorted(Counter(t.get("form") for t in templates).items()))))
    if nodes:
        print("coverage (items where node is core; transforms also via item transforms):")
        for k in ("technique", "ds", "transform"):
            row = ["%s:%d" % (nid.split(".", 1)[1], len(core_items.get(nid, ()))) for nid in sorted(nodes) if nodes[nid]["kind"] == k]
            print("  %s: %s" % (k, " ".join(row)))
        print("  skill items (core in every passing approach) / transfer_reserve:")
        row = []
        for nid in sorted(n for n in nodes if nodes[n]["kind"] == "skill"):
            its = skill_items.get(nid, [])
            row.append("%s:%d/%d" % (nid.split(".", 1)[1], len(its), sum(1 for i in its if i.get("pool") == "transfer_reserve")))
        print("    " + " ".join(row))
        hard_from = {e["from"] for e in edges if e["type"] == "requires" and e.get("strength") == "hard"}
        fringe = [nid for nid, n in nodes.items() if n["kind"] != "area" and nid not in hard_from]
        fk = Counter(nodes[n]["kind"] for n in fringe)
        print("empty-learner outer fringe (no hard requires): %d nodes (%s)" % (len(fringe), ", ".join("%s=%d" % kv for kv in sorted(fk.items()))))
        print("  skills on the fringe: " + ", ".join(sorted(n.split(".", 1)[1] for n in fringe if nodes[n]["kind"] == "skill")))
    print("errors: %d, warnings: %d" % (len(errors), len(warns)))
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
