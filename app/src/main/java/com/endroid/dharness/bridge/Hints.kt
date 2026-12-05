package com.endroid.dharness.bridge

/**
 * Pure helpers behind the model-facing suggestions: which skill fits a prompt or a tool, and
 * "did you mean" for misspelled tool or skill names. No Android types, so it is unit-tested on the JVM.
 */
object Hints {
    data class Skill(val name: String, val description: String, val triggers: List<String>)

    /** Names models commonly guess, mapped to the catalog tool that does the job. */
    val toolAliases: Map<String, String> = mapOf(
        "bash" to "shell",
        "sh" to "shell",
        "run" to "shell",
        "terminal" to "term",
        "read" to "workspace.read",
        "read_file" to "workspace.read",
        "write" to "workspace.write",
        "write_file" to "workspace.write",
        "edit" to "workspace.apply_patch",
        "edit_file" to "workspace.apply_patch",
        "workspace.patch" to "workspace.apply_patch",
        "workspace.edit" to "workspace.apply_patch",
        "workspace.list" to "workspace.ls",
        "workspace.delete" to "workspace.rm",
        "workspace.move" to "workspace.mv",
        "workspace.copy" to "workspace.cp",
        "workspace.search" to "workspace.grep",
        "fs.ls" to "fs.list",
        "http.get" to "http_request",
        "http.request" to "http_request",
        "fetch" to "http_request",
        "web.search" to "research.web",
        "search" to "tool.search",
        "tools" to "list_tools",
        "help" to "describe",
        "time" to "time.now",
        "now" to "time.now",
        "todo" to "task.add",
        "tasks" to "task.list"
    )

    /** Parses `key: value` lines of a leading `---` block. Values are trimmed; no nesting. */
    fun parseFrontMatter(body: String): Map<String, String> {
        val lines = body.lines()
        if (lines.firstOrNull()?.trim() != "---") return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (i in 1 until lines.size) {
            val line = lines[i]
            if (line.trim() == "---") break
            val idx = line.indexOf(':')
            if (idx > 0) out[line.substring(0, idx).trim()] = line.substring(idx + 1).trim()
        }
        return out
    }

    fun parseSkill(fileBase: String, body: String): Skill {
        val fm = parseFrontMatter(body)
        val triggers = (fm["triggers"] ?: "")
            .split(',')
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
        return Skill(fileBase, fm["description"] ?: "", triggers)
    }

    /** The skill that documents [tool], or null when no skill owns it. */
    fun skillForTool(tool: String): String? {
        val t = tool.trim().lowercase()
        if (t.isEmpty()) return null
        val head = t.substringBefore('.')
        return when {
            t == "skill.list" || t == "skill.read" || t == "skill.suggest" -> null
            t == "list_tools" || t == "describe" || t == "tool.search" || t.startsWith("tools.") -> "protocol"
            head == "exec" -> "exec"
            head == "shell" || t in setOf("term", "ls", "cat", "grep", "find", "sed", "tar", "curl", "diff") -> "shell"
            head in setOf("workspace", "fs", "code", "archive", "json", "text") -> "workspace"
            head == "github" || t == "verify_roundtrip" -> "github"
            head in setOf("http", "net", "dns") || t == "http_request" -> "http"
            head == "research" -> "research"
            head in setOf("device", "sys", "pkg", "clipboard", "torch", "geo", "sensors", "input") ||
                t in setOf("share", "toast", "notify", "vibrate") -> "device"
            head in setOf("memory", "note", "keys") -> "memory"
            head == "task" -> "tasks"
            head in setOf("time", "util", "calc") || t == "sleep" -> "time"
            else -> null
        }
    }

    private val wordRe = Regex("[a-z0-9_.+#-]+")

    /**
     * Ranks skills for free text (a user prompt). A single-word trigger scores 2 when it is a word of the
     * text, a multi-word trigger scores 3 when the phrase occurs, and the skill's own name scores 1.
     * Only skills with at least one trigger hit (score >= [minScore]) are returned, best first.
     */
    fun matchSkills(text: String, skills: List<Skill>, limit: Int = 2, minScore: Int = 2): List<Pair<String, Int>> {
        val lower = text.lowercase()
        if (lower.isBlank()) return emptyList()
        val words = wordRe.findAll(lower).map { it.value.trim('.', '-', '+', '#') }.filter { it.isNotEmpty() }.toSet()
        val scored = ArrayList<Pair<String, Int>>()
        for (s in skills) {
            var score = 0
            for (trig in s.triggers) {
                score += if (trig.contains(' ')) {
                    if (lower.contains(trig)) 3 else 0
                } else if (trig in words) 2 else 0
            }
            if (score > 0 && s.name in words) score += 1
            if (score >= minScore) scored += s.name to score
        }
        return scored.sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first }).take(limit)
    }

    fun levenshtein(a: String, b: String): Int {
        if (a == b) return 0
        if (a.isEmpty()) return b.length
        if (b.isEmpty()) return a.length
        var prev = IntArray(b.length + 1) { it }
        var cur = IntArray(b.length + 1)
        for (i in 1..a.length) {
            cur[0] = i
            for (j in 1..b.length) {
                val cost = if (a[i - 1] == b[j - 1]) 0 else 1
                cur[j] = minOf(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
            }
            val tmp = prev; prev = cur; cur = tmp
        }
        return prev[b.length]
    }

    /**
     * Up to [limit] candidates that look like [name]: a known alias first, then names sharing the dotted
     * prefix or a segment, then small edit distance. Returns an empty list when nothing is close.
     */
    fun closest(name: String, candidates: Collection<String>, limit: Int = 3): List<String> {
        val q = name.trim().lowercase()
        if (q.isEmpty()) return emptyList()
        val out = LinkedHashSet<String>()
        toolAliases[q]?.let { if (it in candidates) out += it }
        val qSegs = q.split('.', '_').filter { it.length > 1 }
        val ranked = candidates.mapNotNull { c ->
            val cl = c.lowercase()
            if (cl == q) return@mapNotNull null
            val d = levenshtein(q, cl)
            val maxLen = maxOf(q.length, cl.length)
            val cSegs = cl.split('.', '_').filter { it.length > 1 }
            val shared = qSegs.count { it in cSegs }
            val score = when {
                d <= 2 -> 100 - d
                d * 3 <= maxLen -> 60 - d
                shared > 0 && (cl.startsWith(q.substringBefore('.') + ".") || shared == qSegs.size) -> 40 + shared
                cl.contains(q) || (q.contains(cl) && cl.length > 3) -> 30
                else -> 0
            }
            if (score > 0) c to score else null
        }.sortedWith(compareByDescending<Pair<String, Int>> { it.second }.thenBy { it.first })
        for ((c, _) in ranked) { if (out.size >= limit) break; out += c }
        return out.take(limit)
    }

    /** Whitespace-split query terms must all hit name/description/params (AND), ranked by where they hit. */
    fun searchScore(query: String, name: String, description: String, params: String): Int {
        val terms = query.lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (terms.isEmpty()) return 0
        val n = name.lowercase()
        val d = description.lowercase()
        val p = params.lowercase()
        var total = 0
        for (t in terms) {
            val s = when {
                n == t -> 10
                n.contains(t) -> 6
                d.contains(t) -> 3
                p.contains(t) -> 1
                else -> return 0
            }
            total += s
        }
        return total
    }
}
